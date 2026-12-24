/**
 * The whole-deck objective for a saved deck on the deck page: the Cuts lane's
 * pairing (use-cut-swaps.ts) and the plans' judge (use-plan-judge.ts) both
 * build it from the same sources, so a card is judged by one rule everywhere.
 */
import type { ComboMatchResponse } from '@/types/combos';
import type { Deck } from '@/store/decks';
import { getGameChangerNamesNow } from '@/deck-builder/services/scryfall/client';
import { loadTaggerData } from '@/deck-builder/services/tagger/client';
import { loadCardFacts } from '@/deck-builder/services/cardFacts';
import { coachCombos, loadCoachObjective, protectionSourcesFrom } from './coach-objective';
import type { CoachObjectiveResult } from './coach-objective';

export interface CutSwapSources {
  deck: Deck;
  /** The mainboard-scoped combo answer (`mainboardComboData`). */
  combos: ComboMatchResponse | null | undefined;
  /** The collection (one entry per copy is fine): its names and the colors each card needs. */
  owned: readonly { name: string; colorIdentity?: readonly string[] }[];
}

/** Settles with `work`, or after `ms` if it hasn't: never a failure either way. */
function atMost(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    void work
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        done();
      });
  });
}

/**
 * The protections and role counts read the card facts and the tagger (as the
 * upgrade plan's tools do), and a warm open can get here before either has
 * loaded. Waits for them at most `ms`: a file that never answers leaves the
 * read to what has loaded.
 */
export function factsSettled(ms: number): Promise<void> {
  return atMost(Promise.all([loadTaggerData(), loadCardFacts()]), ms);
}

/** The objective for the sources' deck, or why it can't be scored. */
export async function loadSourcesObjective(
  src: CutSwapSources,
  factsWaitMs = 0
): Promise<CoachObjectiveResult> {
  // Not awaited: on a cold page the live list queues behind the analysis's own Scryfall
  // requests, and the objective's time is the pairing's budget (E1039).
  const gameChangerNames = getGameChangerNamesNow();
  if (factsWaitMs > 0) await factsSettled(factsWaitMs);
  const d = src.deck;
  const ownedNames = new Set(src.owned.map((c) => c.name));
  return loadCoachObjective(d, {
    roleTargets: d.roleTargets,
    combos: coachCombos(src.combos, [
      ...[d.commander, d.partnerCommander].filter((c): c is NonNullable<typeof c> => !!c),
      ...d.cards.map((c) => c.card),
    ]),
    ownedNames,
    availableNames: ownedNames,
    gameChangerNames,
    protections: protectionSourcesFrom(d),
    knownCards: d.cards.map((c) => c.card),
  });
}
