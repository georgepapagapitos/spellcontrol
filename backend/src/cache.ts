import { flavorNameOf } from '@spellcontrol/binder-routing';
import { logger } from './logger';
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import type { ScryfallCard, Ruling } from './types';
import { cardFaceText } from './card-text';
import { normalizeCardImages } from './scryfall-images';

const TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/** Colour-identity bits, so "fits inside this commander's identity" is one AND. */
const COLOR_BITS: Record<string, number> = { W: 1, U: 2, B: 4, R: 8, G: 16 };

/** `['B','G'] -> 20`. Colorless is 0, which is a subset of every identity. */
export function colorIdentityMask(identity: readonly string[] | undefined): number {
  let mask = 0;
  for (const c of identity ?? []) mask |= COLOR_BITS[c.toUpperCase()] ?? 0;
  return mask;
}

/**
 * Turn free text into a safe FTS5 MATCH expression.
 *
 * Callers pass an EFFECT in plain words ("destroy target artifact"), never FTS5
 * syntax — the eventual caller is a language model, and letting it hand-write
 * match expressions means a stray `"` or `*` throws `fts5: syntax error` instead
 * of returning cards. Every token is quoted (so operator words like AND/OR/NOT
 * and punctuation are literal) and joined with AND, which is the right default
 * for effect search: "destroy artifact" should match "destroy target artifact",
 * so this is deliberately an all-terms-present match rather than a phrase.
 *
 * Returns null when nothing searchable survives, so the caller can return no
 * results rather than issue a query that matches everything.
 */
export function toMatchExpression(query: string, join: 'AND' | 'OR' = 'AND'): string | null {
  const tokens = String(query ?? '')
    // FTS5 treats these as syntax; strip rather than escape so a model's stray
    // punctuation degrades into a plain word search instead of an error.
    .replace(/["*():^-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"`).join(` ${join} `);
}

/** One card as the oracle-text search returns it. Printing-agnostic. */
export interface CardSearchResult {
  oracleId: string;
  name: string;
  typeLine: string;
  oracleText: string;
  cmc: number | null;
  colorIdentity: string;
}

/** A per-card price cap: USD = TCGplayer, EUR = Cardmarket, both off the Scryfall dump. */
export interface PriceCeiling {
  amount: number;
  currency: 'usd' | 'eur';
}

/** Scryfall legality keys a search may filter on (the deck formats the app builds). */
export const LEGALITY_KEYS: ReadonlySet<string> = new Set([
  'commander',
  'brawl',
  'paupercommander',
  'standard',
  'pauper',
  'modern',
  'pioneer',
  'legacy',
  'vintage',
]);

export interface CardSearchOptions {
  /** Plain-language effect text. Not FTS5 syntax — see {@link toMatchExpression}. */
  query: string;
  /** Only cards whose color identity fits INSIDE this one (e.g. ['B','G']). */
  colorIdentity?: readonly string[];
  /** Restrict to cards legal in Commander. */
  commanderLegalOnly?: boolean;
  /**
   * Restrict to cards legal in this Scryfall legality key (e.g. 'brawl'). For
   * non-Commander formats only: the index carries just a Commander bit, so
   * this joins `cards` and reads the key out of the stored JSON. The key must
   * come from a closed list ({@link LEGALITY_KEYS}); anything else is ignored.
   */
  legalityKey?: string;
  /** Substring match on the type line, e.g. 'Instant', 'Land'. */
  typeLine?: string;
  /** Names to exclude — the deck's own cards, so results are things it lacks. */
  exclude?: readonly string[];
  /**
   * Names to restrict TO — the player's own collection, when a caller may only
   * suggest cards they physically have. Unlike {@link exclude} this cannot be
   * applied after the query: the owned cards for a niche effect routinely rank
   * below the LIMIT, so post-filtering would answer "you own nothing that does
   * this" when the collection plainly holds something.
   */
  ownedNames?: readonly string[];
  /**
   * Names to leave OUT in the query — the player's collection, when they asked
   * for cards they don't own. In the query rather than with {@link exclude}'s
   * over-fetch: a collection is thousands of names, not a decklist's hundred.
   */
  notOwnedNames?: readonly string[];
  /**
   * Only cards whose cheapest fresh printing, in this currency, is at or under
   * `amount`. Applied in the query for the same reason {@link ownedNames} is;
   * a card with no fresh price in that currency is out, since a ceiling nobody
   * can check is not a ceiling.
   */
  maxPrice?: PriceCeiling;
  /**
   * Names to restrict TO by tagger role (every card tagged `removal`, say), on
   * top of any {@link ownedNames} restriction. In the query for the same reason:
   * a role holds thousands of names, and the role's cards for a given effect
   * routinely rank below the LIMIT, so post-filtering would come back empty.
   */
  roleNames?: readonly string[];
  /**
   * Skip the any-word fallback: return only cards matching EVERY query word,
   * or nothing. For a caller that has already narrowed the search another way
   * (a role) and must be able to tell "nothing does this" from loose matches.
   */
  allWordsOnly?: boolean;
  limit?: number;
}

/** The case fold every name comparison in a search uses, on both sides. */
const nameKey = (name: string): string => name.toLowerCase();

/**
 * One key per card: the oracle id, else the printing's own id. A reversible
 * card (Ghalta, Primal Hunger; Hallowed Fountain) has no top-level oracle id,
 * and grouping on the empty string collapsed all 81 of them into one result.
 * New index rows carry the face's oracle id (see indexCard); this covers rows
 * indexed before that. `t` is the card_search table's name or alias.
 */
const cardKeySql = (t: string): string => `COALESCE(NULLIF(${t}.oracle_id, ''), ${t}.scryfall_id)`;

/** The oracle id the index stores for a printing: top level, else the first face's. */
const indexedOracleId = (card: ScryfallCard): string =>
  card.oracle_id || card.card_faces?.[0]?.oracle_id || '';

const SEARCH_LIMIT_DEFAULT = 20;
const SEARCH_LIMIT_MAX = 100;
/**
 * The most CARDS the any-word pass reads, best-ranked first, when no name list
 * narrows the search (E1133). Common words ("creature", "target", "a") put an
 * OR of a sentence on most of the index, and reading every matched row is what
 * made that pass block for seconds. Counted in cards, not index rows, because a
 * card has one row per printing. Sized from the local cache: for a W/B/G
 * Commander search, Path to Exile is card 3,787 in "destroy target creature at
 * instant speed" and Arcane Signet card 4,729 in "cheap mana rock that taps for
 * two", so a bound of 5,000 still reaches both.
 */
export const ANY_WORD_CARDS = 5000;
/** Ranked printings fetched before the search decides whether it needs the rest. */
const SEARCH_FIRST_WINDOW = 2000;
/** Cards read in the first round of the walk; each round after is 4x. */
const SEARCH_FIRST_ROUND = 250;
/** Orphaned index rows deleted per transaction by {@link ScryfallCache.repairSearchIndex}. */
const REPAIR_BATCH_SIZE = 2000;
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
      // The map also carries each live row's folded name and card key, indexed,
      // so a search can filter by name list and count cards without reading
      // the index's content rows (E1133). Being the record of which rows are
      // live, it also lets a search skip rows it does not point to.
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS card_search_map (
          scryfall_id TEXT PRIMARY KEY,
          rid INTEGER NOT NULL,
          name_fold TEXT,
          oracle_key TEXT
        );
      `);
      // A map created before E1133 has neither column. Checked and added in
      // one write transaction, since the bulk worker opens its own connection.
      this.db
        .transaction(() => {
          const cols = new Set(
            this.db.prepare("SELECT name FROM pragma_table_info('card_search_map')").pluck().all()
          );
          for (const col of ['name_fold', 'oracle_key'])
            if (!cols.has(col)) this.db.exec(`ALTER TABLE card_search_map ADD COLUMN ${col} TEXT`);
        })
        .immediate();
      this.searchRowidStmt = this.db.prepare(
        'SELECT rid FROM card_search_map WHERE scryfall_id = ?'
      );
      this.searchMapSetStmt = this.db.prepare(
        'INSERT OR REPLACE INTO card_search_map (scryfall_id, rid, name_fold, oracle_key) VALUES (?, ?, ?, ?)'
      );
      this.searchDeleteStmt = this.db.prepare('DELETE FROM card_search WHERE rowid = ?');

      // An index that predates the map has no rowids recorded. Without this the
      // first reindex of every card would find no rid, skip the delete, and
      // silently accumulate DUPLICATE index rows — the exact bug the delete
      // exists to prevent. One scan of the index, and only when it is missing.
      const mapped = (
        this.db.prepare('SELECT COUNT(*) AS n FROM card_search_map').get() as { n: number }
      ).n;
      if (mapped === 0) {
        const t0 = Date.now();
        this.db.exec(
          'INSERT OR REPLACE INTO card_search_map (scryfall_id, rid, name_fold, oracle_key) ' +
            `SELECT scryfall_id, rowid, name_key(name), ${cardKeySql('card_search')} FROM card_search`
        );
        const n = (
          this.db.prepare('SELECT COUNT(*) AS n FROM card_search_map').get() as { n: number }
        ).n;
        if (n > 0)
          logger.info(`[cache] built card_search rowid map (${n} rows) in ${Date.now() - t0}ms`);
      }
      // Rows mapped before the map carried names: fill them in from the index.
      // One pass over the content rows the first time (1.4 s for 111k rows on
      // the Mac), then a scan that finds nothing.
      const t1 = Date.now();
      const filled = this.db
        .prepare(
          `UPDATE card_search_map SET name_fold = name_key(s.name), oracle_key = ${cardKeySql('s')}
             FROM card_search AS s
            WHERE s.rowid = card_search_map.rid AND card_search_map.name_fold IS NULL`
        )
        .run().changes;
      if (filled > 0)
        logger.info(
          `[cache] added names to ${filled} card_search map rows in ${Date.now() - t1}ms`
        );
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_card_search_map_rid ON card_search_map(rid);
        CREATE INDEX IF NOT EXISTS idx_card_search_map_name ON card_search_map(name_fold);
      `);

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
        'SELECT scryfall_id, data FROM cards WHERE scryfall_id > ? ORDER BY scryfall_id LIMIT ?'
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
        (items: Array<{ data: string }>, first: boolean): boolean => {
          if (first) {
            if (this.db.prepare('SELECT 1 FROM card_search LIMIT 1').get()) return false;
            // Map entries into an empty index are stale (the table was
            // dropped), and reindexCard would delete by them.
            this.db.exec('DELETE FROM card_search_map');
          }
          for (const row of items) {
            try {
              this.reindexCard(JSON.parse(row.data) as ScryfallCard);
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
      // stop the cache — and therefore the server — from starting.
      logger.error('[cache] could not build card_search index, oracle search unavailable:', err);
    }
  }

  /**
   * Index one printing. Shared by the backfill and `setMany` so the flattening
   * rules live in exactly one place — the reason this is TypeScript rather than
   * a SQLite trigger over `json_extract`, which would have been a second
   * implementation of the same transform, free to drift.
   */
  private indexCard(card: ScryfallCard): void {
    if (!this.searchInsertStmt) return;
    // Multi-face layouts carry their rules text per face, so a search for a back
    // face's ability would miss the card entirely if we only read the top level.
    const { oracleText, typeLine } = cardFaceText(card);
    if (!oracleText && !typeLine) return;

    const info = this.searchInsertStmt.run(
      card.name ?? '',
      typeLine,
      oracleText,
      card.id,
      indexedOracleId(card),
      colorIdentityMask(card.color_identity),
      card.legalities?.commander === 'legal' ? 1 : 0,
      // A reversible card has no top-level mana value either; its faces do.
      typeof card.cmc === 'number'
        ? card.cmc
        : typeof card.card_faces?.[0]?.cmc === 'number'
          ? card.card_faces[0].cmc
          : null
    );
    // Remember where it landed so the next reindex can seek straight to it,
    // with the name and card key a search filters and groups on.
    this.searchMapSetStmt?.run(
      card.id,
      info.lastInsertRowid as number,
      nameKey(card.name ?? ''),
      indexedOracleId(card) || card.id
    );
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
      const mapped = count('SELECT COUNT(*) FROM card_search_map');
      // An empty map means no row is known to be live, not that none is:
      // "delete what the map lacks" would delete the whole index.
      // FTS5's own one-row-per-document table, counted rather than the index:
      // COUNT(*) on card_search reads every content row (1.2 s cold on the
      // Mac's 218k rows), this is a plain b-tree count (64 ms). A clean index
      // stops here, which is every run after the first.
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
          this.reindexCard(card);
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
  private reindexCard(card: ScryfallCard): void {
    if (!this.searchDeleteStmt || !this.searchRowidStmt) return;
    const existing = this.searchRowidStmt.get(card.id) as { rid: number } | undefined;
    if (existing) this.searchDeleteStmt.run(existing.rid);
    this.indexCard(card);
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
    if (!this.searchInsertStmt) return [];
    // Require every term first — that is the precise answer when it exists.
    // Fall back to ANY term (bm25 still ranks best-overlap first) when it finds
    // nothing, because an all-terms match is unforgiving of conceptual phrasing:
    // "graveyard cards cannot be exiled" returned 0 against the real 107k-card
    // cache even though the effect plainly exists. An empty result is the worst
    // possible answer here — it sends the caller back to reciting cards from
    // memory, which is the whole failure this index exists to remove. Without
    // a name list the fallback reads at most ANY_WORD_CARDS cards, so a filter
    // that rejects nearly all of them (Brawl plus a type line) can come back
    // short; a name list (owned, role) is applied before the walk, uncapped.
    const strict = this.runSearch(options, 'AND');
    if (strict.length > 0 || options.allWordsOnly) return strict;
    return this.runSearch(options, 'OR');
  }

  private runSearch(options: CardSearchOptions, join: 'AND' | 'OR'): CardSearchResult[] {
    const match = toMatchExpression(options.query, join);
    if (!match) return [];

    const limit = Math.min(Math.max(1, options.limit ?? SEARCH_LIMIT_DEFAULT), SEARCH_LIMIT_MAX);
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (options.commanderLegalOnly) where.push('commander_legal = 1');
    if (options.colorIdentity) {
      // Subset test: every color bit the card needs must be present in the
      // deck's identity. Colorless (0) passes against every identity.
      where.push('(ci_mask & ~?) = 0');
      params.push(colorIdentityMask(options.colorIdentity));
    }
    if (options.typeLine) {
      where.push('type_line LIKE ?');
      params.push(`%${options.typeLine}%`);
    }
    // Name lists filter on the map's folded name while ranking, before any
    // content row is read (E1133). ONE bound parameter each whatever the list's
    // size: a literal IN list would need a placeholder per owned name, tens of
    // thousands for a real collection, past SQLite's variable limit, so the
    // names ride in as a single JSON array and json_each unpacks them. Compared
    // case-insensitively because collection rows and cache rows are entered by
    // different paths, and through `nameKey` on BOTH sides (the map stores it):
    // SQLite's own lower() leaves accented capitals alone.
    const nameWhere: string[] = [];
    const nameParams: string[] = [];
    const nameList = (sql: string, names: readonly string[]) => {
      nameWhere.push(sql);
      nameParams.push(JSON.stringify(names.map(nameKey)));
    };
    if (options.ownedNames)
      nameList('m.name_fold IN (SELECT value FROM json_each(?))', options.ownedNames);
    // An empty role list matches nothing, which is right: the caller asked for
    // a role no card carries.
    if (options.roleNames)
      nameList('m.name_fold IN (SELECT value FROM json_each(?))', options.roleNames);
    if (options.notOwnedNames && options.notOwnedNames.length > 0)
      nameList('m.name_fold NOT IN (SELECT value FROM json_each(?))', options.notOwnedNames);
    // A list of names to restrict TO bounds the walk by itself, so it walks
    // every match: the owned card for an effect can rank anywhere.
    const restricted = options.ownedNames !== undefined || options.roleNames !== undefined;

    // The index carries no prices (they move nightly; oracle text does not), so
    // a ceiling joins the card rows and takes the cheapest fresh printing per
    // oracle card. NULLIF guards the CAST: '' would cast to 0 and read as free.
    const ceiling = options.maxPrice;
    const legalityKey =
      options.legalityKey && LEGALITY_KEYS.has(options.legalityKey) ? options.legalityKey : null;
    // The key is validated against a closed list above, so splicing it into the
    // JSON path is safe (SQLite cannot bind a JSON path inside the literal).
    if (legalityKey)
      where.push(`json_extract(cards.data, '$.legalities.${legalityKey}') = 'legal'`);
    const joinCards =
      ceiling || legalityKey
        ? 'CROSS JOIN cards ON cards.scryfall_id = card_search.scryfall_id'
        : '';
    // The JSON path is one of two literals, never the caller's string.
    const priceCol = ceiling?.currency === 'eur' ? '$.prices.eur' : '$.prices.usd';
    const having = ceiling
      ? `HAVING MIN(CASE WHEN cards.cached_at >= ? THEN CAST(NULLIF(json_extract(cards.data, '${priceCol}'), '') AS REAL) END) <= ?`
      : '';
    if (ceiling) params.push(Date.now() - TTL_MS, ceiling.amount);

    try {
      // Two stages, because reading a matched row is what costs (E1133).
      //
      // Ranking reads only the FTS index and the small map: an any-word query
      // matching 59k-176k printings ranked in 40-240 ms on the Mac. Reading any
      // content column of those rows (the filters, the GROUP BY, the cards join
      // for price and legality) took 1.2-2.5 s, and 5-15 s with the join,
      // because each matched row is a lookup into the content table and each
      // joined row a parse of its full Scryfall JSON. So rank first, then read
      // rows card by card in rank order, a round at a time, until the limit is
      // met.
      //
      // Each ranked row comes back as [rowid, rank, card key]. The join to the
      // map drops rows the map does not point to (see repairSearchIndex) and
      // applies the name lists; a NULL key marks a row to skip.
      //
      // `ORDER BY r, rid` rather than `ORDER BY rank`: FTS5 takes a bare
      // `ORDER BY rank` over and materializes every match in its own sorter,
      // measured up to 2.7x slower than SQLite's sorter here. The rowid breaks
      // ties so the walk is deterministic.
      type Ranked = [rid: number, r: number, key: string | null];
      const fts = 'SELECT rowid AS rid, rank AS r FROM card_search WHERE card_search MATCH ?';
      const nameFilter = nameWhere.length > 0 ? nameWhere.join(' AND ') : '';
      const rankAll = this.db
        .prepare(
          `SELECT s.rid, s.r, m.oracle_key FROM (${fts}) AS s
             CROSS JOIN card_search_map AS m ON m.rid = s.rid
            ${nameFilter ? `WHERE ${nameFilter}` : ''}
            ORDER BY s.r, s.rid`
        )
        .raw();
      // The first window: only the best-ranked rows are joined and returned,
      // which is all most searches read. LEFT JOIN so the window's length
      // says whether the match set ended inside it.
      const rankTop = this.db
        .prepare(
          `SELECT s.rid, s.r, CASE WHEN m.rid IS NOT NULL ${nameFilter ? `AND ${nameFilter}` : ''} THEN m.oracle_key END
             FROM (SELECT rid, r FROM (${fts}) ORDER BY r, rid LIMIT ?) AS s
             LEFT JOIN card_search_map AS m ON m.rid = s.rid
            ORDER BY s.r, s.rid`
        )
        .raw();

      // The rowids ride in as ONE JSON parameter, grouped by card in rank
      // order, so `MIN(c.key)` is each card's rank position. CROSS JOIN pins
      // json_each as the outer loop: every card_search read is a rowid seek.
      const readRound = this.db.prepare(
        `SELECT ${cardKeySql('card_search')} AS card_key, name, type_line, oracle_text, ci_mask,
                MIN(cmc) AS cmc
           FROM json_each(?) AS c
           CROSS JOIN card_search ON card_search.rowid = c.value
           ${joinCards}
          ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
          GROUP BY card_key
          ${having}
          ORDER BY MIN(c.key)`
      );

      // Excluding by NAME in SQL would need a variable-length IN clause for what
      // is usually a 100-card decklist; filtering here keeps the query fixed.
      // The walk carries on past an excluded card, so a deck that already runs
      // the top matches still gets an answer.
      const excluded = new Set((options.exclude ?? []).map((n) => n.toLowerCase()));
      const results: CardSearchResult[] = [];
      const read = new Set<string>();
      const cap = join === 'OR' && !restricted ? ANY_WORD_CARDS : Infinity;
      const finished = () => results.length >= limit || read.size >= cap;

      /** Read the cards in `rows` not read yet, best first. `complete` says no rows follow. */
      const walk = (rows: Ranked[], complete: boolean): void => {
        // If more rows may follow, hold back the cards tied with the last row:
        // their other printings can sit just past the window.
        let end = rows.length;
        if (!complete && end > 0) {
          const last = rows[end - 1][1];
          while (end > 0 && rows[end - 1][1] === last) end--;
        }
        const printings = new Map<string, number[]>();
        for (let i = 0; i < end; i++) {
          const key = rows[i][2];
          if (key !== null && !read.has(key)) printings.set(key, []);
        }
        // Every printing of a card goes into the same round, so its price
        // ceiling and mana value are taken over all of them.
        for (const [rid, , key] of rows) if (key !== null) printings.get(key)?.push(rid);
        const cards = [...printings.keys()];
        for (
          let start = 0, size = SEARCH_FIRST_ROUND;
          start < cards.length && !finished();
          start += size, size *= 4
        ) {
          const round = cards.slice(start, start + Math.min(size, cap - read.size));
          for (const key of round) read.add(key);
          const found = readRound.all(
            JSON.stringify(round.flatMap((key) => printings.get(key) ?? [])),
            ...params
          ) as Array<{
            card_key: string;
            name: string;
            type_line: string;
            oracle_text: string;
            ci_mask: number;
            cmc: number | null;
          }>;
          for (const r of found) {
            if (results.length >= limit) break;
            if (excluded.has(r.name.toLowerCase())) continue;
            results.push({
              oracleId: r.card_key,
              name: r.name,
              typeLine: r.type_line,
              oracleText: r.oracle_text,
              cmc: r.cmc,
              colorIdentity: Object.entries(COLOR_BITS)
                .filter(([, bit]) => (r.ci_mask & bit) !== 0)
                .map(([c]) => c)
                .join(''),
            });
          }
        }
      };

      if (restricted) {
        walk(rankAll.all(match, ...nameParams) as Ranked[], true);
      } else {
        // Parameters bind in textual order: the CASE's name lists come first.
        const top = rankTop.all(...nameParams, match, SEARCH_FIRST_WINDOW) as Ranked[];
        const complete = top.length < SEARCH_FIRST_WINDOW;
        walk(top, complete);
        // Only when the window ran out first: rank again and walk the rest.
        if (!complete && !finished()) walk(rankAll.all(match, ...nameParams) as Ranked[], true);
      }
      return results;
    } catch (err) {
      logger.error('[cache] searchCards failed, returning no results:', err);
      return [];
    }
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
