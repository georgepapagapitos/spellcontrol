// "Another take" (E1116 slice 3). A regenerate can ask for different cards at
// the same settings. Generation is deterministic, so a plain regenerate returns
// the same deck; a take passes the last build's nonland picks in
// `customization.tempDemotedCards` and this module demotes the flexible ones.
//
// Eligible: a card of the last build that is not a must-include (locks and
// build-around cards are must-includes here), not a staple on this build's
// page (STAPLE_INCLUSION_BAR), not a land, and not part of a combo the last
// build held whole. Demoted: the TAKE_SIZE most flexible of those (the lowest
// page rate, off-page first), which sets how much a take changes, plus every
// eligible card an earlier take demoted, so takes never swing back and forth.
// Resolved once the page this build uses is loaded, warm cache or cold
// (`resolveTake`).
//
// Demoted is not banned, and it means one thing in every pass: a last resort.
// - The type passes (cardPicking.ts) try a demoted card after every other
//   candidate of the pass, unless no other candidate shares its role, so a role
//   nothing else fills still gets it.
// - Every later pass that adds a card (surplus rebalance, repairs, fixups,
//   budget and bracket passes, combo completion, the Scryfall fill) sorts its
//   candidates with `takeLast`: a demoted card is reached only when no legal
//   other candidate is.
// - The whole-deck search never brings a demoted card in; it can still keep one.
// - A combo this build seeds is completed whole: its pieces leave the demoted
//   set before the seed completion (`keepSeeded`).
// None of it changes a score, so the curve-break and combo gates read the same
// numbers with a take as without, and nothing a take does reads as a ban.
//
// A build with no EDHREC data at all (the Scryfall-only fallback) demotes
// nothing: with no page it cannot tell a staple from a flexible pick.
//
// Inert with no take: the demoted set is empty, every comparator returns 0 and
// every sort is stable, so the default build is unchanged.
import type { EDHRECCombo } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import type { GenerationState } from './state';
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';

// ponytail: tuned on the offline fixtures only (Talrand, Krenko, Yuriko change
// 15-25 cards at every dial position). Upgrade: tune on the live panel with
// gen-stability.mjs's `demote` run.
/** How many of the last build's cards a take demotes. */
export const TAKE_SIZE = 20;

export interface TakeInput {
  /** The last build's nonland cards, as the deck names them. */
  lastBuild: readonly string[];
  /** Cards earlier takes demoted (lib/deck/another-take): demoted again when
   *  still eligible, and not counted toward TAKE_SIZE. */
  earlier?: readonly string[];
  /** How many of the last build to demote; TAKE_SIZE unless said. */
  size?: number;
  /** Must-includes of this build: locked, build-around, typed, combo-seeded. */
  kept: Iterable<string>;
  /** The commander(s): a combo piece, never in the last build's list. */
  commanders: readonly string[];
  /** Inclusion on this build's commander page; undefined off the page. */
  inclusionOf: (name: string) => number | undefined;
  /** Lands on this build's commander page. */
  landNames: ReadonlySet<string>;
  /** The commander page's combos. */
  combos: readonly EDHRECCombo[];
}

/** The last build's cards a take demotes, most flexible first. */
export function demotedCards(input: TakeInput): string[] {
  return takeCards(input).all;
}

/** A take's own demotions (`own`, at most TAKE_SIZE) and those plus the earlier
 *  takes' (`all`). */
export function takeCards(input: TakeInput): { own: string[]; all: string[] } {
  if (input.lastBuild.length === 0) return { own: [], all: [] };
  const built = new Set([...input.lastBuild, ...input.commanders].map(frontFaceName));
  const keep = new Set([...input.kept].map(frontFaceName));
  for (const n of input.landNames) keep.add(frontFaceName(n));
  for (const combo of input.combos) {
    const pieces = combo.cards.map((c) => frontFaceName(c.name));
    if (pieces.length > 0 && pieces.every((p) => built.has(p))) for (const p of pieces) keep.add(p);
  }
  const eligible = (n: string) =>
    !keep.has(frontFaceName(n)) && (input.inclusionOf(n) ?? 0) < STAPLE_INCLUSION_BAR;
  const rate = (n: string) => input.inclusionOf(n) ?? -1;
  const own = [...new Set(input.lastBuild.filter(eligible))]
    .sort((a, b) => rate(a) - rate(b) || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, input.size ?? TAKE_SIZE);
  return { own, all: [...new Set([...own, ...(input.earlier ?? []).filter(eligible)])] };
}

/** Resolves the take for this build into `state.takeDemoted`. Call once the
 *  page this build reads, its combos and every must-include are in. */
export function resolveTake(state: GenerationState): void {
  const lastBuild = state.context.customization.tempDemotedCards ?? [];
  const lists = state.edhrecData?.cardlists;
  if (lastBuild.length === 0 || !lists) return;
  const { commander, partnerCommander, customization: cz } = state.context;
  const inclusion = new Map<string, number>();
  for (const row of lists.allNonLand) {
    const face = frontFaceName(row.name);
    inclusion.set(face, Math.max(inclusion.get(face) ?? 0, row.inclusion));
  }
  const { own, all: demoted } = takeCards({
    lastBuild,
    earlier: cz.tempEarlierTakes?.takes.flat(),
    // The staple rocks go in every deck (phaseStapleManaRocks.ts): never demoted.
    kept: [
      ...state.mustIncludeNames,
      ...(cz.lockedCards ?? []),
      ...(cz.buildAroundCards ?? []),
      ...STAPLE_ROCK_NAMES,
    ],
    commanders: [commander.name, ...(partnerCommander ? [partnerCommander.name] : [])],
    inclusionOf: (n) => inclusion.get(frontFaceName(n)),
    landNames: new Set(lists.lands.map((c) => c.name)),
    combos: state.combos,
  });
  state.takeOwn = own;
  // The staples a take keeps, read off the same page and bar as the demotions.
  state.takeStaples = lastBuild.filter(
    (n) => (inclusion.get(frontFaceName(n)) ?? 0) >= STAPLE_INCLUSION_BAR
  );
  const faces = new Set(demoted.map(frontFaceName));
  state.takeDemoted = new Set([...demoted, ...faces]);
  // A page row may spell a card in full where the last build has its front face.
  for (const row of lists.allNonLand)
    if (faces.has(frontFaceName(row.name))) state.takeDemoted.add(row.name);
}

/**
 * Why a type pass passed over one of the last build's flexible picks that the
 * take did not demote: the take's own picks (the cards that came in for the
 * demoted ones) filled the pick's mana value (`curve`), its role (`role`), or
 * cost enough that the budget pace priced it out (`budget`); they used up the
 * Game Changer limit or a bracket ceiling (`bracket`); the pass filled its type
 * before reaching it (`full`); or the owned quota was met (`quota`).
 */
export type TakeCause = 'curve' | 'role' | 'budget' | 'bracket' | 'full' | 'quota';

/** What a type pass reads of a take: the demoted cards, and where it records
 *  why it passed over a pick of the last build. */
export interface TakeLedger {
  demoted: ReadonlySet<string>;
  /** `null` when the pass seats the card: a cause is only kept for a card that
   *  ends out of the deck. `full` never replaces another cause: a pass of
   *  another type that never reached the card says nothing about why it left. */
  onSkip?: (name: string, cause: TakeCause | null) => void;
}

/** The type passes' view of this build's take. Records only for the last
 *  build's picks that the take did not demote. Inert with no take. */
export function takeLedger(state: GenerationState): TakeLedger {
  const last = new Set(
    (state.context.customization.tempDemotedCards ?? []).flatMap((n) => [n, frontFaceName(n)])
  );
  return {
    demoted: state.takeDemoted,
    onSkip: (name, cause) => {
      if (!last.has(name) || isDemoted(state, name)) return;
      if (cause === null) state.takeCauses.delete(name);
      else if (cause !== 'full' || !state.takeCauses.has(name)) state.takeCauses.set(name, cause);
    },
  };
}

/** Anything that carries a take: the generation state, or a pass's own gates. */
export type TakeHolder = { readonly takeDemoted?: ReadonlySet<string> };

/** A demoted card of this build's take; always false with no take. Reads a
 *  hand-built state (a pass's own unit test) with no set as no take. */
export function isDemoted(state: TakeHolder, name: string): boolean {
  return !!state.takeDemoted?.has(name);
}

/** How many of `names` the take demotes: what a fetch window widens by, so a
 *  demoted row takes no other candidate's place in it. */
export function demotedCount(state: TakeHolder, names: Iterable<string>): number {
  let n = 0;
  for (const name of names) if (isDemoted(state, name)) n++;
  return n;
}

/**
 * A comparator that moves demoted candidates behind every other, keeping each
 * group's order. Chain it after a pass's own ranking (`.sort(rank).sort(takeLast(state))`):
 * Array.prototype.sort is stable, so with no take it changes nothing.
 */
export function takeLast<T = { name: string }>(
  state: TakeHolder,
  nameOf: (item: T) => string = (item) => (item as { name: string }).name
): (a: T, b: T) => number {
  return (a, b) =>
    !state.takeDemoted?.size
      ? 0
      : Number(isDemoted(state, nameOf(a))) - Number(isDemoted(state, nameOf(b)));
}

/** The pieces of the combos this build seeds are must-includes: no longer demoted. */
export function keepSeeded(state: GenerationState, pieces: Iterable<string>): void {
  if (!state.takeDemoted?.size) return;
  for (const name of pieces) {
    state.takeDemoted.delete(name);
    state.takeDemoted.delete(frontFaceName(name));
  }
}
