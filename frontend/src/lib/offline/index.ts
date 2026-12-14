/**
 * Offline-mode public API.
 *
 * Higher-level wrappers around the IDB layer that return ScryfallCard-shaped
 * objects so the deck builder, card list views, and combo UI don't need to
 * know about SlimCard. When offline mode is disabled or no data is loaded,
 * callers fall back to the live Scryfall path.
 *
 * Why one entry point: import sites only need to ask "is offline available?"
 * and "give me a card / search / combo result." The internals (IDB, query
 * interpreter, slim/scryfall inflation) stay private.
 */

import type { ScryfallCard, ScryfallSearchResponse } from '@/deck-builder/types';
import {
  getCardByName as idbGetCardByName,
  getCardByOracleId as idbGetCardByOracleId,
  getCardsByOracleIds as idbGetCardsByOracleIds,
  getCombosByIds as idbGetCombosByIds,
  getOfflineDataStats,
  readStandaloneCombosVersion,
  iterateAllCards,
  readManifest,
} from './db';
import { matchesQuery, parseQuery, queryUsesOtag } from './scryfall-query';
import { ensureCardTags, getCardTags, isCardTagsReady } from '@/lib/cards/card-tags';
import { slimToScryfall } from './slim-to-scryfall';
import type { OfflineCombo, OfflineManifest, SlimCard } from './types';

export { syncOfflineData } from './download';
export type { DownloadPhase, DownloadProgress } from './download';
export { matchCombosLocal, searchCombosLocal } from './match-combos';
export type { ComboSearchResult } from './match-combos';
export {
  discardUnoptedComboCache,
  ensureCombosCached,
  resetCombosCacheForTesting,
} from './ensure-combos';
export { clearOfflineData, getOfflineDataStats, readManifest as readOfflineManifest } from './db';
export type { OfflineManifest } from './types';

/** True when the IDB has at least one card AND a manifest is present. */
export async function offlineDataAvailable(): Promise<boolean> {
  const manifest = await readManifest();
  return !!manifest && manifest.oracleCardCount > 0;
}

export async function offlineGetManifest(): Promise<OfflineManifest | null> {
  return readManifest();
}

export async function offlineGetCardByName(name: string): Promise<ScryfallCard | null> {
  const slim = await idbGetCardByName(name);
  return slim ? slimToScryfall(slim) : null;
}

export async function offlineGetCardByOracleId(oracleId: string): Promise<ScryfallCard | null> {
  const slim = await idbGetCardByOracleId(oracleId);
  return slim ? slimToScryfall(slim) : null;
}

export async function offlineGetCardsByNames(names: string[]): Promise<Map<string, ScryfallCard>> {
  const out = new Map<string, ScryfallCard>();
  await Promise.all(
    names.map(async (name) => {
      const card = await offlineGetCardByName(name);
      if (card) out.set(name, card);
    })
  );
  return out;
}

export async function offlineGetCardsByOracleIds(
  oracleIds: string[]
): Promise<Map<string, ScryfallCard>> {
  const slims = await idbGetCardsByOracleIds(oracleIds);
  const out = new Map<string, ScryfallCard>();
  for (const [id, slim] of slims) out.set(id, slimToScryfall(slim));
  return out;
}

/**
 * Is the combo dataset already on this device? Rows AND a version stamp, the
 * test `ensureCombosCached` uses, but it never fetches: a caller that must not
 * wait on the 17 MB download (deck generation) asks this instead.
 */
export async function offlineCombosCached(): Promise<boolean> {
  const { comboCount } = await getOfflineDataStats();
  if (comboCount === 0) return false;
  const version =
    (await readStandaloneCombosVersion()) ?? (await readManifest())?.combosVersion ?? null;
  return version !== null;
}

/** Full Spellbook rows (bracketTag, templates, …) for a handful of combo ids —
 *  how generation looks up the tag EDHREC itself never returns (see
 *  dataAcquisition.ts's combo enrichment). */
export async function offlineGetCombosByIds(
  ids: readonly string[]
): Promise<Map<string, OfflineCombo>> {
  return idbGetCombosByIds(ids);
}

/**
 * Run a Scryfall-syntax query against the local oracle store. Mirrors the
 * shape returned by `searchCards()` so the deck builder can drop it in without
 * branching on response type. Pagination is fixed at 175 cards per page (the
 * Scryfall default) so consumers expecting `has_more` semantics work.
 */
export async function offlineSearchCards(
  rawQuery: string,
  opts: {
    colorIdentity?: string[];
    page?: number;
    order?: 'edhrec' | 'cmc' | 'name';
    skipFormatFilter?: boolean;
    skipColorFilter?: boolean;
    /** Drops matches the query can't express, BEFORE paging, so the page is
     *  full and the total counts only what was kept. */
    keep?: (card: SlimCard) => boolean;
  } = {}
): Promise<ScryfallSearchResponse> {
  const {
    colorIdentity = [],
    page = 1,
    order = 'edhrec',
    skipFormatFilter = false,
    skipColorFilter = false,
  } = opts;

  // Glue on the same color/format clauses the live searchCards() function
  // adds. `[]` means UNRESTRICTED, exactly as in client.ts's liveSearchCards:
  // the generic surfaces (collection add, scanner, command palette, lists,
  // binder-rule preview) pass [] with no commander in sight, and the implicit
  // `id<=c` fallback this used to have made every one of them colorless-only.
  // Callers that really mean "colorless commander" say so via
  // commanderSearchIdentity(), which yields ['C'] — see client.ts for both
  // incident writeups.
  const colorClause =
    !skipColorFilter && colorIdentity.length > 0 ? `id<=${colorIdentity.join('')}` : '';
  const formatClause = skipFormatFilter ? '' : 'f:commander';
  const fullQuery = `${colorClause} (${rawQuery}) ${formatClause}`.trim();

  const parsed = parseQuery(fullQuery);
  // `otag:` clauses need the tagger snapshot — load it once up front so tags
  // resolve per card via lookup (without it they'd degrade to match-anything).
  let tagsFor: ((name: string) => string[]) | undefined;
  if (queryUsesOtag(parsed)) {
    await ensureCardTags();
    if (isCardTagsReady()) tagsFor = getCardTags;
  }
  const matches: SlimCard[] = [];
  for await (const card of iterateAllCards()) {
    if (matchesQuery(card, parsed, { tagsFor }) && (opts.keep?.(card) ?? true)) matches.push(card);
  }

  matches.sort(cardComparator(order));

  const PAGE_SIZE = 175;
  const start = (page - 1) * PAGE_SIZE;
  const slice = matches.slice(start, start + PAGE_SIZE);
  return {
    object: 'list',
    total_cards: matches.length,
    has_more: start + PAGE_SIZE < matches.length,
    data: slice.map(slimToScryfall),
  };
}

function cardComparator(order: 'edhrec' | 'cmc' | 'name'): (a: SlimCard, b: SlimCard) => number {
  if (order === 'cmc') return (a, b) => a.cmc - b.cmc || a.name.localeCompare(b.name);
  if (order === 'name') return (a, b) => a.name.localeCompare(b.name);
  // edhrec: lower rank = more popular; cards without a rank go last
  return (a, b) => {
    const ra = a.edhrecRank ?? Number.MAX_SAFE_INTEGER;
    const rb = b.edhrecRank ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  };
}
