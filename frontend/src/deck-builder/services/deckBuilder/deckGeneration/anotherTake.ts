// "Another take" (E1116 slice 3). A regenerate can ask for different cards at
// the same settings. Generation is deterministic, so a plain regenerate returns
// the same deck; a take passes the last build's nonland picks in
// `customization.tempDemotedCards` and this module demotes the flexible ones.
//
// Demoted: a card of the last build that is not a must-include (locks and
// build-around cards are must-includes here), not a staple on this build's
// page (STAPLE_INCLUSION_BAR), not a land, and not part of a combo the last
// build held whole. A demoted card is never banned from the pick phase: it
// takes a fixed penalty there (`takePenalties`, folded into the type passes'
// boosts), so a card with no real replacement still returns. Once the type
// passes and the land pick are done, `closeTake` bans the demoted cards that
// were not seated, so no later pass (surplus rebalance, repairs, convergence,
// the whole-deck search) seats one the pick phase passed over.
//
// A build with no EDHREC data at all (the Scryfall-only fallback) never
// closes the take: with no page it cannot tell a staple from a flexible pick.
//
// Inert with no take: an empty list demotes nothing, the penalty map is empty
// and nothing is banned, so the default build is unchanged.
import type { EDHRECCard, EDHRECCombo } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import { STAPLE_INCLUSION_BAR } from '../roleCapAllowance';
import { markBanned, type GenerationState } from './state';

/**
 * Priority points a demoted card gives up at pick time: it ranks as if played
 * in 50 fewer of every 100 decks, below every sub-staple card of its tier that
 * was not in the last build, while a strong role or combo boost can still seat it.
 */
// ponytail: one fixed penalty, chosen by reasoning, not measured. Tune it with a
// `demote` perturbation in frontend/scripts/gen-stability.mjs (spec target: 15 to
// 25 changed cards per deck, 0 staples lost across the panel).
export const TAKE_PENALTY = 50;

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
 *  page, the combos and every must-include are in. */
export function resolveTake(state: GenerationState): void {
  const lastBuild = state.context.customization.tempDemotedCards ?? [];
  if (lastBuild.length === 0) return;
  const { commander, partnerCommander, customization: cz } = state.context;
  const lists = state.edhrecData?.cardlists;
  const inclusion = new Map<string, number>();
  for (const row of lists?.allNonLand ?? []) {
    const face = frontFaceName(row.name);
    inclusion.set(face, Math.max(inclusion.get(face) ?? 0, row.inclusion));
  }
  state.takeDemoted = demotedCards({
    lastBuild,
    kept: [...state.mustIncludeNames, ...(cz.lockedCards ?? []), ...(cz.buildAroundCards ?? [])],
    commanders: [commander.name, ...(partnerCommander ? [partnerCommander.name] : [])],
    inclusionOf: (n) => inclusion.get(frontFaceName(n)),
    landNames: new Set((lists?.lands ?? []).map((c) => c.name)),
    combos: state.combos,
  });
}

/** The pick-time penalty for the demoted cards in `pool`; empty with no take. */
export function takePenalties(state: GenerationState, pool: readonly EDHRECCard[]) {
  const penalties = new Map<string, number>();
  if (state.takeDemoted.length === 0) return penalties;
  const demoted = new Set(state.takeDemoted.map(frontFaceName));
  for (const c of pool)
    if (demoted.has(frontFaceName(c.name))) penalties.set(c.name, -TAKE_PENALTY);
  return penalties;
}

/** Bans every demoted card the pick phase did not seat, for the passes after it. */
export function closeTake(state: GenerationState): void {
  for (const name of state.takeDemoted) {
    if (!state.usedNames.has(name) && !state.usedNames.has(frontFaceName(name)))
      markBanned(state, name);
  }
}
