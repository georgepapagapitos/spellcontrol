import { isRemovedGameChanger } from '@spellcontrol/deck-metrics';
import { logger } from '@/lib/util/logger';
import type {
  EDHRECTheme,
  EDHRECCard,
  EDHRECCombo,
  EDHRECCommanderData,
  EDHRECCommanderStats,
  EDHRECSimilarCommander,
  EDHRECTopCommander,
  BudgetOption,
  TargetBracket,
  LiftEntry,
} from '@/deck-builder/types';
import { offlineSearchCards } from '@/lib/offline';
import {
  CACHE_TTL,
  commanderCache,
  formatCommanderNameForUrl,
  getPartnerSlugs,
  notifyCommanderPageCached,
} from './commander-page-cache';
export {
  formatCommanderNameForUrl,
  onCommanderPageCached,
  peekCommanderThemes,
} from './commander-page-cache';
import { sortWUBRG } from '@/deck-builder/lib/edhrecUtils';
import { fetchEdhrecTop } from '@/lib/discover/edhrec-top';
import {
  tagType,
  checkCardPage,
  checkCardlistPage,
  checkSaltPage,
  isKnownCardlistTag,
  reportUnknownTag,
} from './drift';
import {
  edhrecRequest,
  rateLimiter,
  edhrecRetriesAllowed,
  noteEdhrecOutage,
  isEdhrecTimeout,
} from './request';
import { edhrecMissingReason, isAbsentAnswer } from './missing';
import { UNPOOLED_TAGS, parseUnpooled, unpooledOnly } from './unpooled';

/**
 * Network short-circuit for EDHREC. Unlike Scryfall + combos (which mirror
 * a local cache and always work either way), EDHREC has no offline shadow —
 * when the browser reports no network we hand back empty results so the deck
 * generator falls through to its Scryfall-driven heuristic fallback. Quality
 * drops vs. EDHREC suggestions, but generation completes instead of throwing.
 *
 * `navigator.onLine === false` is a coarse signal (it only knows the OS
 * thinks the interface is down, not whether EDHREC itself is reachable), but
 * it's good enough for the fast-path; genuine fetch failures still bubble up
 * to the caller-side error handling.
 */
function offlineActive(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

const EMPTY_STATS: EDHRECCommanderStats = {
  avgPrice: 0,
  numDecks: 0,
  deckSize: 99,
  manaCurve: {},
  typeDistribution: {
    creature: 0,
    instant: 0,
    sorcery: 0,
    artifact: 0,
    enchantment: 0,
    land: 0,
    planeswalker: 0,
    battle: 0,
  },
  landDistribution: { basic: 0, nonbasic: 0, total: 0 },
};

function emptyCommanderData(): EDHRECCommanderData {
  return {
    themes: [],
    stats: EMPTY_STATS,
    cardlists: {
      creatures: [],
      instants: [],
      sorceries: [],
      artifacts: [],
      enchantments: [],
      planeswalkers: [],
      lands: [],
      allNonLand: [],
    },
    similarCommanders: [],
  };
}
// Cap 429/503 retries so a sustained throttle or outage throws instead of
// recursing forever. Mirrors scryfall/client.ts's scryfallFetch discipline.
export const MAX_RETRIES = 4;
const BASE_BACKOFF_MS = 1000;

// Cache for commander data
const partnerPopularityCache = new Map<string, { data: Map<string, number>; timestamp: number }>();
// Raw EDHREC response types
// Note: EDHREC cardlist cards have limited fields - they're pre-categorized by tag
interface RawEDHRECCard {
  name: string;
  sanitized: string;
  // inclusion is deck COUNT, not percentage - we calculate percentage from potential_decks
  inclusion?: number;
  num_decks?: number;
  potential_decks?: number;
  synergy?: number;
  /** Play rate here divided by play rate across the colors (1 = independent).
   *  EDHREC added it next to `synergy` in 2026-10 and says lift replaces
   *  synergy, so parseCard derives `synergy` from it when the field is gone. */
  lift?: number;
  image_uris?: Array<{ normal: string; art_crop?: string }>;
  color_identity?: string[];
  // Note: cmc and primary_type are NOT available in cardlist cards
  // They must be fetched from Scryfall when converting cards
  cmc?: number;
  // 2026-07-23 (E126): salt, prices, and type_line were dropped from cardlist
  // cardviews in the same schema drift as `inclusion` (see 2026-07 note
  // above) — confirmed via a fresh live curl of a commander page: 0 of 292
  // sampled cardviews across all 13 tags carried any of the three. Removed
  // as permanently-dead fields rather than kept speculatively; re-add with
  // fresh verification if EDHREC ever restores them. (Per-card salt now
  // lives only on the dedicated /pages/top/salt.json page — see
  // fetchSaltIndex below.)
}

interface RawCardList {
  tag: string;
  cardviews: RawEDHRECCard[];
}

interface RawEDHRECResponse {
  // EDHREC may return a redirect instead of actual data (e.g. partner name ordering)
  redirect?: string;

  // Top-level stats
  avg_price?: number;
  creature?: number;
  instant?: number;
  sorcery?: number;
  artifact?: number;
  enchantment?: number;
  land?: number;
  planeswalker?: number;
  battle?: number;
  basic?: number;
  nonbasic?: number;
  num_decks_avg?: number;
  deck_size?: number; // Non-commander deck size
  // Similar commanders
  // Live payloads (2026-09) ship bare names; older ones carried objects.
  similar?: Array<
    | string
    | {
        name: string;
        sanitized: string;
        color_identity?: string[];
        cmc?: number;
        image_uris?: Array<{ normal: string }>;
        url?: string;
      }
  >;

  // Panels with themes, mana curve, etc.
  panels?: {
    taglinks?: Array<{
      value: string;
      slug: string;
      count: number;
    }>;
    mana_curve?: Record<string, number>; // CMC -> count (keys are strings in JSON)
  };

  // Card lists
  container?: {
    json_dict?: {
      cardlists?: RawCardList[];
      // 2026-07 schema drift: the commander's own deck count moved here
      // (top-level num_decks_avg no longer ships).
      card?: { name: string; num_decks?: number };
    };
  };
}

/**
 * Get the URL suffix for budget/expensive card pools.
 * 'any' -> '', 'budget' -> '/budget', 'expensive' -> '/expensive'
 */
function getBudgetSuffix(budgetOption?: BudgetOption): string {
  if (budgetOption === 'budget') return '/budget';
  if (budgetOption === 'expensive') return '/expensive';
  return '';
}

/**
 * EDHREC's per-bracket pages still carry the October 2025 names and deck
 * sorting (checked 2026-12-15: the old slugs serve, `battlecruiser`, `clash`,
 * `high-power` and `unlimited` answer 403). Read in the December 2026 brackets
 * (ruling D9): 2 Battlecruiser draws on `core`, 3 Clash on `upgraded`, and both
 * 4 High-Power and 5 Unlimited on `optimized`, since the `cedh` page is thin
 * (19 decks once, under MIN_HEALTHY_POOL_DECKS) and the new 5 is not only cEDH. Remap once EDHREC
 * re-cuts its pages.
 */
const TARGET_BRACKET_SLUGS: Record<number, string> = {
  1: 'exhibition',
  2: 'core',
  3: 'upgraded',
  4: 'optimized',
  5: 'optimized',
};

function getTargetBracketSuffix(targetBracket?: TargetBracket): string {
  if (!targetBracket || targetBracket === 'all') return '';
  return `/${TARGET_BRACKET_SLUGS[targetBracket]}`;
}

async function edhrecFetch<T>(endpoint: string, attempt = 0): Promise<T> {
  await rateLimiter.throttle();

  let response: Response;
  try {
    response = await edhrecRequest(endpoint);
  } catch (err) {
    // A stalled attempt (no answer within the per-attempt budget) is retried
    // like a throttle; once the ladder is spent it surfaces to the caller's
    // EDHREC-unavailable fallback and opens the outage window.
    if (!isEdhrecTimeout(err)) throw err;
    if (attempt >= MAX_RETRIES) {
      noteEdhrecOutage(true);
      throw err;
    }
    if (!edhrecRetriesAllowed()) throw err;
    await new Promise((resolve) => setTimeout(resolve, BASE_BACKOFF_MS * 2 ** attempt));
    return edhrecFetch<T>(endpoint, attempt + 1);
  }

  if (!response.ok) {
    const throttled = response.status === 429 || response.status === 503;
    if (throttled && attempt >= MAX_RETRIES) noteEdhrecOutage(true);
    if (throttled && attempt < MAX_RETRIES && edhrecRetriesAllowed()) {
      // Rate limited (429) or upstream briefly overloaded (503) — honor
      // Retry-After if present, else exponential backoff. The old branch said
      // "retry once" but recursed with no attempt counter, so a sustained
      // throttle recursed forever and hung every caller; a flat 2s wait also
      // ignored a `Retry-After: 60`, which just extends the block (the same
      // lesson already learned on the Scryfall client).
      const retryAfter = Number(response.headers.get('Retry-After'));
      const waitMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : BASE_BACKOFF_MS * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return edhrecFetch<T>(endpoint, attempt + 1);
    }
    throw Object.assign(new Error(`EDHREC API error: ${response.status} ${response.statusText}`), {
      status: response.status,
      absent: await isAbsentAnswer(response),
    });
  }

  noteEdhrecOutage(false);
  const data = await response.json();

  // EDHREC returns { redirect: "..." } instead of real data for wrong partner
  // orderings, and for one half of a split card ("fire" → "/cards/fire-ice").
  // The target rides on the error for callers that can follow it.
  if (data.redirect) {
    throw Object.assign(new Error(`EDHREC redirect to ${data.redirect}`), {
      redirect: String(data.redirect),
    });
  }

  return data;
}

// Tags that represent high-priority theme synergy cards
const THEME_SYNERGY_TAGS = new Set(['highsynergycards', 'topcards', 'gamechangers']);

/** How many cards EDHREC's old `highsynergycards` list carried. */
const HIGH_SYNERGY_COUNT = 10;

/**
 * The page's "high synergy" names. EDHREC renamed `highsynergycards` to
 * `highliftcards` (hidden gems: high lift, often low inclusion) and stopped
 * shipping the old list, so rebuild it: the top cards by `synergy` across the
 * page's nonland type lists. An actual `highsynergycards` list wins if one
 * ever comes back. `highliftcards` is deliberately NOT a source: a lift lane
 * must not outrank high-inclusion on-theme cards (closed #3044).
 */
function highSynergyNamesOf(rawLists: RawCardList[]): string[] {
  const real = rawLists.find((l) => l.tag?.toLowerCase() === 'highsynergycards');
  if (real?.cardviews?.length) return real.cardviews.map((c) => c.name);
  const best = new Map<string, number>();
  for (const list of rawLists) {
    const type = list.tag ? tagType(list.tag) : undefined;
    if (!type || type === 'Land') continue;
    for (const c of list.cardviews ?? []) {
      // Same fallback parseCard uses, so the list survives EDHREC dropping synergy.
      const pct = c.potential_decks
        ? ((c.inclusion ?? c.num_decks ?? 0) / c.potential_decks) * 100
        : 0;
      const synergy = c.synergy ?? synergyFromLift(pct, c.lift);
      if (synergy === undefined || !(synergy > 0)) continue;
      if (synergy > (best.get(c.name) ?? -Infinity)) best.set(c.name, synergy);
    }
  }
  return [...best.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, HIGH_SYNERGY_COUNT)
    .map(([name]) => name);
}

/**
 * Backfill color identities on commanders whose colorIdentity is empty by
 * fetching the missing names from Scryfall. Mutates the passed array in-place
 * and returns the updated array.
 */
export async function backfillColorIdentities(
  commanders: EDHRECTopCommander[]
): Promise<EDHRECTopCommander[]> {
  if (!commanders.some((c) => c.colorIdentity.length === 0)) return commanders;
  try {
    const { getCardsByNames } = await import('@/deck-builder/services/scryfall/client');
    const names = commanders.filter((c) => c.colorIdentity.length === 0).map((c) => c.name);
    const cardMap = await getCardsByNames(names);
    return commanders.map((c) => {
      if (c.colorIdentity.length > 0) return c;
      const card = cardMap.get(c.name);
      // A commander Scryfall didn't return is unknown, not colorless.
      return card ? { ...c, colorIdentity: card.color_identity } : { ...c, colorsUnknown: true };
    });
  } catch {
    // Scryfall lookup failed: flag the blanks as unknown rather than colorless.
    return commanders.map((c) =>
      c.colorIdentity.length === 0 ? { ...c, colorsUnknown: true } : c
    );
  }
}

/**
 * EDHREC synergy is (play rate here) minus (play rate across the colors), as a
 * fraction; lift is the ratio of the same two rates. So the color baseline is
 * inclusion / lift and synergy follows from it. EDHREC's 2026-10 changelog
 * says lift replaces synergy, and every synergy reader (synergyLift.ts, card
 * priority) would go quietly flat if the field were dropped. Live check,
 * Sanctum Weaver on Sythis: shipped synergy 0.7585, derived 0.7584.
 */
function synergyFromLift(inclusionPct: number, lift: number | undefined): number | undefined {
  if (lift === undefined || !(lift > 0)) return undefined;
  return (inclusionPct - inclusionPct / lift) / 100;
}

/**
 * Parse raw EDHREC card into our format
 * @param raw - Raw card data from EDHREC
 * @param tagHint - Optional tag from the cardlist to help determine primary_type
 */
function parseCard(raw: RawEDHRECCard, tagHint?: string): EDHRECCard {
  // Calculate inclusion as percentage (EDHREC returns deck count).
  // 2026-07 schema drift: cardviews stopped shipping `inclusion`; `num_decks`
  // is the same deck count under the new name — accept either.
  const inclusionCount = raw.inclusion ?? raw.num_decks ?? 0;
  const potentialDecks = raw.potential_decks || 1;
  const inclusionPercent = potentialDecks > 0 ? (inclusionCount / potentialDecks) * 100 : 0;

  // Derive primary_type from the cardlist tag if available.
  // (2026-07-23, E126: the old type_line fallback for an Unknown tag was
  // removed — cardlist cardviews never carry type_line, confirmed live, so
  // the branch never ran. Untyped tags now stay 'Unknown' and are resolved
  // by the knownTypes backfill in parseCardlists below.)
  const tagLower = tagHint?.toLowerCase() || '';
  const primaryType = tagType(tagLower) ?? 'Unknown';

  // Check if this card is from a high-priority synergy list
  const isThemeSynergyCard = THEME_SYNERGY_TAGS.has(tagLower);
  const isNewCard = tagLower === 'newcards';
  // EDHREC's gamechangers list lags an RC update: a card the latest update
  // removed is not flagged (see reconcileGameChangers for the precedence).
  const isGameChanger = tagLower === 'gamechangers' && !isRemovedGameChanger(raw.name);

  return {
    name: raw.name,
    sanitized: raw.sanitized,
    primary_type: primaryType,
    inclusion: inclusionPercent, // Now a percentage (0-100)
    num_decks: raw.num_decks || 0,
    // E510: the sample size behind `inclusion`, for synergyLift.ts's
    // shrinkage. Only a real count is kept; the `|| 1` above is a divide guard.
    ...(raw.potential_decks && raw.potential_decks > 0
      ? { potential_decks: raw.potential_decks }
      : {}),
    synergy: raw.synergy ?? synergyFromLift(inclusionPercent, raw.lift),
    isThemeSynergyCard,
    isNewCard,
    isGameChanger,
    image_uris: raw.image_uris,
    color_identity: raw.color_identity,
    cmc: raw.cmc, // Note: will be undefined from EDHREC, fetched from Scryfall later
  };
}

/**
 * Parse mana_curve from EDHREC response (keys are strings in JSON)
 * Converts { "1": 10, "2": 12, ... } to { 1: 10, 2: 12, ... }
 */
function parseManaCurve(rawCurve?: Record<string, number>): Record<number, number> {
  const result: Record<number, number> = {};
  if (!rawCurve) return result;

  for (const [key, value] of Object.entries(rawCurve)) {
    const cmc = parseInt(key, 10);
    if (!isNaN(cmc) && value > 0) {
      result[cmc] = value;
    }
  }
  return result;
}

/**
 * Parse the top-level stats block (averages, type/land distribution, curve)
 * out of a raw EDHREC response. Identical across the single-commander, theme,
 * and partner-theme fetches.
 */
function parseEdhrecStats(response: RawEDHRECResponse): EDHRECCommanderStats {
  return {
    avgPrice: response.avg_price || 0,
    // 2026-07 schema drift: num_decks_avg stopped shipping; the commander's
    // deck count now lives at container.json_dict.card.num_decks. A zero here
    // makes EVERY generation silently fall back to no-EDHREC targets (the
    // "numDecks=0 or missing" fallback), so accept both locations.
    numDecks: response.num_decks_avg || response.container?.json_dict?.card?.num_decks || 0,
    deckSize: response.deck_size || 81, // Default to 81 if missing
    manaCurve: parseManaCurve(response.panels?.mana_curve),
    typeDistribution: {
      creature: response.creature || 0,
      instant: response.instant || 0,
      sorcery: response.sorcery || 0,
      artifact: response.artifact || 0,
      enchantment: response.enchantment || 0,
      land: response.land || 0,
      planeswalker: response.planeswalker || 0,
      battle: response.battle || 0,
    },
    landDistribution: {
      basic: response.basic || 0,
      nonbasic: response.nonbasic || 0,
      total: response.land || 0,
    },
  };
}

/**
 * Build both possible EDHREC slugs for partner commanders.
 * EDHREC doesn't always use alphabetical order (e.g. commander before background),
 * so we return both orderings to try.
 */
/**
 * Parse a raw EDHREC response into structured commander data.
 * Shared by both single-commander and partner-commander fetches.
 */
export function parseEdhrecResponse(
  response: RawEDHRECResponse,
  cacheKey: string
): EDHRECCommanderData {
  // Parse themes from taglinks
  const rawTaglinks = response.panels?.taglinks || [];
  const themes: EDHRECTheme[] = rawTaglinks.map((t) => ({
    name: t.value,
    slug: t.slug,
    count: t.count,
    url: `/themes/${t.slug}/${cacheKey}`,
    popularityPercent: 0, // Will calculate below
  }));

  // Calculate popularity percentages
  const totalThemeDecks = themes.reduce((sum, t) => sum + t.count, 0);
  for (const theme of themes) {
    theme.popularityPercent = totalThemeDecks > 0 ? (theme.count / totalThemeDecks) * 100 : 0;
  }

  // Sort by count (highest first)
  themes.sort((a, b) => b.count - a.count);

  // Parse stats — mana_curve lives inside panels, not at the top level
  const stats = parseEdhrecStats(response);

  // Parse card lists directly from EDHREC tags
  const cardlists = parseCardlists(response);

  // Parse similar commanders
  // E282: EDHREC now ships `similar` as bare names (verified live 2026-09-10 —
  // every consumer had been reading `undefined` names since the drift).
  const similarCommanders: EDHRECSimilarCommander[] = (response.similar || []).map((s) => {
    if (typeof s === 'string') {
      const sanitized = formatCommanderNameForUrl(s);
      return { name: s, sanitized, colorIdentity: [], cmc: 0, url: `/commanders/${sanitized}` };
    }
    return {
      name: s.name,
      sanitized: s.sanitized,
      colorIdentity: s.color_identity || [],
      cmc: s.cmc || 0,
      imageUrl: s.image_uris?.[0]?.normal,
      url: s.url || `/commanders/${s.sanitized}`,
    };
  });

  const data: EDHRECCommanderData = {
    themes,
    stats,
    cardlists,
    analysisOnly: unpooledOf(response, cardlists),
    similarCommanders,
  };

  // Cache the result
  commanderCache.set(cacheKey, { data, timestamp: Date.now() });
  notifyCommanderPageCached();

  return data;
}

/**
 * Parse cardlists from a raw EDHREC response into categorized lists.
 * Shared by both commander data and theme data parsing.
 */
function parseCardlists(response: RawEDHRECResponse): EDHRECCommanderData['cardlists'] {
  const rawCardLists = response.container?.json_dict?.cardlists || [];
  logger.debug('[EDHREC] Raw cardlists count:', rawCardLists.length);
  logger.debug(
    '[EDHREC] Available tags:',
    rawCardLists.map((l: RawCardList) => l.tag)
  );

  // Drift tripwire (reports only; the parse below is unchanged).
  checkCardlistPage(rawCardLists);

  const cardlists: EDHRECCommanderData['cardlists'] = {
    creatures: [],
    instants: [],
    sorceries: [],
    artifacts: [],
    enchantments: [],
    planeswalkers: [],
    lands: [],
    allNonLand: [],
  };

  // Track cards for deduplication across lists
  const seenCards = new Map<string, EDHRECCard>();
  // Track known types from typed lists (creatures, instants, etc.) even for deduped cards
  const knownTypes = new Map<string, string>();

  for (const list of rawCardLists) {
    if (!list.cardviews || list.cardviews.length === 0) continue;

    const tag = list.tag.toLowerCase();
    if (!isKnownCardlistTag(tag)) reportUnknownTag('cardlists', tag);
    logger.debug(`[EDHREC] Processing list "${list.tag}" with ${list.cardviews.length} cards`);

    // Read apart (unpooled.ts), so they can't hide a card's typed row.
    if (UNPOOLED_TAGS.has(tag)) continue;

    // Determine the type this tag implies (if any)
    const impliedType = tagType(tag);

    for (const rawCard of list.cardviews) {
      // Record known type from typed lists — even if the card gets deduped
      if (impliedType) {
        knownTypes.set(rawCard.name, impliedType);
      }

      // Skip if we've seen this card with higher inclusion (deck count comes
      // as `inclusion` pre-2026-07, `num_decks` after the schema drift)
      const existing = seenCards.get(rawCard.name);
      const potentialDecks = rawCard.potential_decks || 1;
      const inclusionPercent =
        potentialDecks > 0
          ? ((rawCard.inclusion ?? rawCard.num_decks ?? 0) / potentialDecks) * 100
          : 0;

      if (existing && existing.inclusion >= inclusionPercent) {
        continue;
      }

      const card = parseCard(rawCard, list.tag);

      // Preserve known primary_type when a generic list (Unknown) replaces a typed entry
      if (card.primary_type === 'Unknown') {
        const known =
          existing?.primary_type !== 'Unknown' ? existing?.primary_type : knownTypes.get(card.name);
        if (known) card.primary_type = known;
      }

      seenCards.set(card.name, card);

      // Add to the appropriate category based on EDHREC's tag
      if (tag === 'creatures') {
        cardlists.creatures.push(card);
        cardlists.allNonLand.push(card);
      } else if (tag === 'instants') {
        cardlists.instants.push(card);
        cardlists.allNonLand.push(card);
      } else if (tag === 'sorceries') {
        cardlists.sorceries.push(card);
        cardlists.allNonLand.push(card);
      } else if (tag === 'utilityartifacts' || tag === 'manaartifacts') {
        cardlists.artifacts.push(card);
        cardlists.allNonLand.push(card);
      } else if (tag === 'enchantments') {
        cardlists.enchantments.push(card);
        cardlists.allNonLand.push(card);
      } else if (tag === 'planeswalkers') {
        cardlists.planeswalkers.push(card);
        cardlists.allNonLand.push(card);
      } else if (tag === 'utilitylands' || tag === 'lands') {
        cardlists.lands.push(card);
      } else if (
        tag === 'newcards' ||
        tag === 'highsynergycards' ||
        tag === 'topcards' ||
        tag === 'gamechangers'
      ) {
        cardlists.allNonLand.push(card);
      }
    }
  }

  // Final pass: backfill any remaining Unknown types from knownTypes map
  for (const card of cardlists.allNonLand) {
    if (card.primary_type === 'Unknown') {
      const known = knownTypes.get(card.name);
      if (known) card.primary_type = known;
    }
  }

  // Sort each category by inclusion rate (highest first)
  for (const key of Object.keys(cardlists) as (keyof typeof cardlists)[]) {
    cardlists[key].sort((a, b) => b.inclusion - a.inclusion);
  }

  logger.debug('[EDHREC] Categorized cards by tag:', {
    creatures: cardlists.creatures.length,
    instants: cardlists.instants.length,
    sorceries: cardlists.sorceries.length,
    artifacts: cardlists.artifacts.length,
    enchantments: cardlists.enchantments.length,
    planeswalkers: cardlists.planeswalkers.length,
    lands: cardlists.lands.length,
    allNonLand: cardlists.allNonLand.length,
  });

  if (cardlists.creatures.length > 0) {
    logger.debug('[EDHREC] Sample creature:', cardlists.creatures[0]);
  }

  return cardlists;
}

/** The page's lists generation never pools. */
function unpooledOf(response: RawEDHRECResponse, pooled = parseCardlists(response)) {
  return parseUnpooled(response.container?.json_dict?.cardlists, parseCard, pooled);
}

/**
 * Merge cardlists from two EDHREC datasets (for partner fallback)
 */
function mergeCardlists(
  data1: EDHRECCommanderData,
  data2: EDHRECCommanderData
): EDHRECCommanderData['cardlists'] {
  const mergeCategory = (list1: EDHRECCard[], list2: EDHRECCard[]): EDHRECCard[] => {
    const cardMap = new Map<string, EDHRECCard>();
    for (const card of [...list1, ...list2]) {
      const existing = cardMap.get(card.name);
      if (!existing || card.inclusion > existing.inclusion) {
        cardMap.set(card.name, card);
      }
    }
    return Array.from(cardMap.values()).sort((a, b) => b.inclusion - a.inclusion);
  };

  return {
    creatures: mergeCategory(data1.cardlists.creatures, data2.cardlists.creatures),
    instants: mergeCategory(data1.cardlists.instants, data2.cardlists.instants),
    sorceries: mergeCategory(data1.cardlists.sorceries, data2.cardlists.sorceries),
    artifacts: mergeCategory(data1.cardlists.artifacts, data2.cardlists.artifacts),
    enchantments: mergeCategory(data1.cardlists.enchantments, data2.cardlists.enchantments),
    planeswalkers: mergeCategory(data1.cardlists.planeswalkers, data2.cardlists.planeswalkers),
    lands: mergeCategory(data1.cardlists.lands, data2.cardlists.lands),
    allNonLand: mergeCategory(data1.cardlists.allNonLand, data2.cardlists.allNonLand),
  };
}

/**
 * Minimum decks/cards for an EDHREC page to carry real signal, rather than
 * being statistical noise. A bracket- or theme-narrowed URL can resolve to a
 * page EDHREC still serves (valid JSON, 200 OK) with almost no underlying
 * decks (E93). Calibrated against live measurements: a bracket+theme combo
 * page returned 0 decks / 0 cards, a cEDH-only page returned 19 decks, while
 * a healthy theme page carried 768 decks / 267 cards. 25 decks and 10
 * non-land cards sit comfortably above the observed noise floor and below
 * every verified-healthy page.
 */
export const MIN_HEALTHY_POOL_DECKS = 25;
export const MIN_HEALTHY_POOL_CARDS = 10;

/**
 * True when a parsed EDHREC pool is too thin to build a deck from — too few
 * decks contributed to the page's stats, or too few distinct non-land cards
 * recommended. Generation should ladder down to a broader page rather than
 * accept a pool like this silently.
 */
export function isPoolTooThin(data: EDHRECCommanderData): boolean {
  return (
    data.stats.numDecks < MIN_HEALTHY_POOL_DECKS ||
    data.cardlists.allNonLand.length < MIN_HEALTHY_POOL_CARDS
  );
}

/**
 * Fetch full commander data from EDHREC
 */
export async function fetchCommanderData(
  commanderName: string,
  budgetOption?: BudgetOption,
  targetBracket?: TargetBracket
): Promise<EDHRECCommanderData> {
  const formattedName = formatCommanderNameForUrl(commanderName);
  const bracketSuffix = getTargetBracketSuffix(targetBracket);
  const budgetSuffix = getBudgetSuffix(budgetOption);
  const cacheKey = `${formattedName}${bracketSuffix}${budgetSuffix}`;

  // Check cache first — important: a populated cache entry from a prior online
  // session is still valuable when offline, so we check it before the offline
  // short-circuit.
  const cached = commanderCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.data;
  }

  if (offlineActive()) return emptyCommanderData();

  try {
    const response = await edhrecFetch<RawEDHRECResponse>(
      `/pages/commanders/${formattedName}${bracketSuffix}${budgetSuffix}.json`
    );

    return parseEdhrecResponse(response, cacheKey);
  } catch (error) {
    logger.error('Failed to fetch EDHREC commander data:', error);
    throw error;
  }
}

/**
 * Try both partner-slug orderings with a caller-supplied fetch function.
 * Returns the first successful result, or null when both orderings fail.
 * Used to factor out the "try [slugA, slugB]" loop shared by partner data
 * and partner theme-data fetches.
 */
async function tryPartnerSlugs<T>(
  slugs: [string, string],
  fetchFn: (slug: string) => Promise<T>
): Promise<T | null> {
  for (const slug of slugs) {
    try {
      return await fetchFn(slug);
    } catch {
      // Try the other ordering
    }
  }
  return null;
}

/**
 * Fetch EDHREC data for partner commanders.
 * Tries the combined partner page first, falls back to merging individual data.
 */
export async function fetchPartnerCommanderData(
  commander1: string,
  commander2: string,
  budgetOption?: BudgetOption,
  targetBracket?: TargetBracket
): Promise<EDHRECCommanderData> {
  const [slugA, slugB] = getPartnerSlugs(commander1, commander2);
  const bracketSuffix = getTargetBracketSuffix(targetBracket);
  const budgetSuffix = getBudgetSuffix(budgetOption);

  // Check cache for either ordering
  for (const slug of [slugA, slugB]) {
    const cacheKey = `${slug}${bracketSuffix}${budgetSuffix}`;
    const cached = commanderCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
      return cached.data;
    }
  }

  if (offlineActive()) return emptyCommanderData();

  // Try both orderings - EDHREC doesn't always use alphabetical order
  // (redirects are detected and thrown by edhrecFetch)
  const partnerData = await tryPartnerSlugs([slugA, slugB], async (slug) => {
    const cacheKey = `${slug}${bracketSuffix}${budgetSuffix}`;
    const response = await edhrecFetch<RawEDHRECResponse>(
      `/pages/commanders/${slug}${bracketSuffix}${budgetSuffix}.json`
    );
    logger.debug(
      `[EDHREC] Found partner page: /pages/commanders/${slug}${bracketSuffix}${budgetSuffix}.json`
    );
    return parseEdhrecResponse(response, cacheKey);
  });
  if (partnerData) return partnerData;

  logger.debug(`[EDHREC] No partner page found, merging individual data`);

  // Fallback: fetch both individually and merge
  const failures: unknown[] = [];
  const fetchOne = (name: string) =>
    fetchCommanderData(name, budgetOption, targetBracket).catch((err: unknown) => {
      failures.push(err);
      return null;
    });
  const [data1, data2] = await Promise.all([fetchOne(commander1), fetchOne(commander2)]);

  if (data1 && data2) {
    const mergedData: EDHRECCommanderData = {
      themes: data1.themes,
      stats: data1.stats,
      cardlists: mergeCardlists(data1, data2),
      similarCommanders: data1.similarCommanders,
    };
    const both = [data1, data2].flatMap((d) => d.analysisOnly ?? []);
    mergedData.analysisOnly = unpooledOnly(both, mergedData.cardlists);
    commanderCache.set(slugA, { data: mergedData, timestamp: Date.now() });
    notifyCommanderPageCached();
    return mergedData;
  }

  if (data1) return data1;
  if (data2) return data2;

  // "No page" only when EDHREC said so for both halves (E1174); any other
  // failure is the one to report, so the analysis offers a Retry for it.
  const unreachable = failures.find((err) => edhrecMissingReason(err) !== 'no-page');
  if (unreachable) throw unreachable;
  throw Object.assign(
    new Error(`EDHREC has no data for ${commander1} or ${commander2}. Try a different commander.`),
    { absent: true }
  );
}

/**
 * Fetch commander themes from EDHREC (backwards compatible)
 */
export async function fetchCommanderThemes(commanderName: string): Promise<EDHRECTheme[]> {
  const data = await fetchCommanderData(commanderName);
  return data.themes;
}

/**
 * Fetch theme-specific commander data from EDHREC
 * Uses endpoint like /pages/commanders/skullbriar-the-walking-grave/plus-1-plus-1-counters.json
 */
export async function fetchCommanderThemeData(
  commanderName: string,
  themeSlug: string,
  budgetOption?: BudgetOption,
  targetBracket?: TargetBracket
): Promise<EDHRECCommanderData> {
  const formattedName = formatCommanderNameForUrl(commanderName);
  const bracketSuffix = getTargetBracketSuffix(targetBracket);
  const budgetSuffix = getBudgetSuffix(budgetOption);
  const cacheKey = `${formattedName}${bracketSuffix}/${themeSlug}${budgetSuffix}`;

  // Check cache first
  const cached = commanderCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.data;
  }

  if (offlineActive()) return emptyCommanderData();

  try {
    const response = await edhrecFetch<RawEDHRECResponse>(
      `/pages/commanders/${formattedName}${bracketSuffix}/${themeSlug}${budgetSuffix}.json`
    );

    // Parse stats
    const stats = parseEdhrecStats(response);

    // Parse card lists using shared parser
    const cardlists = parseCardlists(response);

    const data: EDHRECCommanderData = {
      themes: [], // Theme-specific pages don't have sub-themes
      stats,
      cardlists,
      analysisOnly: unpooledOf(response, cardlists),
      similarCommanders: [], // Not relevant for theme pages
    };

    // Cache the result
    commanderCache.set(cacheKey, { data, timestamp: Date.now() });

    return data;
  } catch (error) {
    logger.error(`Failed to fetch EDHREC theme data for ${themeSlug}:`, error);
    throw error;
  }
}

/**
 * Fetch theme-specific data for partner commanders.
 * Tries the combined partner theme page first, falls back to primary commander's theme.
 */
export async function fetchPartnerThemeData(
  commander1: string,
  commander2: string,
  themeSlug: string,
  budgetOption?: BudgetOption,
  targetBracket?: TargetBracket
): Promise<EDHRECCommanderData> {
  const [slugA, slugB] = getPartnerSlugs(commander1, commander2);
  const bracketSuffix = getTargetBracketSuffix(targetBracket);
  const budgetSuffix = getBudgetSuffix(budgetOption);

  // Check cache for either ordering
  for (const slug of [slugA, slugB]) {
    const cacheKey = `${slug}${bracketSuffix}/${themeSlug}${budgetSuffix}`;
    const cached = commanderCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
      return cached.data;
    }
  }

  if (offlineActive()) return emptyCommanderData();

  // Try both orderings
  const themeData = await tryPartnerSlugs([slugA, slugB], async (slug) => {
    const cacheKey = `${slug}${bracketSuffix}/${themeSlug}${budgetSuffix}`;
    const response = await edhrecFetch<RawEDHRECResponse>(
      `/pages/commanders/${slug}${bracketSuffix}/${themeSlug}${budgetSuffix}.json`
    );
    logger.debug(
      `[EDHREC] Found partner theme page: ${slug}${bracketSuffix}/${themeSlug}${budgetSuffix}`
    );
    const data: EDHRECCommanderData = {
      themes: [],
      stats: parseEdhrecStats(response),
      cardlists: parseCardlists(response),
      analysisOnly: unpooledOf(response),
      similarCommanders: [],
    };
    commanderCache.set(cacheKey, { data, timestamp: Date.now() });
    return data;
  });
  if (themeData) return themeData;

  logger.debug(`[EDHREC] No partner theme page found, falling back to primary commander`);
  // Fallback: use primary commander's theme data
  return fetchCommanderThemeData(commander1, themeSlug, budgetOption, targetBracket);
}

/**
 * Partner popularity data from EDHREC's /partners/ endpoint
 */
export interface PartnerPopularity {
  name: string; // Partner commander name
  numDecks: number; // Number of decks with this pairing
}

/**
 * Fetch partner popularity data from EDHREC.
 * Returns a map of partner name -> deck count for the given commander.
 */
export async function fetchPartnerPopularity(commanderName: string): Promise<Map<string, number>> {
  const formattedName = formatCommanderNameForUrl(commanderName);
  const cacheKey = `partners-${formattedName}`;

  // Check cache
  const cached = partnerPopularityCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.data;
  }

  if (offlineActive()) return new Map();

  try {
    const response = await edhrecFetch<{ partnercounts?: Array<{ value: string; count: number }> }>(
      `/pages/partners/${formattedName}.json`
    );

    const result = new Map<string, number>();
    for (const entry of response.partnercounts || []) {
      result.set(entry.value, entry.count);
    }

    partnerPopularityCache.set(cacheKey, { data: result, timestamp: Date.now() });
    return result;
  } catch (error) {
    logger.error(`[EDHREC] Failed to fetch partner popularity for ${commanderName}:`, error);
    return new Map();
  }
}

// --- Salt index ---
// EDHREC's cardlist payloads don't carry per-card salt scores, but the
// `top/salt.json` page exposes the top-100 saltiest cards. Since the 2026-07
// schema drift its cardviews carry salt as a direct numeric `salt` field
// (live-verified 2026-07-23: {"name":"Stasis","salt":3.057...}); older
// payloads carried it inside a `label` like "Salt Score: 3.06\n16316 decks".
// We accept both — the label regex silently matching nothing was what left
// the whole salt system (tolerance gate, embrace-salt boost, SaltiestPanel)
// inert for months (E126). Cards not in the top-100 are treated as ~0 salt.

let saltIndexPromise: Promise<Map<string, number>> | null = null;

/** Pure parser for top/salt.json cardviews — exported for tests. */
export function parseSaltIndex(
  cardviews: Array<{ name: string; salt?: number; label?: string }>
): Map<string, number> {
  checkSaltPage(cardviews);
  const out = new Map<string, number>();
  for (const c of cardviews) {
    if (typeof c.salt === 'number' && Number.isFinite(c.salt)) {
      out.set(c.name, c.salt);
      continue;
    }
    const m = /Salt Score:\s*([\d.]+)/.exec(c.label ?? '');
    if (m) out.set(c.name, parseFloat(m[1]));
  }
  return out;
}

export function fetchSaltIndex(): Promise<Map<string, number>> {
  if (saltIndexPromise) return saltIndexPromise;
  if (offlineActive()) {
    saltIndexPromise = Promise.resolve(new Map<string, number>());
    return saltIndexPromise;
  }
  saltIndexPromise = (async () => {
    try {
      const raw = await edhrecFetch<RawEDHRECResponse>('/pages/top/salt.json');
      const cardviews = raw.container?.json_dict?.cardlists?.[0]?.cardviews ?? [];
      return parseSaltIndex(cardviews as Array<{ name: string; salt?: number; label?: string }>);
    } catch (err) {
      logger.warn('[EDHREC] Failed to fetch salt index:', err);
      saltIndexPromise = null; // allow retry next time
      return new Map<string, number>();
    }
  })();
  return saltIndexPromise;
}

// --- Top commanders (fetched live from EDHREC) ---

/** Map sorted color key → EDHREC URL slug */
const COLOR_SLUG_MAP: Record<string, string> = {
  '': 'year',
  C: 'colorless',
  W: 'mono-white',
  U: 'mono-blue',
  B: 'mono-black',
  R: 'mono-red',
  G: 'mono-green',
  WU: 'azorius',
  WB: 'orzhov',
  WR: 'boros',
  WG: 'selesnya',
  UB: 'dimir',
  UR: 'izzet',
  UG: 'simic',
  BR: 'rakdos',
  BG: 'golgari',
  RG: 'gruul',
  WUB: 'esper',
  WUR: 'jeskai',
  WUG: 'bant',
  WBR: 'mardu',
  WBG: 'abzan',
  WRG: 'naya',
  UBR: 'grixis',
  UBG: 'sultai',
  URG: 'temur',
  BRG: 'jund',
  WUBR: 'yore-tiller',
  WUBG: 'witch-maw',
  WURG: 'ink-treader',
  WBRG: 'dune-brood',
  UBRG: 'glint-eye',
  WUBRG: 'five-color',
};

interface RawTagPageResponse {
  container?: {
    json_dict?: {
      cardlists?: Array<RawCardList & { header?: string }>;
    };
  };
}

const topCommanderCache = new Map<string, { data: EDHRECTopCommander[]; timestamp: number }>();
const TOP_COMMANDER_CACHE_TTL = 30 * 60 * 1000; // 30 minutes

/**
 * Fetch the full EDHREC commander typeahead list (all commander names).
 * Cached for the session lifetime.
 */
let allCommanderNamesCache: string[] | null = null;
export async function fetchAllCommanderNames(): Promise<string[]> {
  if (allCommanderNamesCache) return allCommanderNamesCache;
  if (offlineActive()) {
    // Offline: derive the commander list from the local oracle store. Cached
    // so subsequent calls within the session don't re-scan.
    const resp = await offlineSearchCards('is:commander', { skipColorFilter: true });
    allCommanderNamesCache = resp.data.map((c) => c.name);
    return allCommanderNamesCache;
  }
  await rateLimiter.throttle();
  const res = await edhrecRequest('/static/typeahead/commanders');
  if (!res.ok) throw new Error(`EDHREC typeahead failed: ${res.status}`);
  const names: string[] = await res.json();
  allCommanderNamesCache = names;
  return names;
}

/**
 * Fetch top commanders from EDHREC for a given color identity.
 * Pass an empty array for overall top commanders (past year).
 * Results are cached for 30 minutes.
 */
export async function fetchTopCommanders(colors: string[]): Promise<EDHRECTopCommander[]> {
  // Sort colors in WUBRG order and build cache key
  const sorted = sortWUBRG(colors, /* excludeC */ true);
  const key = colors.includes('C') ? 'C' : sorted.join('');
  const slug = COLOR_SLUG_MAP[key];
  if (!slug) return [];

  const cached = topCommanderCache.get(key);
  if (cached && Date.now() - cached.timestamp < TOP_COMMANDER_CACHE_TTL) {
    return cached.data;
  }

  if (offlineActive()) return [];

  try {
    // Our backend's daily snapshot of EDHREC's list (lib/discover/edhrec-top.ts), not
    // EDHREC itself: an EDHREC outage then serves yesterday's list.
    const list = await fetchEdhrecTop({ kind: 'commanders', period: 'year', colors: key });
    const isOverall = key === '';
    // Filter out partner pairs (e.g. "Kraum // Tymna") before taking top 12
    const top = list.entries.filter((e) => !e.name.includes('//')).slice(0, 12);

    let commanders: EDHRECTopCommander[] = top.map((entry, i) => ({
      rank: i + 1,
      name: entry.name,
      sanitized: formatCommanderNameForUrl(entry.name),
      colorIdentity: isOverall || key === 'C' ? [] : sorted,
      numDecks: entry.numDecks,
    }));

    // The overall list carries no color identity. Batch-fetch from Scryfall
    // to fill it in.
    if (isOverall) commanders = await backfillColorIdentities(commanders);

    // A list with unresolved colors isn't cached: the next view looks them up again.
    if (!commanders.some((c) => c.colorsUnknown)) {
      topCommanderCache.set(key, { data: commanders, timestamp: Date.now() });
    }
    return commanders;
  } catch (error) {
    logger.warn(`[EDHREC] Failed to fetch top commanders for "${slug}":`, error);
    // A stale list beats none; with none, throw so the caller renders its
    // "couldn't reach EDHREC + Retry" state — returning [] here made every
    // failure read as the "No commanders found" empty result (E278).
    if (cached) return cached.data;
    throw error;
  }
}

const playstyleCommanderCache = new Map<
  string,
  { data: EDHRECTopCommander[]; timestamp: number }
>();

/**
 * Everything an EDHREC tag page carries. The commander list is what the
 * play-style search consumes; the cardlists and deck count come off the
 * *same* response and used to be thrown away.
 */
export interface EDHRECTagPageData {
  /** The page's "Top Commanders" list (partner pairs filtered out). */
  commanders: EDHRECTopCommander[];
  /** Every card on the page, bucketed by type — same shape as commander data. */
  cardlists: EDHRECCommanderData['cardlists'];
  /**
   * Decks carrying this tag in these colors — the denominator behind every
   * inclusion percentage on the page. EDHREC never states it directly; it is
   * the largest `potential_decks` across the page's cardviews, which is the
   * count for a card every deck on the page could play. Verified live against
   * the page's own per-color deck totals (they sum to exactly this number).
   */
  potentialDecks: number;
  /**
   * Names of the page's high-synergy cards (its `highsynergycards` list, else
   * rebuilt from synergy since EDHREC dropped it) — the cards that
   * define this archetype, as opposed to `topcards`/`gamechangers`, which are
   * generic power in these colors. `parseCardlists` collapses all three under
   * `isThemeSynergyCard`, so the distinction has to be captured here or it's
   * lost: injecting the generic lists into a thin pool adds exactly the
   * goodstuff an archetype blend is supposed to be an alternative to (E221).
   */
  highSynergyNames: string[];
  /** The color slug actually used, or null when the unfiltered page was read. */
  colorSlug: string | null;
}

const tagPageCache = new Map<string, { data: EDHRECTagPageData; timestamp: number }>();

/** Pick the commander list off a tag page, by tag first then header text. */
function findTagPageList(
  cardlists: Array<RawCardList & { header?: string }>,
  tag: string,
  headerPattern: RegExp
) {
  return (
    cardlists.find((c) => c.tag?.toLowerCase() === tag) ??
    cardlists.find((c) => headerPattern.test(c.header ?? ''))
  );
}

/**
 * Fetch an EDHREC tag page ("aristocrats", "tokens", "voltron") whole.
 *
 * Pass `colors` to read the color-filtered page (`/pages/tags/{tag}/{color}.json`),
 * which scopes both the commanders and the cardlist to that identity. Not every
 * tag × color combination has a page — EDHREC answers 403 — so a filtered miss
 * falls back to the unfiltered page rather than losing the fetch, and reports
 * which one it read via `colorSlug`.
 *
 * Returns null when offline. Cached for 30 minutes per tag × color.
 *
 * `limit` caps the commander list (the page's top 18 by default); the cache keeps the whole
 * list, so the generator's idea grid can ask for all of it.
 */
export async function fetchTagPageData(
  tagSlug: string,
  colors: string[] = [],
  limit = 18
): Promise<EDHRECTagPageData | null> {
  const data = await readTagPage(tagSlug, colors);
  return data && { ...data, commanders: data.commanders.slice(0, limit) };
}

async function readTagPage(tagSlug: string, colors: string[]): Promise<EDHRECTagPageData | null> {
  const tag = tagSlug.toLowerCase().trim();
  const colorKey = colors.includes('C') ? 'C' : sortWUBRG(colors, /* excludeC */ true).join('');
  const requestedSlug = colorKey ? (COLOR_SLUG_MAP[colorKey] ?? null) : null;

  const cacheKey = `${tag}|${requestedSlug ?? ''}`;
  const cached = tagPageCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < TOP_COMMANDER_CACHE_TTL) {
    return cached.data;
  }

  if (offlineActive()) return null;

  let response: RawTagPageResponse | null = null;
  let colorSlug = requestedSlug;
  if (requestedSlug) {
    try {
      response = await edhrecFetch<RawTagPageResponse>(`/pages/tags/${tag}/${requestedSlug}.json`);
    } catch (error) {
      logger.debug(
        `[EDHREC] No "${requestedSlug}" page for tag "${tag}", using all colors:`,
        error
      );
      colorSlug = null;
    }
  }
  if (!response) {
    response = await edhrecFetch<RawTagPageResponse>(`/pages/tags/${tag}.json`);
  }

  const rawLists = response.container?.json_dict?.cardlists ?? [];
  // The page leads with "New Commanders" then "Top Commanders" — prefer the latter.
  const commanderList =
    findTagPageList(rawLists, 'topcommanders', /top commanders/i) ??
    findTagPageList(rawLists, 'commanders', /commanders/i) ??
    rawLists[0];

  const commanders: EDHRECTopCommander[] = (commanderList?.cardviews ?? [])
    .filter((e) => !e.name.includes('//'))
    .map((entry, i) => ({
      rank: i + 1,
      name: entry.name,
      sanitized: entry.sanitized,
      colorIdentity: entry.color_identity?.map((c) => c.toUpperCase()) ?? [],
      numDecks: entry.num_decks ?? entry.inclusion ?? 0,
    }));

  let potentialDecks = 0;
  for (const list of rawLists) {
    for (const card of list.cardviews ?? []) {
      if ((card.potential_decks ?? 0) > potentialDecks) potentialDecks = card.potential_decks ?? 0;
    }
  }

  // parseCardlists drops the commander lists (their tags aren't card types),
  // so the cardlists come back free of the commanders above.
  const data: EDHRECTagPageData = {
    commanders,
    cardlists: parseCardlists(response),
    potentialDecks,
    highSynergyNames: highSynergyNamesOf(rawLists),
    colorSlug,
  };
  tagPageCache.set(cacheKey, { data, timestamp: Date.now() });
  return data;
}

/**
 * Fetch the top commanders for a play style (an EDHREC theme/tag such as
 * "aristocrats", "tokens", "voltron"). Backs the "search by play style"
 * entry in the guided builder. Color identity isn't on the tag page, so
 * it's backfilled from Scryfall. Cached for 30 minutes.
 */
export async function fetchPlaystyleCommanders(tagSlug: string): Promise<EDHRECTopCommander[]> {
  const key = tagSlug.toLowerCase().trim();
  const cached = playstyleCommanderCache.get(key);
  if (cached && Date.now() - cached.timestamp < TOP_COMMANDER_CACHE_TTL) {
    return cached.data;
  }

  try {
    const page = await fetchTagPageData(key);
    if (!page) return [];
    // Tag pages omit color_identity — backfill from Scryfall for the pips.
    const commanders = await backfillColorIdentities(page.commanders);
    playstyleCommanderCache.set(key, { data: commanders, timestamp: Date.now() });
    return commanders;
  } catch (error) {
    logger.warn(`[EDHREC] Failed to fetch play-style commanders for "${key}":`, error);
    return cached?.data ?? [];
  }
}

/** All color combo keys (excluding '' for overall and 'C' for colorless) */
const ALL_COLOR_KEYS = Object.keys(COLOR_SLUG_MAP).filter((k) => k !== '' && k !== 'C');

/**
 * Fetch commanders from EDHREC for all color combos that are a *subset* of
 * the given colors — i.e. playable within that color identity. E.g.
 * colors=['W','G'] returns mono-white, mono-green, selesnya, and colorless
 * commanders, but not azorius or golgari. Returns all entries (not capped to
 * 12) sorted by deck count, with duplicates removed.
 */
export async function fetchCommandersWithinColors(colors: string[]): Promise<EDHRECTopCommander[]> {
  const required = new Set(colors.map((c) => c.toUpperCase()).filter((c) => c !== 'C'));

  // Find all color keys whose colors are entirely contained in the given set.
  const matchingKeys = ALL_COLOR_KEYS.filter((key) => [...key].every((c) => required.has(c)));

  // Colorless is a subset of every identity, so it's always included.
  const results = await Promise.all([
    fetchAllCommandersForColor(['C']),
    ...matchingKeys.map((key) => fetchAllCommandersForColor(key.split(''))),
  ]);

  // Union + dedupe by name, keeping the entry with the highest deck count
  const map = new Map<string, EDHRECTopCommander>();
  for (const list of results) {
    for (const cmd of list) {
      const existing = map.get(cmd.name);
      if (!existing || cmd.numDecks > existing.numDecks) {
        map.set(cmd.name, cmd);
      }
    }
  }

  return [...map.values()].sort((a, b) => b.numDecks - a.numDecks);
}

/**
 * Fetch ALL commanders (up to 100) for an exact color combo from EDHREC.
 * Unlike fetchTopCommanders which returns top 12, this returns the full page.
 * Results are cached for 30 minutes.
 */
const fullCommanderCache = new Map<string, { data: EDHRECTopCommander[]; timestamp: number }>();

async function fetchAllCommandersForColor(colors: string[]): Promise<EDHRECTopCommander[]> {
  const sorted = sortWUBRG(colors, /* excludeC */ true);
  const key = colors.includes('C') ? 'C' : sorted.join('');
  const slug = COLOR_SLUG_MAP[key];
  if (!slug) return [];

  const cached = fullCommanderCache.get(key);
  if (cached && Date.now() - cached.timestamp < TOP_COMMANDER_CACHE_TTL) {
    return cached.data;
  }

  if (offlineActive()) return [];

  try {
    const list = await fetchEdhrecTop({ kind: 'commanders', period: 'year', colors: key });
    const commanders: EDHRECTopCommander[] = list.entries
      .filter((e) => !e.name.includes('//'))
      .map((entry, i) => ({
        rank: i + 1,
        name: entry.name,
        sanitized: formatCommanderNameForUrl(entry.name),
        colorIdentity: key === 'C' ? [] : sorted,
        numDecks: entry.numDecks,
      }));

    fullCommanderCache.set(key, { data: commanders, timestamp: Date.now() });
    return commanders;
  } catch (error) {
    logger.warn(`[EDHREC] Failed to fetch all commanders for "${slug}":`, error);
    return cached?.data ?? [];
  }
}

/**
 * Pull `[name, quantity]` pairs out of an average-deck payload, or null when it
 * matches no shape we know (so the caller can tell "no data" from "no
 * multi-copy cards", which drive different fallbacks in `multiCopy.ts`).
 *
 * EDHREC serves the GROUPED shape as of 2026-08:
 *   { deck: { commander: [...], cards: { "Artifact": [["Sol Ring", 1], …] } } }
 * It previously served a flat `["1 Sol Ring", …]` array, which this still
 * accepts — the flat branch is why the grouped switch went unnoticed: parsing
 * returned null for every commander and the caller silently fell back to a
 * blunt copy count for a year. Both branches are known-live shapes, not
 * speculation; anything else returns null and gets logged.
 */
export function parseAverageDeckQuantities(data: unknown): Array<[string, number]> | null {
  const deck = (data as { deck?: unknown })?.deck;

  // Grouped shape: deck.cards is { <TypeLine>: [[name, qty], …] }.
  const grouped = (deck as { cards?: Record<string, unknown> } | undefined)?.cards;
  if (grouped && typeof grouped === 'object' && !Array.isArray(grouped)) {
    const out: Array<[string, number]> = [];
    for (const group of Object.values(grouped)) {
      if (!Array.isArray(group)) continue;
      for (const row of group) {
        if (!Array.isArray(row)) continue;
        const [name, qty] = row as [unknown, unknown];
        if (typeof name === 'string' && typeof qty === 'number') out.push([name.trim(), qty]);
      }
    }
    return out;
  }

  // Legacy flat shape: ["20 Slime Against Humanity", "1 Sol Ring", …].
  const flat = deck ?? (data as { decklist?: unknown })?.decklist;
  if (Array.isArray(flat)) {
    const out: Array<[string, number]> = [];
    for (const entry of flat) {
      if (typeof entry !== 'string') continue;
      const match = /^(\d+)\s+(.+)$/.exec(entry);
      if (match) out.push([match[2].trim(), parseInt(match[1], 10)]);
    }
    return out;
  }

  return null;
}

/** An EDHREC average deck's spells: what EDHREC calls the typical 99. */
export interface AverageDeckSpells {
  /** Nonland card names, in EDHREC's order. */
  names: string[];
  /** Which page they came from ('theme', 'bracket', 'budget' or 'base'). */
  page: 'theme' | 'bracket' | 'budget' | 'base';
  /** Decks behind the page, 0 when EDHREC didn't say. */
  numDecks: number;
}

/**
 * The spells of EDHREC's average deck for a commander (or a partner pair),
 * from the most specific page that exists: the selected theme, then the
 * target bracket, then the budget/expensive pool, then the plain page.
 * EDHREC has no theme+bracket average decks (403), so they aren't tried.
 * Null when offline or when no page answers with a real deck.
 */
export async function fetchAverageDeckSpells(
  commanderNames: string[],
  opts: { themeSlug?: string; targetBracket?: TargetBracket; budgetOption?: BudgetOption } = {}
): Promise<AverageDeckSpells | null> {
  if (offlineActive() || commanderNames.length === 0) return null;
  const slugs =
    commanderNames.length > 1
      ? getPartnerSlugs(commanderNames[0], commanderNames[1])
      : [formatCommanderNameForUrl(commanderNames[0])];
  const rungs: Array<{ page: AverageDeckSpells['page']; suffix: string }> = [];
  if (opts.themeSlug) rungs.push({ page: 'theme', suffix: `/${opts.themeSlug}` });
  const bracketSuffix = getTargetBracketSuffix(opts.targetBracket);
  if (bracketSuffix) rungs.push({ page: 'bracket', suffix: bracketSuffix });
  const budgetSuffix = getBudgetSuffix(opts.budgetOption);
  if (budgetSuffix) rungs.push({ page: 'budget', suffix: budgetSuffix });
  rungs.push({ page: 'base', suffix: '' });

  for (const rung of rungs) {
    for (const slug of slugs) {
      try {
        const data = await edhrecFetch<unknown>(`/pages/average-decks/${slug}${rung.suffix}.json`);
        const names = parseAverageDeckSpellNames(data);
        // A page with a handful of cards is a stub, not a deck to build from.
        if (names.length < 20) continue;
        const numDecks =
          (data as { container?: { json_dict?: { card?: { num_decks?: number } } } })?.container
            ?.json_dict?.card?.num_decks ?? 0;
        return { names, page: rung.page, numDecks };
      } catch {
        // Try the other slug order, then the next broader page.
      }
    }
  }
  return null;
}

/** Nonland names from an average-deck payload's grouped `deck.cards`. */
export function parseAverageDeckSpellNames(data: unknown): string[] {
  const grouped = (data as { deck?: { cards?: Record<string, unknown> } })?.deck?.cards;
  if (!grouped || typeof grouped !== 'object' || Array.isArray(grouped)) return [];
  const out: string[] = [];
  for (const [group, rows] of Object.entries(grouped)) {
    if (/land/i.test(group) || !Array.isArray(rows)) continue;
    for (const row of rows) {
      if (Array.isArray(row) && typeof row[0] === 'string') out.push(row[0].trim());
    }
  }
  return out;
}

/**
 * Fetch all multi-copy card quantities from an EDHREC average deck.
 * Returns a Map of cardName → quantity for cards with >1 copy, or null if the fetch failed entirely.
 * Returning null (fetch failed) vs empty Map (fetch succeeded, no multi-copy cards) is important
 * for distinguishing fallback behavior.
 */
export async function fetchAverageDeckMultiCopies(
  commanderName: string,
  cardNamesToCheck: string[],
  themeSlug?: string
): Promise<Map<string, number> | null> {
  if (offlineActive()) return null;

  try {
    await rateLimiter.throttle();

    const formatted = formatCommanderNameForUrl(commanderName);
    const themePart = themeSlug ? `/${themeSlug}` : '';
    const endpoint = `/pages/average-decks/${formatted}${themePart}.json`;

    logger.debug(`[EDHREC] Fetching average deck from: ${endpoint}`);

    const response = await edhrecRequest(endpoint);
    if (!response.ok) {
      logger.warn(
        `[EDHREC] Average deck fetch failed (${response.status}) for ${formatted}${themePart}`
      );
      return null;
    }

    const data = await response.json();
    const quantities = parseAverageDeckQuantities(data);

    if (quantities === null) {
      logger.warn('[EDHREC] Average deck payload matched no known shape');
      return null;
    }

    // Build a lookup set for the cards we care about
    const lookupSet = new Set(cardNamesToCheck.map((n) => n.toLowerCase()));
    const result = new Map<string, number>();

    for (const [name, quantity] of quantities) {
      if (quantity > 1 && lookupSet.has(name.toLowerCase())) {
        // Use the original casing from cardNamesToCheck
        const originalName = cardNamesToCheck.find((n) => n.toLowerCase() === name.toLowerCase());
        result.set(originalName ?? name, quantity);
        logger.debug(
          `[EDHREC] Found ${quantity} copies of "${originalName ?? name}" in average deck`
        );
      }
    }

    return result;
  } catch (error) {
    logger.warn('[EDHREC] Failed to fetch average deck multi-copies:', error);
    return null;
  }
}

// --- Combo data ---

const comboCache = new Map<string, { data: EDHRECCombo[]; timestamp: number }>();

interface RawComboEntry {
  cardviews: { name: string; id: string; sanitized: string }[];
  href?: string;
  combo: {
    comboId: string;
    count: number;
    results: string[];
    nonCardPrerequisiteCount: number;
    rank: number;
    comboVote?: { bracket: string };
  };
}

// Maps comboId → EDHREC href path (e.g. "/combos/golgari/250-779")
// Populated when combo list is fetched, used by fetchComboDetails
const comboHrefMap = new Map<string, string>();

interface RawComboResponse {
  container?: {
    json_dict?: {
      cardlists?: RawComboEntry[];
    };
  };
}

/**
 * Same as `fetchCommanderCombos` but doesn't swallow a fetch failure — it
 * rethrows, so a caller that needs to tell "genuinely zero combos" (a common,
 * valid result) apart from "the fetch failed" (e.g. the deck generator's
 * generation-integrity disclosure, S1) can do so. `fetchCommanderCombos`
 * below is the catch-and-degrade wrapper every other caller keeps using
 * unchanged.
 */
export async function fetchCommanderCombosRaw(commanderName: string): Promise<EDHRECCombo[]> {
  const slug = formatCommanderNameForUrl(commanderName);

  const cached = comboCache.get(slug);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.data;
  }

  if (offlineActive()) return [];

  let response: RawComboResponse;
  try {
    response = await edhrecFetch<RawComboResponse>(`/pages/combos/${slug}.json`);
  } catch (error) {
    // A commander with no combos page (new, or never built) gets a 403 from
    // EDHREC, sometimes a 404. That's "no combos", not a failed fetch.
    const status = (error as { status?: number }).status;
    if (status !== 403 && status !== 404) throw error;
    comboCache.set(slug, { data: [], timestamp: Date.now() });
    return [];
  }

  const rawCombos = response.container?.json_dict?.cardlists || [];

  const combos: EDHRECCombo[] = rawCombos.map((entry) => {
    // Store href for later detail fetches
    if (entry.href) comboHrefMap.set(entry.combo.comboId, entry.href);
    const cards = entry.cardviews.map((cv) => ({ name: cv.name, id: cv.id }));
    const rawBracket = entry.combo.comboVote?.bracket;
    return {
      comboId: entry.combo.comboId,
      cards,
      results: entry.combo.results || [],
      deckCount: entry.combo.count || 0,
      rank: entry.combo.rank || 0,
      bracket: typeof rawBracket === 'number' ? rawBracket : null,
      bracketTag: null,
      prereqCount: entry.combo.nonCardPrerequisiteCount || 0,
      cardCount: cards.length,
      href: entry.href ?? null,
    };
  });

  combos.sort((a, b) => b.deckCount - a.deckCount);

  comboCache.set(slug, { data: combos, timestamp: Date.now() });
  return combos;
}

/**
 * Fetch known combos for a commander from EDHREC.
 * Returns combos sorted by popularity (deckCount descending).
 */
export async function fetchCommanderCombos(commanderName: string): Promise<EDHRECCombo[]> {
  try {
    return await fetchCommanderCombosRaw(commanderName);
  } catch (error) {
    logger.error(`[EDHREC] Failed to fetch combos for ${commanderName}:`, error);
    return [];
  }
}

// --- EDHREC combo details ---

export interface ComboDetails {
  prerequisites: string[];
  steps: string[];
  results: string[];
}

const comboDetailsCache = new Map<string, ComboDetails>();

interface RawComboDetailResponse {
  combo?: {
    prerequisites?: { description: string; zones: string[] }[];
    steps?: string[];
    results?: string[];
  };
}

/**
 * Fetch detailed combo info (prerequisites, steps, results) from EDHREC's
 * combo detail page JSON. Uses the href captured during combo list fetch.
 */
export async function fetchComboDetails(comboId: string): Promise<ComboDetails> {
  const cached = comboDetailsCache.get(comboId);
  if (cached) return cached;

  const href = comboHrefMap.get(comboId);
  if (!href) throw new Error(`No EDHREC href for combo ${comboId}`);

  const data = await edhrecFetch<RawComboDetailResponse>(`/pages${href}.json`);
  const combo = data.combo;
  if (!combo) throw new Error('No combo data in response');

  const details: ComboDetails = {
    prerequisites: combo.prerequisites?.map((p) => p.description).filter(Boolean) ?? [],
    steps: combo.steps ?? [],
    results: combo.results ?? [],
  };

  comboDetailsCache.set(comboId, details);
  return details;
}

// --- Card-page lift data ---
//
// EDHREC's per-card page (`/pages/cards/<slug>.json`) lists co-played cards
// under `highliftcards` (distinctive co-plays) and `topcards` (most-played-
// with), plus assorted meta lists (top/new commanders, new cards) that don't
// belong in a co-play candidate pool. Each cardview carries a raw `lift` +
// `inclusion`/`num_decks`/`potential_decks` but no ready-made co-play
// percentage — derived below. The page's top-level `similar` list is
// intentionally not consumed here; it's already indexed locally via
// cardSimilar.ts + public/card-similar.json.

interface RawCardPageView {
  id?: string;
  // Optional despite EDHREC always sending it: toLiftEntry defensively guards
  // a missing/empty name at runtime, so the type shouldn't overpromise.
  name?: string;
  sanitized?: string;
  url?: string;
  lift?: number;
  inclusion?: number;
  num_decks?: number;
  potential_decks?: number;
}

interface RawCardPageList {
  tag: string;
  header?: string;
  cardviews: RawCardPageView[];
}

interface RawCardPageResponse {
  container?: {
    json_dict?: {
      cardlists?: RawCardPageList[];
      similar?: string[]; // not consumed here — see cardSimilar.ts
      /** The page's own card: how many decks run it out of how many could. */
      card?: { num_decks?: number; potential_decks?: number };
    };
  };
}

// Aggregate/other-commander lists — not genuine co-play candidates.
const LIFT_POOL_SKIP_TAGS = new Set(['topcommanders', 'newcommanders', 'newcards']);

/** Strict floor: entries below this sample size are kept but flagged `lowSample`. */
export const LIFT_STRICT_FLOOR = 50;

/**
 * Adaptive low-sample floor: a cardview needs at least this many co-occurring
 * decks to enter the pool at all, scaled down for a niche seed card whose
 * overall potential-deck count is small (otherwise niche seeds would yield an
 * empty pool under the flat strict floor).
 */
export function liftDeckFloor(potentialDecks: number): number {
  return Math.min(50, Math.max(12, Math.round(potentialDecks * 0.02)));
}

function toLiftEntry(cv: RawCardPageView): LiftEntry | null {
  const lift = cv.lift ?? 0;
  if (!cv.name || lift <= 0) return null;
  const numDecks = cv.num_decks ?? cv.inclusion ?? 0;
  const potentialDecks = cv.potential_decks ?? 0;
  if (numDecks < liftDeckFloor(potentialDecks)) return null;
  return {
    name: cv.name,
    lift,
    coPlayPct: potentialDecks > 0 ? Math.round((numDecks / potentialDecks) * 100) : 0,
    numDecks,
    potentialDecks,
    lowSample: numDecks < LIFT_STRICT_FLOOR,
  };
}

/**
 * Pool of co-play candidates from a card page: every non-meta cardlist,
 * floor-filtered and deduped by name (keeping the max-lift occurrence),
 * sorted by lift descending.
 */
export function parseCardLiftPool(raw: RawCardPageResponse): LiftEntry[] {
  const lists = raw.container?.json_dict?.cardlists ?? [];
  checkCardPage(
    lists.filter((l) => !LIFT_POOL_SKIP_TAGS.has(l.tag)).flatMap((l) => l.cardviews ?? [])
  );
  const byName = new Map<string, LiftEntry>();
  for (const list of lists) {
    if (LIFT_POOL_SKIP_TAGS.has(list.tag)) continue;
    for (const cv of list.cardviews ?? []) {
      const entry = toLiftEntry(cv);
      if (!entry) continue;
      const existing = byName.get(entry.name);
      if (!existing || entry.lift > existing.lift) byName.set(entry.name, entry);
    }
  }
  return [...byName.values()].sort((a, b) => b.lift - a.lift || a.name.localeCompare(b.name));
}

/**
 * The two headline card-page relation lists on their own, floor-filtered but
 * NOT deduped/re-sorted against each other — callers that want "why this
 * card" evidence get EDHREC's own curated order.
 */
export function parseCardRelations(raw: RawCardPageResponse): {
  highLift: LiftEntry[];
  topCards: LiftEntry[];
} {
  const lists = raw.container?.json_dict?.cardlists ?? [];
  const build = (tag: string): LiftEntry[] => {
    const cardviews = lists.find((l) => l.tag === tag)?.cardviews ?? [];
    const out: LiftEntry[] = [];
    for (const cv of cardviews) {
      const entry = toLiftEntry(cv);
      if (entry) out.push(entry);
    }
    return out;
  };
  return { highLift: build('highliftcards'), topCards: build('topcards') };
}

/** What a card-page slug answered. `none` is EDHREC having no page for it
 *  (its bucket answers 403/404); `redirect` is its pointer to another card
 *  page; `error` is anything else, worth a retry. */
type CardPageResult =
  | { kind: 'ok'; raw: RawCardPageResponse }
  | { kind: 'none' }
  | { kind: 'redirect'; to: string }
  | { kind: 'error' };

// Every answer but an error is cached, so swiping back to a card with no page
// doesn't ask again.
const cardPageCache = new Map<string, { result: CardPageResult; timestamp: number }>();
const CARD_PAGE_CACHE_TTL = 30 * 60 * 1000; // 30 minutes

// Shared by every card-page reader so a page is fetched (and rate-limited) at
// most once per TTL window regardless of which caller asks first.
async function loadCardPage(slug: string, cardName: string): Promise<CardPageResult> {
  const cached = cardPageCache.get(slug);
  if (cached && Date.now() - cached.timestamp < CARD_PAGE_CACHE_TTL) return cached.result;
  // Offline reads as no page, uncached: EDHREC has no offline shadow.
  if (offlineActive()) return { kind: 'none' };

  try {
    const raw = await edhrecFetch<RawCardPageResponse>(`/pages/cards/${slug}.json`);
    const result: CardPageResult = { kind: 'ok', raw };
    cardPageCache.set(slug, { result, timestamp: Date.now() });
    return result;
  } catch (error) {
    const { status, redirect } = error as { status?: number; redirect?: string };
    let result: CardPageResult | null = null;
    if (status === 403 || status === 404) result = { kind: 'none' };
    else if (redirect) result = { kind: 'redirect', to: redirect };
    if (result) {
      cardPageCache.set(slug, { result, timestamp: Date.now() });
      return result;
    }
    logger.warn(`[EDHREC] Failed to fetch card page for "${cardName}":`, error);
    return { kind: 'error' };
  }
}

async function fetchRawCardPage(cardName: string): Promise<RawCardPageResponse | null> {
  const result = await loadCardPage(formatCommanderNameForUrl(cardName), cardName);
  return result.kind === 'ok' ? result.raw : null;
}

/** One commander a card is played under, and how many of its decks run it. */
export interface CommanderPlay {
  name: string;
  numDecks: number;
  potentialDecks: number;
  /** numDecks / potentialDecks as an unrounded percent. Render it through
   *  `classifyInclusion`, never bare: under 1% reads as Off-meta. */
  pct: number;
}

export type CardPlayedIn =
  | {
      status: 'ok';
      /** EDHREC's page slug, for the link back to it. */
      slug: string;
      /** The card across every deck that could run it, when the page says. */
      card: { numDecks: number; potentialDecks: number; pct: number } | null;
      top: CommanderPlay[];
      new: CommanderPlay[];
    }
  | { status: 'none' }
  | { status: 'error' };

function toCommanderPlay(cv: RawCardPageView): CommanderPlay | null {
  // A partner pair ("Thrasios, Triton Hero // Tymna the Weaver") is two
  // commanders on one page; it has no single card to show or open.
  if (!cv.name || cv.name.includes(' // ')) return null;
  const numDecks = cv.num_decks ?? cv.inclusion ?? 0;
  const potentialDecks = cv.potential_decks ?? 0;
  if (numDecks <= 0 || potentialDecks <= 0) return null;
  return { name: cv.name, numDecks, potentialDecks, pct: (numDecks / potentialDecks) * 100 };
}

/**
 * The commanders a card is played under, off its EDHREC card page: the page's
 * Top Commanders and New Commanders lists in EDHREC's own order, plus the
 * card's own play rate across every deck that could run it.
 */
export function parseCardPlayedIn(
  raw: RawCardPageResponse,
  slug: string
): Extract<CardPlayedIn, { status: 'ok' }> {
  const dict = raw.container?.json_dict;
  const lists = dict?.cardlists ?? [];
  const build = (tag: string): CommanderPlay[] =>
    (lists.find((l) => l.tag === tag)?.cardviews ?? [])
      .map(toCommanderPlay)
      .filter((p): p is CommanderPlay => p !== null);
  const numDecks = dict?.card?.num_decks ?? 0;
  const potentialDecks = dict?.card?.potential_decks ?? 0;
  return {
    status: 'ok',
    slug,
    card:
      numDecks > 0 && potentialDecks > 0
        ? { numDecks, potentialDecks, pct: (numDecks / potentialDecks) * 100 }
        : null,
    top: build('topcommanders'),
    new: build('newcommanders'),
  };
}

/**
 * "Played in" for the card preview. Unlike the deck-generation readers this
 * tells "EDHREC has no page" (render nothing) apart from a failed fetch (offer
 * a retry), and follows a split card's redirect to its real page.
 */
export async function fetchCardPlayedIn(cardName: string): Promise<CardPlayedIn> {
  let slug = formatCommanderNameForUrl(cardName);
  let result = await loadCardPage(slug, cardName);
  const target = result.kind === 'redirect' ? /^\/cards\/([a-z0-9-]+)$/.exec(result.to) : null;
  if (target) {
    slug = target[1];
    result = await loadCardPage(slug, cardName);
  }
  if (result.kind === 'ok') return parseCardPlayedIn(result.raw, slug);
  return result.kind === 'error' ? { status: 'error' } : { status: 'none' };
}

/**
 * Co-play candidate pool for a single seed card, sourced from its EDHREC
 * card page. Soft-fails to `[]` on any network/offline issue — this feeds
 * deck generation, which must continue without EDHREC lift data.
 */
export async function fetchCardLiftPool(cardName: string): Promise<LiftEntry[]> {
  const raw = await fetchRawCardPage(cardName);
  return raw ? parseCardLiftPool(raw) : [];
}
