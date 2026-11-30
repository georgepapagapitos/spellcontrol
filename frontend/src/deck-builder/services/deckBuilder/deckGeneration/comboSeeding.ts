// E1128: which of the commander's EDHREC combos generation deliberately seeds
// (the static combo boost, pool injection and the trim protection that
// `comboCardNames` carries), and which seeded combos the deck can't seat.
//
// The old scoring averaged the pieces' inclusion on the commander's page, and it
// ran before that page was loaded, so every combo averaged 0% and the 25%/10%
// floors at "Normal"/"A few extra" dropped them all. Only a Regenerate (a
// generation-cache hit, page already loaded) scored them, where the average let
// one staple carry a pair: Sol Ring's 85% put Hullbreaker Horror, a card that
// isn't on Atraxa's page at all, over the 25% floor. Measured on the 15-deck
// panel (2026-11-29): with the page loaded, the average passed 2 to 56 combos
// per deck at "Normal", most of them through an off-page piece.
//
// The rules here, for every commander:
// - A combo can be in at most as many of the commander's decks as its least-
//   played piece, so the evidence is the WEAKEST piece's inclusion, not the mean.
// - A staple (STAPLE_INCLUSION_BAR% or more of the page) is in the deck anyway
//   and says nothing about whether these decks play the combo, so it never
//   counts as that weakest piece, and a combo of staples alone isn't seeded.
// - The commander is always in the deck: it is neither a piece to seat nor
//   evidence.
// - At "Normal" and "A few extra" every piece must be on the commander's page
//   (an off-page piece used to be injected into the pool at a made-up 50%).
//   "Many" keeps its old reach: any combo for the commander, page or not.
// - The target bracket holds: at Bracket 1-2 only a combo that never counts
//   toward the bracket's combo floor (Spellbook's Exhibition/Core tags), at
//   Bracket 3 none that floors at Bracket 4 by itself. A template combo (an id
//   with `--`, "plus any instant") is judged as if the deck met the template.
import type { EDHRECCombo, EDHRECCommanderData, TargetBracket } from '@/deck-builder/types';
import { getByCardName } from '@/lib/cards/card-text';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import { countsTowardComboFloor, floorsAtFourAlone } from '../bracketEstimator';
import type { GenerationState } from './state';

/** Weakest-piece inclusion (%) a combo needs at each combo setting. */
export const COMBO_SEED_FLOOR: Record<number, number> = { 1: 25, 2: 10, 3: 0 };

/** Combos seeded per setting at 99 cards (1→2, 2→5, 3→7), scaled by deck size. */
export function comboSeedSliceCount(comboCount: number, deckSize: number): number {
  const sizeScale = Math.max(0.5, deckSize / 99);
  return Math.max(1, Math.round(comboCount * 2.33 * sizeScale));
}

export interface ComboSeedInput {
  combos: readonly EDHRECCombo[];
  /** The commander's loaded EDHREC page. Null (no page) seeds nothing. */
  edhrecData: EDHRECCommanderData | null | undefined;
  commanderNames: readonly string[];
  comboCount: number;
  targetBracket: TargetBracket | undefined;
  deckSize: number;
  bannedCards: ReadonlySet<string>;
}

export interface ScoredSeedCombo {
  combo: EDHRECCombo;
  score: number;
  /** Inclusion of the weakest non-staple piece (an off-page piece reads 0). */
  evidence: number;
}

/** Page inclusion by name, non-land and land lists both (a land can be a piece). */
function pageInclusion(edhrecData: EDHRECCommanderData): Map<string, number> {
  const index = new Map<string, number>();
  for (const c of edhrecData.cardlists.allNonLand) index.set(c.name, c.inclusion);
  for (const c of edhrecData.cardlists.lands) index.set(c.name, c.inclusion);
  return index;
}

function bracketAllowsSeed(
  combo: EDHRECCombo,
  target: TargetBracket | undefined,
  commanderNames: readonly string[]
): boolean {
  if (target === undefined || target === 'all' || target >= 4) return true;
  const asComplete = {
    comboId: combo.comboId,
    cards: combo.cards.map((c) => c.name),
    results: combo.results,
    isComplete: true,
    missingCards: [],
    deckCount: combo.deckCount,
    bracket: combo.bracket,
    bracketTag: combo.bracketTag ?? null,
    cardCount: combo.cardCount,
    templatesSatisfied: true,
  };
  if (target <= 2) return !countsTowardComboFloor(asComplete);
  return !floorsAtFourAlone(asComplete, commanderNames);
}

/** Every combo that may be seeded, best first. */
export function scoreSeedCombos(input: ComboSeedInput): ScoredSeedCombo[] {
  const { combos, edhrecData, commanderNames, comboCount, targetBracket, bannedCards } = input;
  if (comboCount <= 0 || !edhrecData || combos.length === 0) return [];
  const floor = COMBO_SEED_FLOOR[Math.min(comboCount, 3)] ?? 0;
  const pageOnly = comboCount < 3;
  const inclusion = pageInclusion(edhrecData);
  const commanders = new Set(commanderNames);
  const scored: ScoredSeedCombo[] = [];
  for (const combo of combos) {
    if (combo.cards.some((c) => bannedCards.has(c.name))) continue;
    const pieces = combo.cards.filter((c) => !commanders.has(c.name));
    if (pieces.length === 0) continue;
    const incl = pieces.map((c) => getByCardName(inclusion, c.name));
    if (pageOnly && incl.some((i) => i === undefined)) continue;
    const distinct = incl.map((i) => i ?? 0).filter((i) => i < STAPLE_INCLUSION_BAR);
    if (distinct.length === 0) continue;
    const evidence = Math.min(...distinct);
    if (evidence < floor) continue;
    if (!bracketAllowsSeed(combo, targetBracket, commanderNames)) continue;
    // Rank score: lower EDHREC rank = better. Evidence: how many of this
    // commander's decks could run it. Fewer pieces are easier to assemble.
    const rankScore = Math.max(0, 100 - combo.rank);
    const pieceBonus = combo.cards.length <= 2 ? 10 : 0;
    scored.push({ combo, score: rankScore + evidence * 2 + pieceBonus, evidence });
  }
  return scored.sort((a, b) => b.score - a.score);
}

/** The combos generation seeds: the best `comboSeedSliceCount` of the scored list. */
export function selectSeedCombos(input: ComboSeedInput): ScoredSeedCombo[] {
  return scoreSeedCombos(input).slice(0, comboSeedSliceCount(input.comboCount, input.deckSize));
}

/**
 * Unseeds every seeded combo with a piece the deck can't take (`canSeat`:
 * price, collection, color identity, user caps, salt, bracket ceiling), once the
 * pieces' card data is in. Seeding half a combo boosts and protects a piece that
 * then does nothing. Takes back the boost and protection those combos gave;
 * a name another kept combo seeds keeps that combo's. Returns the unseeded ids.
 */
export function unseedUnseatableCombos(
  state: Pick<GenerationState, 'comboCards' | 'comboCardNames' | 'staticComboBoosts'>,
  staticBoost: number,
  commanderNames: readonly string[],
  canSeat: (name: string) => boolean
): string[] {
  const commanders = new Set(commanderNames);
  const dropped: string[] = [];
  for (const [id, pieces] of state.comboCards) {
    if ([...pieces].every((n) => commanders.has(n) || canSeat(n))) continue;
    dropped.push(id);
    state.comboCards.delete(id);
    for (const n of pieces) {
      const left = (state.staticComboBoosts.get(n) ?? 0) - staticBoost;
      if (left > 0) state.staticComboBoosts.set(n, left);
      else state.staticComboBoosts.delete(n);
    }
  }
  if (dropped.length === 0) return dropped;
  const kept = new Set([...state.comboCards.values()].flatMap((p) => [...p]));
  for (const n of [...state.comboCardNames]) if (!kept.has(n)) state.comboCardNames.delete(n);
  return dropped;
}
