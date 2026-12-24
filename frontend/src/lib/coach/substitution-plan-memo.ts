import {
  buildSubstitutionOptions,
  type SubstituteCandidate,
  type SubstitutionPlan,
} from '@/deck-builder/services/deckBuilder/substituteFinder';
import * as substitutesV2 from '@/deck-builder/services/substitutes/surfaces';
import { hasCardSimilar } from '@/deck-builder/services/deckBuilder/cardSimilar';
import { hasTaggerData } from '@/deck-builder/services/tagger/client';
import type { Deck } from '@/store/decks';
import { staplesToSubstitute } from './coach-changes';

export interface SubstitutionInput {
  cards: Deck['cards'];
  /** The command zone: in the deck too, so never a stand-in. */
  commanderNames?: readonly string[];
  gapAnalysis: Deck['gapAnalysis'];
  roleTargets: Deck['roleTargets'];
  cardInclusionMap: Deck['cardInclusionMap'];
  roleCounts: Record<string, number> | undefined;
  ownedNames: ReadonlySet<string>;
  ownedPool: readonly SubstituteCandidate[];
  identity: string[];
  rerankReady: boolean;
}

/**
 * The deck page's "From your collection" plan: owned cards that stand in for the
 * staples the deck wants and the player doesn't own. It keeps its last answer
 * while the staples, the list and the pool are the same, which most writes to a
 * deck leave them: a count change, a rename, the analysis writing back (E1209).
 */
export function createSubstitutionPlanMemo() {
  let last: {
    pool: readonly SubstituteCandidate[];
    key: string;
    plan: SubstitutionPlan;
  } | null = null;
  return (input: SubstitutionInput): SubstitutionPlan | null => {
    const gap = input.gapAnalysis;
    if (!gap || gap.length === 0) return null;
    // Staples worth substituting: role-bearing, not owned, in a role the deck is short on.
    const missing = staplesToSubstitute(
      gap,
      input.ownedNames,
      input.roleCounts ?? {},
      input.roleTargets ?? {}
    );
    if (missing.length === 0) return null;

    const deckNames = new Set([
      ...input.cards.map((c) => c.card.name),
      ...(input.commanderNames ?? []),
    ]);
    const inclusion = Object.entries(input.cardInclusionMap ?? {});
    const key = JSON.stringify([
      missing,
      [...deckNames],
      input.identity,
      inclusion,
      input.rerankReady,
      // Both load after the page does and change the ranking.
      hasTaggerData(),
      hasCardSimilar(),
    ]);
    if (last && last.pool === input.ownedPool && last.key === key) return last.plan;

    // Options variant: each primary carries ranked owned alternatives for the
    // "N other owned options" expander (deck generation still uses the greedy
    // single-pick buildSubstitutionPlan).
    const plan = buildSubstitutionOptions(missing, input.ownedPool, deckNames, input.identity, {
      inclusionByName: new Map<string, number>(inclusion),
      rerank: input.rerankReady ? substitutesV2.ownedAlternativesReranker([...deckNames]) : null,
    });
    last = { pool: input.ownedPool, key, plan };
    return plan;
  };
}
