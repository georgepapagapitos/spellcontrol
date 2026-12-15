// E1142: the two places generation reaches for a basic outside the land stage,
// kept out of the orchestrator: the basic a repair or budget swap seats, and the
// shortfall report read once nothing can change the land count any more.
import { getCachedCard, getCardByName } from '@/deck-builder/services/scryfall/client';
import { storedStrategyFor } from '../deckFilters';
import { freeBasicCopies } from '../freeBasicCopies';
import { basicShortfallReport } from '../basicShortfall';
import { countAllCards, type GenerationState } from './state';

/** The basic a repair or budget swap reaches for: never one the player excluded. */
export const basicLandGetter =
  (banned: ReadonlySet<string>, arenaOnly: boolean, failed?: Set<string>) =>
  async (name: string) =>
    banned.has(name)
      ? null
      : (getCachedCard(name, arenaOnly) ??
        (await getCardByName(name, arenaOnly).catch(() => {
          failed?.add(name);
          return null;
        })));

/**
 * Land slots no basic could take (an excluded basic, a colorless deck's missing
 * Wastes), disclosed where the checker and the report read land delivery, with
 * a refusal when there is no deck to save. Call it after the owned-land sweep,
 * the last phase that changes the land count, so the note, the refusal and the
 * land miss all describe the deck that ships. `facts` feeds the land miss.
 */
export function readBasicShortfall(
  state: GenerationState,
  plan: { plannedLands: number; size: number; landCountNote?: string }
) {
  const { context, cfg } = state;
  const freeCopies = freeBasicCopies(
    storedStrategyFor(cfg.collectionStrategy),
    context.collectionAvailableCounts
  );
  const report = basicShortfallReport({
    identity: context.colorIdentity,
    lands: state.categories.lands,
    banned: state.bannedCards,
    freeCopies,
    failed: state.failedBasics,
    cards: countAllCards(state),
    mtgFormat: context.customization.mtgFormat,
    ...plan,
  });
  return { facts: { freeCopies, failedBasics: state.failedBasics }, report };
}
