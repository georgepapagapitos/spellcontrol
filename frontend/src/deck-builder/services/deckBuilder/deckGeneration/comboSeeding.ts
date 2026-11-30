// E1128: which of the commander's EDHREC combos generation deliberately seeds
// (the static combo boost, pool injection and the trim protection that
// `comboCardNames` carries), which seeded combos the deck can't seat, and when
// a seed that never completed lets go of that protection.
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
//   A staple can't carry a pair: the weakest piece is never the staple.
// - A card already in the deck (the commander, a must-include, a locked or
//   build-from-deck card) is neither evidence nor a piece to seat.
// - At "Normal" and "A few extra" every piece must be on the commander's page;
//   "Many" keeps its old reach (any combo for the commander, page or not).
//   "Normal" seeds only above the audit's orphan bar, so a Normal seed is never
//   evicted as an orphan.
// - A combo with a land piece is not seeded: lands are picked by the land pass,
//   which no combo boost reaches, so the other pieces would wait on nothing.
// - The target bracket holds: Bracket 1-2 seeds nothing (the combo floor's own
//   rule, bracketAllowsCombos). At Bracket 3 no combo that floors at 4 by itself,
//   and no two-card combo without a Spellbook tag (Ruthless can't be ruled out).
//   At any numeric target the seeded set TOGETHER must not raise the
//   estimator's verdict past it (redundancy, acceleration, counted combos).
import type {
  DeckDataSource,
  DetectedCombo,
  EDHRECCombo,
  EDHRECCommanderData,
  ScryfallCard,
  TargetBracket,
} from '@/deck-builder/types';
import { getByCardName, frontFaceName } from '@/lib/cards/card-text';
import { getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { estimateBracket, floorsAtFourAlone } from '../bracketEstimator';
import { bracketAllowsCombos } from './phaseApplyComboFloor';
import { ORPHAN_INCLUSION_THRESHOLD } from './phaseComboAudit';
import type { GenerationState } from './state';

/** Weakest-piece inclusion (%) a combo needs at each combo setting. Normal must
 *  be ABOVE its floor (the orphan bar); the others at or above. */
export const COMBO_SEED_FLOOR: Record<number, number> = {
  1: ORPHAN_INCLUSION_THRESHOLD,
  2: 10,
  3: 0,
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
  for (const c of edhrecData.cardlists.allNonLand)
    if (!c.blendSource) inclusion.set(c.name, c.inclusion);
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

/** Bracket 3's per-combo rule (Bracket 1-2 seed nothing; see the header). */
function bracketThreeAllows(combo: EDHRECCombo, commanderNames: readonly string[]): boolean {
  if (combo.cardCount <= 2 && !combo.bracketTag) return false;
  return !floorsAtFourAlone(asComplete(combo), commanderNames);
}

/** Every combo that may be seeded, best first (before the cumulative bracket check). */
export function scoreSeedCombos(input: ComboSeedInput): ScoredSeedCombo[] {
  const { combos, edhrecData, dataSource, commanderNames, seatedNames, comboCount } = input;
  const { targetBracket, bannedCards } = input;
  if (comboCount <= 0 || !edhrecData || combos.length === 0) return [];
  if (!dataSource || !EDHREC_PAGE_SOURCES.has(dataSource)) return [];
  if (!bracketAllowsCombos(targetBracket)) return [];
  const setting = Math.min(comboCount, 3);
  const floor = COMBO_SEED_FLOOR[setting];
  const pageOnly = setting < 3;
  const { inclusion, lands } = pageIndex(edhrecData);
  const inDeck = new Set([...commanderNames, ...seatedNames].flatMap((n) => [n, frontFaceName(n)]));
  const scored: ScoredSeedCombo[] = [];
  for (const combo of combos) {
    if (combo.cards.some((c) => bannedCards.has(c.name))) continue;
    const pieces = combo.cards.filter((c) => !inDeck.has(c.name));
    if (pieces.length === 0) continue;
    if (pieces.some((c) => lands.has(c.name))) continue;
    const incl = pieces.map((c) => getByCardName(inclusion, c.name));
    if (pageOnly && incl.some((i) => i === undefined)) continue;
    const evidence = Math.min(...incl.map((i) => i ?? 0));
    if (setting === 1 ? evidence <= floor : evidence < floor) continue;
    if (targetBracket === 3 && !bracketThreeAllows(combo, commanderNames)) continue;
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
 * the seated cards plus every seeded combo past a numeric target.
 */
export function selectSeedCombos(input: ComboSeedInput): ScoredSeedCombo[] {
  const scored = scoreSeedCombos(input);
  const slice = comboSeedSliceCount(input.comboCount, input.deckSize);
  const target = input.targetBracket;
  if (target === undefined || target === 'all') return scored.slice(0, slice);
  const verdict = (set: ScoredSeedCombo[]) =>
    estimateBracket(
      [...input.seatedNames, ...set.flatMap((s) => s.combo.cards.map((c) => c.name))],
      set.map((s) => asComplete(s.combo)),
      NaN,
      undefined,
      undefined,
      input.gameChangerNames,
      input.commanderNames
    ).bracket;
  const chosen: ScoredSeedCombo[] = [];
  let current = verdict(chosen);
  for (const s of scored) {
    if (chosen.length >= slice) break;
    const next = verdict([...chosen, s]);
    if (next > target && next > current) continue;
    chosen.push(s);
    current = next;
  }
  return chosen;
}

type SeedState = Pick<GenerationState, 'comboCards' | 'comboCardNames' | 'staticComboBoosts'>;

/** Seeds the chosen combos into the state: membership, protection, static boost. */
export function applySeeds(
  state: SeedState,
  seeded: readonly ScoredSeedCombo[],
  staticBoost: number
): void {
  for (const { combo } of seeded) {
    state.comboCards.set(combo.comboId, new Set(combo.cards.map((c) => c.name)));
    for (const card of combo.cards) {
      state.comboCardNames.add(card.name);
      state.staticComboBoosts.set(
        card.name,
        (state.staticComboBoosts.get(card.name) ?? 0) + staticBoost
      );
    }
  }
}

/** Drops each of `names` from `comboCardNames` unless a kept seed or `keep` holds it. */
function releaseNames(
  state: Pick<GenerationState, 'comboCards' | 'comboCardNames'>,
  names: Iterable<string>,
  keep: ReadonlySet<string>
): void {
  const kept = new Set([...state.comboCards.values()].flatMap((p) => [...p]));
  for (const n of names) if (!kept.has(n) && !keep.has(n)) state.comboCardNames.delete(n);
}

/**
 * Unseeds every seeded combo with a piece the deck can't take (`canSeat`), once
 * the pieces' card data is in. A piece already in the deck (`seatedNames`: the
 * commander, a must-include, a locked card) is never the reason. Seeding half a
 * combo boosts and protects a piece that then does nothing. Takes back the
 * boost and protection those combos gave; a name another kept combo seeds keeps
 * that combo's. Returns the unseeded ids.
 */
export function unseedUnseatableCombos(
  state: SeedState,
  staticBoost: number,
  seatedNames: ReadonlySet<string>,
  canSeat: (name: string) => boolean
): string[] {
  const seated = new Set([...seatedNames].flatMap((n) => [n, frontFaceName(n)]));
  const dropped: string[] = [];
  const names: string[] = [];
  for (const [id, pieces] of state.comboCards) {
    if ([...pieces].every((n) => seated.has(n) || canSeat(n))) continue;
    dropped.push(id);
    state.comboCards.delete(id);
    for (const n of pieces) {
      names.push(n);
      const left = (state.staticComboBoosts.get(n) ?? 0) - staticBoost;
      if (left > 0) state.staticComboBoosts.set(n, left);
      else state.staticComboBoosts.delete(n);
    }
  }
  releaseNames(state, names, new Set());
  return dropped;
}

/**
 * May the deck take this seeded piece? `rejects` is the add paths' own gate set
 * (caps, collection, color identity, salt, bracket ceiling, price). A land is
 * never seated by a combo seed.
 */
export function canSeatPiece(
  cardMap: ReadonlyMap<string, ScryfallCard>,
  rejects: (card: ScryfallCard) => boolean,
  name: string
): boolean {
  const card = getByCardName(cardMap, name);
  if (!card) return false;
  if (getFrontFaceTypeLine(card).toLowerCase().includes('land')) return false;
  return !rejects(card);
}

/**
 * After the combo audit: a seeded combo still missing a piece lets go of the
 * trim protection its seed gave (the audit has had its chance to finish it, and
 * a piece of a combo that never assembles is just a card). A name in a combo
 * the deck holds whole keeps its protection. Returns the released ids.
 */
export function releaseStalledSeeds(
  state: Pick<GenerationState, 'comboCards' | 'comboCardNames' | 'usedNames'>,
  detectedCombos: readonly DetectedCombo[] | undefined,
  commanderNames: readonly string[]
): string[] {
  const held = new Set(
    [...state.usedNames, ...commanderNames].flatMap((n) => [n, frontFaceName(n)])
  );
  const inDeck = (n: string) => held.has(n);
  const released: string[] = [];
  const names: string[] = [];
  for (const [id, pieces] of state.comboCards) {
    if ([...pieces].every(inDeck)) continue;
    released.push(id);
    names.push(...pieces);
    state.comboCards.delete(id);
  }
  const whole = new Set((detectedCombos ?? []).filter((d) => d.isComplete).flatMap((d) => d.cards));
  releaseNames(state, names, whole);
  return released;
}
