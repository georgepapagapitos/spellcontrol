// E1128: which of the commander's EDHREC combos generation seeds at "Normal" and
// "A few extra": the combos the build should hold. "Many" keeps its pre-pick boost
// (comboManyBoost.ts). A seed boosts nothing before the picks. The seed completion
// (phaseComboAudit.ts), the generator's last composition step, completes a seed the
// build left incomplete, so a seed only ever brings in a combo the build would not
// otherwise assemble; a combo the build completes anyway is left exactly as the
// picks made it (the 2026-11-30 gate: seeding a combo the build already reached
// only reordered the later passes, and on Krenko $50 and Kozilek that cost staples).
//
// The old scoring averaged the pieces' inclusion on the commander's page, and it
// ran before that page was loaded, so every combo averaged 0% and the 25%/10%
// floors at "Normal"/"A few extra" dropped them all. Only a Regenerate (a
// generation-cache hit, page already loaded) scored them, where the average let
// one staple carry a pair: Sol Ring's 85% put Hullbreaker Horror, a card that
// isn't on Atraxa's page at all, over the 25% floor. Measured on the 15-deck
// panel (2026-11-29): with the page loaded, the average passed 2 to 63 combos
// per deck at "Normal", most of them through an off-page piece.
//
// The rules here, for every commander:
// - Only a real EDHREC commander page is evidence. A Scryfall-built pool (the
//   alternative generators, PDH, the no-EDHREC stand-in) ranks cards by global
//   popularity, and a row blended in from a tag page or a similar commander
//   carries that page's rate: neither says what this commander's decks play.
// - A combo can be in at most as many of the commander's decks as its least-
//   played piece, so the evidence is the WEAKEST piece's inclusion, not the mean.
//   A staple can't carry a pair: the evidence is the weakest NON-staple piece,
//   and a combo of staples alone isn't seeded (the build seats staples anyway).
// - A card already in the deck (the commander, a must-include, a locked or
//   build-from-deck card) is neither evidence nor a piece to seat.
// - Every piece must be on the commander's page. "Normal" seeds only above the
//   audit's orphan bar, so a Normal seed is never evicted as an orphan.
// - A combo with a land piece is not seeded: the completion's swaps are spells
//   only and the land pass seats lands on its own terms. EDHREC lists a card once,
//   under the first list it appears in, so a land first seen in "top cards" sits
//   in allNonLand: the row's type and the fetched card's type both count.
// - A combo the build can never take is not seeded, so its slot goes to the next
//   one: a piece the caller rules out on fixed facts (`pieceFeasible`: unowned in
//   an owned-only build, over the per-card price cap, outside the user's caps,
//   not fetched), or more Game Changers than the limit allows.
// - The target bracket holds: Bracket 1-2 seeds nothing (the combo floor's own
//   rule, bracketAllowsCombos). At Bracket 3 no combo that floors at 4 by itself,
//   and no two-card combo without a Spellbook tag (Ruthless can't be ruled out).
//   At any numeric target the seeded set TOGETHER must not raise the
//   estimator's verdict past it (redundancy, acceleration, counted combos). A
//   fallback for a refused seed is judged on the real deck by the completion.
import type {
  DeckDataSource,
  DetectedCombo,
  EDHRECCombo,
  EDHRECCommanderData,
  TargetBracket,
} from '@/deck-builder/types';
import { getByCardName, frontFaceName } from '@/lib/cards/card-text';
import { estimateBracket } from '../bracketEstimator';
import { bracketAllowsCombos, comboFitsBracket } from './comboBracketRule';
import { ORPHAN_INCLUSION_THRESHOLD } from './phaseComboAudit';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';

/** Weakest-piece inclusion (%) a combo needs at "Normal" (1) and "A few extra"
 *  (2). Normal must be ABOVE its floor (the orphan bar); A few extra at or above. */
export const COMBO_SEED_FLOOR: Record<number, number> = {
  1: ORPHAN_INCLUSION_THRESHOLD,
  2: 10,
};

const EDHREC_PAGE_SOURCES: ReadonlySet<DeckDataSource> = new Set([
  'theme+bracket',
  'theme',
  'base+bracket',
  'base',
]);

/** Combos seeded per setting at 99 cards (1→2, 2→5, 3→7), scaled by deck size. */
export function comboSeedSliceCount(comboCount: number, deckSize: number): number {
  const sizeScale = Math.max(0.5, deckSize / 99);
  return Math.max(1, Math.round(comboCount * 2.33 * sizeScale));
}

export interface ComboSeedInput {
  combos: readonly EDHRECCombo[];
  /** The commander's loaded EDHREC page, before the salt "extra" bump. */
  edhrecData: EDHRECCommanderData | null | undefined;
  /** Where the page came from; anything but an EDHREC page seeds nothing. */
  dataSource: DeckDataSource | undefined;
  commanderNames: readonly string[];
  /** Cards already in the deck (must-includes, locked, build-from-deck). */
  seatedNames: ReadonlySet<string>;
  comboCount: number;
  targetBracket: TargetBracket | undefined;
  deckSize: number;
  bannedCards: ReadonlySet<string>;
  gameChangerNames: Set<string>;
  /** The deck's Game Changer limit (Infinity when there is none). */
  maxGameChangers?: number;
  /** False for a piece the build can never take (see the header). */
  pieceFeasible?: (name: string) => boolean;
}

export interface ScoredSeedCombo {
  combo: EDHRECCombo;
  score: number;
  /** Inclusion of the weakest piece still to seat (an off-page piece reads 0). */
  evidence: number;
}

/** The commander page's own rates: non-land and land rows, never a blended row. */
function pageIndex(edhrecData: EDHRECCommanderData) {
  const inclusion = new Map<string, number>();
  const lands = new Set<string>();
  for (const c of edhrecData.cardlists.allNonLand) {
    if (c.primary_type === 'Land') lands.add(c.name);
    if (!c.blendSource) inclusion.set(c.name, c.inclusion);
  }
  for (const c of edhrecData.cardlists.lands) {
    lands.add(c.name);
    if (!c.blendSource) inclusion.set(c.name, c.inclusion);
  }
  return { inclusion, lands };
}

function asComplete(combo: EDHRECCombo): DetectedCombo {
  return {
    comboId: combo.comboId,
    cards: combo.cards.map((c) => c.name),
    results: combo.results,
    isComplete: true,
    missingCards: [],
    deckCount: combo.deckCount,
    bracket: combo.bracket,
    bracketTag: combo.bracketTag ?? null,
    cardCount: combo.cardCount,
    // A template combo ("plus any instant") is judged as if the deck met it.
    templatesSatisfied: true,
  };
}

/** What the cumulative bracket check reads: the deck so far and the Game Changers. */
export interface BracketFitInput {
  targetBracket: TargetBracket | undefined;
  seatedNames: ReadonlySet<string>;
  gameChangerNames: Set<string>;
  commanderNames: readonly string[];
}

/**
 * The best `slice` of `ranked`, skipping any combo the per-combo rule refuses
 * and any that would lift the estimator's verdict on the seated cards plus every
 * combo kept so far past a numeric target. `held` counts the combos of the
 * unrestricted best `slice` the bracket kept out.
 */
export function fitWithinBracket<T extends { combo: EDHRECCombo }>(
  ranked: readonly T[],
  slice: number,
  input: BracketFitInput
): { kept: T[]; held: number } {
  const target = input.targetBracket;
  if (target === undefined || target === 'all') return { kept: ranked.slice(0, slice), held: 0 };
  const verdict = (set: readonly T[]) =>
    estimateBracket(
      [...input.seatedNames, ...set.flatMap((s) => s.combo.cards.map((c) => c.name))],
      set.map((s) => asComplete(s.combo)),
      NaN,
      undefined,
      undefined,
      input.gameChangerNames,
      input.commanderNames
    ).bracket;
  const kept: T[] = [];
  let current = verdict(kept);
  for (const s of ranked) {
    if (kept.length >= slice) break;
    if (!comboFitsBracket(s.combo, target, input.commanderNames)) continue;
    const next = verdict([...kept, s]);
    if (next > target && next > current) continue;
    kept.push(s);
    current = next;
  }
  const keptIds = new Set(kept.map((s) => s.combo.comboId));
  const held = ranked.slice(0, slice).filter((s) => !keptIds.has(s.combo.comboId)).length;
  return { kept, held };
}

/** Every combo that may be seeded, best first (before the cumulative bracket check). */
export function scoreSeedCombos(input: ComboSeedInput): ScoredSeedCombo[] {
  const { combos, edhrecData, dataSource, commanderNames, seatedNames, comboCount } = input;
  const { targetBracket, bannedCards, gameChangerNames, pieceFeasible } = input;
  const floor = COMBO_SEED_FLOOR[comboCount];
  if (floor === undefined || !edhrecData || combos.length === 0) return [];
  if (!dataSource || !EDHREC_PAGE_SOURCES.has(dataSource)) return [];
  if (!bracketAllowsCombos(targetBracket)) return [];
  const { inclusion, lands } = pageIndex(edhrecData);
  const gcLimit = input.maxGameChangers ?? Infinity;
  const seatedGc = [...seatedNames].filter((n) => gameChangerNames.has(n)).length;
  const inDeck = new Set([...commanderNames, ...seatedNames].flatMap((n) => [n, frontFaceName(n)]));
  const scored: ScoredSeedCombo[] = [];
  for (const combo of combos) {
    if (combo.cards.some((c) => bannedCards.has(c.name))) continue;
    const pieces = combo.cards.filter((c) => !inDeck.has(c.name));
    if (pieces.length === 0) continue;
    if (pieces.some((c) => lands.has(c.name))) continue;
    if (pieceFeasible && !pieces.every((c) => pieceFeasible(c.name))) continue;
    const gcPieces = pieces.filter((c) => gameChangerNames.has(c.name)).length;
    if (gcPieces > 0 && seatedGc + gcPieces > gcLimit) continue;
    const incl = pieces.map((c) => getByCardName(inclusion, c.name));
    if (incl.some((i) => i === undefined)) continue;
    const nonStaple = incl.map((i) => i ?? 0).filter((i) => i < STAPLE_INCLUSION_BAR);
    if (nonStaple.length === 0) continue;
    const evidence = Math.min(...nonStaple);
    if (comboCount === 1 ? evidence <= floor : evidence < floor) continue;
    if (!comboFitsBracket(combo, targetBracket, commanderNames)) continue;
    // Rank score: lower EDHREC rank = better. Evidence: how many of this
    // commander's decks could run it. Fewer pieces are easier to assemble.
    const rankScore = Math.max(0, 100 - combo.rank);
    const pieceBonus = combo.cards.length <= 2 ? 10 : 0;
    scored.push({ combo, score: rankScore + evidence * 2 + pieceBonus, evidence });
  }
  return scored.sort((a, b) => b.score - a.score);
}

/**
 * The combos generation seeds: the best of the scored list, up to
 * `comboSeedSliceCount`, skipping any that would lift the estimator's verdict on
 * the seated cards plus every seeded combo past a numeric target. The fallbacks a
 * refused seed falls through to are not chosen here: they pass the per-combo rules
 * (scoreSeedCombos) and the completion judges each on the real deck (E1135,
 * phaseSeedCompletion.ts).
 */
export function selectSeedCombos(
  input: ComboSeedInput,
  slice = comboSeedSliceCount(input.comboCount, input.deckSize)
): ScoredSeedCombo[] {
  return fitWithinBracket(scoreSeedCombos(input), slice, input).kept;
}

/**
 * How many combos the seeding would have chosen at no target that the target
 * bracket kept out: what the report's combo line says was held back (E1142).
 */
export function seedsHeldForBracket(input: Omit<ComboSeedInput, 'pieceFeasible'>): number {
  const slice = comboSeedSliceCount(input.comboCount, input.deckSize);
  return fitWithinBracket(scoreSeedCombos({ ...input, targetBracket: undefined }), slice, input)
    .held;
}
