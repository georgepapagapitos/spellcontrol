import { logger } from '@/lib/util/logger';
import type { ScryfallCard, ScryfallSearchResponse } from '@/deck-builder/types';
import type {
  CardRepository,
  CardSearchOptions,
  CardFetchProgress,
  GetCardsByNamesOptions,
} from './card-repository';
import {
  areValidPartners,
  getPartnerType,
  getPartnerVariant,
  getPartnerWithName,
} from '@/deck-builder/lib/partnerUtils';
import { isPlayableCard, resolveReversiblePrinting } from '@/deck-builder/lib/printingLayouts';
export { isPlayableCard };
import { freshenScryfallCard } from '@/lib/cards/card-image-versions';
import { normalizeCardImages } from '@/lib/cards/normalize-card-images';
import { offlineGetCardByName, offlineGetCardsByNames, offlineSearchCards } from '@/lib/offline';
import { offlineDataAvailable, useOfflineStore } from '@/store/offline';
import { frontFaceName } from '@/lib/cards/card-text';
import { isPdhCommanderEligible } from '@/lib/deck/commanders';
import { PDH_COMMANDER_QUERY, loadPdhRarity } from '@/lib/deck/pdh-rarity';
import { scryfallArtCrop, slimToScryfall } from '@/lib/offline/slim-to-scryfall';
import { normalizeScryfallQuery } from '@/lib/search/normalize-search';
import { scryfallFetch, scryfallRequest, scryfallErrorMessage } from '@/lib/cards/scryfall-fetch';
import { apiUrl } from '@/lib/api/api-base';
import { fetchWithAbortTimeout } from '@/lib/api/fetch-utils';
import type { ScryfallCardRef } from '@/lib/cards/scryfall-card-link';
import { persistCard, readCachedCards } from './cache';
import { priceUnpricedFromOtherPrintings } from './unpricedPrintings';
import {
  liveGetGameChangerNames,
  offlineGetGameChangerNames,
  peekGameChangerNames,
} from './gamechangers';

/**
 * Cheap synchronous gate used to short-circuit every Scryfall call when the
 * local oracle store has been populated. Reads zustand state outside React —
 * same pattern the sync module uses for collection/decks stores.
 */
function offlineActive(): boolean {
  try {
    return offlineDataAvailable(useOfflineStore.getState());
  } catch {
    return false;
  }
}

const COLLECTION_BATCH_SIZE = 75; // Scryfall /cards/collection max per request
// Names/ids per POST to our own bulk-backed lookup (server caps at 500; 200
// keeps one gzipped answer well under a megabyte).
const BULK_LOOKUP_BATCH_SIZE = 200;
// Same ceiling as the app's other backend card-data requests (combos, deck
// prices). One 200-name answer comes back in well under a second.
const BULK_LOOKUP_TIMEOUT_MS = 30_000;
// Ceiling on the per-card follow-up requests a single batch resolve may fire
// after the batched pass (see the tail of liveGetCardsByNames).
const FOLLOWUP_REQUEST_BUDGET = 100;

/**
 * In-memory cache for fetched cards, mirrored to IndexedDB (see `./cache`) so a
 * reload or a new tab doesn't re-fetch everything we already resolved.
 *
 * `cardCache.set` is write-through; the offline paths write to `memoryCache`
 * directly instead, because offline cards are rehydrated from the slim payload
 * and persisting those would poison later live reads with degraded data.
 */
type LookupCurrency = 'usd' | 'eur';

const memoryCache = new Map<string, ScryfallCard>();

// Concurrent callers (land generator, land top-up, the deck generator) ask for
// the same name before the first lookup has landed. The cache only fills on
// success, so during a Scryfall cooldown each of them fired its own request for
// "Forest" into the block. Share the pending promise instead.
const inflight = new Map<string, Promise<ScryfallCard | null>>();
function shareInflight<T extends ScryfallCard | null>(
  key: string,
  run: () => Promise<T>
): Promise<T> {
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;
  const p = run().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

const cardCache = {
  get: (key: string): ScryfallCard | undefined => memoryCache.get(key),
  set: (key: string, card: ScryfallCard): void => {
    memoryCache.set(key, card);
    persistCard(key, card);
  },
};

/**
 * Composite cache key builder — same idea as the pre-existing `name|set`
 * preferredSet keys, generalized with an `arena` qualifier so an
 * arena-preferred resolution never overwrites (or is served from) the
 * plain/cheapest-paper cache entry for the same name, and vice versa (E271).
 */
function cacheKeyFor(
  name: string,
  preferredSet?: string,
  arenaOnly?: boolean,
  currency?: LookupCurrency
): string {
  const parts = [name];
  if (preferredSet) parts.push(preferredSet);
  if (arenaOnly) parts.push('arena');
  // Only EUR is qualified: the bare key is the USD-cheapest printing, and
  // keys already persisted on disk stay valid (E522).
  if (currency === 'eur') parts.push('eur');
  return parts.join('|');
}

/** Pull any of these keys we already hold on disk into the in-memory cache, so
 *  the synchronous cache checks downstream can see them. Best-effort. */
async function primeFromDisk(keys: string[]): Promise<void> {
  const missing = keys.filter((key) => !memoryCache.has(key));
  if (missing.length === 0) return;
  // A card cached before Scryfall replaced its image still holds the old
  // stamp; move it onto the newest one this device knows (card-image-versions).
  for (const [key, card] of await readCachedCards(missing)) {
    memoryCache.set(key, freshenScryfallCard(card));
  }
}

// In-memory cache for search results (used by fillWithScryfall fallbacks)
const searchCache = new Map<string, { data: ScryfallSearchResponse; timestamp: number }>();
const SEARCH_CACHE_TTL = 10 * 60 * 1000; // 10 minutes

/**
 * Extract the ONE set a scryfallQuery restricts the deck to.
 * Recognizes: set:xxx, s:xxx, e:xxx, edition:xxx (with or without quotes).
 * Returns undefined when the query has no single required set: a negated term
 * (`-set:cmm`, `not set:cmm`, `-(set:a or set:b)`) excludes rather than
 * restricts, and an OR'd or repeated set (`set:cmm or set:clb`) names no single
 * set. Read as a restriction those used to pin lands and pools to the very set
 * the user excluded.
 */
export function parseSetFromQuery(scryfallQuery: string): string | undefined {
  if (!scryfallQuery) return undefined;
  const term = String.raw`(?:set|s|e|edition):["']?[a-zA-Z0-9_]+["']?`;
  const positive = scryfallQuery
    // negated parenthesised groups, innermost first (no nested-paren support needed)
    .replace(/(?:^|\s)(?:-|not\s+)\([^()]*\)/gi, ' ')
    .replace(new RegExp(String.raw`(?:^|\s)(?:-|not\s+)${term}`, 'gi'), ' ');
  const found = [...positive.matchAll(new RegExp(String.raw`(?:^|[\s(])(${term})`, 'gi'))].map(
    (m) => m[1].split(':')[1].replace(/["']/g, '').toLowerCase()
  );
  if (new Set(found).size !== 1) return undefined;
  // An OR next to the set term makes it optional, not required.
  if (new RegExp(String.raw`${term}\s+or\s|\sor\s+\(?${term}`, 'i').test(positive)) {
    return undefined;
  }
  return found[0];
}

/**
 * The query without its required-set term (the one `parseSetFromQuery` returns),
 * unchanged when it names no single required set.
 */
export function stripRequiredSetTerm(scryfallQuery: string): string {
  if (!parseSetFromQuery(scryfallQuery)) return scryfallQuery.trim();
  return scryfallQuery
    .replace(/(?<![-\w])(?:set|s|e|edition):["']?[a-zA-Z0-9_]+["']?/gi, '')
    .trim();
}

/**
 * Resolve token art for a playtest token by its display name (e.g. "Soldier"
 * out of a preset like "Soldier 1/1"). Token layouts are excluded from
 * `isPlayableCard` everywhere else in this module — tokens are exactly what's
 * wanted here, so this deliberately bypasses the repository/playable-filter
 * and hits the live Scryfall search directly. Offline mode has no token data
 * in the slim bundle, so it short-circuits rather than firing a guaranteed-miss
 * request. Returns null on no-match/offline/network failure — callers keep
 * their existing text-box placeholder either way.
 */
export async function searchTokenArt(displayName: string): Promise<string | null> {
  if (offlineActive()) return null;
  const searchName = displayName.replace(/\s*\d+\/\d+.*$/, '').trim();
  if (!searchName) return null;
  try {
    const query = encodeURIComponent(`t:token ${searchName}`);
    const response = await scryfallFetch<ScryfallSearchResponse>(
      `/cards/search?q=${query}&unique=cards`
    );
    const first = response.data[0];
    return first ? getCardImageUrl(first, 'normal') : null;
  } catch {
    return null;
  }
}

/** One token as the playtest token picker needs it: enough to show a face
 *  and enough to create the thing. Deliberately not a `ScryfallCard` — the
 *  picker has no use for the other sixty fields, and a narrow shape keeps
 *  the offline/empty path honest. */
export interface TokenOption {
  /** Scryfall's oracle id where there is one, else the name — the picker's
   *  React key, which must survive two printings of the same token. */
  id: string;
  name: string;
  typeLine?: string;
  imageUrl?: string;
  /** "3/3" for a creature token, absent for Treasure and the like. */
  pt?: string;
}

/** How many results a token search shows. One screenful — the search is for
 *  finding a known token, not for browsing every printing of Soldier. */
const TOKEN_SEARCH_LIMIT = 30;

function toTokenOption(card: ScryfallCard): TokenOption {
  return {
    id: card.oracle_id ?? card.id ?? card.name,
    name: card.name,
    ...(card.type_line !== undefined && { typeLine: card.type_line }),
    ...(getCardImageUrl(card, 'normal') && { imageUrl: getCardImageUrl(card, 'normal') }),
    ...(card.power !== undefined &&
      card.toughness !== undefined && { pt: `${card.power}/${card.toughness}` }),
  };
}

/**
 * Search Scryfall for tokens by name, for the playtest token picker.
 *
 * Same trust boundary as `searchTokenArt` above — token layouts are excluded
 * from `isPlayableCard` everywhere else, and tokens are exactly what is
 * wanted here, so this bypasses the playable filter and hits live search.
 * `unique=cards` collapses reprints of the same token to one face.
 *
 * Offline has no token data in the slim bundle, so it short-circuits to an
 * empty list rather than firing a guaranteed-miss request — the picker's
 * deck-token grid still works offline, which is the half that matters.
 * Returns [] on no-match/offline/network failure; the picker shows its
 * "nothing found" state either way, and typing a name by hand still works.
 */
export async function searchTokens(query: string): Promise<TokenOption[]> {
  if (offlineActive()) return [];
  const term = query.trim();
  if (!term) return [];
  try {
    const q = encodeURIComponent(`t:token ${term}`);
    const response = await scryfallFetch<ScryfallSearchResponse>(
      `/cards/search?q=${q}&unique=cards`
    );
    return response.data.slice(0, TOKEN_SEARCH_LIMIT).map(toTokenOption);
  } catch {
    return [];
  }
}

/**
 * Resolve the full face of a token named in a deck's token list
 * (`lib/deck/deck-tokens`), which carries a name and a type line but no art.
 * Matches on the type line where one is given so "Token Creature — Bird"
 * does not come back as an enchantment that happens to share the name.
 */
export async function resolveTokenOption(
  name: string,
  typeLine?: string
): Promise<TokenOption | null> {
  if (offlineActive()) return null;
  const term = name.trim();
  if (!term) return null;
  try {
    const q = encodeURIComponent(`t:token !"${term}"`);
    const response = await scryfallFetch<ScryfallSearchResponse>(
      `/cards/search?q=${q}&unique=cards`
    );
    const exact = typeLine ? response.data.find((c) => c.type_line === typeLine) : undefined;
    const card = exact ?? response.data[0];
    return card ? toTokenOption(card) : null;
  } catch {
    return null;
  }
}

/** Return a shallow copy with deck-generation flags stripped so cached objects stay clean. */
function freshCopy(card: ScryfallCard): ScryfallCard {
  const {
    isMustInclude: _mi,
    isGameChanger: _gc,
    isThemeSynergyCard: _ts,
    deckRole: _dr,
    isMdfcLand: _mdfc,
    ...clean
  } = card;
  return clean;
}

async function liveSearchCommanders(query: string): Promise<ScryfallCard[]> {
  if (!query.trim()) return [];
  const encodedQuery = encodeURIComponent(
    `is:commander f:commander ${normalizeScryfallQuery(query)}`
  );
  const response = await scryfallFetch<ScryfallSearchResponse>(
    `/cards/search?q=${encodedQuery}&order=edhrec`
  );
  return response.data;
}

async function offlineSearchCommanders(query: string): Promise<ScryfallCard[]> {
  if (!query.trim()) return [];
  const resp = await offlineSearchCards(`is:commander ${query}`, { order: 'edhrec' });
  return resp.data;
}

export async function searchCommanders(query: string): Promise<ScryfallCard[]> {
  return getCardRepository().searchCommanders(query);
}

export interface CommanderFinderPage {
  cards: ScryfallCard[];
  /** Every match, not just this page: Scryfall's `total_cards`. */
  total: number;
}

/**
 * Can the commander finder send playstyle clauses (`o:/regex/`, `otag:`) to
 * the card search? Not on the offline catalog, whose query engine has no
 * regex: the finder then leaves them out and filters by playstyle itself.
 */
export function commanderFinderSupportsRegex(): boolean {
  return !(offlineActive() && forceLiveDepth === 0);
}

/**
 * The commander finder's search: `query` (built by lib/deck/commander-finder, with
 * no base clause) against every commander, or every uncommon creature for
 * Pauper Commander, most-played first. One page of up to 175 with the total,
 * so the finder can say "532 commanders" while showing the top of the list.
 * An empty query browses the whole pool by popularity. The query goes out as
 * built: lib/deck/commander-finder already normalized the part the player typed.
 */
export async function searchCommanderFinder(
  query: string,
  opts: { pdh?: boolean } = {}
): Promise<CommanderFinderPage> {
  const base = opts.pdh ? PDH_COMMANDER_QUERY : 'is:commander f:commander';
  if (!commanderFinderSupportsRegex()) {
    // The offline catalog holds one printing per card and knows no `game:`, so
    // PDH keeps creatures printed at uncommon anywhere, before paging (E1150).
    if (opts.pdh) await loadPdhRarity();
    const resp = await offlineSearchCards(`${opts.pdh ? 't:creature' : base} ${query}`.trim(), {
      order: 'edhrec',
      skipFormatFilter: true,
      keep: opts.pdh ? (c) => isPdhCommanderEligible(slimToScryfall(c)) : undefined,
    });
    const cards = resp.data.filter(isPlayableCard);
    return { cards, total: opts.pdh ? resp.total_cards : cards.length };
  }
  const full = `${base} ${query}`.trim();
  const resp = await scryfallFetch<ScryfallSearchResponse>(
    `/cards/search?q=${encodeURIComponent(full)}&order=edhrec`
  );
  const cards = (resp.data ?? []).filter(isPlayableCard);
  return { cards, total: resp.total_cards ?? cards.length };
}

async function liveSearchCards(
  query: string,
  colorIdentity: string[],
  options: CardSearchOptions = {}
): Promise<ScryfallSearchResponse> {
  const { order = 'edhrec', page = 1, skipFormatFilter = false, skipColorFilter = false } = options;

  // Empty colorIdentity means "unrestricted" here — generic surfaces
  // (collection add, lists, scanner, binder-rule preview) pass [] with no
  // commander in sight, and an implicit `id<=c` fallback turned every one of
  // them colorless-only (prod regression: searching "bolas's citadel" while
  // adding to the collection 404'd). Callers that DO mean "colorless
  // commander" say so explicitly via commanderSearchIdentity().
  const colorFilter =
    !skipColorFilter && colorIdentity.length > 0 ? `id<=${colorIdentity.join('')}` : '';
  const formatFilter = skipFormatFilter ? '' : 'f:commander';
  // Wrap query in parentheses so color filter applies to entire query (including OR clauses).
  // normalizeScryfallQuery undoes the space mobile keyboards insert after an
  // operator's colon ("t: vampire" → "t:vampire") — this is the single live
  // choke point, so every search box benefits. The offline path normalizes
  // inside parseQuery.
  const fullQuery = `${colorFilter} (${normalizeScryfallQuery(query)}) ${formatFilter}`;
  const encodedQuery = encodeURIComponent(fullQuery.trim());

  // Check search cache first
  const cacheKey = `${encodedQuery}|${order}|${page}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < SEARCH_CACHE_TTL) {
    return cached.data;
  }

  const result = await scryfallFetch<ScryfallSearchResponse>(
    `/cards/search?q=${encodedQuery}&order=${order}&page=${page}`
  );

  searchCache.set(cacheKey, { data: result, timestamp: Date.now() });
  return result;
}

/** Cardboard that is never a printing of anything a collector adds. */
const NOT_COLLECTIBLE = '-layout:art_series -layout:front_card -is:digital';

/**
 * Search for anything a collection can hold, tokens and emblems included.
 *
 * Collection search used to borrow `searchCards`, whose `withPlayableFilter`
 * strips every layout a deck can't run: right for a deck, wrong for a binder,
 * where a Treasure token is as ownable as Sol Ring. Scryfall also hides tokens
 * as "extras" unless asked. `include_extras` is a URL parameter because
 * `include:` can't sit inside the parentheses the query is wrapped in.
 *
 * Offline has no tokens in the slim bundle, so it keeps the repository search.
 *
 * A card named exactly what was typed leads. Tokens have no EDHREC rank, so
 * EDHREC order sank the Treasure token to 21st of 23 behind every card with
 * "treasure" in its name, under the very search a person types to add one.
 */
export async function searchCollectibleCards(
  query: string,
  page = 1
): Promise<ScryfallSearchResponse> {
  if (offlineActive()) return searchCards(query, [], { skipFormatFilter: true, page });
  const q = encodeURIComponent(`(${normalizeScryfallQuery(query)}) ${NOT_COLLECTIBLE}`);
  // Page 1 keeps the exact path it always had, so its cache entry is shared.
  const path = `/cards/search?q=${q}&order=edhrec&include_extras=true${page > 1 ? `&page=${page}` : ''}`;
  const cached = searchCache.get(path);
  if (cached && Date.now() - cached.timestamp < SEARCH_CACHE_TTL) return cached.data;
  const result = await scryfallFetch<ScryfallSearchResponse>(path);
  const typed = query.trim().toLowerCase();
  const rank = (c: ScryfallCard) =>
    c.name.toLowerCase() === typed ? 0 : c.name.toLowerCase().split(' // ').includes(typed) ? 1 : 2;
  // Array sort is stable, so each rank keeps Scryfall's own order.
  const ranked = { ...result, data: [...result.data].sort((a, b) => rank(a) - rank(b)) };
  searchCache.set(path, { data: ranked, timestamp: Date.now() });
  return ranked;
}

function offlineSearchCardsImpl(
  query: string,
  colorIdentity: string[],
  options: CardSearchOptions = {}
): Promise<ScryfallSearchResponse> {
  const { order = 'edhrec', page = 1, skipFormatFilter = false, skipColorFilter = false } = options;
  return offlineSearchCards(query, {
    colorIdentity,
    // The offline slim catalog has no release-date index (and carries no
    // brand-new cards anyway), so 'released' is meaningless here — fall back to
    // edhrec order. The merit-widen that needs 'released' is a live-data path.
    order: order === 'released' ? 'edhrec' : order,
    page,
    skipFormatFilter,
    skipColorFilter,
  });
}

export async function searchCards(
  query: string,
  colorIdentity: string[],
  options: CardSearchOptions = {}
): Promise<ScryfallSearchResponse> {
  return getCardRepository().searchCards(query, colorIdentity, options);
}

/**
 * A commander's color identity as a search filter. A colorless commander
 * (Kozilek, the Great Distortion) has `color_identity: []`, which searchCards
 * treats as "no color filter" — that gap once let Omniscience ({U}{U}{U}) into
 * a colorless deck via scryfallFill, which has no client-side identity check.
 * Deck-generation call sites route their commander identity through this so
 * colorless becomes an explicit `id<=C` (the offline parser handles it too:
 * 'C' parses to the empty WUBRG set, matching only colorless cards).
 */
export function commanderSearchIdentity(colorIdentity: string[]): string[] {
  return colorIdentity.length > 0 ? colorIdentity : ['C'];
}

/**
 * Search always against the live Scryfall API, regardless of offline-bundle
 * availability. The alternative-generator previews (art motif / era) use
 * operators (art:, year<=) the offline query parser can't evaluate, so they
 * must bypass the offline repository even when it would otherwise be active.
 */
export async function searchCardsLive(
  query: string,
  colorIdentity: string[],
  options: CardSearchOptions = {}
): Promise<ScryfallSearchResponse> {
  // `wrappedLive`/`withPlayableFilter`/`liveCardRepository` are declared further
  // down the module; that's safe because this function only runs at call time,
  // long after the module has finished evaluating and they're initialized.
  wrappedLive ??= withPlayableFilter(liveCardRepository);
  return wrappedLive.searchCards(query, colorIdentity, options);
}

/**
 * Pauper Commander (PDH) commander search — ALWAYS live. Eligibility is
 * derived (any creature with an uncommon paper or MTGO printing; Scryfall
 * dropped the restricted=commander convention, so there is no `f:` / `is:`
 * query for it), and the offline catalog holds one printing per card. `unique:cards` keeps a
 * printing that MATCHES the query, so results come back as uncommon printings
 * — the same thing `isPdhCommanderEligible` validates on the stored card.
 */
export async function searchPdhCommanders(query: string): Promise<ScryfallCard[]> {
  if (!query.trim()) return [];
  const response = await searchCardsLive(`${PDH_COMMANDER_QUERY} ${query}`, [], {
    skipFormatFilter: true,
    order: 'edhrec',
  });
  return response.data;
}

/**
 * Random PDH-eligible commander from the live API ("Surprise me" in PDH mode).
 * `colorIdentity` is an EXACT identity match when non-empty (mirrors the
 * EDHREC surprise-me behavior); `['C']` means colorless.
 */
export async function getRandomPdhCommander(colorIdentity: string[] = []): Promise<ScryfallCard> {
  const idClause = colorIdentity.length > 0 ? ` id=${colorIdentity.join('').toLowerCase()}` : '';
  return scryfallFetch<ScryfallCard>(
    `/cards/random?q=${encodeURIComponent(`${PDH_COMMANDER_QUERY}${idClause}`)}`
  );
}

/**
 * Exact-name resolve through our own backend, which answers from the Scryfall
 * bulk dump it already ingests nightly (`GET /api/cards/named`). Returns null on
 * a miss or any failure so the caller falls through to the live browser path —
 * the backend deliberately never goes live itself, so a miss costs the user's
 * own IP one request rather than putting the shared Fly IP back in Scryfall's
 * sights.
 */
async function bulkGetCardByName(name: string): Promise<ScryfallCard | null> {
  try {
    const res = await fetch(apiUrl(`/api/cards/named?exact=${encodeURIComponent(name)}`));
    if (!res.ok) return null;
    const { card } = (await res.json()) as { card: ScryfallCard | null };
    return card && isPlayableCard(card) ? card : null;
  } catch {
    return null;
  }
}

/**
 * Batch sibling of {@link bulkGetCardByName}: `POST /api/cards/lookup` answers
 * many names and ids in one round trip from the same nightly dump. Misses are
 * absent from the answer; any failure reads as "nothing resolved", and the
 * caller's live batch path picks up whatever is left. Names come back keyed
 * exactly as sent.
 */
async function bulkLookup(body: {
  names?: string[];
  ids?: string[];
  /** Which currency's cheapest printing the server picks per name. Default usd. */
  currency?: LookupCurrency;
}): Promise<{ byName: Record<string, ScryfallCard>; byId: Record<string, ScryfallCard> }> {
  const empty = { byName: {}, byId: {} };
  try {
    // Bounded, body included (E1122): a stalled lookup used to hang every
    // awaiter forever. Timing out reads as "nothing resolved", so Scryfall
    // picks it up below.
    const json = await fetchWithAbortTimeout(
      '/api/cards/lookup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      BULK_LOOKUP_TIMEOUT_MS,
      'bulk-lookup-timeout',
      async (res) => (res.ok ? ((await res.json()) as Partial<typeof empty> | null) : null)
    );
    return { byName: json?.byName ?? {}, byId: json?.byId ?? {} };
  } catch {
    return empty;
  }
}

/**
 * The server's current card for each name, past this device's caches. For a
 * fact a cached copy can hold stale (a preview's `not_legal` after release,
 * see `use-currently-legal-names`). Misses and failures are absent.
 */
export async function getCurrentCardsByName(names: string[]): Promise<Map<string, ScryfallCard>> {
  if (names.length === 0) return new Map();
  return new Map(Object.entries((await bulkLookup({ names })).byName));
}

/**
 * Resolve a card by its EXACT name. Every caller feeds this a name that is
 * already canonical — EDHREC picks, combo references, existing deck entries,
 * staple/basic-land constants — so there is deliberately no fuzzy mode.
 *
 * Scryfall's `?fuzzy=` does exist and used to be reachable here behind an
 * `exact` flag that nothing ever set to false. It was removed because it fails
 * *open*, not closed: `?fuzzy=sol rng` doesn't error, it confidently returns
 * Oathsworn Giant. On a path whose whole job is resolving names we already
 * trust, a silent wrong card is strictly worse than a miss. Freehand user input
 * belongs on `/cards/search`, which is where tolerant matching lives.
 */
async function liveGetCardByName(name: string, arenaOnly = false): Promise<ScryfallCard> {
  return freshCopy(
    await shareInflight(cacheKeyFor(`named:${name}`, undefined, arenaOnly), () =>
      resolveLiveCardByName(name, arenaOnly)
    )
  );
}

async function resolveLiveCardByName(name: string, arenaOnly = false): Promise<ScryfallCard> {
  const card = await resolveCheapestLiveCardByName(name);
  // The cheapest paper printing resolved above may not be on Arena (E271:
  // Command Tower, basics, Impact Tremors et al all have an Arena printing
  // that just isn't their cheapest paper one). Prefer an Arena-legal printing
  // without disturbing the plain-name cache entry above — a truly non-Arena
  // card falls back to `card` unchanged, and `notOnArena` rejects it exactly
  // as it did before this flag existed.
  if (!arenaOnly || card.games?.includes('arena')) return card;
  const arenaCached = cardCache.get(cacheKeyFor(name, undefined, true));
  if (arenaCached) return freshCopy(arenaCached);
  const arenaCard = await fetchCardByNameThrottled(name, true);
  return arenaCard ? freshCopy(arenaCard) : card;
}

async function resolveCheapestLiveCardByName(name: string): Promise<ScryfallCard> {
  await primeFromDisk([name]);
  const cached = cardCache.get(name);
  if (cached) return freshCopy(cached);

  // The bulk dump already carries every printing, and it picks the cheapest
  // nonfoil directly — so a hit here also skips the foil-only follow-up below.
  const bulk = await bulkGetCardByName(name);
  if (bulk) {
    cardCache.set(name, bulk);
    cardCache.set(bulk.name, bulk);
    return freshCopy(bulk);
  }

  const encodedName = encodeURIComponent(name);
  const card = await scryfallFetch<ScryfallCard>(`/cards/named?exact=${encodedName}`);

  // `/cards/named` returns Scryfall's DEFAULT printing, which can be foil-only
  // (e.g. a Secret Lair: usd:null, usd_foil:"89.28"). Callers treat this as the
  // cheapest printing for deck/market pricing, so when the default lacks a nonfoil
  // USD price, fall back to the price-ordered search (same cheapest-nonfoil
  // resolution the batch path uses). Only fires for foil-only defaults.
  if (!card.prices?.usd) {
    const cheapest = await fetchCardByNameThrottled(card.name);
    if (cheapest?.prices?.usd) {
      cardCache.set(name, cheapest);
      cardCache.set(cheapest.name, cheapest);
      return freshCopy(cheapest);
    }
  }

  cardCache.set(card.name, card);
  return freshCopy(card);
}

// `arenaOnly` is accepted for CardRepository conformance but has no effect
// offline: the slim payload keeps one representative printing per oracle with
// no `games` field at all (not per-printing data), so there is no Arena-vs-paper
// distinction to prefer. `notOnArena` downstream degrades the same way it
// already does for every other offline card — see project memory on offline
// data shape before changing this.
async function offlineGetCardByNameImpl(name: string): Promise<ScryfallCard> {
  const cached = cardCache.get(name);
  if (cached) return freshCopy(cached);

  const card = await offlineGetCardByName(name);
  if (!card || !isPlayableCard(card)) {
    // A non-playable hit means the offline name index resolved to an art card
    // shadowing the real one (poisoned pre-#304 bulk). Treat it as a miss and
    // don't cache it — resolved for good once the client re-syncs.
    throw new Error(`Couldn't find ${name} in your offline card data. Reconnect to load it.`);
  }
  // memoryCache, not cardCache — never persist slim offline data (see cardCache).
  memoryCache.set(card.name, card);
  return freshCopy(card);
}

export async function getCardByName(name: string, arenaOnly = false): Promise<ScryfallCard> {
  return getCardRepository().getCardByName(name, arenaOnly);
}

/**
 * Fetch a single card by its exact Scryfall printing id (live API only).
 *
 * `getCardByName` resolves to the cheapest nonfoil printing — fine for deck
 * cards, wrong when the *specific* printing matters (an owned commander the
 * user picked from their collection). This hits `/cards/:id`, preserving the
 * printing's id/set/finishes so downstream allocation binds the exact copy.
 *
 * Offline has no by-printing index (the slim oracle store keeps one printing
 * per oracle), so this is live-only; offline callers go through
 * `getOwnedPrinting`, which degrades to name resolution + an id override.
 */
export async function getCardById(id: string): Promise<ScryfallCard> {
  await primeFromDisk([id]);
  const cached = cardCache.get(id);
  if (cached) return freshCopy(cached);

  const card = await scryfallFetch<ScryfallCard>(`/cards/${encodeURIComponent(id)}`);
  if (!isPlayableCard(card)) {
    throw new Error(`That printing of ${card.name} can't be played. Try another printing.`);
  }
  cardCache.set(card.id, card);
  return freshCopy(card);
}

/**
 * Fetch a single card by set code and collector number (live API only): the
 * shape of a scryfall.com card-page link (`/card/{set}/{number}/…`), which
 * names one exact printing the same way an id does. Same request path, cache
 * and playability gate as `getCardById`; the result is also cached under its
 * id, so a later id lookup of the same printing is free.
 */
export async function getCardBySetAndNumber(set: string, number: string): Promise<ScryfallCard> {
  const setCode = set.toLowerCase();
  const key = `printing:${setCode}/${number}`;
  await primeFromDisk([key]);
  const cached = cardCache.get(key);
  if (cached) return freshCopy(cached);

  const card = await scryfallFetch<ScryfallCard>(
    `/cards/${encodeURIComponent(setCode)}/${encodeURIComponent(number)}`
  );
  if (!isPlayableCard(card)) {
    throw new Error(`That printing of ${card.name} can't be played. Try another printing.`);
  }
  cardCache.set(key, card);
  cardCache.set(card.id, card);
  return freshCopy(card);
}

/**
 * Resolve the full card for the *specific* printing the user owns — used when
 * selecting a commander from one's collection so the deck reflects the physical
 * copy (printing + finish), not the cheapest printing.
 *
 * Online: `/cards/:id` returns the exact printing. This is keyed on the device
 * being online, NOT on `offlineActive()`: that only says offline card data is
 * downloaded, and gating on it sent every player who opted into offline data
 * down the fallback, with the default printing's art (2026-11-13).
 *
 * Offline, or an id Scryfall doesn't know: resolve by name for complete oracle
 * data, override `id` with the owned printing so the allocator still binds the
 * owned copy (`pickCollectionCopy` keys on `card.id`), and, given the copy's own
 * image, show that instead of the name's representative printing.
 */
export async function getOwnedPrinting(
  scryfallId: string,
  name: string,
  ownedImage?: string
): Promise<ScryfallCard> {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    try {
      return await getCardById(scryfallId);
    } catch {
      // Fall through to name resolution + id override (printing unknown to
      // Scryfall: stale collection data, withdrawn printing, a dropped request).
    }
  }
  const card = await getCardByName(name);
  // The copy's own image for every size, its art crop derived like the cover's.
  const images = ownedImage
    ? {
        image_uris: {
          small: ownedImage,
          normal: ownedImage,
          large: ownedImage,
          png: ownedImage,
          border_crop: ownedImage,
          art_crop: scryfallArtCrop(ownedImage),
        },
      }
    : {};
  return { ...card, ...images, id: scryfallId };
}

/**
 * The card a picked commander resolves to: the printing you own when you own
 * one, else Scryfall's default by name. Every way into the generator (the
 * finder grid, a typed suggestion, Random, a `?commander=` link) goes through
 * this, so a deck built around your copy shows your copy's art on its cover.
 */
export function getCommanderPrinting(
  name: string,
  owned: { scryfallId: string; name: string; imageNormal?: string } | undefined
): Promise<ScryfallCard> {
  return owned
    ? getOwnedPrinting(owned.scryfallId, owned.name, owned.imageNormal)
    : getCardByName(name);
}

/**
 * POST /cards/collection through the shared request path (F26), which honors
 * `Retry-After`, backs off with jitter, parks every other caller for the same
 * cooldown, and CAPS the retries. The three batch loops below each hand-rolled
 * their own "429 → sleep 1500ms → retry this batch forever" branch, which is
 * exactly wrong when Scryfall answers a throttled client with `Retry-After: 60`:
 * we kept firing every 1.5s through the whole cooldown (40 more strikes), so
 * the block deepened and the loop never terminated — cube generation hung
 * instead of failing. Returns null when the batch can't be had; callers skip it.
 */
async function postCollection(
  identifiers: Array<Record<string, string>>
): Promise<{ data: ScryfallCard[]; not_found: Array<{ name?: string; set?: string }> } | null> {
  let response: Response;
  try {
    response = await scryfallRequest('/cards/collection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ identifiers }),
    });
  } catch (err) {
    logger.warn('[Scryfall] Collection batch failed:', err);
    return null;
  }

  if (response.ok) {
    return normalizeCardImages(await response.json()) as {
      data: ScryfallCard[];
      not_found: Array<{ name?: string; set?: string }>;
    };
  }

  logger.warn('[Scryfall] Collection fetch failed', response.status, response.statusText);
  return null;
}

/**
 * Batch-resolve exact printings by Scryfall id via /cards/collection (75 per
 * request). Returns a map keyed by id; unknown/non-playable ids are simply
 * absent — callers fall back to name resolution for those. Live-only, like
 * `getCardById`: offline has no by-printing index, so this returns an empty
 * map and callers degrade to the name path, unless a caller has forced the
 * live path with `setForceLiveSearch`.
 */
export async function getCardsByIds(ids: string[]): Promise<Map<string, ScryfallCard>> {
  const result = new Map<string, ScryfallCard>();
  if (ids.length === 0 || (offlineActive() && forceLiveDepth === 0)) return result;

  await primeFromDisk(ids);

  const uncached: string[] = [];
  for (const id of ids) {
    const cached = cardCache.get(id);
    if (cached) result.set(id, freshCopy(cached));
    else uncached.push(id);
  }

  // Our own bulk dump first; only ids it lacks go to Scryfall.
  for (let i = 0; i < uncached.length; i += BULK_LOOKUP_BATCH_SIZE) {
    const { byId } = await bulkLookup({ ids: uncached.slice(i, i + BULK_LOOKUP_BATCH_SIZE) });
    for (const card of Object.values(byId)) {
      if (!isPlayableCard(card) || !card.id) continue;
      cardCache.set(card.id, card);
      result.set(card.id, freshCopy(card));
    }
  }
  const live = uncached.filter((id) => !result.has(id));

  for (let i = 0; i < live.length; i += COLLECTION_BATCH_SIZE) {
    const batch = live.slice(i, i + COLLECTION_BATCH_SIZE);
    const data = await postCollection(batch.map((id) => ({ id })));
    if (!data) continue;
    for (const card of data.data) {
      if (!isPlayableCard(card) || !card.id) continue;
      cardCache.set(card.id, card);
      result.set(card.id, freshCopy(card));
    }
  }
  return result;
}

/**
 * Resolve Scryfall card references (from `parseScryfallCardRefs`: a dropped or
 * pasted link) to their exact printings, in order. Several ids go through the
 * batched `getCardsByIds`; any it misses (or all of them when offline card
 * data is on, where that batch is empty) fall back to `getCardById`, whose
 * error says why. Live-only like both: a ref that can't be had is skipped and
 * the first failure comes back as `error`, so a caller that got nothing can
 * say why.
 */
export async function getCardsByRefs(
  refs: ScryfallCardRef[]
): Promise<{ cards: ScryfallCard[]; error: unknown }> {
  const ids = refs.flatMap((r) => ('id' in r ? [r.id] : []));
  const batched = ids.length > 1 ? await getCardsByIds(ids) : new Map<string, ScryfallCard>();
  const cards: ScryfallCard[] = [];
  let error: unknown = null;
  for (const ref of refs) {
    try {
      cards.push(
        'id' in ref
          ? (batched.get(ref.id) ?? (await getCardById(ref.id)))
          : await getCardBySetAndNumber(ref.set, ref.number)
      );
    } catch (e) {
      error ??= e;
    }
  }
  return { cards, error };
}

/**
 * Fetch a single card by name with proper rate limiting.
 * Returns null if not found instead of throwing.
 */
function fetchCardByNameThrottled(name: string, arenaOnly = false): Promise<ScryfallCard | null> {
  return shareInflight(cacheKeyFor(`search:${name}`, undefined, arenaOnly), () =>
    fetchCheapestPrintingByName(name, arenaOnly)
  );
}

/**
 * Search-based printing resolve, cheapest USD first. When `arenaOnly`, scopes
 * the search to `game:arena` so the result is Arena-legal rather than the
 * globally-cheapest paper printing (E271); a card with no Arena printing at
 * all falls back to the plain cheapest-paper search below (unfiltered), same
 * result as before this flag existed — `notOnArena` rejects it downstream.
 */
async function fetchCheapestPrintingByName(
  name: string,
  arenaOnly = false
): Promise<ScryfallCard | null> {
  try {
    // Filter out digital-only printings and require a USD price.
    const gameFilter = arenaOnly ? ' game:arena' : '';
    const searchQuery = encodeURIComponent(`!"${name}" -is:digital${gameFilter}`);
    const response = await scryfallRequest(
      `/cards/search?q=${searchQuery}&unique=prints&order=usd&dir=asc`
    );

    if (response.ok) {
      const searchResult = normalizeCardImages(await response.json()) as ScryfallSearchResponse;
      // Scryfall's `!"name"` also matches a card whose SECOND face carries
      // the name: `!"Brainstorm"` returns Harmonized Trio // Brainstorm, and
      // when its printing was the cheapest, decks shipped it in place of
      // Brainstorm (LIVE, 2026-09-24). Keep the card itself, or its front
      // face, and only fall back to every hit when Scryfall matched a
      // spelling we don't (punctuation, case).
      const wanted = name.toLowerCase();
      const allPlayable = searchResult.data.filter(isPlayableCard);
      const sameCard = allPlayable.filter(
        (c) => c.name.toLowerCase() === wanted || frontFaceName(c.name).toLowerCase() === wanted
      );
      const playable = sameCard.length > 0 ? sameCard : allPlayable;
      if (playable.length > 0) {
        // Prefer a printing with a normal USD price, then any price, then first result
        const card =
          playable.find((c) => c.prices?.usd) ||
          playable.find((c) => getCardPrice(c)) ||
          playable[0];
        cardCache.set(cacheKeyFor(name, undefined, arenaOnly), card);
        // Also cache under Scryfall's canonical name if different
        if (card.name !== name) cardCache.set(cacheKeyFor(card.name, undefined, arenaOnly), card);
        return card;
      }
    }

    // No Arena-legal printing exists (or the query 404'd) — retry as a plain
    // cheapest-paper search rather than giving up, and remember the answer
    // under the arena key too so the next arenaOnly ask doesn't re-search.
    if (arenaOnly) return fetchPlainAndRememberForArena(name);

    // Fallback to /cards/named if search returned no results (name mismatch, etc.)
    if (response.status === 404) {
      const namedResponse = await scryfallRequest(`/cards/named?exact=${encodeURIComponent(name)}`);
      if (!namedResponse.ok) return null;
      const card = normalizeCardImages(await namedResponse.json()) as ScryfallCard;
      if (!isPlayableCard(card)) return null;
      cardCache.set(card.name, card);
      return card;
    }

    return null;
  } catch {
    return arenaOnly ? fetchPlainAndRememberForArena(name) : null;
  }
}

async function fetchPlainAndRememberForArena(name: string): Promise<ScryfallCard | null> {
  const card = await fetchCheapestPrintingByName(name, false);
  if (card) cardCache.set(cacheKeyFor(name, undefined, true), card);
  return card;
}

/**
 * Cheapest paper printing that's also on Arena, for many names at once (E271):
 * one `game:arena (!"A" or !"B" …)` search per chunk of names, cheapest-first,
 * so a ~600-card EDHREC pool costs ~25 requests. The per-name version of this
 * pass took 650s for a single deck. A name with no Arena printing is simply
 * absent from the result. Paging stops as soon as every name in the chunk has
 * its first (cheapest) hit.
 */
async function fetchCheapestArenaPrintings(names: string[]): Promise<Map<string, ScryfallCard>> {
  const found = new Map<string, ScryfallCard>();
  const CHUNK = 25;
  for (let i = 0; i < names.length; i += CHUNK) {
    const chunk = names.slice(i, i + CHUNK);
    const wanted = new Map(chunk.map((n) => [n.toLowerCase(), n]));
    const q = `-is:digital game:arena (${chunk.map((n) => `!"${n}"`).join(' or ')})`;
    for (let page = 1; wanted.size > 0 && page <= 5; page++) {
      const response = await scryfallRequest(
        `/cards/search?q=${encodeURIComponent(q)}&unique=prints&order=usd&dir=asc&page=${page}`
      );
      if (!response.ok) break;
      const body = normalizeCardImages(await response.json()) as ScryfallSearchResponse;
      for (const card of body.data) {
        if (!isPlayableCard(card)) continue;
        for (const key of [card.name, frontFaceName(card.name)]) {
          const original = wanted.get(key.toLowerCase());
          if (original) {
            found.set(original, card);
            wanted.delete(key.toLowerCase());
          }
        }
      }
      if (!body.has_more) break;
    }
  }
  return found;
}

/**
 * Admit one batch-resolved card: cache it and expose it under its canonical
 * name (and, for a DFC/split card, its front face so EDHREC names match). With
 * a preferred set the cache keys carry the set suffix, as the reads do.
 */
function admitResolvedCard(
  card: ScryfallCard,
  result: Map<string, ScryfallCard>,
  preferredSet?: string,
  currency?: LookupCurrency
): void {
  const keyFor = (name: string) => cacheKeyFor(name, preferredSet, false, currency);
  const copy = freshCopy(card);
  cardCache.set(keyFor(card.name), card);
  result.set(card.name, copy);
  if (card.name.includes(' // ')) {
    const frontFace = frontFaceName(card.name);
    cardCache.set(keyFor(frontFace), card);
    result.set(frontFace, copy);
  }
}

/** Split requested names into already-cached results and the names still to fetch. */
function partitionCachedCards(
  names: string[],
  preferredSet?: string,
  arenaOnly?: boolean,
  currency?: LookupCurrency
): { result: Map<string, ScryfallCard>; uncachedNames: string[] } {
  const result = new Map<string, ScryfallCard>();
  const uncachedNames: string[] = [];
  for (const name of names) {
    const cached = cardCache.get(cacheKeyFor(name, preferredSet, arenaOnly, currency));
    if (cached) result.set(name, freshCopy(cached));
    else uncachedNames.push(name);
  }
  return { result, uncachedNames };
}

/**
 * Offline batch resolve: walk the local oracle store. `preferredSet` is ignored
 * — the slim payload keeps one representative printing per oracle, and that
 * degradation is acceptable for offline mode.
 */
async function offlineGetCardsByNamesImpl(
  names: string[],
  onProgress?: CardFetchProgress
): Promise<Map<string, ScryfallCard>> {
  const { result, uncachedNames } = partitionCachedCards(names);
  if (uncachedNames.length === 0) return result;

  const found = await offlineGetCardsByNames(uncachedNames);
  for (const [name, card] of found) {
    // Skip poisoned pre-#304 offline rows so they never enter the cache or result.
    if (!isPlayableCard(card)) continue;
    // memoryCache, not cardCache — never persist slim offline data (see cardCache).
    memoryCache.set(name, card);
    result.set(name, freshCopy(card));
    if (card.name.includes(' // ')) {
      const front = frontFaceName(card.name);
      result.set(front, freshCopy(card));
      memoryCache.set(front, card);
    }
  }
  onProgress?.(uncachedNames.length, uncachedNames.length);
  return result;
}

/**
 * Live batch fetch via Scryfall's /cards/collection endpoint.
 * Fetches up to 75 cards per request, drastically reducing API calls vs individual lookups.
 */
async function liveGetCardsByNamesResolve(
  names: string[],
  onProgress?: CardFetchProgress,
  preferredSet?: string,
  opts?: GetCardsByNamesOptions
): Promise<Map<string, ScryfallCard>> {
  if (names.length === 0) return new Map();

  const arenaOnly = opts?.arenaOnly ?? false;
  const currency = opts?.currency;

  // One bulk disk read for the whole request, before the synchronous partition.
  await primeFromDisk(names.map((n) => cacheKeyFor(n, preferredSet, arenaOnly, currency)));

  const { result, uncachedNames } = partitionCachedCards(names, preferredSet, arenaOnly, currency);
  if (uncachedNames.length === 0) return result;

  // Our own bulk dump first, in one POST per BULK_LOOKUP_BATCH_SIZE names. It
  // hands back each name's cheapest paper printing, so a hit here also needs
  // no price-sharpening follow-up (a hit without a USD price means no printing
  // has one). Skipped with a preferred set: the dump route picks by price, not
  // by set. Whatever it lacks goes to Scryfall below, exactly as before.
  const bulkResolved = new Set<string>();
  if (!preferredSet) {
    for (let i = 0; i < uncachedNames.length; i += BULK_LOOKUP_BATCH_SIZE) {
      const chunk = uncachedNames.slice(i, i + BULK_LOOKUP_BATCH_SIZE);
      const { byName } = await bulkLookup({ names: chunk, currency });
      for (const [name, card] of Object.entries(byName)) {
        if (!isPlayableCard(card)) continue;
        admitResolvedCard(card, result, undefined, currency);
        if (name !== card.name) {
          result.set(name, freshCopy(card));
          cardCache.set(cacheKeyFor(name, undefined, false, currency), card);
        }
        bulkResolved.add(name);
      }
    }
  }
  const liveNames = uncachedNames.filter((name) => !bulkResolved.has(name));
  // Progress counts the whole request, so a caller's bar still reaches its
  // total when the dump answered everything and Scryfall is never asked.
  const done = (live: number) => onProgress?.(bulkResolved.size + live, uncachedNames.length);
  done(0);
  if (liveNames.length === 0 && !arenaOnly) return result;

  logger.debug(
    `[Scryfall] Fetching ${liveNames.length} cards via /cards/collection${preferredSet ? ` (set: ${preferredSet})` : ''}...`
  );

  // Track names not found in the preferred set for a fallback pass
  const setNotFoundNames: string[] = [];
  // Names whose batch never got an answer (throttled/offline). Scryfall did NOT
  // say they don't exist, so they must stay out of the per-name rescue below —
  // otherwise one 429'd batch of 75 becomes 75 single-card searches fired
  // straight into the active cooldown.
  const unanswered = new Set<string>();

  // Use Scryfall's /cards/collection endpoint (up to 75 per request)
  for (let i = 0; i < liveNames.length; i += COLLECTION_BATCH_SIZE) {
    const batch = liveNames.slice(i, i + COLLECTION_BATCH_SIZE);
    const identifiers = preferredSet
      ? batch.map((name) => ({ name, set: preferredSet }))
      : batch.map((name) => ({ name }));

    const data = await postCollection(identifiers);

    if (!data) for (const name of batch) unanswered.add(name);
    else {
      for (const card of data.data) {
        if (!isPlayableCard(card)) continue;
        admitResolvedCard(card, result, preferredSet);
      }
      if (data.not_found.length > 0) {
        if (preferredSet) {
          // Collect not-found names for fallback pass without set constraint
          for (const nf of data.not_found) {
            if (nf.name) setNotFoundNames.push(nf.name);
          }
        } else {
          logger.warn(`[Scryfall] ${data.not_found.length} cards not found in collection batch`);
        }
      }
    }

    done(Math.min(i + COLLECTION_BATCH_SIZE, liveNames.length));
  }

  // Fallback pass: re-fetch cards not found in the preferred set without set constraint
  if (preferredSet && setNotFoundNames.length > 0) {
    logger.debug(
      `[Scryfall] ${setNotFoundNames.length} cards not in set "${preferredSet}", re-fetching without set constraint...`
    );
    for (let i = 0; i < setNotFoundNames.length; i += COLLECTION_BATCH_SIZE) {
      const batch = setNotFoundNames.slice(i, i + COLLECTION_BATCH_SIZE);
      const data = await postCollection(batch.map((name) => ({ name })));
      if (!data) {
        for (const name of batch) unanswered.add(name);
        continue;
      }
      for (const card of data.data) {
        if (!isPlayableCard(card)) continue;
        admitResolvedCard(card, result);
      }
    }
  }

  // Scryfall answers with its own casing; a name asked in another (the lift
  // pools' lowercase keys) is the same card. Unaliased it read as not found and
  // cost one search per name, each on the 500 ms search spacing.
  const byLowerName = new Map([...result].map(([name, card]) => [name.toLowerCase(), card]));
  for (const name of liveNames) {
    const card = !result.has(name) && byLowerName.get(name.toLowerCase());
    if (!card) continue;
    result.set(name, card);
    cardCache.set(cacheKeyFor(name, preferredSet, false, currency), card);
  }

  // Re-fetch cards that came back with no NONFOIL price (e.g. unreleased reprints,
  // or a default printing that's foil-only like a Secret Lair). We gate on
  // `prices.usd` specifically, NOT getCardPrice() — the latter falls back to
  // usd_foil, so a $1 common whose default printing only has a $89 foil price
  // would look "priced" and skip the cheapest-nonfoil re-fetch below.
  // Skip when user specified a preferred set — they want that set's printing, not the cheapest
  // Bounded tail. Both passes below cost ONE request per card, on top
  // of the batched work. At deck scale (~100 names) that's a handful; at
  // COLLECTION scale it's the whole ballgame — cube generation enriches every
  // unique name a player owns (10k+), where a few percent unpriced/unmatched
  // names became 500+ extra single-card requests and got the client 429'd with
  // Scryfall's "use our bulk data" warning. The batched pass already resolved
  // these names' oracle data; the tail only sharpens price and rescues odd
  // spellings, so capping it degrades those two things instead of failing the
  // whole fetch. Raise it only behind bulk data (offline mode already skips
  // this path entirely).
  let followupBudget = FOLLOWUP_REQUEST_BUDGET;

  // Callers resolving a recommendation pool (deck analysis) opt out of the
  // price tail: see GetCardsByNamesOptions.priceTail.
  if (!preferredSet && opts?.priceTail !== false) {
    const noPriceNames = liveNames.filter((name) => {
      const card = result.get(name);
      return card && !card.prices?.usd;
    });
    if (noPriceNames.length > 0) {
      const pass = noPriceNames.slice(0, followupBudget);
      followupBudget -= pass.length;
      logger.debug(
        `[Scryfall] Re-fetching ${pass.length}/${noPriceNames.length} cards with no price for older printings...`
      );
      for (const name of pass) {
        const card = await fetchCardByNameThrottled(name);
        if (card && getCardPrice(card)) {
          cardCache.set(name, card);
          result.set(name, freshCopy(card));
        }
      }
    }
  }

  // For any names not found via collection, try individual fallback
  const notFound = liveNames.filter((name) => !result.has(name) && !unanswered.has(name));
  if (notFound.length > 0) {
    const pass = notFound.slice(0, followupBudget);
    followupBudget -= pass.length;
    logger.debug(
      `[Scryfall] Retrying ${pass.length}/${notFound.length} not-found cards individually...`
    );
    for (const name of pass) {
      const card = await fetchCardByNameThrottled(name);
      if (card) {
        result.set(name, freshCopy(card));
      }
    }
  }

  // Arena-only mode (E271): /cards/collection returns one printing per name
  // and doesn't accept game filters, so the batch above can hand back a
  // printing that isn't on Arena even though the card has one (Command Tower,
  // basics, Impact Tremors, ...). Re-resolve the names that came back
  // non-Arena in chunked OR-searches, and remember the answer under the
  // composite `name|arena` key either way — a card with no Arena printing
  // keeps its batch printing and `notOnArena` rejects it downstream, exactly
  // as before this flag existed.
  if (arenaOnly) {
    const nonArenaNames = uncachedNames.filter((name) => {
      const card = result.get(name);
      return card && !card.games?.includes('arena');
    });
    const arenaCards = await fetchCheapestArenaPrintings(nonArenaNames);
    for (const name of nonArenaNames) {
      const arenaCard = arenaCards.get(name);
      if (arenaCard) result.set(name, freshCopy(arenaCard));
      cardCache.set(cacheKeyFor(name, preferredSet, true), arenaCard ?? result.get(name)!);
    }
    // Cards whose batch-resolved printing is already on Arena: cache under the
    // composite key too, so a later arenaOnly call for the same name is a
    // straight cache hit instead of redoing this whole pass.
    for (const name of uncachedNames) {
      const card = result.get(name);
      if (card?.games?.includes('arena')) {
        cardCache.set(cacheKeyFor(name, preferredSet, true), card);
      }
    }
  }

  if (unanswered.size > 0) opts?.onUnanswered?.();
  logger.debug(`[Scryfall] Batch fetch complete: ${result.size} cards found`);
  return result;
}

export async function getCardsByNames(
  names: string[],
  onProgress?: CardFetchProgress,
  preferredSet?: string,
  opts?: GetCardsByNamesOptions
): Promise<Map<string, ScryfallCard>> {
  return getCardRepository().getCardsByNames(names, onProgress, preferredSet, opts);
}

const UPGRADE_MAX_PAGES = 4; // Extra search pages read for one upgrade batch
const UPGRADE_BATCH_SIZE = 15; // Card names per search query for printing upgrades

/**
 * Offline upgrade: a no-op. The slim payload stores one representative printing
 * per oracle, so we can't upgrade to a specific frame/treatment — cards keep
 * their default printing. Strict mode also degrades to a no-op since we can't
 * reliably detect "no matching printing exists" without the data.
 */
async function offlineUpgradeCardPrintings(): Promise<void> {
  /* intentionally empty — see doc comment */
}

/**
 * Shared detail-extraction for a 400/422 Scryfall response (invalid search
 * syntax) — used by both the up-front filter validation and the batched
 * upgrade-search's own defensive check below. Scryfall's error body carries a
 * human `details` string; falls back to the generic status message when the
 * body isn't JSON.
 */
async function scryfallInvalidQueryMessage(response: Response): Promise<string> {
  let details = '';
  try {
    const body = (await response.json()) as { details?: string };
    details = body.details ?? '';
  } catch {
    // Body wasn't JSON — fall back to the generic status message below.
  }
  return `Your Scryfall filter isn't valid: ${details || scryfallErrorMessage(response.status, response.statusText)}`;
}

/**
 * Up-front syntax validation for a user's scryfallQuery filter — ONE plain,
 * unbatched request, meant to run at the very start of generation before any
 * pool work. LIVE-CONFIRMED the batched upgrade-search's own 400 check
 * (liveUpgradeCardPrintings below) doesn't reliably surface: a live rerun hit
 * a 429 cooldown on that request first, and post-retry the 400 branch never
 * fired — that check only runs once real candidate cards exist to batch
 * against, so a thin/queued/retried run can route around it. This request is
 * independent of any card names or batching, so a syntax error can't hide
 * behind either. The request is scoped to the deck's color identity and
 * Commander legality, and the result's `total_cards` is a ceiling on the
 * pool any fill can draw from: LIVE-CONFIRMED that `garbage((` is a VALID
 * Scryfall query (a name search matching 7 cards), so a syntax check alone
 * shipped a 99-card deck with 98 lands. A filter that matches fewer than
 * MIN_FILTER_POOL usable cards (or none at all, a 404) therefore throws an
 * actionable error too. No-op when the query is empty or the device is
 * offline (a network hiccup here shouldn't block generation; the batched
 * check above still applies).
 */
const MIN_FILTER_POOL = 40;
export async function validateScryfallFilter(
  query: string,
  colorIdentity: string[] = []
): Promise<void> {
  const trimmed = query.trim();
  if (!trimmed) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const scoped = `${trimmed} f:commander id<=${colorIdentity.length > 0 ? colorIdentity.join('') : 'C'}`;
  let response: Response;
  try {
    response = await scryfallRequest(`/cards/search?q=${encodeURIComponent(scoped)}&page=1`);
  } catch {
    // Network/opaque failure — don't block generation on a validation-only
    // request; a genuinely broken connection fails loudly elsewhere.
    return;
  }
  if (response.status === 400 || response.status === 422) {
    throw new Error(await scryfallInvalidQueryMessage(response));
  }
  const tooNarrow = (n: number) =>
    new Error(
      `Your Scryfall filter matches ${n === 0 ? 'no cards' : `only ${n} card${n === 1 ? '' : 's'}`} this deck can use. Loosen or clear it under Customize.`
    );
  if (response.status === 404) throw tooNarrow(0);
  if (!response.ok) return;
  const total = ((await response.json()) as { total_cards?: number }).total_cards ?? 0;
  if (total < MIN_FILTER_POOL) throw tooNarrow(total);
}

// How well a printing's USD price reads: 2 a regular price (what a cap and a budget read
// first), 1 only a foil or etched price (often many times the card's real cost), 0 none.
const usdPriceRank = (card: ScryfallCard): number =>
  card.prices?.usd ? 2 : card.prices?.usd_foil || card.prices?.usd_etched ? 1 : 0;

/**
 * Upgrade card printings in a map to match non-set Scryfall filters (e.g. is:full-art, frame:extendedart).
 * Searches for matching printings in batches and replaces entries in-place.
 * Set-based filters (set:xxx) are stripped since those are handled by getCardsByNames.
 * When strict=true, cards without a matching printing are REMOVED from the map.
 */
async function liveUpgradeCardPrintingsResolve(
  cards: Map<string, ScryfallCard>,
  scryfallQuery: string,
  strict: boolean = false
): Promise<void> {
  if (!scryfallQuery) return;

  // Strip only the one required set (getCardsByNames' preferredSet already
  // handled it). Negated or OR'd set terms have no preferredSet, so they go to
  // Scryfall as written and it applies them.
  const filters = stripRequiredSetTerm(scryfallQuery);
  if (!filters) return;

  // Collect card names, using front-face name for DFCs in search queries
  const entries: { searchName: string; mapKey: string }[] = [];
  for (const [key, card] of cards) {
    const searchName = frontFaceName(card.name);
    entries.push({ searchName, mapKey: key });
  }

  if (entries.length === 0) return;

  logger.debug(
    `[Scryfall] Upgrading printings for ${entries.length} cards with filters: ${filters}${strict ? ' (strict)' : ''}`
  );
  const cacheKeyPrefix = `upgrade|${filters}|`;
  await primeFromDisk(entries.map((e) => `${cacheKeyPrefix}${e.searchName}`));
  let upgraded = 0;
  const matchedKeys = new Set<string>();

  for (let i = 0; i < entries.length; i += UPGRADE_BATCH_SIZE) {
    const batch = entries.slice(i, i + UPGRADE_BATCH_SIZE);

    // Check cache first and separate cached vs uncached
    const uncached: typeof batch = [];
    for (const entry of batch) {
      const cached = cardCache.get(`${cacheKeyPrefix}${entry.searchName}`);
      if (cached) {
        cards.set(entry.mapKey, freshCopy(cached));
        matchedKeys.add(entry.mapKey);
        upgraded++;
      } else {
        uncached.push(entry);
      }
    }

    if (uncached.length === 0) continue;

    // Build OR query: (!"Card1" OR !"Card2" OR ...) <filters>
    const nameQuery = uncached.map((e) => `!"${e.searchName}"`).join(' OR ');
    const fullQuery = `(${nameQuery}) ${filters}`;
    const encodedQuery = encodeURIComponent(fullQuery);

    let response: Response;
    try {
      response = await scryfallRequest(
        `/cards/search?q=${encodedQuery}&unique=prints&order=released&dir=desc`
      );
    } catch {
      // Network/opaque failure — skip this batch, cards keep their default printings.
      continue;
    }

    // A malformed scryfallQuery (invalid search syntax) must fail the whole
    // generation loudly. Treating a 400/422 the same as a 404 "no matching
    // printings" used to skip it silently, and strict mode (both call sites in
    // deckGenerator.ts pass strict=true) then removed every single card from
    // the map — shipping a 98%-basic-lands deck with no explanation
    // (LIVE-CONFIRMED). 404 stays the legitimate "no matches" case below. This
    // is a second line of defense — validateScryfallFilter above is the
    // primary, unbatched check run before any pool work.
    if (response.status === 400 || response.status === 422) {
      throw new Error(await scryfallInvalidQueryMessage(response));
    }

    try {
      if (response.ok) {
        const data = normalizeCardImages(await response.json()) as ScryfallSearchResponse;
        // Build a name -> first matching card map (most recent printing first due to order=released desc).
        // Skip art-series and other non-playable layouts — `unique=prints` includes them,
        // and they often match treatment filters like is:full-art / frame:extendedart.
        const matchMap = new Map<string, ScryfallCard>();
        const addMatches = (list: ScryfallCard[]) => {
          // E527: an art filter often matches a reversible SLD printing; seat the card it prints.
          for (const card of list.map(resolveReversiblePrinting)) {
            if (!isPlayableCard(card)) continue;
            const frontName = frontFaceName(card.name);
            const held = matchMap.get(card.name) ?? matchMap.get(frontName);
            // Newest printing wins, except that a better-priced one beats it: a wide
            // filter (-set:cmm) reaches the newest promo and Secret Lair printings
            // first, which carry no USD price, so the deck read as cheap and the cap
            // check could not see what the card costs.
            if (held && usdPriceRank(card) <= usdPriceRank(held)) continue;
            matchMap.set(card.name, card);
            if (frontName !== card.name) matchMap.set(frontName, card);
          }
        };
        addMatches(data.data);
        // A wide filter (-set:cmm, f:commander) matches every printing of every name,
        // so one 175-card page can end before the batch's later cards appear, and
        // strict mode would then drop them. Read on while a name is still unmatched.
        const unmatched = () =>
          uncached.some(
            (e) => !matchMap.has(e.searchName) && !matchMap.has(cards.get(e.mapKey)?.name ?? '')
          );
        let more = data.has_more === true;
        for (let page = 2; more && page <= UPGRADE_MAX_PAGES && unmatched(); page++) {
          try {
            const next = await scryfallRequest(
              `/cards/search?q=${encodedQuery}&unique=prints&order=released&dir=desc&page=${page}`
            );
            if (!next.ok) break;
            const nextData = normalizeCardImages(await next.json()) as ScryfallSearchResponse;
            addMatches(nextData.data);
            more = nextData.has_more === true;
          } catch {
            break;
          }
        }

        // Replace matching cards in the result map and cache them
        for (const entry of uncached) {
          const match =
            matchMap.get(entry.searchName) ?? matchMap.get(cards.get(entry.mapKey)?.name ?? '');
          if (match) {
            cardCache.set(`${cacheKeyPrefix}${entry.searchName}`, match);
            cards.set(entry.mapKey, freshCopy(match));
            matchedKeys.add(entry.mapKey);
            // Also update front-face key if it exists
            if (match.name.includes(' // ')) {
              const frontFace = frontFaceName(match.name);
              if (cards.has(frontFace)) {
                cards.set(frontFace, freshCopy(match));
                matchedKeys.add(frontFace);
              }
            }
            upgraded++;
          }
        }
      }
      // 404 = no results for this batch, not an error — just means no matching printings
    } catch {
      // Search failed, skip this batch — cards keep their default printings
    }
  }

  // In strict mode, remove cards that had no matching printing
  if (strict) {
    const removed: string[] = [];
    for (const entry of entries) {
      if (!matchedKeys.has(entry.mapKey)) {
        cards.delete(entry.mapKey);
        removed.push(entry.searchName);
      }
    }
    if (removed.length > 0) {
      logger.debug(
        `[Scryfall] Strict filter removed ${removed.length} cards with no "${filters}" printing`
      );
    }
  }

  if (upgraded > 0) {
    logger.debug(`[Scryfall] Upgraded ${upgraded}/${entries.length} cards to match "${filters}"`);
  }
}

async function liveGetCardsByNames(
  ...args: Parameters<typeof liveGetCardsByNamesResolve>
): ReturnType<typeof liveGetCardsByNamesResolve> {
  const result = await liveGetCardsByNamesResolve(...args);
  // Only a set pin can land a card on an unpriced printing (and cube scale must not pay a search).
  if (args[2]) await priceUnpricedFromOtherPrintings(result, getCardPrice);
  return result;
}

async function liveUpgradeCardPrintings(
  ...args: Parameters<typeof liveUpgradeCardPrintingsResolve>
): Promise<void> {
  await liveUpgradeCardPrintingsResolve(...args);
  if (args[1]) await priceUnpricedFromOtherPrintings(args[0], getCardPrice);
}

export async function upgradeCardPrintings(
  cards: Map<string, ScryfallCard>,
  scryfallQuery: string,
  strict: boolean = false
): Promise<void> {
  return getCardRepository().upgradeCardPrintings(cards, scryfallQuery, strict);
}

/**
 * Pre-cache basic lands for faster deck generation.
 * Call this once at the start of deck generation.
 */
export async function prefetchBasicLands(arenaOnly = false): Promise<void> {
  const basicLands = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes'];

  // Check if already cached (under the same composite key getCachedCard reads).
  await primeFromDisk(basicLands.map((name) => cacheKeyFor(name, undefined, arenaOnly)));
  const uncached = basicLands.filter(
    (name) => !memoryCache.has(cacheKeyFor(name, undefined, arenaOnly))
  );
  if (uncached.length === 0) return;

  await getCardsByNames(uncached, undefined, undefined, { arenaOnly });
}

/**
 * Get a cached card if available (for basic lands). Pass `arenaOnly` to read
 * the Arena-preferred cache entry rather than the plain cheapest-paper one
 * (E271) — they're cached under different composite keys so one can't shadow
 * the other.
 */
export function getCachedCard(name: string, arenaOnly = false): ScryfallCard | undefined {
  const cached = cardCache.get(cacheKeyFor(name, undefined, arenaOnly));
  return cached ? freshCopy(cached) : undefined;
}

export async function getGameChangerNames(): Promise<Set<string>> {
  return getCardRepository().getGameChangerNames();
}

/**
 * The Game Changer list without waiting on the network (E1039): the in-memory list, else
 * the last complete live list this browser saw, else the hardcoded one. A list that is not
 * fresh is refreshed in the background. For callers that must not queue behind other
 * Scryfall requests (Coach's objective); the rest await `getGameChangerNames`.
 */
export function getGameChangerNamesNow(): Set<string> {
  const { known, fresh } = peekGameChangerNames();
  if (!fresh) void getGameChangerNames().catch(() => undefined);
  return known;
}

// Cached ban list results by format
const banListCache = new Map<string, { names: string[]; timestamp: number }>();
const BAN_CACHE_TTL = 60 * 60 * 1000; // 1 hour

/**
 * Live fetch of all cards banned in a given format, paginated.
 */
const banListInflight = new Map<string, Promise<string[]>>();
function liveGetBanList(format: string): Promise<string[]> {
  const cached = banListCache.get(format);
  if (cached && Date.now() - cached.timestamp < BAN_CACHE_TTL) {
    return Promise.resolve(cached.names);
  }
  // Several hooks on one deck page ask at once: share the request, or each one
  // takes a 500 ms search slot ahead of the analysis' own lookups.
  let pending = banListInflight.get(format);
  if (!pending) {
    pending = fetchBanList(format).finally(() => banListInflight.delete(format));
    banListInflight.set(format, pending);
  }
  return pending;
}

async function fetchBanList(format: string): Promise<string[]> {
  const names: string[] = [];
  let page = 1;
  let hasMore = true;

  while (hasMore) {
    try {
      const response = await scryfallFetch<ScryfallSearchResponse>(
        `/cards/search?q=${encodeURIComponent(`banned:${format}`)}&unique=cards&order=name&page=${page}`
      );
      for (const card of response.data) {
        names.push(card.name);
      }
      hasMore = response.has_more;
      page++;
    } catch {
      break;
    }
  }

  banListCache.set(format, { names, timestamp: Date.now() });
  return names;
}

/**
 * Offline ban list: walk the local oracle store and pluck rows where the
 * format's legality is "banned". Single pass, no pagination.
 */
async function offlineGetBanList(format: string): Promise<string[]> {
  const cached = banListCache.get(format);
  if (cached && Date.now() - cached.timestamp < BAN_CACHE_TTL) {
    return cached.names;
  }
  const resp = await offlineSearchCards(`banned:${format}`, {
    skipFormatFilter: true,
    skipColorFilter: true,
    order: 'name',
  });
  const names = resp.data.map((c) => c.name);
  banListCache.set(format, { names, timestamp: Date.now() });
  return names;
}

/**
 * Fetch all cards banned in a given format.
 */
export async function getBanList(format: string): Promise<string[]> {
  return getCardRepository().getBanList(format);
}

async function liveAutocompleteCardName(query: string): Promise<string[]> {
  if (!query.trim() || query.length < 2) return [];
  const encodedQuery = encodeURIComponent(query);
  const response = await scryfallFetch<{ data: string[] }>(`/cards/autocomplete?q=${encodedQuery}`);
  return response.data;
}

/**
 * Offline autocomplete: local prefix-and-contains match against the oracle
 * store. Prefixes rank above substring hits, capped at 20 so the dropdown
 * stays tight.
 */
async function offlineAutocompleteCardName(query: string): Promise<string[]> {
  if (!query.trim() || query.length < 2) return [];
  const lower = query.toLowerCase();
  const resp = await offlineSearchCards(lower, {
    skipFormatFilter: true,
    skipColorFilter: true,
    order: 'name',
  });
  const prefix: string[] = [];
  const contains: string[] = [];
  for (const card of resp.data) {
    const lc = card.name.toLowerCase();
    if (lc.startsWith(lower)) prefix.push(card.name);
    else if (lc.includes(lower)) contains.push(card.name);
    if (prefix.length >= 20) break;
  }
  return [...prefix, ...contains].slice(0, 20);
}

export async function autocompleteCardName(query: string): Promise<string[]> {
  return getCardRepository().autocompleteCardName(query);
}

// Helper to get image URL with fallback for double-faced cards
export function getCardImageUrl(
  card: ScryfallCard,
  size: 'small' | 'normal' | 'large' = 'normal'
): string {
  if (card.image_uris) {
    return card.image_uris[size];
  }

  // Double-faced card - use front face
  if (card.card_faces && card.card_faces[0]?.image_uris) {
    return card.card_faces[0].image_uris[size];
  }

  // Fallback placeholder
  return 'https://cards.scryfall.io/grid/front/0/0/00000000-0000-0000-0000-000000000000.webp';
}

/**
 * Get the best available USD price for a card.
 * Falls back through: usd → usd_foil → usd_etched → eur → eur_foil
 * Returns the price string or null if no price is available.
 */
// Non-snow basics only — deliberately NOT the canonical land-identity set in
// lib/collection/allocations. Snow-Covered basics carry a real market price, so they must
// fall through to their actual `prices`, not the $0.05 basic floor below.
const ZERO_PRICE_BASICS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);

export function getCardPrice(card: ScryfallCard, currency: 'USD' | 'EUR' = 'USD'): string | null {
  if (ZERO_PRICE_BASICS.has(card.name)) return '0.05';
  const p = card.prices;
  if (currency === 'EUR')
    return p?.eur || p?.eur_foil || p?.usd || p?.usd_foil || p?.usd_etched || null;
  return p?.usd || p?.usd_foil || p?.usd_etched || p?.eur || p?.eur_foil || null;
}

// Get the front face type_line for a card.
// MDFCs have type_line like "Instant // Land" — this returns only "Instant" (the front face).
export function getFrontFaceTypeLine(card: ScryfallCard): string {
  if (card.card_faces && card.card_faces.length >= 2 && card.card_faces[0]?.type_line) {
    return card.card_faces[0].type_line;
  }
  return card.type_line || '';
}

// Check if a card is double-faced (has separate face images)
export function isDoubleFacedCard(card: ScryfallCard): boolean {
  return (
    !card.image_uris &&
    !!card.card_faces &&
    card.card_faces.length >= 2 &&
    !!card.card_faces[0]?.image_uris &&
    !!card.card_faces[1]?.image_uris
  );
}

// Check if a card is a Modal Double-Faced Card with a land on the back face.
// Spell/land MDFCs like "Jwari Disruption // Jwari Ruins" (Instant // Land) can be
// played as either face from hand — they're effectively spells that double as lands.
// Excludes: pathway lands (Land // Land), transform DFCs, split cards.
export function isMdfcLand(card: ScryfallCard): boolean {
  if (!card.card_faces || card.card_faces.length < 2) return false;
  // Primary check: use layout field from Scryfall API
  if (card.layout && card.layout !== 'modal_dfc') return false;
  // Fallback for missing layout: require combined type_line pattern
  if (!card.layout && !card.type_line?.includes(' // ')) return false;
  const frontType = card.card_faces[0].type_line?.toLowerCase() ?? '';
  const backType = card.card_faces[1].type_line?.toLowerCase() ?? '';
  return !frontType.includes('land') && backType.includes('land');
}

// The 5 Kamigawa: Neon Dynasty channel lands — legendary lands with Channel abilities.
// These are format staples: lands that double as spells via discard, with no downside.
export const CHANNEL_LANDS: Record<string, string> = {
  'Boseiju, Who Endures': 'G',
  'Otawara, Soaring City': 'U',
  'Eiganjo, Seat of the Empire': 'W',
  'Takenuma, Abandoned Mire': 'B',
  'Sokenzan, Crucible of Defiance': 'R',
};

/** Check if a card is one of the 5 Kamigawa channel lands. */
export function isChannelLand(card: ScryfallCard): boolean {
  return card.name in CHANNEL_LANDS;
}

// Get back face image URL for a double-faced card
export function getCardBackFaceUrl(
  card: ScryfallCard,
  size: 'small' | 'normal' | 'large' = 'normal'
): string | null {
  if (!isDoubleFacedCard(card)) return null;
  return card.card_faces![1].image_uris![size] ?? null;
}

/**
 * Search for valid partner commanders based on the primary commander's partner type
 */
export async function searchValidPartners(
  commander: ScryfallCard,
  searchQuery = ''
): Promise<ScryfallCard[]> {
  const partnerType = getPartnerType(commander);

  if (partnerType === 'none') {
    return [];
  }

  let query: string;

  switch (partnerType) {
    case 'partner':
      // Generic Partner - find other commanders with Partner keyword
      // Exclude "Partner with X" and "Friends forever" (Scryfall lumps them all under keyword:partner)
      query = `is:commander f:commander keyword:partner -o:"Partner with" -o:"Friends forever"`;
      break;

    case 'partner-with': {
      // Partner with X - fetch the specific card
      const partnerName = getPartnerWithName(commander);
      if (!partnerName) return [];
      try {
        const partner = await getCardByName(partnerName);
        return partner ? [partner] : [];
      } catch {
        return [];
      }
    }

    case 'friends-forever':
      // Friends forever - find other commanders with Friends forever in oracle text
      // Scryfall returns keyword:Partner for these, so we must use oracle text search
      query = `is:commander f:commander o:"Friends forever"`;
      break;

    case 'partner-variant':
      // A named variant (Survivors, Father & son, ...): the other cards that
      // print the same variant. The pairing filter below keeps only those.
      query = `is:commander f:commander keyword:partner o:"${getPartnerVariant(commander)}"`;
      break;

    case 'choose-background':
      // Choose a Background - find Background enchantments
      query = `t:background`;
      break;

    case 'background':
      // Background - find commanders with "Choose a Background"
      query = `is:commander f:commander o:"Choose a Background"`;
      break;

    case 'doctors-companion':
      // Doctor's Companion - find Doctor creatures that are commanders
      query = `is:commander f:commander t:doctor`;
      break;

    case 'doctor':
      // Doctor - find creatures with Doctor's companion keyword
      query = `is:commander f:commander keyword:"Doctor's companion"`;
      break;

    default:
      return [];
  }

  // Add user search query if provided (normalized like every other live
  // search box, so a mobile-keyboard "t: elf" works here too).
  if (searchQuery.trim()) {
    query = `${query} ${normalizeScryfallQuery(searchQuery)}`;
  }

  try {
    const encodedQuery = encodeURIComponent(query);
    const response = await scryfallFetch<ScryfallSearchResponse>(
      `/cards/search?q=${encodedQuery}&order=edhrec`
    );

    // Only the cards the partner rules pair with this commander: a broad
    // query (keyword:partner also matches every Partner variant) never offers
    // a pairing the deck's own legality check would then flag. This also
    // drops the commander itself.
    return response.data.filter((card) => areValidPartners(commander, card));
  } catch {
    return [];
  }
}

// Word-to-number mapping for parsing "up to seven" style caps
const WORD_TO_NUMBER: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};

// Cached result so we only query Scryfall once per session
let multiCopyCardsCache: Map<string, number | null> | null = null;

/** Parse a copy-limit phrase from oracle text into a map entry. */
function recordMultiCopy(result: Map<string, number | null>, name: string, oracleText: string) {
  const oracle = oracleText.toLowerCase();
  // "a deck can have any number of cards named X" → unlimited
  if (oracle.includes('any number of cards named')) {
    result.set(name, null);
    return;
  }
  // "a deck can have up to seven cards named X" → parse the number
  const capMatch = oracle.match(/a deck can have up to (\w+) cards named/);
  if (capMatch) {
    const num = WORD_TO_NUMBER[capMatch[1]] ?? parseInt(capMatch[1], 10);
    result.set(name, isNaN(num) ? null : num);
  }
}

async function liveFetchMultiCopyCardNames(): Promise<Map<string, number | null>> {
  if (multiCopyCardsCache) return multiCopyCardsCache;
  const result = new Map<string, number | null>();
  try {
    const encodedQuery = encodeURIComponent('o:"a deck can have" f:commander');
    const response = await scryfallFetch<ScryfallSearchResponse>(
      `/cards/search?q=${encodedQuery}&unique=cards`
    );
    for (const card of response.data) {
      recordMultiCopy(
        result,
        card.name,
        card.oracle_text || card.card_faces?.[0]?.oracle_text || ''
      );
    }
  } catch (error) {
    logger.warn('[Scryfall] Failed to fetch multi-copy card list:', error);
  }
  multiCopyCardsCache = result;
  return result;
}

async function offlineFetchMultiCopyCardNames(): Promise<Map<string, number | null>> {
  if (multiCopyCardsCache) return multiCopyCardsCache;
  const result = new Map<string, number | null>();
  const resp = await offlineSearchCards('o:"a deck can have"', { skipColorFilter: true });
  for (const card of resp.data) {
    recordMultiCopy(result, card.name, card.oracle_text || card.card_faces?.[0]?.oracle_text || '');
  }
  multiCopyCardsCache = result;
  return result;
}

/**
 * Fetches all cards with "a deck can have any number/up to N" oracle text.
 * Returns a map of card name → maxCopies (null = unlimited).
 * Results are cached for the session — only one lookup ever made.
 */
export async function fetchMultiCopyCardNames(): Promise<Map<string, number | null>> {
  return getCardRepository().fetchMultiCopyCardNames();
}

// ─────────────────────────────────────────────────────────────────────────────
// Repository assembly — the ONLY live/offline fork
//
// Every exported card-fetch function above delegates to `getCardRepository()`.
// That function is the single point where the live-vs-offline decision is made,
// replacing what used to be an `if (offlineActive())` branch inside each
// function (where a fix applied to one branch reliably missed the other — see
// the art-series leak). Both implementations satisfy `CardRepository` and are
// held to one shared contract test.
// ─────────────────────────────────────────────────────────────────────────────

/** Live implementation — hits the Scryfall API. */
export const liveCardRepository: CardRepository = {
  searchCommanders: liveSearchCommanders,
  searchCards: liveSearchCards,
  getCardByName: liveGetCardByName,
  getCardsByNames: liveGetCardsByNames,
  upgradeCardPrintings: liveUpgradeCardPrintings,
  getGameChangerNames: liveGetGameChangerNames,
  getBanList: liveGetBanList,
  autocompleteCardName: liveAutocompleteCardName,
  fetchMultiCopyCardNames: liveFetchMultiCopyCardNames,
};

/** Offline implementation — reads the local IndexedDB oracle store. */
export const offlineCardRepository: CardRepository = {
  searchCommanders: offlineSearchCommanders,
  searchCards: offlineSearchCardsImpl,
  getCardByName: offlineGetCardByNameImpl,
  getCardsByNames: offlineGetCardsByNamesImpl,
  upgradeCardPrintings: offlineUpgradeCardPrintings,
  getGameChangerNames: offlineGetGameChangerNames,
  getBanList: offlineGetBanList,
  autocompleteCardName: offlineAutocompleteCardName,
  fetchMultiCopyCardNames: offlineFetchMultiCopyCardNames,
};

/**
 * Wrap a repository so non-playable layouts (art cards, tokens, emblems, ...)
 * can never escape *any* card-returning method. This is the single enforcement
 * point for `isPlayableCard` — applied identically to both implementations, so
 * a filter can no longer be half-applied to one path. Methods that return
 * names/strings rather than card objects pass through untouched.
 */
export function withPlayableFilter(repo: CardRepository): CardRepository {
  return {
    getGameChangerNames: repo.getGameChangerNames,
    getBanList: repo.getBanList,
    autocompleteCardName: repo.autocompleteCardName,
    fetchMultiCopyCardNames: repo.fetchMultiCopyCardNames,

    async searchCommanders(query) {
      return (await repo.searchCommanders(query)).filter(isPlayableCard);
    },
    async searchCards(query, colorIdentity, options) {
      const res = await repo.searchCards(query, colorIdentity, options);
      return { ...res, data: res.data.filter(isPlayableCard) };
    },
    async getCardByName(name, arenaOnly) {
      const card = await repo.getCardByName(name, arenaOnly);
      if (!isPlayableCard(card)) {
        throw new Error(`That printing of ${name} can't be played. Try another printing.`);
      }
      return card;
    },
    async getCardsByNames(names, onProgress, preferredSet, opts) {
      const map = await repo.getCardsByNames(names, onProgress, preferredSet, opts);
      for (const [key, card] of map) {
        if (!isPlayableCard(card)) map.delete(key);
      }
      return map;
    },
    async upgradeCardPrintings(cards, scryfallQuery, strict) {
      await repo.upgradeCardPrintings(cards, scryfallQuery, strict);
      for (const [key, card] of cards) {
        if (!isPlayableCard(card)) cards.delete(key);
      }
    },
  };
}

let wrappedLive: CardRepository | null = null;
let wrappedOffline: CardRepository | null = null;

/**
 * The single live/offline fork. Returns the playable-filtered repository for
 * the current mode. Selection is per-call because offline data can finish
 * downloading mid-session; the wrapped repos are memoized so the wrapper isn't
 * rebuilt on every card fetch.
 */
// When set, every card fetch routes to the live API regardless of offline-bundle
// availability. The alternative generators (oracle-role / art-theme / historical)
// use Scryfall operators the offline query parser can't evaluate (otag:, arttag:,
// year<=) — on a device with the offline bundle downloaded, routing those searches
// offline would silently return the wrong cards. The generator sets this for the
// duration of a non-EDHREC build and clears it in a finally. The deck editor's
// printing actions set it too: the slim offline payload keeps one printing per
// oracle, so a cheapest or exact printing has to come from the live path.
// A depth, not a flag: a build and a printing lookup can overlap, and the first
// to finish must not hand the other back to offline data mid-flight.
let forceLiveDepth = 0;
export function setForceLiveSearch(value: boolean): void {
  forceLiveDepth = Math.max(0, forceLiveDepth + (value ? 1 : -1));
}

export function getCardRepository(): CardRepository {
  if (offlineActive() && forceLiveDepth === 0) {
    wrappedOffline ??= withPlayableFilter(offlineCardRepository);
    return wrappedOffline;
  }
  wrappedLive ??= withPlayableFilter(liveCardRepository);
  return wrappedLive;
}

/** Cap an offline IDB read: while the bulk cache is mid-ingest the store is
 *  write-locked and a read can *stall* (not throw) for a long time, which would
 *  hang any awaiter (e.g. the carousel's resolve → an infinite spinner). Past
 *  this many ms we abandon the offline read and fall through to the live path. */
const OFFLINE_READ_TIMEOUT_MS = 3000;

/** Reject `p` if it hasn't settled within `ms` — used to bound a possibly-stalled
 *  offline read so resolution can fall back to live instead of hanging forever. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    // Cleared as soon as `p` settles — an uncleared timer here used to sit in
    // the event loop for the full `ms` even after the race was long decided,
    // outliving whatever test (or request) triggered the read.
    const timer = setTimeout(() => reject(new Error('offline-read-timeout')), ms);
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Resolve a card by name offline-first, with a live fallback — and never throw.
 *
 * The offline oracle store can be *incomplete* (first-run bulk download still in
 * flight) or simply not carry a given name (the slim payload keeps one printing
 * per oracle), in which case the offline path throws — OR, while the bulk cache
 * is ingesting, an offline read can *stall* under the write lock. Both cases are
 * handled: the offline read is time-capped, and on miss/throw/timeout — when the
 * device is online — we retry the lookup against the live Scryfall API. This keeps
 * name-only consumers (chiefly the card-preview carousel, which re-resolves thin
 * EDHREC/synergy rows by name) from dead-ending or hanging on a card the offline
 * store can't (yet) resolve. Returns null only when both paths miss, so callers
 * can surface one "couldn't load" affordance instead of catching throws.
 *
 * When offline mode is inactive the primary path already IS live, so a miss is
 * terminal (no pointless second live call, no timeout needed).
 */
export async function getCardByNameResilient(
  name: string,
  offlineTimeoutMs = OFFLINE_READ_TIMEOUT_MS
): Promise<ScryfallCard | null> {
  const offline = offlineActive();
  try {
    const primary = getCardRepository().getCardByName(name);
    return await (offline ? withTimeout(primary, offlineTimeoutMs) : primary);
  } catch {
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (offline && online) {
      try {
        wrappedLive ??= withPlayableFilter(liveCardRepository);
        return await wrappedLive.getCardByName(name);
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * The exact printing when it can be had, else the resilient name path. Flavor
 * text differs per printing, so the card detail pane asks for the copy the user
 * is looking at; offline has no by-printing index, and an id Scryfall no longer
 * knows degrades to the representative printing instead of an empty pane.
 */
export async function getPrintingResilient(
  scryfallId: string | undefined,
  name: string
): Promise<ScryfallCard | null> {
  // Our bulk dump first, then Scryfall; empty offline or for an unknown id.
  const printing = scryfallId ? (await getCardsByIds([scryfallId])).get(scryfallId) : undefined;
  return printing ?? getCardByNameResilient(name);
}
