/**
 * Scryfall's full set list (~800 sets, small payload). The last good list is
 * served at once, from memory or from the SQLite card cache after a restart,
 * and refreshed in the background once it is older than the TTL. Only a
 * process that has never held a list waits on Scryfall, and only briefly.
 */

import {
  SCRYFALL_FETCH_TIMEOUT_MS,
  SCRYFALL_PAGED_FETCH_TIMEOUT_MS,
  SCRYFALL_USER_AGENT,
} from './scryfall';
import { getScryfallCache } from './scryfall-cache';
import { logger } from './logger';
import { normalizeImageUris } from '@spellcontrol/deck-metrics';

interface ScryfallSet {
  code: string;
  name: string;
  icon_svg_uri: string;
  released_at?: string;
  card_count?: number;
}

interface ScryfallSetsResponse {
  object: 'list';
  data: ScryfallSet[];
}

export interface SetSummary {
  code: string;
  name: string;
  iconSvgUri: string;
  releasedAt: string;
  /** Number of cards in the set per Scryfall — the set-completion denominator. */
  cardCount: number;
}

export type SetMap = Record<string, SetSummary>;

const TTL_MS = 24 * 60 * 60 * 1000;
const SCRYFALL_SETS_URL = 'https://api.scryfall.com/sets';

/** After a failed refresh, how long before Scryfall is asked again. */
const SET_LIST_RETRY_MS = 60_000;
/** The longest a read waits when no list has ever been loaded. */
const SET_LIST_COLD_WAIT_MS = 3_000;

let cached: { at: number; map: SetMap } | null = null;
let inFlight: Promise<SetMap> | null = null;
let retryAt = 0;

/**
 * Rejects only when no list has ever been loaded and Scryfall does not answer
 * within {@link SET_LIST_COLD_WAIT_MS}. The request itself keeps going, so a
 * slow answer is there for the next caller.
 */
export async function getSetMap(): Promise<SetMap> {
  cached ??= loadStoredSetMap();
  if (cached) {
    // The catch is for the unhandled rejection; refreshSetMap already logged.
    if (Date.now() - cached.at >= TTL_MS) refreshSetMap()?.catch(() => {});
    return cached.map;
  }
  const pending = refreshSetMap();
  if (!pending) throw new Error('The set list is unavailable.');
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('Timed out waiting for the set list.')),
      SET_LIST_COLD_WAIT_MS
    );
  });
  return Promise.race([pending, deadline]).finally(() => clearTimeout(timer));
}

/** The one refresh in flight, a new one, or null while backing off. */
function refreshSetMap(): Promise<SetMap> | null {
  if (inFlight) return inFlight;
  if (Date.now() < retryAt) return null;
  inFlight = fetchSetMap()
    .then((map) => {
      cached = { at: Date.now(), map };
      storeSetMap(cached);
      return map;
    })
    .catch((err: unknown) => {
      retryAt = Date.now() + SET_LIST_RETRY_MS;
      logger.warn('[sets] set list refresh failed:', err);
      throw err;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

function loadStoredSetMap(): { at: number; map: SetMap } | null {
  try {
    const row = getScryfallCache().getSetList();
    return row ? { at: row.cachedAt, map: JSON.parse(row.data) as SetMap } : null;
  } catch (err) {
    logger.warn('[sets] could not read the stored set list:', err);
    return null;
  }
}

function storeSetMap({ at, map }: { at: number; map: SetMap }): void {
  try {
    getScryfallCache().setSetList(JSON.stringify(map), at);
  } catch (err) {
    logger.warn('[sets] could not store the set list:', err);
  }
}

async function fetchSetMap(): Promise<SetMap> {
  const response = await fetch(SCRYFALL_SETS_URL, {
    headers: {
      Accept: 'application/json',
      'User-Agent': SCRYFALL_USER_AGENT,
    },
    signal: AbortSignal.timeout(SCRYFALL_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Scryfall /sets returned HTTP ${response.status}`);
  }
  const json = (await response.json()) as ScryfallSetsResponse;
  // An empty list is a broken answer: never let it replace the last good one.
  if (!json.data?.length) throw new Error('Scryfall /sets returned no sets');
  const map: SetMap = {};
  for (const s of json.data) {
    const code = s.code.toUpperCase();
    map[code] = {
      code,
      name: s.name,
      iconSvgUri: s.icon_svg_uri,
      releasedAt: s.released_at ?? '',
      cardCount: s.card_count ?? 0,
    };
  }
  return map;
}

/**
 * Full card list of one set (every printing/variation, collector-number order),
 * trimmed to the Scryfall fields the frontend's tiles + add-to-collection flow
 * consume. Cached in memory per set code, same TTL policy as the set map.
 */

// Scryfall-shaped subset — field names stay snake_case so the frontend can
// treat rows as ScryfallCard without a mapping layer.
/** Legacy JPEG-era names (filled from the WebP keys) plus the WebP keys. */
export interface SetImageUris {
  small?: string;
  normal?: string;
  large?: string;
  thumb?: string;
  grid?: string;
  display?: string;
}

export interface SetCard {
  id: string;
  oracle_id?: string;
  name: string;
  set: string;
  set_name?: string;
  collector_number: string;
  rarity?: string;
  layout?: string;
  cmc?: number;
  type_line?: string;
  mana_cost?: string;
  oracle_text?: string;
  colors?: string[];
  color_identity?: string[];
  edhrec_rank?: number;
  finishes?: string[];
  promo_types?: string[];
  frame_effects?: string[];
  full_art?: boolean;
  border_color?: string;
  legalities?: Record<string, string>;
  prices?: { usd?: string | null; usd_foil?: string | null; usd_etched?: string | null };
  image_uris?: SetImageUris;
  card_faces?: Array<{
    name?: string;
    type_line?: string;
    mana_cost?: string;
    oracle_text?: string;
    colors?: string[];
    image_uris?: SetImageUris;
  }>;
}

export class SetNotFoundError extends Error {}

const SCRYFALL_SEARCH_URL = 'https://api.scryfall.com/cards/search';
// Safety valve on next_page loops — 30 pages × 175 cards covers even Secret
// Lair Drop, the largest single set code.
const MAX_SET_PAGES = 30;
// Unbounded per-code cache; sets are a few hundred KB each and only
// visited codes cache — add LRU eviction if backend memory ever matters.
const setCardsCache = new Map<string, { at: number; cards: SetCard[] }>();
const setCardsInFlight = new Map<string, Promise<SetCard[]>>();

function trimImageUris(raw?: SetCard['image_uris']): SetCard['image_uris'] | undefined {
  if (!raw) return undefined;
  // Legacy keys filled from the WebP ones (Scryfall drops the JPEG keys on
  // 2027-01-01) and the WebP keys kept alongside.
  const u = normalizeImageUris(raw);
  return {
    small: u.small,
    normal: u.normal,
    large: u.large,
    thumb: u.thumb,
    grid: u.grid,
    display: u.display,
  };
}

function trimSetCard(raw: SetCard): SetCard {
  return {
    id: raw.id,
    oracle_id: raw.oracle_id,
    name: raw.name,
    set: raw.set,
    set_name: raw.set_name,
    collector_number: raw.collector_number,
    rarity: raw.rarity,
    layout: raw.layout,
    cmc: raw.cmc,
    type_line: raw.type_line,
    mana_cost: raw.mana_cost,
    oracle_text: raw.oracle_text,
    colors: raw.colors,
    color_identity: raw.color_identity,
    edhrec_rank: raw.edhrec_rank,
    finishes: raw.finishes,
    promo_types: raw.promo_types,
    frame_effects: raw.frame_effects,
    full_art: raw.full_art,
    border_color: raw.border_color,
    legalities: raw.legalities,
    prices: raw.prices
      ? { usd: raw.prices.usd, usd_foil: raw.prices.usd_foil, usd_etched: raw.prices.usd_etched }
      : undefined,
    image_uris: trimImageUris(raw.image_uris),
    card_faces: raw.card_faces?.map((f) => ({
      name: f.name,
      type_line: f.type_line,
      mana_cost: f.mana_cost,
      oracle_text: f.oracle_text,
      colors: f.colors,
      image_uris: trimImageUris(f.image_uris),
    })),
  };
}

export async function getSetCards(code: string): Promise<SetCard[]> {
  const key = code.toLowerCase();
  const hit = setCardsCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.cards;
  const inFlight = setCardsInFlight.get(key);
  if (inFlight) return inFlight;

  const p = fetchSetCards(key)
    .then((cards) => {
      setCardsCache.set(key, { at: Date.now(), cards });
      return cards;
    })
    .finally(() => {
      setCardsInFlight.delete(key);
    });
  setCardsInFlight.set(key, p);
  return p;
}

async function fetchSetCards(code: string): Promise<SetCard[]> {
  // include_extras + include_variations so the list length matches the set's
  // card_count (alt-art variants, borderless etc. are part of the checklist).
  const params = new URLSearchParams({
    q: `e:${code}`,
    unique: 'prints',
    order: 'set',
    include_extras: 'true',
    include_variations: 'true',
  });
  let url = `${SCRYFALL_SEARCH_URL}?${params}`;
  const cards: SetCard[] = [];
  for (let page = 0; page < MAX_SET_PAGES; page++) {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': SCRYFALL_USER_AGENT },
      signal: AbortSignal.timeout(SCRYFALL_PAGED_FETCH_TIMEOUT_MS),
    });
    if (response.status === 404) {
      throw new SetNotFoundError(`No cards found for set "${code}".`);
    }
    if (!response.ok) {
      throw new Error(`Scryfall search for e:${code} returned HTTP ${response.status}`);
    }
    const json = (await response.json()) as {
      data: SetCard[];
      has_more?: boolean;
      next_page?: string;
    };
    for (const raw of json.data) cards.push(trimSetCard(raw));
    if (!json.has_more || !json.next_page) return cards;
    url = json.next_page;
    // Scryfall asks for 50-100ms between requests.
    await new Promise((r) => setTimeout(r, 100));
  }
  return cards;
}
