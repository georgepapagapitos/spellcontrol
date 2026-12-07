// The oracle-text search over the card cache's FTS5 index: the query shape,
// the filters, and the two-stage rank-then-read walk (E1133). The index and
// its rowid map are built and kept by ScryfallCache (cache.ts), which calls
// runCardSearch with its connection.

import type Database from 'better-sqlite3';
import { cardFaceText } from './card-text';
import { logger } from './logger';
import type { ScryfallCard } from './types';

/** Colour-identity bits, so "fits inside this commander's identity" is one AND. */
export const COLOR_BITS: Record<string, number> = { W: 1, U: 2, B: 4, R: 8, G: 16 };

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

/**
 * Scryfall legality keys a search may filter on (the deck formats the app
 * builds), in bit order: the rowid map keeps a printing's legality in them as
 * one `legal_mask`. The order is stored, so a new key goes on the end, and the
 * map's existing rows lack its bit until refilled: set their `legal_mask` to
 * NULL and the next open fills every row again (ScryfallCache.fillMapFacts).
 */
const LEGALITY_ORDER: readonly string[] = [
  'commander',
  'brawl',
  'paupercommander',
  'standard',
  'pauper',
  'modern',
  'pioneer',
  'legacy',
  'vintage',
];
export const LEGALITY_KEYS: ReadonlySet<string> = new Set(LEGALITY_ORDER);

/**
 * The map's `legal_mask, price_usd, price_eur` for a printing, as SQL over its
 * JSON text `json` (a column, or a parameter holding a card's `legalities` and
 * `prices`). These are the expressions a search used to evaluate on
 * `cards.data` card by card (E1136), so a column answers exactly as the JSON
 * did. One definition for the write path and the upgrade of existing rows.
 */
export function cardFactsSql(json: string): string {
  const mask = LEGALITY_ORDER.map(
    (key, bit) =>
      `(CASE WHEN json_extract(${json}, '$.legalities.${key}') = 'legal' THEN ${1 << bit} ELSE 0 END)`
  ).join(' | ');
  // NULLIF guards the CAST: '' would cast to 0 and read as free.
  const price = (currency: string) =>
    `CAST(NULLIF(json_extract(${json}, '$.prices.${currency}'), '') AS REAL)`;
  return `${mask}, ${price('usd')}, ${price('eur')}`;
}

export interface CardSearchOptions {
  /** Plain-language effect text. Not FTS5 syntax — see {@link toMatchExpression}. */
  query: string;
  /** Only cards whose color identity fits INSIDE this one (e.g. ['B','G']). */
  colorIdentity?: readonly string[];
  /** Restrict to cards legal in Commander. */
  commanderLegalOnly?: boolean;
  /**
   * Restrict to cards legal in this Scryfall legality key (e.g. 'brawl'). The
   * key must come from a closed list ({@link LEGALITY_KEYS}); anything else is
   * ignored.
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
export const nameKey = (name: string): string => name.toLowerCase();

/**
 * One key per card: the oracle id, else the printing's own id, so a printing
 * indexed without an oracle id is its own card rather than one bucket shared
 * by all of them. `t` is the card_search table's name or alias.
 */
export const cardKeySql = (t: string): string =>
  `COALESCE(NULLIF(${t}.oracle_id, ''), ${t}.scryfall_id)`;

/** What the index stores for one printing: the document it matches and the card it belongs to. */
export interface SearchDoc {
  name: string;
  typeLine: string;
  oracleText: string;
  /** '' when the printing names no single oracle card; the search keys it on its own id. */
  oracleId: string;
  cmc: number | null;
}

/**
 * The indexed document for a printing. A reversible_card printing (Hallowed
 * Fountain ECL 347, Ghalta SLD 1124) carries two identical faces and nothing at
 * the top level: joining the faces doubled its name, type line and text, so it
 * ranked apart from its regular printings, showed as "Hallowed Fountain //
 * Hallowed Fountain", and slipped past an exclude or not-owned list naming
 * "Hallowed Fountain" (E1133). Identical faces are indexed once, under the
 * face's name, oracle id and mana value. Faces that differ keep the joined
 * document, as every other multi-face layout does.
 *
 * Null for an art_series printing: a picture of a card, not a card, which
 * shares the depicted card's name ("Make an Example // Make an Example") and
 * used to come back from plain-word searches as though it were one.
 */
export function searchDoc(card: ScryfallCard): SearchDoc | null {
  if (card.layout === 'art_series') return null;
  const faces = card.card_faces ?? [];
  const [face] = faces;
  const same =
    faces.length > 1 &&
    faces.every(
      (f) =>
        f.name === face.name &&
        (f.type_line ?? '') === (face.type_line ?? '') &&
        (f.oracle_text ?? '') === (face.oracle_text ?? '')
    );
  if (same && !card.oracle_text) {
    return {
      name: face.name,
      typeLine: face.type_line ?? '',
      oracleText: face.oracle_text ?? '',
      oracleId: card.oracle_id || face.oracle_id || '',
      cmc: typeof card.cmc === 'number' ? card.cmc : (face.cmc ?? null),
    };
  }
  const { typeLine, oracleText } = cardFaceText(card);
  // A reversible printing whose faces differ (the Dragonstorm Regents) still
  // names one card when every face carries the same oracle id.
  const faceIds = new Set(faces.map((f) => f.oracle_id));
  const sharedId = faceIds.size === 1 ? [...faceIds][0] : undefined;
  return {
    name: card.name ?? '',
    typeLine,
    oracleText,
    oracleId: card.oracle_id || sharedId || '',
    // A reversible card whose faces differ has no top-level mana value either.
    cmc: typeof card.cmc === 'number' ? card.cmc : (face?.cmc ?? null),
  };
}

const SEARCH_LIMIT_DEFAULT = 20;
const SEARCH_LIMIT_MAX = 100;
/** Cards read in the first round of the walk; each round after is 4x. */
const SEARCH_FIRST_ROUND = 250;

/**
 * One pass of ScryfallCache.searchCards: every query word (`AND`) or any
 * (`OR`). `freshSince` is the oldest `cached_at` whose price still counts.
 * Logs and returns no results on a database error.
 */
export function runCardSearch(
  db: Database.Database,
  options: CardSearchOptions,
  join: 'AND' | 'OR',
  freshSince: number
): CardSearchResult[] {
  const match = toMatchExpression(options.query, join);
  if (!match) return [];

  const limit = Math.min(Math.max(1, options.limit ?? SEARCH_LIMIT_DEFAULT), SEARCH_LIMIT_MAX);
  // Filters on columns the rowid map carries, applied while ranking (E1133).
  // They are cheap there: the map is a small table the rank joins anyway. Read
  // from the index's content rows instead, the same test costs a content
  // lookup per matched printing, which is what made the old any-word pass block.
  const filters: string[] = [];
  const filterParams: Array<string | number> = [];
  if (options.commanderLegalOnly) filters.push('m.commander_legal = 1');
  if (options.colorIdentity) {
    // Subset test: every color bit the card needs must be present in the
    // deck's identity. Colorless (0) passes against every identity.
    filters.push('(m.ci_mask & ~?) = 0');
    filterParams.push(colorIdentityMask(options.colorIdentity));
  }
  if (options.typeLine) {
    filters.push('m.type_line LIKE ?');
    filterParams.push(`%${options.typeLine}%`);
  }
  // Name lists: ONE bound parameter each whatever the list's size. A literal
  // IN list would need a placeholder per owned name, tens of thousands for a
  // real collection, past SQLite's variable limit, so the names ride in as a
  // single JSON array and json_each unpacks them. Compared case-insensitively
  // because collection rows and cache rows are entered by different paths, and
  // through `nameKey` on BOTH sides (the map stores it): SQLite's own lower()
  // leaves accented capitals alone.
  const nameList = (sql: string, names: readonly string[]) => {
    filters.push(sql);
    filterParams.push(JSON.stringify(names.map(nameKey)));
  };
  if (options.ownedNames)
    nameList('m.name_fold IN (SELECT value FROM json_each(?))', options.ownedNames);
  // An empty role list matches nothing, which is right: the caller asked for
  // a role no card carries.
  if (options.roleNames)
    nameList('m.name_fold IN (SELECT value FROM json_each(?))', options.roleNames);
  if (options.notOwnedNames && options.notOwnedNames.length > 0)
    nameList('m.name_fold NOT IN (SELECT value FROM json_each(?))', options.notOwnedNames);

  // Legality and price ride along from the map too (E1136), as the stored
  // card's legality bits, its two prices and when it was cached, but they are
  // applied per CARD below rather than per printing, exactly as the old read of
  // each card's JSON applied them: a card is ranked by its best printing of
  // any legality or price, a printing that fails the legality key does not
  // count towards it, and a ceiling takes the cheapest fresh printing that
  // does. A null `cached_at` is a printing with no readable card row, which a
  // legality or price filter leaves out, as the old join to `cards` did.
  const ceiling = options.maxPrice;
  const legalityKey =
    options.legalityKey && LEGALITY_KEYS.has(options.legalityKey) ? options.legalityKey : null;
  const legalBit = legalityKey ? 1 << LEGALITY_ORDER.indexOf(legalityKey) : 0;
  const checksCard = legalBit !== 0 || ceiling !== undefined;
  // One of two literals, never the caller's string.
  const priceCol = ceiling?.currency === 'eur' ? 'm.price_eur' : 'm.price_usd';

  try {
    // Rank every match that passes the map filters, best first, as [rowid,
    // card key, ...]. The join also drops index rows the map does not point to
    // (see ScryfallCache.repairSearchIndex). `ORDER BY r, rid` rather than
    // `ORDER BY rank`: FTS5 takes a bare `ORDER BY rank` over and materializes
    // every match in its own sorter, measured up to 2.7x slower than SQLite's
    // sorter here. The rowid breaks ties so the order is deterministic.
    const ranked = db
      .prepare(
        `SELECT s.rid, m.oracle_key${checksCard ? `, m.legal_mask, m.cached_at, ${priceCol}` : ''}
           FROM (SELECT rowid AS rid, rank AS r FROM card_search WHERE card_search MATCH ?) AS s
           CROSS JOIN card_search_map AS m ON m.rid = s.rid
          ${filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : ''}
          ORDER BY s.r, s.rid`
      )
      .raw()
      .all(match, ...filterParams) as Array<
      [
        rid: number,
        key: string,
        mask?: number | null,
        cachedAt?: number | null,
        price?: number | null,
      ]
    >;

    // Every ranked printing of a card that counts, in the card's best-rank
    // order. All of them are in hand before any card is read, so a card's price
    // and mana value are taken over every printing that matched, however they
    // ranked.
    const printings = new Map<string, number[]>();
    const affordable = new Set<string>();
    for (const [rid, key, mask, cachedAt, price] of ranked) {
      let list = printings.get(key);
      if (!list) printings.set(key, (list = []));
      if (!checksCard) {
        list.push(rid);
        continue;
      }
      if (cachedAt == null || (legalBit !== 0 && ((mask ?? 0) & legalBit) === 0)) continue;
      list.push(rid);
      if (ceiling && price != null && cachedAt >= freshSince && price <= ceiling.amount)
        affordable.add(key);
    }
    const cards = [...printings]
      .filter(([key, list]) => list.length > 0 && (!ceiling || affordable.has(key)))
      .map(([key]) => key);

    // A round's rowids ride in as ONE JSON parameter, card by card in rank
    // order, so `MIN(c.key)` is each card's rank position. CROSS JOIN pins
    // json_each as the outer loop: every card_search read is a rowid seek.
    const readRound = db.prepare(
      `SELECT ${cardKeySql('card_search')} AS card_key, name, type_line, oracle_text, ci_mask,
              MIN(cmc) AS cmc
         FROM json_each(?) AS c
         CROSS JOIN card_search ON card_search.rowid = c.value
        GROUP BY card_key
        ORDER BY MIN(c.key)`
    );

    // Excluding by NAME in SQL would need a variable-length IN clause for what
    // is usually a 100-card decklist; filtering here keeps the query fixed.
    // The walk carries on past an excluded card, so a deck that already runs
    // the top matches still gets an answer.
    const excluded = new Set((options.exclude ?? []).map((n) => n.toLowerCase()));
    const results: CardSearchResult[] = [];
    // Read cards in rounds until the limit is met or every match is read, so
    // a short list means nothing else matched, never that the walk gave up.
    for (
      let start = 0, size = SEARCH_FIRST_ROUND;
      start < cards.length && results.length < limit;
      start += size, size *= 4
    ) {
      const round = cards.slice(start, start + size);
      const found = readRound.all(
        JSON.stringify(round.flatMap((key) => printings.get(key) ?? []))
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
    return results;
  } catch (err) {
    logger.error('[cache] searchCards failed, returning no results:', err);
    return [];
  }
}
