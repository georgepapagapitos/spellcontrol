// "Another take" (E1116 slice 3). A regenerate can ask for different cards at
// the same settings. Generation is deterministic, so a plain regenerate returns
// the same deck; a take passes the last build's nonland picks in
// `customization.tempDemotedCards` and this module demotes the flexible ones.
//
// Demoted: a card of the last build that is not a must-include (locks and
// build-around cards are must-includes here), not a staple on this build's
// page (STAPLE_INCLUSION_BAR), not a land, and not part of a combo the last
// build held whole. Resolved once the page this build uses is loaded, warm
// cache or cold (`resolveTake`).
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

export interface TakeInput {
  /** The last build's nonland cards, as the deck names them. */
  lastBuild: readonly string[];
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

/** The last build's cards a take demotes, in last-build order. */
export function demotedCards(input: TakeInput): string[] {
  if (input.lastBuild.length === 0) return [];
  const built = new Set([...input.lastBuild, ...input.commanders].map(frontFaceName));
  const keep = new Set([...input.kept].map(frontFaceName));
  for (const n of input.landNames) keep.add(frontFaceName(n));
  for (const combo of input.combos) {
    const pieces = combo.cards.map((c) => frontFaceName(c.name));
    if (pieces.length > 0 && pieces.every((p) => built.has(p))) for (const p of pieces) keep.add(p);
  }
  return [
    ...new Set(
      input.lastBuild.filter(
        (n) => !keep.has(frontFaceName(n)) && (input.inclusionOf(n) ?? 0) < STAPLE_INCLUSION_BAR
      )
    ),
  ];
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
  const demoted = demotedCards({
    lastBuild,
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
  const faces = new Set(demoted.map(frontFaceName));
  state.takeDemoted = new Set([...demoted, ...faces]);
  // A page row may spell a card in full where the last build has its front face.
  for (const row of lists.allNonLand)
    if (faces.has(frontFaceName(row.name))) state.takeDemoted.add(row.name);
}

/** A demoted card of this build's take; always false with no take. Reads a
 *  hand-built state (a pass's own unit test) with no set as no take. */
export function isDemoted(state: GenerationState, name: string): boolean {
  return !!state.takeDemoted?.has(name);
}

/**
 * A comparator that moves demoted candidates behind every other, keeping each
 * group's order. Chain it after a pass's own ranking (`.sort(rank).sort(takeLast(state))`):
 * Array.prototype.sort is stable, so with no take it changes nothing.
 */
export function takeLast<T = { name: string }>(
  state: GenerationState,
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
