import { flavorNameOf } from '@spellcontrol/binder-routing';
import { logger } from './logger';
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import type { ScryfallCard, Ruling } from './types';
import { normalizeCardImages } from './scryfall-images';
import {
  cardFactsSql,
  cardKeySql,
  colorIdentityMask,
  LEGALITY_ORDER,
  nameKey,
  runCardSearch,
  searchDoc,
  type CardSearchOptions,
  type CardSearchResult,
} from './card-search';

const TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/** Orphaned index rows deleted per transaction by {@link ScryfallCache.repairSearchIndex}. */
const REPAIR_BATCH_SIZE = 2000;
/** How long an unavailable search waits before it tries to set the index up again. */
const SEARCH_RETRY_MS = 60_000;
/** The card_search_map columns added after the map first shipped (E1133, E1136), with their types. */
const MAP_COLUMNS: ReadonlyArray<[string, string]> = [
  ['name_fold', 'TEXT'],
  ['oracle_key', 'TEXT'],
  ['ci_mask', 'INTEGER'],
  ['commander_legal', 'INTEGER'],
  ['type_line', 'TEXT'],
  ['cached_at', 'INTEGER'],
  ['legal_mask', 'INTEGER'],
  ['price_usd', 'REAL'],
  ['price_eur', 'REAL'],
];
/** Rows per backfill page — bounds both heap and WAL growth. ~22MB of JSON. */
const BACKFILL_PAGE_SIZE = 5000;

/**
 * SQLite-backed cache for Scryfall card data, keyed by Scryfall ID.
 * Uses synchronous better-sqlite3 — fine at our request volumes and avoids callback noise.
 *
 * A second table, `card_lookups`, maps the stable identifier key used during import
 * (e.g. `n:sol ring`, `ns:sol ring|cmr`, `nsc:sol ring|cmr|472`) to a resolved
 * scryfall_id. Without it, name/set/collector lookups — the shape produced by
 * Moxfield / Archidekt / Deckbox / generic CSV / text lists — could never hit the
 * cache (the `cards` table is keyed by ID), so re-importing the identical file
 * re-fetched every card from Scryfall. The lookup layer makes those re-imports
 * resolve locally.
 */
export class ScryfallCache {
  private db: Database.Database;
  private setStmt: Database.Statement;
  private setLookupStmt: Database.Statement;
  private setRulingsStmt: Database.Statement;
  /** Null when the FTS5 index could not be created — search then returns []. */
  private searchInsertStmt: Database.Statement | null = null;
  private searchDeleteStmt: Database.Statement | null = null;
  private searchRowidStmt: Database.Statement | null = null;
  private searchMapSetStmt: Database.Statement | null = null;
  private searchMapDeleteStmt: Database.Statement | null = null;
  /** True once the index and its map are usable. Until then search returns [] and retries setup. */
  private searchReady = false;
  private searchRetryAt = 0;

  constructor(dbPath: string) {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    // SQLite's lower() folds ASCII only, so lower('Éowyn') stays 'Éowyn' while
    // JavaScript gives 'éowyn': a name list lowered in JS never matched a card
    // whose name opens on an accented capital (E1028: an owned Éowyn missing
    // from owned-only search). Fold both sides with the same function instead.
    this.db.function('name_key', { deterministic: true }, (s: unknown) =>
      typeof s === 'string' ? nameKey(s) : null
    );

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cards (
        scryfall_id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        cached_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cached_at ON cards(cached_at);
      CREATE TABLE IF NOT EXISTS card_lookups (
        lookup_key TEXT PRIMARY KEY,
        scryfall_id TEXT NOT NULL,
        cached_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_lookups_cached_at ON card_lookups(cached_at);
      CREATE TABLE IF NOT EXISTS set_list (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        data TEXT NOT NULL,
        cached_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS card_rulings (
        scryfall_id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        cached_at INTEGER NOT NULL
      );
    `);

    this.setStmt = this.db.prepare(
      'INSERT OR REPLACE INTO cards (scryfall_id, data, cached_at) VALUES (?, ?, ?)'
    );
    this.setLookupStmt = this.db.prepare(
      'INSERT OR REPLACE INTO card_lookups (lookup_key, scryfall_id, cached_at) VALUES (?, ?, ?)'
    );
    this.setRulingsStmt = this.db.prepare(
      'INSERT OR REPLACE INTO card_rulings (scryfall_id, data, cached_at) VALUES (?, ?, ?)'
    );

    this.ensureSearchIndex();
  }

  /**
   * Full-text index over the oracle text already sitting in this cache.
   *
   * Until now the cache could only answer EXACT name lookups, so the only way to
   * ask "what cards do this?" was to call Scryfall — which we can't do at any
   * volume from a shared Fly IP. ~100k cards' rules text is already here; this
   * makes it searchable locally, which is what lets the AI features propose
   * cards they actually retrieved rather than ones they remember.
   *
   * One row per PRINTING (1:1 with `cards`, so the incremental path in
   * `setMany` stays a plain insert) and deduped to one row per `oracle_id` at
   * QUERY time — otherwise a search returns the same card twenty times.
   *
   * The filterable columns are UNINDEXED: they're returned and compared, never
   * tokenized, so they don't bloat the term index.
   */
  private ensureSearchIndex(): void {
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS card_search USING fts5(
          name, type_line, oracle_text,
          scryfall_id UNINDEXED,
          oracle_id UNINDEXED,
          ci_mask UNINDEXED,
          commander_legal UNINDEXED,
          cmc UNINDEXED,
          tokenize = 'unicode61 remove_diacritics 2'
        );
      `);

      this.searchInsertStmt = this.db.prepare(
        `INSERT INTO card_search
           (name, type_line, oracle_text, scryfall_id, oracle_id, ci_mask, commander_legal, cmc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      // ⛔ Do NOT go back to `DELETE FROM card_search WHERE scryfall_id = ?`.
      //
      // `scryfall_id` is an UNINDEXED fts5 column, so that delete cannot seek —
      // it FULL SCANS the index. Per-card cost therefore grows with the index,
      // making a full re-ingest O(n^2). Measured on this exact schema:
      //
      //   index size    cost per card       (500 reindexes)
      //   5,000         0.73 ms
      //   20,000        2.83 ms
      //   50,000        7.77 ms
      //   107,383      22.94 ms   <- production
      //
      // At 22.94 ms x 107k cards that is ~40 minutes of pure FTS work on a
      // local SSD, and on the Fly volume it was ~12 HOURS: the nightly ingest
      // ran all night, degraded latency the whole time, and had never once
      // completed (board E259 / the 2026-08-17 outage post-mortem).
      //
      // Deleting by `rowid` seeks instead, and is flat in the index size —
      // 129 ms for the same 500 reindexes at n=107,383, a ~90x improvement.
      // `card_search_map` is what makes the rowid reachable, since fts5 has no
      // upsert and `cards` uses INSERT OR REPLACE (which churns its own rowid,
      // so it cannot be borrowed).
      //
      // The map also carries, per live row, what a search filters and groups
      // on, so ranking never reads the index's content rows (E1133): the folded
      // name, the card key, the color identity, the Commander bit and the type
      // line. And so it never reads a card's JSON (E1136): the printing's
      // legality bits, its USD and EUR prices, and its card row's cached_at,
      // written with the card row. Being the record of which rows are live, it
      // also lets a search skip rows it does not point to.
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS card_search_map (
          scryfall_id TEXT PRIMARY KEY,
          rid INTEGER NOT NULL,
          name_fold TEXT,
          oracle_key TEXT,
          ci_mask INTEGER,
          commander_legal INTEGER,
          type_line TEXT,
          cached_at INTEGER,
          legal_mask INTEGER,
          price_usd REAL,
          price_eur REAL
        );
        CREATE TABLE IF NOT EXISTS card_search_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
      // A map created before E1133 lacks the newer columns. Added in one write
      // transaction, since the bulk worker opens its own connection; they are
      // filled below.
      this.db
        .transaction(() => {
          const cols = new Set(
            this.db.prepare("SELECT name FROM pragma_table_info('card_search_map')").pluck().all()
          );
          for (const [col, type] of MAP_COLUMNS)
            if (!cols.has(col))
              this.db.exec(`ALTER TABLE card_search_map ADD COLUMN ${col} ${type}`);
        })
        .immediate();
      this.searchRowidStmt = this.db.prepare(
        'SELECT rid FROM card_search_map WHERE scryfall_id = ?'
      );
      // `@facts` is the card's legalities and prices as JSON, read by the same
      // expressions the upgrade runs over a stored card (cardFactsSql).
      this.searchMapSetStmt = this.db.prepare(
        `INSERT OR REPLACE INTO card_search_map
           (scryfall_id, rid, name_fold, oracle_key, ci_mask, commander_legal, type_line,
            cached_at, legal_mask, price_usd, price_eur)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${cardFactsSql('@facts')})`
      );
      this.searchMapDeleteStmt = this.db.prepare(
        'DELETE FROM card_search_map WHERE scryfall_id = ?'
      );
      this.searchDeleteStmt = this.db.prepare('DELETE FROM card_search WHERE rowid = ?');

      // One write transaction: an interrupted fill leaves the rows unfilled, and
      // the next open (or the next search, see searchCards) fills them.
      this.db
        .transaction(() => {
          this.fillSearchMap();
          this.fillMapFacts();
        })
        .immediate();
      // The rank stage joins the map by rowid and filters on these columns, so
      // the index covers them: one seek per matched printing, no table read.
      // The old rowid-only, name and pre-E1136 rank indexes are superseded.
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_card_search_map_cover
          ON card_search_map(rid, oracle_key, ci_mask, commander_legal, name_fold, type_line,
                             legal_mask, cached_at, price_usd, price_eur);
        DROP INDEX IF EXISTS idx_card_search_map_rank;
        DROP INDEX IF EXISTS idx_card_search_map_rid;
        DROP INDEX IF EXISTS idx_card_search_map_name;
      `);
      this.searchReady = true;

      // Backfill only when the index is empty but cards exist — i.e. the first
      // boot after this shipped, or after someone dropped the table. Measured
      // ~1.3s for 107k rows, so it is a one-time cost, not a per-boot one.
      const indexed = (
        this.db.prepare('SELECT COUNT(*) AS n FROM card_search').get() as { n: number }
      ).n;
      if (indexed > 0) return;
      const cards = (this.db.prepare('SELECT COUNT(*) AS n FROM cards').get() as { n: number }).n;
      if (cards === 0) return;

      const started = Date.now();
      // Read in PAGES, never `.all()` and never `.iterate()`.
      //
      // `.all()` materializes every blob at once — the rows are full Scryfall
      // JSON, ~470MB across 107k cards, which is a heap spike that matters on
      // the 2GB production VM (we have OOM'd on bulk card data before).
      //
      // `.iterate()` looks like the fix and is a trap: better-sqlite3
      // invalidates an open iterator as soon as another statement runs on the
      // same connection, and we insert into `card_search` inside the loop. It
      // does not throw — the loop just stops early. Measured against the real
      // cache it indexed 16 of 107,369 cards and reported success.
      //
      // Keyset pagination over the primary key keeps memory bounded (one page
      // of blobs) without an open cursor, and costs nothing extra since
      // `scryfall_id` is the PK. One transaction per page also bounds WAL
      // growth, which matters on a 1GB volume.
      const page = this.db.prepare(
        'SELECT scryfall_id, data, cached_at FROM cards WHERE scryfall_id > ? ORDER BY scryfall_id LIMIT ?'
      );
      //
      // The first page also CLAIMS the backfill: it re-checks that the index is
      // empty inside its own write transaction. The main thread and the bulk
      // worker each open a connection, and both can see an empty index before
      // either commits. Each would then index every card, and the second's map
      // entries would orphan the first's rows. A development cache held 107,355
      // orphans in exactly that shape, one complete backfill in scryfall_id
      // order; production's index held none, and the race was not reproduced,
      // so this is the likely cause, not a proven one (E1133). Pages go
      // through reindexCard, not indexCard, so a card the bulk ingest wrote
      // meanwhile is replaced rather than indexed twice.
      const indexPage = this.db.transaction(
        (items: Array<{ data: string; cached_at: number }>, first: boolean): boolean => {
          if (first) {
            if (this.db.prepare('SELECT 1 FROM card_search LIMIT 1').get()) return false;
            // Map entries into an empty index are stale (the table was
            // dropped), and reindexCard would delete by them.
            this.db.exec('DELETE FROM card_search_map');
          }
          for (const row of items) {
            try {
              this.reindexCard(JSON.parse(row.data) as ScryfallCard, row.cached_at);
            } catch {
              // A single unparseable blob shouldn't abort the whole backfill.
            }
          }
          return true;
        }
      );

      let after = '';
      let count = 0;
      for (;;) {
        const rows = page.all(after, BACKFILL_PAGE_SIZE) as Array<{
          scryfall_id: string;
          data: string;
          cached_at: number;
        }>;
        if (rows.length === 0) break;
        if (!indexPage.immediate(rows, count === 0)) {
          logger.info('[cache] card_search index is being built by another connection');
          return;
        }
        count += rows.length;
        after = rows[rows.length - 1].scryfall_id;
        if (rows.length < BACKFILL_PAGE_SIZE) break;
      }
      logger.info(
        `[cache] built oracle-text search index over ${count} cards in ${Date.now() - started}ms`
      );
    } catch (err) {
      // A missing index degrades card search to "no results"; it must never
      // stop the cache — and therefore the server — from starting. Until the
      // map is usable, searchCards stays unavailable and retries this.
      if (!this.searchReady) this.searchRetryAt = Date.now() + SEARCH_RETRY_MS;
      logger.error('[cache] could not build card_search index, oracle search unavailable:', err);
    }
  }

  /**
   * Fill the map columns added by E1133, inside the caller's write
   * transaction. On the first open after the upgrade this reads them from the
   * index's own rows (one pass over the content, 1.4 s for 111k rows on the
   * Mac), then re-indexes every printing searchDoc now indexes differently:
   * those with no card key (the reversible printings, about 92), those whose
   * name repeats itself ("X // X"), and the art_series cards (type line
   * "Card // Card"), which it no longer indexes. About 3,000 printings, found
   * on the map rather than the index. Every later open finds no unfilled row
   * (a scan of the small map). Search stays unavailable until this commits.
   */
  private fillSearchMap(): void {
    const started = Date.now();
    const mapped = this.db.prepare('SELECT COUNT(*) FROM card_search_map').pluck().get() as number;
    if (mapped === 0) {
      // An index that predates the map has no rowids recorded. Without this the
      // first reindex of every card would find no rid, skip the delete, and
      // silently accumulate DUPLICATE index rows — the exact bug the delete
      // exists to prevent. One scan of the index, and only when it is missing.
      const n = this.db
        .prepare(
          `INSERT OR REPLACE INTO card_search_map
             (scryfall_id, rid, name_fold, oracle_key, ci_mask, commander_legal, type_line)
           SELECT scryfall_id, rowid, name_key(name), ${cardKeySql('card_search')}, ci_mask,
                  commander_legal, type_line
             FROM card_search`
        )
        .run().changes;
      if (n === 0) return;
      logger.info(`[cache] built card_search rowid map (${n} rows) in ${Date.now() - started}ms`);
    }
    // indexCard always writes ci_mask, so a NULL marks a row mapped before E1133.
    // Checked on the map alone first: the UPDATE's join may read the index.
    const unfilled = this.db
      .prepare('SELECT EXISTS (SELECT 1 FROM card_search_map WHERE ci_mask IS NULL)')
      .pluck()
      .get();
    if (!unfilled && mapped > 0) return;
    const filled = this.db
      .prepare(
        `UPDATE card_search_map
            SET name_fold = name_key(s.name), oracle_key = ${cardKeySql('s')}, ci_mask = s.ci_mask,
                commander_legal = s.commander_legal, type_line = s.type_line
           FROM card_search AS s
          WHERE s.rowid = card_search_map.rid AND card_search_map.ci_mask IS NULL`
      )
      .run().changes;
    // Whatever the join could not fill points at a row that is gone.
    this.db.prepare('DELETE FROM card_search_map WHERE ci_mask IS NULL').run();
    const stale = this.db
      .prepare(
        `SELECT scryfall_id FROM card_search_map
          WHERE oracle_key = scryfall_id OR type_line = 'Card // Card'
             OR (instr(name_fold, ' // ') > 0
                 AND substr(name_fold, 1, instr(name_fold, ' // ') - 1)
                     = substr(name_fold, instr(name_fold, ' // ') + 4))`
      )
      .pluck()
      .all() as string[];
    const data = this.db.prepare('SELECT data, cached_at FROM cards WHERE scryfall_id = ?');
    let unparseable = 0;
    for (const id of stale) {
      const row = data.get(id) as { data: string; cached_at: number } | undefined;
      if (!row) continue;
      let card: ScryfallCard;
      try {
        card = JSON.parse(row.data) as ScryfallCard;
      } catch {
        // One unreadable blob must not roll the whole upgrade back: search
        // would stay unavailable and every retry would redo it. Its old row
        // comes out, as the backfill would never have indexed it.
        unparseable++;
        const rid = this.searchRowidStmt?.get(id) as { rid: number } | undefined;
        if (rid) this.searchDeleteStmt?.run(rid.rid);
        this.searchMapDeleteStmt?.run(id);
        continue;
      }
      this.reindexCard(card, row.cached_at);
    }
    if (unparseable > 0)
      logger.warn(
        `[cache] ${unparseable} cached cards could not be parsed and were left out of search`
      );
    logger.info(
      `[cache] upgraded the card_search map: ${filled} rows filled, ${stale.length} printings re-indexed, in ${Date.now() - started}ms`
    );
  }

  /**
   * Fill the map's legality, price and cached_at columns (E1136) on rows
   * written before them, inside the caller's write transaction. One pass over
   * the stored cards, in SQL, with the expressions the write path uses
   * (cardFactsSql); the index's own rows are not touched. A row whose card is
   * gone or no longer parses gets no legality and no cached_at, which keeps it
   * out of every legality or price filter (a ceiling nobody can check is not a
   * ceiling) and in every other search. Every later open finds no unfilled row
   * (a scan of the small map).
   *
   * The masks' bit order is recorded in card_search_meta. Masks built with a
   * different order (a format added to or moved in LEGALITY_ORDER, or a cache
   * from before the record) would answer for the wrong format, so they are
   * cleared here and refilled with the rest.
   */
  private fillMapFacts(): void {
    const order = LEGALITY_ORDER.join(',');
    const built = this.db
      .prepare("SELECT value FROM card_search_meta WHERE key = 'legality_order'")
      .pluck()
      .get();
    if (built !== order) {
      this.db.prepare('UPDATE card_search_map SET legal_mask = NULL').run();
      this.db
        .prepare(
          "INSERT OR REPLACE INTO card_search_meta (key, value) VALUES ('legality_order', ?)"
        )
        .run(order);
    }
    const unfilled = this.db
      .prepare('SELECT EXISTS (SELECT 1 FROM card_search_map WHERE legal_mask IS NULL)')
      .pluck()
      .get();
    if (!unfilled) return;
    const started = Date.now();
    // json_valid first: json_extract throws on a malformed blob, and one must
    // not roll the whole upgrade back.
    const filled = this.db
      .prepare(
        `UPDATE card_search_map
            SET (legal_mask, price_usd, price_eur) = (${cardFactsSql('c.data')}),
                cached_at = c.cached_at
           FROM cards AS c
          WHERE c.scryfall_id = card_search_map.scryfall_id
            AND card_search_map.legal_mask IS NULL AND json_valid(c.data)`
      )
      .run().changes;
    const unreadable = this.db
      .prepare('UPDATE card_search_map SET legal_mask = 0 WHERE legal_mask IS NULL')
      .run().changes;
    logger.info(
      `[cache] filled card_search map legality and prices: ${filled} rows, ${unreadable} with no readable card, in ${Date.now() - started}ms`
    );
  }

  /**
   * Index one printing. Shared by the backfill and `setMany` so the flattening
   * rules live in exactly one place — the reason this is TypeScript rather than
   * a SQLite trigger over `json_extract`, which would have been a second
   * implementation of the same transform, free to drift. `cachedAt` is the
   * card row's own stamp, which a price ceiling reads off the map.
   */
  private indexCard(card: ScryfallCard, cachedAt: number): boolean {
    if (!this.searchInsertStmt) return false;
    // Multi-face layouts carry their rules text per face, so a search for a back
    // face's ability would miss the card entirely if we only read the top level.
    const doc = searchDoc(card);
    if (!doc || (!doc.oracleText && !doc.typeLine)) return false;

    const ciMask = colorIdentityMask(card.color_identity);
    const commander = card.legalities?.commander === 'legal' ? 1 : 0;
    const info = this.searchInsertStmt.run(
      doc.name,
      doc.typeLine,
      doc.oracleText,
      card.id,
      doc.oracleId,
      ciMask,
      commander,
      doc.cmc
    );
    // Remember where it landed so the next reindex can seek straight to it,
    // with what a search filters and groups on.
    this.searchMapSetStmt?.run(
      card.id,
      info.lastInsertRowid as number,
      nameKey(doc.name),
      doc.oracleId || card.id,
      ciMask,
      commander,
      doc.typeLine,
      cachedAt,
      { facts: JSON.stringify({ legalities: card.legalities, prices: card.prices }) }
    );
    return true;
  }

  /**
   * Delete index rows the map does not point to. Every reindex deletes the row
   * the map points to, so a row outside the map is never deleted, and serves a
   * stale snapshot of its card to every search that reads it. A development
   * cache held 107,355 of them, in the shape of a second backfill racing the
   * first (see the backfill claim in ensureSearchIndex), and nothing removed
   * them. Production's index held none; rowids there run past 12 million, so
   * nothing here assumes they are small or dense.
   *
   * For the bulk worker, off the main thread. Bounded: one batch per write
   * transaction, so a concurrent writer waits for at most one batch, and an
   * interrupted run leaves a smaller job for the next. Each batch reads the
   * map inside its own write lock, so a row a concurrent writer is inserting
   * (with its map entry, in one transaction) is never taken for an orphan.
   * Returns how many rows it deleted.
   */
  repairSearchIndex(): number {
    if (!this.searchDeleteStmt) return 0;
    const deleteStmt = this.searchDeleteStmt;
    try {
      const count = (sql: string): number => this.db.prepare(sql).pluck().get() as number;
      // Counted on FTS5's own one-row-per-document table rather than the
      // index: COUNT(*) on card_search reads every content row (1.2 s cold on
      // the Mac's 218k rows), these are b-tree counts and seeks.
      const live =
        'EXISTS (SELECT 1 FROM card_search_docsize AS d WHERE d.id = card_search_map.rid)';
      // Map entries whose row is gone (a card whose reindex found no text, before
      // reindexCard cleared those) would count as live rows below. Removed first.
      if (
        count('SELECT COUNT(*) FROM card_search_map') >
        count(`SELECT COUNT(*) FROM card_search_map WHERE ${live}`)
      ) {
        const stale = this.db
          .transaction(
            () => this.db.prepare(`DELETE FROM card_search_map WHERE NOT ${live}`).run().changes
          )
          .immediate();
        logger.info(`[cache] removed ${stale} card_search map entries whose row is gone`);
      }
      const mapped = count('SELECT COUNT(*) FROM card_search_map');
      // An empty map means no row is known to be live, not that none is:
      // "delete what the map lacks" would delete the whole index. A clean
      // index stops here, which is every run after the first.
      if (mapped === 0 || count('SELECT COUNT(*) FROM card_search_docsize') <= mapped) return 0;

      const started = Date.now();
      const orphans = this.db
        .prepare(
          `SELECT rowid FROM card_search
            WHERE rowid > ? AND rowid NOT IN (SELECT rid FROM card_search_map)
            ORDER BY rowid LIMIT ?`
        )
        .pluck();
      const batch = this.db.transaction((after: number): number[] => {
        const ids = orphans.all(after, REPAIR_BATCH_SIZE) as number[];
        for (const id of ids) deleteStmt.run(id);
        return ids;
      });
      let removed = 0;
      for (let after = 0; ;) {
        const ids = batch.immediate(after);
        if (ids.length === 0) break;
        removed += ids.length;
        after = ids[ids.length - 1];
      }
      if (removed > 0)
        logger.info(
          `[cache] removed ${removed} card_search rows no card points to, in ${Date.now() - started}ms`
        );
      return removed;
    } catch (err) {
      logger.error('[cache] card_search repair failed, will retry on the next run:', err);
      return 0;
    }
  }

  /**
   * Returns map of scryfallId -> card for all fresh hits. Misses are simply omitted.
   *
   * `allowStale` serves the readers that only want ORACLE facts (name, type
   * line, oracle text, cmc) rather than prices. The TTL exists because prices
   * move; a card's rules text does not, so expiring an oracle-only read just
   * forces a pointless Scryfall round-trip. Never pass it on a price path.
   *
   * `maxAgeMs` tightens the bar below the default TTL. The price refresh passes
   * a day-and-a-half window: the nightly bulk ingest restamps every printing,
   * so a row older than that means the ingest has been missing runs, and those
   * prices shouldn't be trusted for money.
   */
  getMany(
    scryfallIds: string[],
    allowStale = false,
    maxAgeMs: number = TTL_MS
  ): Map<string, ScryfallCard> {
    if (scryfallIds.length === 0) return new Map();

    try {
      const placeholders = scryfallIds.map(() => '?').join(',');
      const stmt = this.db.prepare(
        `SELECT scryfall_id, data, cached_at FROM cards WHERE scryfall_id IN (${placeholders})`
      );
      const rows = stmt.all(...scryfallIds) as Array<{
        scryfall_id: string;
        data: string;
        cached_at: number;
      }>;

      const result = new Map<string, ScryfallCard>();
      const now = Date.now();
      for (const row of rows) {
        if (!allowStale && now - row.cached_at > maxAgeMs) continue;
        try {
          result.set(row.scryfall_id, normalizeCardImages(JSON.parse(row.data)));
        } catch {
          /* skip malformed */
        }
      }
      return result;
    } catch (err) {
      logger.error('[cache] getMany failed, treating as cache miss:', err);
      return new Map();
    }
  }

  /**
   * Resolves identifier keys (name/set/collector lookups) to cards via the
   * `card_lookups` alias table joined to `cards`. Returns a map of lookup_key ->
   * card for every fresh hit; misses (unknown key, stale alias, or stale/missing
   * underlying card) are omitted. Both the alias row and the card row must be
   * within the TTL for a hit — unless `allowStale`, which oracle-only readers
   * pass for the reason documented on {@link getMany}.
   */
  getManyByKeys(keys: string[], allowStale = false): Map<string, ScryfallCard> {
    if (keys.length === 0) return new Map();

    try {
      const placeholders = keys.map(() => '?').join(',');
      const stmt = this.db.prepare(
        `SELECT l.lookup_key AS lookup_key, c.data AS data, l.cached_at AS lookup_cached_at,
                c.cached_at AS card_cached_at
           FROM card_lookups l
           JOIN cards c ON c.scryfall_id = l.scryfall_id
          WHERE l.lookup_key IN (${placeholders})`
      );
      const rows = stmt.all(...keys) as Array<{
        lookup_key: string;
        data: string;
        lookup_cached_at: number;
        card_cached_at: number;
      }>;

      const result = new Map<string, ScryfallCard>();
      const now = Date.now();
      for (const row of rows) {
        if (!allowStale && now - row.lookup_cached_at > TTL_MS) continue;
        if (!allowStale && now - row.card_cached_at > TTL_MS) continue;
        try {
          result.set(row.lookup_key, normalizeCardImages(JSON.parse(row.data)));
        } catch {
          /* skip malformed */
        }
      }
      return result;
    } catch (err) {
      logger.error('[cache] getManyByKeys failed, treating as cache miss:', err);
      return new Map();
    }
  }

  /**
   * Cheapest cached paper printing of a card by exact name — the bulk dump's
   * answer to `/cards/named`, with no network involved.
   *
   * `cardAliasKeys` deliberately skips the bare `n:<name>` alias because a name
   * maps to many printings and we don't replicate Scryfall's "best printing"
   * heuristic. We don't have to: the `card_lookups` primary key already indexes
   * every printing under `ns:<name>|<set>`, so a bounded range scan over that
   * prefix enumerates a card's printings and we pick from them ourselves. No new
   * index, and no `json_extract` scan of the 100k-row `cards` table.
   *
   * The upper bound stays inside the `ns:` namespace, which also excludes the
   * `nsc:` (name+set+collector) keys — they sort after every `ns:` key, since
   * `'c' > ':'`.
   *
   * Selection mirrors the frontend's price-ordered `/cards/search` fallback:
   * cheapest nonfoil USD, else cheapest foil USD, else whatever printing came
   * back. Returns null when nothing is cached inside `maxAgeMs`, which the
   * caller reads as "go ask Scryfall".
   *
   * `avoidRenamed` skips printings that carry their own printed name (a
   * crossover printing: Dauthi Voidwalker is also Marvel's "Widow-Making
   * Infiltrator") whenever the card has any other printing. A list line that
   * names only the card means the card, and the cheapest printing is often
   * the renamed one. A price question (the AI budget ceiling) leaves it off:
   * any printing is a real way to buy the card.
   */
  getCheapestByName(
    name: string,
    maxAgeMs: number = TTL_MS,
    currency: 'usd' | 'eur' = 'usd',
    opts: { avoidRenamed?: boolean } = {}
  ): ScryfallCard | null {
    // Multi-face names are stored under the front face (see cardAliasKeys).
    const front = name.split(' // ')[0].trim().toLowerCase();
    if (!front) return null;

    try {
      const cards = this.printingsByFrontName(front, maxAgeMs);
      if (cards.length === 0) return null;
      const plain = opts.avoidRenamed ? cards.filter((c) => !flavorNameOf(c)) : cards;
      const pool = plain.length > 0 ? plain : cards;

      // Infinity == "no price in this currency", so it always loses the min.
      // Not `Number(raw)` alone: the dump writes an absent price as null, and
      // `Number(null)` is 0 — which read as free and beat every real price.
      const priceOf = (
        card: ScryfallCard,
        key: 'usd' | 'usd_foil' | 'eur' | 'eur_foil'
      ): number => {
        const raw = card.prices?.[key];
        if (raw == null || raw === '') return Infinity;
        const n = Number(raw);
        return Number.isFinite(n) ? n : Infinity;
      };
      const cheapestBy = (key: 'usd' | 'usd_foil' | 'eur' | 'eur_foil'): ScryfallCard | null =>
        pool.reduce<ScryfallCard | null>(
          (best, card) =>
            priceOf(card, key) < (best ? priceOf(best, key) : Infinity) ? card : best,
          null
        );

      return currency === 'eur'
        ? (cheapestBy('eur') ?? cheapestBy('eur_foil') ?? pool[0])
        : (cheapestBy('usd') ?? cheapestBy('usd_foil') ?? pool[0]);
    } catch (err) {
      logger.error('[cache] getCheapestByName failed, treating as cache miss:', err);
      return null;
    }
  }

  /** Every cached printing under a lowercased front-face name, inside `maxAgeMs`. */
  private printingsByFrontName(front: string, maxAgeMs: number): ScryfallCard[] {
    const stmt = this.db.prepare(
      `SELECT c.data AS data, l.cached_at AS lookup_cached_at, c.cached_at AS card_cached_at
         FROM card_lookups l
         JOIN cards c ON c.scryfall_id = l.scryfall_id
        WHERE l.lookup_key >= ? AND l.lookup_key < ?`
    );
    const rows = stmt.all(`ns:${front}|`, `ns:${front}|￿`) as Array<{
      data: string;
      lookup_cached_at: number;
      card_cached_at: number;
    }>;

    const now = Date.now();
    const cards: ScryfallCard[] = [];
    for (const row of rows) {
      if (now - row.lookup_cached_at > maxAgeMs) continue;
      if (now - row.card_cached_at > maxAgeMs) continue;
      try {
        cards.push(normalizeCardImages(JSON.parse(row.data)));
      } catch {
        /* skip malformed */
      }
    }
    return cards;
  }

  /**
   * The cheapest cached printing of `card` (same oracle id) made in `finish`,
   * for a list line that names a card and a finish but no printing. A printing
   * under its own crossover name and an oversized card are passed over, as is
   * anything priced higher; unpriced ones lose to any price. Null when none is
   * cached, which leaves the caller's choice standing.
   */
  getCheapestInFinish(
    card: Pick<ScryfallCard, 'name' | 'oracle_id'>,
    finish: 'foil' | 'etched',
    maxAgeMs: number = TTL_MS
  ): ScryfallCard | null {
    if (!card.oracle_id) return null;
    try {
      const front = card.name.split(' // ')[0].trim().toLowerCase();
      const made = this.printingsByFrontName(front, maxAgeMs).filter(
        (c) => c.oracle_id === card.oracle_id && c.finishes?.includes(finish) && !c.oversized
      );
      const plain = made.filter((c) => !flavorNameOf(c));
      const priceOf = (c: ScryfallCard): number =>
        Number(c.prices?.[finish === 'foil' ? 'usd_foil' : 'usd_etched'] || Infinity);
      let best: ScryfallCard | null = null;
      for (const c of plain.length > 0 ? plain : made) {
        if (!best || priceOf(c) < priceOf(best)) best = c;
      }
      return best;
    } catch (err) {
      logger.error('[cache] getCheapestInFinish failed, keeping the name lookup:', err);
      return null;
    }
  }

  /**
   * Batch lookup for the browser's `/api/cards/lookup` route: every id through
   * {@link getMany}, every name through {@link getCheapestByName}, both under
   * the same `maxAgeMs` money bar. `byName` is keyed by the name AS REQUESTED
   * (the caller matches its own list against it), `byId` by Scryfall id; a miss
   * is simply absent. Cache-only by construction — there is no live path in
   * here to fall back to, which is the whole point (see the route).
   */
  lookupCards(
    names: string[],
    ids: string[],
    maxAgeMs: number = TTL_MS,
    currency: 'usd' | 'eur' = 'usd'
  ): { byName: Record<string, ScryfallCard>; byId: Record<string, ScryfallCard> } {
    const byName: Record<string, ScryfallCard> = {};
    for (const name of names) {
      // A name from the browser is a list line or a search pick: the card,
      // never a renamed crossover printing it didn't ask for.
      const card = this.getCheapestByName(name, maxAgeMs, currency, { avoidRenamed: true });
      if (card) byName[name] = card;
    }
    return { byName, byId: Object.fromEntries(this.getMany(ids, false, maxAgeMs)) };
  }

  /**
   * Records identifier-key -> scryfall_id aliases so a future name/set/collector
   * lookup can resolve from cache. Call after the corresponding cards have been
   * persisted via {@link setMany}.
   */
  setLookups(entries: Array<{ key: string; scryfallId: string }>): void {
    if (entries.length === 0) return;
    try {
      const insert = this.db.transaction((items: Array<{ key: string; scryfallId: string }>) => {
        const now = Date.now();
        for (const { key, scryfallId } of items) {
          this.setLookupStmt.run(key, scryfallId, now);
        }
      });
      insert(entries);
    } catch (err) {
      logger.error('[cache] setLookups failed, aliases will not be cached:', err);
    }
  }

  /** Bulk insert/update — wrapped in a transaction for performance. */
  setMany(cards: ScryfallCard[]): void {
    try {
      const insert = this.db.transaction((items: ScryfallCard[]) => {
        const now = Date.now();
        for (const card of items) {
          this.setStmt.run(card.id, JSON.stringify(card), now);
          // Keep the oracle-text index in step with the rows it indexes. Cheap
          // (~80k rows/sec measured), and without it a newly-cached set stays
          // invisible to card search until someone rebuilds the index.
          this.reindexCard(card, now);
        }
      });
      insert(cards);
    } catch (err) {
      logger.error('[cache] setMany failed, cards will not be cached:', err);
    }
  }

  /**
   * Re-index one printing. `cards` uses INSERT OR REPLACE, but FTS5 has no
   * upsert, so the old row is deleted first — otherwise re-caching a card (which
   * the price refresh does routinely) would accumulate duplicate index rows.
   */
  private reindexCard(card: ScryfallCard, cachedAt: number): void {
    if (!this.searchDeleteStmt || !this.searchRowidStmt) return;
    const existing = this.searchRowidStmt.get(card.id) as { rid: number } | undefined;
    if (existing) this.searchDeleteStmt.run(existing.rid);
    // A card with no text left to index loses its map entry with its row: a
    // stale entry would read as live to repairSearchIndex's count.
    if (!this.indexCard(card, cachedAt) && existing) this.searchMapDeleteStmt?.run(card.id);
  }

  /**
   * Search the cached oracle text. Returns one row per ORACLE card (not per
   * printing), best match first.
   *
   * ⚠️ Deliberately ignores the 7-day TTL. That TTL exists because PRICES move;
   * a card's rules text does not — the same reasoning `getMany`'s `allowStale`
   * already documents. Honoring it here would make search results vanish as
   * rows aged out and force exactly the Scryfall round-trips this index exists
   * to avoid. Never read a price off these results.
   */
  searchCards(options: CardSearchOptions): CardSearchResult[] {
    // An index whose setup failed (the map upgrade, say) is unavailable rather
    // than searched half-built, and setup is retried at most once a minute.
    if (!this.searchReady && Date.now() >= this.searchRetryAt) this.ensureSearchIndex();
    if (!this.searchReady) return [];
    // Require every term first — that is the precise answer when it exists.
    // Fall back to ANY term (bm25 still ranks best-overlap first) when it finds
    // nothing, because an all-terms match is unforgiving of conceptual phrasing:
    // "graveyard cards cannot be exiled" returned 0 against the real 107k-card
    // cache even though the effect plainly exists. An empty result is the worst
    // possible answer here — it sends the caller back to reciting cards from
    // memory, which is the whole failure this index exists to remove.
    const freshSince = Date.now() - TTL_MS;
    const strict = runCardSearch(this.db, options, 'AND', freshSince);
    if (strict.length > 0 || options.allWordsOnly) return strict;
    return runCardSearch(this.db, options, 'OR', freshSince);
  }

  /** Returns cached rulings for a card id, or null on miss/stale. */
  getRulings(scryfallId: string): Ruling[] | null {
    try {
      const row = this.db
        .prepare('SELECT data, cached_at FROM card_rulings WHERE scryfall_id = ?')
        .get(scryfallId) as { data: string; cached_at: number } | undefined;
      if (!row || Date.now() - row.cached_at > TTL_MS) return null;
      return JSON.parse(row.data) as Ruling[];
    } catch (err) {
      logger.error('[cache] getRulings failed, treating as cache miss:', err);
      return null;
    }
  }

  /** Persists rulings for a card id. An empty array is a valid cache entry. */
  setRulings(scryfallId: string, rulings: Ruling[]): void {
    try {
      this.setRulingsStmt.run(scryfallId, JSON.stringify(rulings), Date.now());
    } catch (err) {
      logger.error('[cache] setRulings failed, rulings will not be cached:', err);
    }
  }

  /** The last good Scryfall set list (sets.ts), whatever its age. */
  getSetList(): { data: string; cachedAt: number } | null {
    const row = this.db.prepare('SELECT data, cached_at FROM set_list WHERE id = 1').get() as
      { data: string; cached_at: number } | undefined;
    return row ? { data: row.data, cachedAt: row.cached_at } : null;
  }

  setSetList(data: string, cachedAt: number): void {
    this.db
      .prepare('INSERT OR REPLACE INTO set_list (id, data, cached_at) VALUES (1, ?, ?)')
      .run(data, cachedAt);
  }

  stats(): { total: number; fresh: number } {
    try {
      const total = (this.db.prepare('SELECT COUNT(*) as n FROM cards').get() as { n: number }).n;
      const fresh = (
        this.db
          .prepare('SELECT COUNT(*) as n FROM cards WHERE cached_at > ?')
          .get(Date.now() - TTL_MS) as { n: number }
      ).n;
      return { total, fresh };
    } catch (err) {
      logger.error('[cache] stats query failed:', err);
      return { total: -1, fresh: -1 };
    }
  }

  close(): void {
    this.db.close();
  }
}
