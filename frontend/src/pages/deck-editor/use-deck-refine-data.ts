import { poolThatFits } from '@/lib/coach/refine-pool-fit';
import type { Change } from '@/lib/coach/deck-change';
import { useDeferredValue, useMemo, useState } from 'react';
import { type Deck } from '@/store/decks';
import { type DeckView } from '@/lib/deck-analysis/deck-view';
import { isCollectionScope, type AiScope } from '@/lib/ai/ai-scope';
import { buildRefinePool } from '@/lib/ai/ai-refine';
import { constrainsToCollection } from '@/deck-builder/services/deckBuilder/deckFilters';
import type {
  SubstituteCandidate,
  SubstitutionPlan,
} from '@/deck-builder/services/deckBuilder/substituteFinder';
import { createSubstitutionPlanMemo } from '@/lib/coach/substitution-plan-memo';
import { collectionLandsAsCards, landUpgradeCandidates } from '@/lib/coach/land-candidates';
import { useSubstituteRanking } from '@/components/deck/useSubstituteRanking';
import type { ScryfallCard } from '@/deck-builder/types';
import { computeLandUpgrades } from '@/deck-builder/services/deckBuilder/landUpgrades';
import { useSearchCards } from '@/lib/search/use-search-cards';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { fetchFixingLands } from './deck-editor-helpers';
import { commandZoneNames, formatBreak } from '@/lib/deck/suggestion-rules';
import { useBanList } from '@/lib/deck/use-ban-list';
import type { EnrichedCard } from '@spellcontrol/binder-routing';

/** The plan without the cards the live ban list names; a row whose pick is one
 *  takes its next owned option. */
function withoutBanned(
  plan: SubstitutionPlan | null,
  banned: ReadonlySet<string> | null
): SubstitutionPlan | null {
  if (!plan || !banned?.size) return plan;
  const rows = plan.rows.flatMap((row) => {
    const [pick, ...rest] = [row, ...(row.alternatives ?? [])].filter(
      (r) => !banned.has(r.usedName)
    );
    return pick ? [{ ...pick, alternatives: rest }] : [];
  });
  return { ...plan, rows };
}

export function useDeckRefineData({
  collectionCards,
  view,
  deck,
  ownedNames,
  liveRoleCounts,
  commanderColorIdentity,
  deckCards,
  deckCardNames,
  settingsFit,
}: {
  /** The deck settings' keep-or-drop check (`useCoachSettings`). */
  settingsFit?: (change: Change) => boolean;
  collectionCards: EnrichedCard[];
  view: DeckView;
  deck: Deck;
  ownedNames: Set<string>;
  liveRoleCounts: Record<string, number> | undefined;
  commanderColorIdentity: string[];
  deckCards: ScryfallCard[];
  deckCardNames: Set<string>;
}) {
  // Owned-substitute plan ("From your collection") — derived live from the
  // persisted gap analysis + the live collection (ownership is intentionally a
  // UI-layer concern; the analysis orchestrator stays collection-agnostic).
  // For each EDHREC staple the deck wants but doesn't own, find an owned card
  // filling the same role within color identity. Pure + cheap → recompute on
  // change rather than persist.
  // One candidate per NAME, not per physical copy: the finder ranks by name
  // (role, identity, similarity are all per card, not per copy), so 11.5k
  // copies collapse to ~4.4k names — and the pool survives deck edits (E276).
  const format = deck?.format ?? 'commander';
  const bannedNames = useBanList(DECK_FORMAT_CONFIGS[format].legalityKey);
  // Banned and not-legal cards never enter the owned pools.
  const ownedPool = useMemo(() => {
    const byName = new Map<string, SubstituteCandidate>();
    for (const c of collectionCards) {
      if (byName.has(c.name) || formatBreak(c, format)) continue;
      byName.set(c.name, {
        name: c.name,
        colorIdentity: c.colorIdentity ?? [],
        cmc: c.cmc,
        typeLine: c.typeLine,
      });
    }
    return [...byName.values()];
  }, [collectionCards, format]);
  // E517: v2 re-ranks the owned alternatives once its card facts load (the Coach tab asks).
  const substitutesReady = useSubstituteRanking(view === 'tune');
  // Ranking the owned cards is slow, so it reads a deferred copy of its inputs,
  // deferred as one value so a plan never mixes two edits: the edit paints
  // first and the plan follows (E1209).
  const substitutionDeckId = deck && DECK_FORMAT_CONFIGS[deck.format].hasCommander ? deck.id : null;
  const { cards, gapAnalysis, roleTargets, cardInclusionMap } = deck;
  // The commander and partner are in the deck too: never a stand-in for the 99.
  const commander = deck?.commander;
  const partner = deck?.partnerCommander;
  const commanderNames = useMemo(
    () => commandZoneNames({ commander: commander ?? null, partnerCommander: partner ?? null }),
    [commander, partner]
  );
  const substitutionNow = useMemo(
    () => ({
      deckId: substitutionDeckId,
      cards,
      commanderNames,
      gapAnalysis,
      roleTargets,
      cardInclusionMap,
      roleCounts: liveRoleCounts,
      ownedNames,
      ownedPool,
      identity: commanderColorIdentity,
      rerankReady: substitutesReady,
    }),
    [
      substitutionDeckId,
      cards,
      commanderNames,
      gapAnalysis,
      roleTargets,
      cardInclusionMap,
      liveRoleCounts,
      ownedNames,
      ownedPool,
      commanderColorIdentity,
      substitutesReady,
    ]
  );
  const substitutionInput = useDeferredValue(substitutionNow, null);
  const [planSubstitutes] = useState(createSubstitutionPlanMemo);
  const deferredPlan = useMemo(
    () => (substitutionInput?.deckId ? planSubstitutes(substitutionInput) : null),
    [substitutionInput, planSubstitutes]
  );
  // Straight after switching decks the answer is still the last deck's.
  const rankedPlan = substitutionInput?.deckId === substitutionDeckId ? deferredPlan : null;
  // A ban newer than the stored data is dropped from the answer, without ranking
  // the collection again when the list arrives.
  const substitutionPlan = useMemo(
    () => withoutBanned(rankedPlan, bannedNames),
    [rankedPlan, bannedNames]
  );

  // Strong on-color duals for the deck's colors, fetched live for the
  // "Re-analyze lands" tool's acquire rows (duals worth getting, not just ones
  // you own). Gated to 2+ color decks (minLength 2) — mono-color decks have no
  // duals to fetch; the owned-swap path still works for them. Cached 10min by
  // the search client, so re-opens are cheap. Failure is silent → owned-only.
  const identityKey = useMemo(
    () => [...commanderColorIdentity].sort().join(''),
    [commanderColorIdentity]
  );
  const { results: fetchedFixingLands, loading: landsLoading } = useSearchCards(identityKey, {
    fetcher: fetchFixingLands,
    limit: 60,
    minLength: 2,
  });

  // Merit-based land upgrades — the "Re-analyze lands" tool. Scores on-color
  // candidate lands by intrinsic strength (popularity-blind, so a strong new
  // land EDHREC hasn't rated still surfaces) and proposes safe swaps for weak
  // lands in the deck. Candidate pool = the user's OWNED unused lands (apply-now)
  // + the fetched duals above (acquire). EnrichedCard is camelCase and lacks
  // produced_mana; we map owned copies to the ScryfallCard shape the engine reads
  // (producedManaColors' oracle-text fallback recovers colors) — mirroring
  // classifyOwnedCommanderPlaystyles. Fetched cards are already full ScryfallCards.
  const landUpgrades = useMemo(() => {
    const identity = new Set(commanderColorIdentity);
    if (!deck || identity.size === 0) return [];
    const owned = collectionLandsAsCards(collectionCards);
    const pool = landUpgradeCandidates(owned, fetchedFixingLands).filter(
      (c) => !formatBreak(c, deck.format)
    );
    return computeLandUpgrades(deckCards, identity, pool, ownedNames, deck.cardInclusionMap);
  }, [deck, commanderColorIdentity, collectionCards, deckCards, fetchedFixingLands, ownedNames]);
  const legalLandUpgrades = useMemo(
    () =>
      bannedNames?.size
        ? landUpgrades
            .filter((m) => !bannedNames.has(m.inName))
            .map((m) => ({
              ...m,
              alternatives: m.alternatives?.filter((a) => !bannedNames.has(a.inName)),
            }))
        : landUpgrades,
    [landUpgrades, bannedNames]
  );

  /**
   * The engine's suggestions for the AI refine pass (T102 slice 4). Assembled
   * from lanes the coach ALREADY computed, so there is no new engine call and
   * the deterministic generator stays untouched.
   *
   * These are EVIDENCE, not the model's whole world — it also searches the card
   * database server-side. See `buildRefinePool` for why that changed and for
   * which of these lanes actually contain anything on a real deck.
   *
   * Owned-only builds still filter here via the same `constrainsToCollection`
   * predicate generation itself used (the fine-grained strategy survives on
   * `buildReport`, not `generationContext`, which only persists the boolean),
   * but the guarantee is enforced on the server now.
   *
   * A hand-built deck has no `buildReport`, so this alone defaults false —
   * callers OR it with the user's live `ownedOnly` toggle so the AI panel
   * still respects "owned only" on decks that were never generated.
   */
  const refineOwnedOnly = useMemo(
    () => constrainsToCollection(deck?.buildReport?.collectionStrategy ?? 'prefer'),
    [deck?.buildReport?.collectionStrategy]
  );
  /**
   * The deck's AI sources contract (T112). The player's choice wins; until
   * they make one, a deck built from the collection or mostly owned already
   * reads as "cards you own" — that default is what stops a hand-built deck
   * from being prescribed a shopping list on its very first reading. The
   * threshold is coarse on purpose: once the player touches the control the
   * answer is persisted and this derivation never runs again for the deck.
   */
  const aiScope: AiScope = useMemo(() => {
    if (deck?.aiScope) return deck.aiScope;
    if (refineOwnedOnly) return 'owned';
    const cards = deck?.cards ?? [];
    if (cards.length === 0) return 'any';
    const owned = cards.filter((c) => ownedNames.has(c.card.name)).length;
    return owned / cards.length >= 0.8 ? 'owned' : 'any';
  }, [deck?.aiScope, deck?.cards, refineOwnedOnly, ownedNames]);
  /** E274: the Coach tab's live refine reading, for the feed's "AI agrees" join. */
  const [aiAgrees, setAiAgrees] = useState<ReadonlyMap<string, string> | null>(null);
  const refinePool = useMemo(
    () =>
      deck
        ? buildRefinePool({
            ...poolThatFits(
              {
                gaps: deck.gapAnalysis ?? [],
                synergy: deck.synergyAnalysis?.suggestions ?? [],
                substitutes: substitutionPlan?.rows ?? [],
                hiddenGems: deck.hiddenGems ?? [],
                landUpgrades: legalLandUpgrades,
              },
              settingsFit,
              ownedNames
            ),
            deckNames: deckCardNames,
            ownedNames: isCollectionScope(aiScope) ? ownedNames : undefined,
          })
        : [],
    [deck, substitutionPlan, legalLandUpgrades, deckCardNames, aiScope, ownedNames, settingsFit]
  );

  return {
    refinePool,
    aiScope,
    landUpgrades: legalLandUpgrades,
    landsLoading,
    setAiAgrees,
    substitutionPlan,
    aiAgrees,
  };
}
