import { liveEarlierTakes } from './another-take';
import { logger } from '@/lib/util/logger';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { haptics } from '@/lib/util/haptics';
import { toast } from '@/store/toasts';
import { defaultCustomization, useDeckBuilderStore } from '@/deck-builder/store';
import { generateDeck } from '@/deck-builder/services/deckBuilder/deckGenerator';
import { readsFreeCopies, skipsOwnedCards } from '@/deck-builder/services/deckBuilder/deckFilters';
import {
  fetchCommanderData,
  fetchPartnerCommanderData,
} from '@/deck-builder/services/edhrec/client';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore, type Deck } from '@/store/decks';
import { useCubeStore, type SavedCube } from '@/store/cube';
import type { EnrichedCard } from '@/types/index';
import { saveGeneratedDeck } from './save-generated-deck';
import { defaultNewDeckVisibility, type NewDeckVisibility } from './new-deck-visibility';
import {
  buildAvailableCollection,
  buildBasicPrintingAvailability,
  countCommittedExcluded,
  type BasicPrintingAvail,
} from '@/lib/collection/collection-availability';
import { validateGeneratedDeck } from './deck-validation';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import type { SubstituteCandidate } from '@/deck-builder/services/deckBuilder/substituteFinder';
import type {
  ScryfallCard,
  EDHRECTheme,
  ThemeResult,
  GeneratedDeck,
  DeckFormatConfig,
  CollectionStrategy,
} from '@/deck-builder/types';
import type { ComboSeedContext } from '@/types/combos';

import { userMessage } from '@/lib/util/user-error';
import { useCommanderProfile } from './use-commander-profile';
import { checkBuildFeasibility, type BuildShortfall } from './build-feasibility';
/**
 * Hard gate a freshly generated deck before it's ever saved (E128): illegal
 * cards, color-identity violations, over/under size, copy-limit violations,
 * and an absurdly-low land count are all rejected here, not just flagged
 * afterward on the saved deck's display badge. Pure and exported so it's
 * unit-testable without mounting the store-heavy build() flow — mirrors
 * resolveGenerationDestination below.
 */
export function checkGenerationGate(
  generated: GeneratedDeck,
  config: DeckFormatConfig
): { ok: true } | { ok: false; message: string } {
  // The generator already knows why this deck can't be built (E1142): say that,
  // not the under-size count or land floor it leads to.
  if (generated.buildRefusal) return { ok: false, message: generated.buildRefusal };
  const mainboard = Object.values(generated.categories).flat();
  const issues = validateGeneratedDeck(mainboard, config, {
    commander: generated.commander,
    partnerCommander: generated.partnerCommander,
  });
  if (issues.length === 0) return { ok: true };
  const [first, ...rest] = issues;
  const more = rest.length > 0 ? ` (+${rest.length} more)` : '';
  return {
    ok: false,
    message: `Couldn't build a legal deck. ${first.cardName}: ${first.detail}.${more}`,
  };
}

interface Options {
  /** Seed themes (e.g. from a re-generate prefill). */
  initialThemes?: EDHRECTheme[];
  /** Fire a success haptic when the build lands (native guided flow). */
  haptic?: boolean;
  /** Optional page-owned exit animation before the generated deck route takes over. */
  beforeNavigate?: () => void | Promise<void>;
  /** Deck this build regenerated from — on completion, lands on the compare
   * diff (source vs new) instead of the new deck's editor. */
  sourceDeckId?: string;
  /**
   * Creation-time hand-off, fired once the generated deck exists and its
   * destination is known, but before this hook navigates. Exists so a page's
   * Private/Public fieldset actually applies to a *generated* deck: publishing
   * can only happen after `saveGeneratedDeck`, and the publish flow owns its
   * own navigation (the display-name substep can defer it indefinitely), so
   * it's handed the destination rather than racing this hook to it.
   *
   * Return `true` to mean "I've taken over navigation" — this hook then leaves
   * routing alone. Anything falsy (including no handler at all) keeps the
   * normal navigate below, so the non-publishing path is untouched.
   */
  onCreated?: (
    deckId: string,
    destination: string,
    navState?: Record<string, unknown>
  ) => boolean | Promise<boolean>;
  /** Combo this build was seeded from (E215) — relayed into the completed
   *  build's one-shot nav state so the post-build summary can confirm the
   *  combo assembled. Never persisted on the deck; see ComboSeedContext. */
  comboContext?: ComboSeedContext;
  /** The page's Public/Friends/Private choice for the new deck. Omitted: the
   *  signed-in default (see defaultNewDeckVisibility). */
  initialVisibility?: NewDeckVisibility;
}

/**
 * Where a completed build should land: the source-vs-new compare diff when
 * this was a regenerate and the source deck is still around, otherwise the
 * new deck's editor (also the fallback if the source was deleted mid-build).
 */
export function resolveGenerationDestination(
  newDeckId: string,
  sourceDeckId: string | undefined,
  existingDeckIds: Set<string>
): string {
  if (sourceDeckId && existingDeckIds.has(sourceDeckId)) {
    return `/decks/compare?a=${sourceDeckId}&b=${newDeckId}`;
  }
  return `/decks/${newDeckId}`;
}

/**
 * One-shot router-state flags the editor reads when a build lands:
 *   - justGenerated → auto-open the build-report sheet. A compare landing has
 *     no report to show, so it carries no state at all.
 *   - promptVisibility → show DeckPublishNudge, for a surface that never
 *     offered a creation-time visibility choice (the guided/brew builders).
 *   - comboContext → relayed as-is (E215) so the build-report sheet can
 *     confirm the seeded combo assembled. A compare landing carries no state
 *     at all, same as the other two.
 *
 * `offeredVisibilityChoice` is derived from the presence of an `onCreated`
 * hand-off rather than a second opt-in flag, precisely so the two can't
 * drift: a page either wires the Private/Public fieldset in, or it gets the
 * post-landing nudge — never neither (the silent-private hole this closes),
 * never both. Pure + exported so that rule is unit-testable without mounting
 * the store-heavy build() flow, same as resolveGenerationDestination above.
 */
export function resolveGenerationNavState(
  landedOnCompare: boolean,
  offeredVisibilityChoice: boolean,
  comboContext?: ComboSeedContext
): Record<string, unknown> | undefined {
  if (landedOnCompare) return undefined;
  return {
    justGenerated: true,
    ...(offeredVisibilityChoice ? {} : { promptVisibility: true }),
    ...(comboContext ? { comboContext } : {}),
  };
}

/**
 * Shared orchestration for the commander deck-generation surfaces (the
 * single-page "New deck" form, Brew mode, and the editor's regenerate). They
 * drive the same engine with identical EDHREC pre-fetch, collection-mode
 * handling, and progress lifecycle — keeping that here is the only way they
 * stay in lockstep.
 * The pages own their own layout/chrome; this owns the generation logic.
 */
/**
 * The owned names a build reads for a strategy. "Only mine" and "Mine first" read
 * free copies only (`readsFreeCopies`); the rest read every owned name.
 */
export function ownedScope(
  strategy: CollectionStrategy,
  collectionCards: EnrichedCard[],
  decks: Deck[],
  savedCubes: readonly SavedCube[]
): { names: Set<string>; counts?: Map<string, number> } {
  if (readsFreeCopies(strategy))
    return buildAvailableCollection(collectionCards, decks, savedCubes);
  return { names: new Set(collectionCards.map((c) => c.name)) };
}

export function useDeckGeneration({
  initialThemes,
  haptic = false,
  beforeNavigate,
  sourceDeckId,
  onCreated,
  comboContext,
  initialVisibility,
}: Options = {}) {
  const navigate = useNavigate();

  const commander = useDeckBuilderStore((s) => s.commander);
  const setCommander = useDeckBuilderStore((s) => s.setCommander);
  const partnerCommander = useDeckBuilderStore((s) => s.partnerCommander);
  const setPartnerCommander = useDeckBuilderStore((s) => s.setPartnerCommander);
  const colorIdentity = useDeckBuilderStore((s) => s.colorIdentity);
  const customization = useDeckBuilderStore((s) => s.customization);
  const updateCustomization = useDeckBuilderStore((s) => s.updateCustomization);
  const setEdhrecStats = useDeckBuilderStore((s) => s.setEdhrecStats);
  const setEdhrecLandSuggestion = useDeckBuilderStore((s) => s.setEdhrecLandSuggestion);

  const collectionCards = useCollectionStore((s) => s.cards);
  const decks = useDecksStore((s) => s.decks);
  const savedCubes = useCubeStore((s) => s.saved);
  const createDeck = useDecksStore((s) => s.createDeck);

  const [progress, setProgress] = useState<{ message: string; percent: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBuilding, setIsBuilding] = useState(false);
  // E1119: the collection can't supply the deck the settings ask for. Held
  // here until the player builds anyway or goes back to the settings.
  const [shortfall, setShortfall] = useState<BuildShortfall | null>(null);
  const shortfallAccepted = useRef(false);
  const [selectedThemes, setSelectedThemes] = useState<EDHRECTheme[]>(() => initialThemes ?? []);
  const progressRef = useRef<HTMLDivElement>(null);

  // Scroll the progress takeover into view the moment generation begins —
  // it can fire from the bottom of a long form, behind the native nav FAB.
  const showProgress = progress !== null;
  useEffect(() => {
    if (!showProgress) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    progressRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
  }, [showProgress]);

  // The pre-fetch effect below caches the commander's page; its themes feed the Voltron veto.
  const commanderProfile = useCommanderProfile(commander);

  const selectedThemeSlugs = useMemo(
    () => new Set(selectedThemes.map((t) => t.slug)),
    [selectedThemes]
  );

  const toggleTheme = useCallback((theme: EDHRECTheme) => {
    setSelectedThemes((prev) => {
      const exists = prev.some((t) => t.slug === theme.slug);
      return exists ? prev.filter((t) => t.slug !== theme.slug) : [...prev, theme];
    });
  }, []);

  const selectCommander = useCallback(
    (card: ScryfallCard | null) => {
      setCommander(card);
      setSelectedThemes([]);
    },
    [setCommander]
  );

  // Pre-fetch the EDHREC land suggestion when a commander is picked, so the
  // customizer can show the "✓ suggested" land counts before generation. A
  // partner pair reads the pair's own page, the one the generator builds from;
  // either commander's solo page gives a different count for the same pair.
  // Themes are intentionally NOT auto-selected: an oracle-derived guess was
  // often wrong (it steered off the commander's actual popular archetypes), so
  // a wrong default was worse than none. The picker (sorted by deck count) +
  // the no-theme hint cover the empty state instead.
  useEffect(() => {
    if (!commander) return;
    let cancelled = false;
    (partnerCommander
      ? fetchPartnerCommanderData(commander.name, partnerCommander.name)
      : fetchCommanderData(commander.name)
    )
      .then((data) => {
        if (cancelled || !data) return;
        const total = data.stats.landDistribution?.total ?? 37;
        const nonbasic = data.stats.landDistribution?.nonbasic ?? 15;
        setEdhrecLandSuggestion({ landCount: total, nonBasicLandCount: nonbasic });
        setEdhrecStats(data.stats);
        // Auto-apply suggestion if the user hasn't manually changed lands yet.
        // The suggestion describes a 100-card deck: a format with its own deck
        // size (Brawl's 60) keeps the land counts the page stamped, because
        // setCommander() clears userEditedLands when the commander is picked
        // (E479 shipped 35 lands in a 60-card deck that way).
        const state = useDeckBuilderStore.getState();
        if (
          !state.userEditedLands &&
          state.customization.deckFormat === defaultCustomization.deckFormat
        ) {
          updateCustomization({ landCount: total, nonBasicLandCount: nonbasic });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [commander, partnerCommander, setEdhrecLandSuggestion, setEdhrecStats, updateCustomization]);

  const build = useCallback(async () => {
    if (!commander) return;
    setError(null);
    // E1117: a Regenerate rebuilds the deck it came from, so the copies that
    // deck holds are free for the new build, as they are for Re-check lands.
    // Counting them as claimed left an "Only mine" regenerate almost nothing.
    const otherDecks = sourceDeckId ? decks.filter((d) => d.id !== sourceDeckId) : decks;
    const accepted = shortfallAccepted.current;
    shortfallAccepted.current = false;
    if (!accepted && customization.collectionMode && !skipsOwnedCards(customization)) {
      const scope = ownedScope(
        customization.collectionStrategy,
        collectionCards,
        otherDecks,
        savedCubes
      ).names;
      const short = checkBuildFeasibility({
        customization,
        hasPartner: !!partnerCommander,
        colorIdentity,
        commanderNames: [commander.name, ...(partnerCommander ? [partnerCommander.name] : [])],
        collection: collectionCards,
        scope,
      });
      // An empty scope has its own message below, with nothing to build from.
      // Owned cards that are all off-color still ask here.
      if (short && scope.size > 0) {
        setShortfall(short);
        return;
      }
    }
    setIsBuilding(true);
    setProgress({ message: 'Consulting the Oracle…', percent: 5 });
    try {
      const bracket =
        customization.targetBracket !== 'all' ? customization.targetBracket : undefined;
      const data = await (
        partnerCommander
          ? fetchPartnerCommanderData(commander.name, partnerCommander.name, undefined, bracket)
          : fetchCommanderData(commander.name, undefined, bracket)
      ).catch(() => null);
      if (data) {
        setEdhrecStats(data.stats);
        const total = data.stats.landDistribution?.total ?? 37;
        const nonbasic = data.stats.landDistribution?.nonbasic ?? 15;
        setEdhrecLandSuggestion({ landCount: total, nonBasicLandCount: nonbasic });
      }

      let collectionNames: Set<string> | undefined;
      let collectionAvailableCounts: Map<string, number> | undefined;
      let committedExcluded: number | undefined;
      // Per-printing breakdown of free owned basics, so generation pulls real
      // groups of the player's basic-land printings (built for any owned-aware
      // mode; based on free copies so we never stamp a printing they can't supply).
      let collectionBasicPrintings: Map<string, BasicPrintingAvail[]> | undefined;
      // "Skip my cards" reads the collection only to leave it out: the
      // generator gets no owned pool, just the names to ban.
      let excludedOwnedNames: Set<string> | undefined;
      if (skipsOwnedCards(customization)) {
        excludedOwnedNames = new Set(collectionCards.map((c) => c.name));
        const skipped = countCommittedExcluded(collectionCards, new Set(), colorIdentity);
        if (skipped > 0) committedExcluded = skipped;
      } else if (customization.collectionMode) {
        collectionBasicPrintings = buildBasicPrintingAvailability(
          collectionCards,
          otherDecks,
          savedCubes
        );
        const scope = ownedScope(
          customization.collectionStrategy,
          collectionCards,
          otherDecks,
          savedCubes
        );
        collectionNames = scope.names;
        if (customization.collectionStrategy === 'available') {
          collectionAvailableCounts = scope.counts;
          const excluded = countCommittedExcluded(collectionCards, scope.names, colorIdentity);
          if (excluded > 0) committedExcluded = excluded;
        }
        // "Mine first" only leans on free copies, so with every copy committed it
        // builds as if from any card rather than stopping.
        const allCommittedPrefer =
          customization.collectionStrategy === 'prefer' && collectionCards.length > 0;
        if (collectionNames.size === 0 && !allCommittedPrefer) {
          setError(
            customization.collectionStrategy === 'available'
              ? 'All your cards are committed to other decks. Free up copies or switch to "Only my cards".'
              : customization.collectionStrategy === 'prefer'
                ? 'Your collection is empty. Import cards on the Collection page to prioritize cards you own.'
                : 'Your collection is empty. Import cards on the Collection page to build with only your cards.'
          );
          setIsBuilding(false);
          setProgress(null);
          return;
        }
      }

      // Lean owned pool (one entry per available card name) so the owned-only
      // relaxation can substitute the closest owned card rather than reaching
      // outside the collection. `collectionNames` already reflects the chosen
      // strategy (free copies for 'available', all owned for 'full'), so keying
      // off it keeps the pool strategy-correct.
      let collectionPool: SubstituteCandidate[] | undefined;
      if (collectionNames) {
        const byName = new Map<string, SubstituteCandidate>();
        for (const c of collectionCards) {
          if (!collectionNames.has(c.name) || byName.has(c.name)) continue;
          byName.set(c.name, {
            name: c.name,
            colorIdentity: c.colorIdentity ?? [],
            cmc: c.cmc,
            typeLine: c.typeLine,
            // Generation resolves an owned card by its printing id, never a
            // look-alike name (ownedCardResolution.ts).
            scryfallId: c.scryfallId || undefined,
            oracleId: c.oracleId,
            edhrecRank: c.edhrecRank,
          });
        }
        if (byName.size > 0) collectionPool = [...byName.values()];
      }

      const themesForGenerator: ThemeResult[] = selectedThemes.map((t) => ({
        name: t.name,
        source: 'edhrec',
        slug: t.slug,
        deckCount: t.count,
        popularityPercent: t.popularityPercent,
        isSelected: true,
      }));

      const deck = await generateDeck({
        commander,
        partnerCommander,
        colorIdentity,
        // Earlier takes count only at the settings they were built at (E1116).
        customization: {
          ...customization,
          tempEarlierTakes: liveEarlierTakes(customization, themesForGenerator),
        },
        selectedThemes: themesForGenerator,
        collectionNames,
        collectionAvailableCounts,
        collectionBasicPrintings,
        collectionPool,
        excludedOwnedNames,
        onProgress: (message, percent) => setProgress({ message, percent }),
      });

      const formatConfig = DECK_FORMAT_CONFIGS[customization.mtgFormat ?? 'commander'];
      const gate = checkGenerationGate(deck, formatConfig);
      if (!gate.ok) {
        throw new Error(gate.message);
      }

      updateCustomization({
        tempBannedCards: [],
        tempMustIncludeCards: [],
        tempDemotedCards: [],
        tempEarlierTakes: undefined,
        tempTakeLands: [],
      });

      // Every deck, the Regenerate source included: it still exists beside the
      // new build until the player picks one, so its copies stay bound to it
      // and the new deck lists them as shared.
      const id = saveGeneratedDeck(
        deck,
        customization,
        themesForGenerator,
        decks,
        collectionCards,
        createDeck,
        committedExcluded,
        initialVisibility ?? defaultNewDeckVisibility()
      );
      if (haptic) haptics.success();
      await beforeNavigate?.();
      // Read the store directly rather than the closed-over `decks` —
      // generation can run long enough for it to go stale.
      const existingDeckIds = new Set(useDecksStore.getState().decks.map((d) => d.id));
      const destination = resolveGenerationDestination(id, sourceDeckId, existingDeckIds);
      const landedOnCompare = sourceDeckId != null && existingDeckIds.has(sourceDeckId);
      // Computed once, so the hand-off below and the navigate below it can't
      // drift apart. See resolveGenerationNavState for what each flag means.
      const navState = resolveGenerationNavState(landedOnCompare, !!onCreated, comboContext);
      if (await onCreated?.(id, destination, navState)) return;
      if (landedOnCompare) {
        toast.show({ message: 'Comparing your previous build with the new one.', tone: 'info' });
        navigate(destination);
      } else {
        // (incl. the "committed to other decks" conflict note.)
        navigate(destination, { state: navState });
      }
    } catch (e) {
      logger.error('[DeckBuilder] generation failed:', e);
      setError(userMessage(e, "Couldn't build the deck."));
    } finally {
      setIsBuilding(false);
      setProgress(null);
    }
  }, [
    commander,
    partnerCommander,
    customization,
    colorIdentity,
    selectedThemes,
    collectionCards,
    decks,
    savedCubes,
    createDeck,
    setEdhrecStats,
    setEdhrecLandSuggestion,
    updateCustomization,
    navigate,
    haptic,
    beforeNavigate,
    sourceDeckId,
    onCreated,
    comboContext,
    initialVisibility,
  ]);

  const buildAnyway = useCallback(() => {
    shortfallAccepted.current = true;
    setShortfall(null);
    void build();
  }, [build]);
  const dismissShortfall = useCallback(() => setShortfall(null), []);

  return {
    shortfall,
    buildAnyway,
    dismissShortfall,
    // store-derived values the pages render with
    commander,
    partnerCommander,
    setPartnerCommander,
    colorIdentity,
    customization,
    updateCustomization,
    commanderProfile,
    // theme state
    selectedThemes,
    selectedThemeSlugs,
    toggleTheme,
    // actions + lifecycle
    selectCommander,
    build,
    isBuilding,
    progress,
    error,
    progressRef,
  };
}
