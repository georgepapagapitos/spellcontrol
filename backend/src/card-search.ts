// The oracle-text search over the card cache's FTS5 index: the query shape,
// the filters, and the two-stage rank-then-read walk (E1133). The index and
// its rowid map are built and kept by ScryfallCache (cache.ts), which calls
// runCardSearch with its connection.

import type Database from 'better-sqlite3';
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
export const nameKey = (name: string): string => name.toLowerCase();

/**
 * One key per card: the oracle id, else the printing's own id. A reversible
 * card (Ghalta, Primal Hunger; Hallowed Fountain) has no top-level oracle id,
 * and grouping on the empty string collapsed all 81 of them into one result.
 * New index rows carry the face's oracle id (see {@link indexedOracleId}); this covers rows
 * indexed before that. `t` is the card_search table's name or alias.
 */
export const cardKeySql = (t: string): string =>
  `COALESCE(NULLIF(${t}.oracle_id, ''), ${t}.scryfall_id)`;

/** The oracle id the index stores for a printing: top level, else the first face's. */
export const indexedOracleId = (card: ScryfallCard): string =>
  card.oracle_id || card.card_faces?.[0]?.oracle_id || '';

const SEARCH_LIMIT_DEFAULT = 20;
const SEARCH_LIMIT_MAX = 100;
/**
 * The most CARDS the any-word pass reads, best-ranked first, when no name list
 * narrows the search (E1133). Common words ("creature", "target", "a") put an
 * OR of a sentence on most of the index, and reading every matched row is what
 * made that pass block for seconds. Counted in cards, not index rows, because a
 * card has one row per printing. Sized from the local cache: ranked over every
 * card, Path to Exile is card 3,787 in "destroy target creature at instant
 * speed" and Arcane Signet card 4,729 in "cheap mana rock that taps for two",
 * so a bound of 5,000 still reaches both. (In a W/B/G Commander search neither
 * makes the top 100 for those queries, before or after the bound.)
 */
export const ANY_WORD_CARDS = 5000;
/** Ranked printings fetched before the search decides whether it needs the rest. */
const SEARCH_FIRST_WINDOW = 2000;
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
  if (legalityKey) where.push(`json_extract(cards.data, '$.legalities.${legalityKey}') = 'legal'`);
  const joinCards =
    ceiling || legalityKey ? 'CROSS JOIN cards ON cards.scryfall_id = card_search.scryfall_id' : '';
  // The JSON path is one of two literals, never the caller's string.
  const priceCol = ceiling?.currency === 'eur' ? '$.prices.eur' : '$.prices.usd';
  const having = ceiling
    ? `HAVING MIN(CASE WHEN cards.cached_at >= ? THEN CAST(NULLIF(json_extract(cards.data, '${priceCol}'), '') AS REAL) END) <= ?`
    : '';
  if (ceiling) params.push(freshSince, ceiling.amount);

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
    const rankAll = db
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
    const rankTop = db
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
    const readRound = db.prepare(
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
