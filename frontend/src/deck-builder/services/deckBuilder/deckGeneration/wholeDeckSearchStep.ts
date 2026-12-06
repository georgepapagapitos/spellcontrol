// E513: how generateDeck calls the whole-deck search. Kept out of
// deckGenerator.ts. The search is on unless customization.wholeDeckSearch is
// explicitly false (default on since 2026-10-06); the phase is loaded only
// when it runs, so an opted-out build neither runs nor downloads it. deckGenerator.ts imports it as a namespace
// (wholeDeckSearch.run, .stampProvenance, .reportFields) and calls run after
// the last phase that changes the list, before any note is written.
import type { CoherenceRepair, DetectedCombo, ScryfallCard } from '@/deck-builder/types';
import type { WholeDeckSearchInput, WholeDeckSwapRecord } from './phaseWholeDeckSearch';
import { detectCombosPhase, refreshComboCompleteness } from './phaseDetectCombos';
import type { GenerationState } from './state';
import { SEARCH_PROGRESS_MESSAGE, SEARCH_PROGRESS_PERCENT } from './searchProgress';

/**
 * Every combo the deck assembles, not only the list the phases before handed
 * on: each of them cuts the list to the lines within two cards of complete as
 * it goes, so a line a later pick completed (Umbral Mantle with four elves)
 * can be missing from it, and the search protects only what it knows. The
 * dataset's own read of the deck now, then whatever the list held besides.
 */
function allDeckCombos(
  state: GenerationState,
  handed: DetectedCombo[] | undefined
): DetectedCombo[] | undefined {
  const fresh = detectCombosPhase(state) ?? [];
  const known = new Set(fresh.map((c) => c.comboId));
  const all = [...fresh, ...(handed ?? []).filter((c) => !known.has(c.comboId))];
  return all.length > 0 ? all : undefined;
}

/** The search is on unless a build says false. */
export function searchEnabled(customization: { wholeDeckSearch?: boolean }): boolean {
  return customization.wholeDeckSearch !== false;
}

/** Lets the page paint the step's line before the search holds the thread. */
const paint = () => new Promise<void>((resolve) => setTimeout(resolve, 30));

/** Runs the search unless the build opted out, leaves its result on
 *  state.wholeDeckSearch, and returns the combo list for the final deck. */
export async function run(
  state: GenerationState,
  input: WholeDeckSearchInput
): Promise<DetectedCombo[] | undefined> {
  if (!searchEnabled(state.context.customization)) return input.detectedCombos;
  state.context.onProgress?.(SEARCH_PROGRESS_MESSAGE, SEARCH_PROGRESS_PERCENT);
  await paint();
  const { wholeDeckSearchPhase } = await import('./phaseWholeDeckSearch');
  const combos = allDeckCombos(state, input.detectedCombos);
  state.wholeDeckSearch = await wholeDeckSearchPhase(state, {
    ...input,
    timeBudgetMs: state.context.searchTimeBudgetMs ?? input.timeBudgetMs,
    maxSwaps: state.context.searchMaxSwaps,
    detectedCombos: combos,
    surplusCuts: state.surplusCuts,
    keepStaples: state.budgetKeepsStaples,
  });
  return state.wholeDeckSearch.swaps.length
    ? refreshComboCompleteness(combos, state)
    : input.detectedCombos;
}

/**
 * The budget substitutions still standing after the search: the count the
 * budget note states, less the repairs the search reversed (a card a repair
 * added cut again, or a card it cut put back). Unchanged when the search made
 * no swap.
 */
export function standing(
  state: GenerationState,
  repairs: readonly CoherenceRepair[],
  applied: number
): number {
  const swaps = state.wholeDeckSearch?.swaps ?? [];
  const reversed = repairs.filter((r) =>
    swaps.some((s) => s.cut === r.added || s.added === r.cut)
  ).length;
  return Math.max(0, applied - reversed);
}

/**
 * The search's records as true of the deck now (E1134). A reason is prose
 * written at search time, and a later phase can cut a card it names (a
 * feeder, a lift seed, a combo piece, a discovery partner): such a record is
 * told again naming only the cards still here, and a discovery label that
 * changed is changed in the note too. Report text only: nothing here reads or
 * writes the deck's cards. The in-memory fields (cites, retell) never leave.
 */
function told(state: GenerationState): {
  swaps: CoherenceRepair[];
  note: string | undefined;
  has: ((name: string) => boolean) | null;
} {
  const search = state.wholeDeckSearch;
  const bare = (s: WholeDeckSwapRecord): CoherenceRepair => ({
    cut: s.cut,
    added: s.added,
    reason: s.reason,
    ...(s.discovery !== undefined ? { discovery: s.discovery } : {}),
  });
  if (!search) return { swaps: [], note: undefined, has: null };
  if (!state.categories) return { swaps: search.swaps.map(bare), note: search.note, has: null };
  const inDeck = new Set(
    Object.values(state.categories)
      .flat()
      .flatMap((c) => [c.name, c.name.split(' // ')[0]])
  );
  const has = (name: string) => inDeck.has(name) || inDeck.has(name.split(' // ')[0]);
  let note = search.note;
  const swaps = search.swaps.map((s) => {
    if (!s.retell || (s.cites ?? []).every(has)) return bare(s);
    const again = s.retell(has);
    if (note && s.discovery && again.discovery !== s.discovery) {
      const pair = `${s.added} for ${s.cut}`;
      note = note.replace(
        `${pair} (${s.discovery})`,
        again.discovery ? `${pair} (${again.discovery})` : pair
      );
    }
    return bare({ ...s, ...again });
  });
  return { swaps, note, has };
}

/** Labels each card the search brought in that is still in the deck. */
export function stampProvenance(
  state: GenerationState,
  nonLandCards: readonly ScryfallCard[],
  cardProvenance: Record<string, string>
): void {
  for (const swap of told(state).swaps)
    if (nonLandCards.some((c) => c.name === swap.added))
      cardProvenance[swap.added] =
        swap.discovery !== undefined
          ? `Discovery pick${swap.discovery ? `: ${swap.discovery}` : ''} (swapped in for ${swap.cut})`
          : `Swapped in for ${swap.cut} after checking the whole deck`;
}

/** The report's fields for the search: no key at all when it changed nothing.
 *  A card the search brought in that a later pass cut (the budget last
 *  resort, E1044) is said so on its swap and in the note, the way the build
 *  report annotates every other add-claiming record. */
export function reportFields(state: GenerationState) {
  if (!state.wholeDeckSearch?.swaps.length) return {};
  const { swaps: records, note: toldNote, has } = told(state);
  if (!has) return { wholeDeckSearchSwaps: records, wholeDeckSearchNote: toldNote };
  const swaps = records.map((s) =>
    has(s.added) ? s : { ...s, reason: `${s.reason} ${s.added} was cut later.` }
  );
  const gone = records.filter((s) => !has(s.added)).map((s) => s.added);
  const note =
    toldNote && gone.length > 0
      ? `${toldNote} ${gone.join(', ')} ${gone.length === 1 ? 'was' : 'were'} cut later.`
      : toldNote;
  return { wholeDeckSearchSwaps: swaps, wholeDeckSearchNote: note };
}
