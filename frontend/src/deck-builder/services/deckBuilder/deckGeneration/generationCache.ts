import { logger } from '@/lib/util/logger';
import type {
  BudgetOption,
  DeckDataSource,
  EDHRECCombo,
  EDHRECCommanderData,
  TargetBracket,
} from '@/deck-builder/types';
import type { AlternatePoolResult } from '../phaseAlternatePool';
import type { GenerationContext, GenerationState } from './state';

// ---- Fast regeneration cache ----
// Holds what the first generation FETCHED (EDHREC pages, combos, the Game
// Changer list, an alternative mode's Scryfall pool) so a regeneration (ban a
// card, add a must-include, tweak settings) skips the network. It holds nothing
// a build derives: the owned-only wideners, the archetype blend, the mode
// constraint on the Scryfall query and the integrity notes run on every build
// from this raw data, so a warm build is the deck a cold build gives (E1142).
// Every entry is a deep copy in both directions: no phase can change it.

/** The fetch battery's results (acquireCommanderDataPhase). */
export interface CachedPrefetch {
  combos: EDHRECCombo[];
  gameChangerNames: Set<string>;
  combosFetchFailed: boolean;
  /** The EDHREC substitute index loaded (the substitute integrity note). */
  cardSimilarAvailable: boolean;
}

/** The pool ladder's results (acquireCardPoolPhase), before any widener. */
export interface CachedPool {
  edhrecData: EDHRECCommanderData;
  themeOverlapCounts: Map<string, number>;
  dataSource: DeckDataSource;
  bracketPoolFallbackNote: string | undefined;
  /** An alternative mode's pool, minus `data` (that is `edhrecData`). */
  altPool: Omit<AlternatePoolResult, 'data'> | null;
}

interface GenerationCache {
  key: string;
  prefetch: CachedPrefetch;
  pool: CachedPool;
}

let generationCache: GenerationCache | null = null;

/**
 * Exactly the inputs that decide which pages are fetched. Theme order is part
 * of it: the merged theme page takes the first theme's stats (themePages.ts).
 */
function buildCacheKey(context: GenerationContext): string {
  const { commander, partnerCommander, customization } = context;
  const themeSlugs =
    context.selectedThemes
      ?.filter((t) => t.isSelected && t.source === 'edhrec' && t.slug)
      .map((t) => t.slug!) ?? [];
  return JSON.stringify({
    commanderName: commander.name,
    partnerName: partnerCommander?.name ?? null,
    themeSlugs,
    targetBracket: (customization.targetBracket !== 'all'
      ? customization.targetBracket
      : undefined) as TargetBracket | undefined,
    budgetOption: (customization.budgetOption !== 'any'
      ? customization.budgetOption
      : undefined) as BudgetOption | undefined,
    // The alternative generators' pool inputs (phaseAlternatePool.ts), and PDH:
    // same commander, same mode, different legal pool.
    modeKey: [
      customization.generationMode ?? 'edhrec',
      customization.artThemeTag ?? '',
      customization.historicalYear ?? '',
      customization.permanentsOnly ? 'perm' : '',
      customization.mtgFormat ?? 'commander',
    ].join('|'),
  });
}

/** A private copy of the cached fetch for this build, or null on a miss. */
export function readGenerationCache(
  context: GenerationContext
): { prefetch: CachedPrefetch; pool: CachedPool } | null {
  if (!generationCache || generationCache.key !== buildCacheKey(context)) return null;
  return structuredClone({ prefetch: generationCache.prefetch, pool: generationCache.pool });
}

export function clearGenerationCache(): void {
  generationCache = null;
  logger.debug('[DeckGen] Generation cache cleared');
}

/** A copy of the cached EDHREC page from the most recent fetch. */
export function getGenerationCacheEdhrecData(): EDHRECCommanderData | null {
  return generationCache ? structuredClone(generationCache.pool.edhrecData) : null;
}

export interface PopulateGenerationCacheContext {
  usingCache: boolean;
  /** The fetch battery's results; absent, nothing is cached. */
  prefetch?: CachedPrefetch;
  altPool: AlternatePoolResult | null;
}

/**
 * ── Phase A (part 3): cache write-back ──
 * Called by acquireCardPoolPhase once the pool ladder settles and BEFORE the
 * wideners run, so the cache holds the pages as fetched.
 */
export function populateGenerationCachePhase(
  state: GenerationState,
  ctx: PopulateGenerationCacheContext
): void {
  const { usingCache, prefetch, altPool } = ctx;
  // A Scryfall stand-in pool (E1057) is never cached: a retry should ask EDHREC again.
  if (usingCache || !prefetch || !state.edhrecData || state.noEdhrecReason) return;
  const altMeta = altPool && { ...altPool, data: undefined };
  generationCache = structuredClone({
    key: buildCacheKey(state.context),
    prefetch,
    pool: {
      edhrecData: state.edhrecData,
      themeOverlapCounts: state.themeOverlapCounts,
      dataSource: state.dataSource,
      bracketPoolFallbackNote: state.bracketPoolFallbackNote,
      altPool: altMeta,
    },
  });
  logger.debug('[DeckGen] Generation cache populated for fast regeneration');
}
