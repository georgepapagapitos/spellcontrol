// "Another take" (E1116 slice 3). A regenerate can ask for different cards at
// the same settings. Generation is deterministic, so a plain regenerate returns
// the same deck; a take passes the last build's nonland picks in
// `customization.tempDemotedCards` (and its nonbasic lands in `tempTakeLands`).
//
// Kept: the last build's staples (STAPLE_INCLUSION_BAR on this build's page),
// every piece of a combo the first build of the take chain held whole (carried
// in the take history, so a combo a later take completes is not kept), and its
// nonbasic lands, a spell with a land face the land base seated included. They
// are seated first and every pass but the budget's leaves them alone, as it
// does a locked card (takeProtect.ts). A lock, a build-around card and a
// must-include are kept as what they are.
//
// Demoted: of the rest, the TAKE_SIZE most flexible (the lowest page rate,
// off-page first), which sets how much a take changes, plus every eligible card
// an earlier take demoted, so takes never swing back and forth. Resolved once
// the page this build uses is loaded, warm cache or cold (`resolveTake`).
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
// Every other pick of the last build that leaves records why (`takeLedger` for
// the type passes, `recordTakeCut` for a pass that cuts with no swap of its
// own on record), and takeVerify.ts writes the report line from it.
//
// With no EDHREC page the pool is synthetic (noEdhrecPool.ts: rates 100 down
// to 1 by playability), so no staple bar applies: a take keeps the locks,
// combos and lands and demotes by the same ranking. With no pool at all it
// demotes nothing.
//
// Inert with no take: the demoted set is empty, every comparator returns 0,
// every sort is stable and no pass gets a ledger, so the default build is
// unchanged.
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
  /** The combo pieces the take chain keeps (lib/deck/another-take). With it, a
   *  combo is kept only when the chain kept it and the last build still holds it
   *  whole: a piece the player edited out leaves the rest ordinary picks. */
  chainCombos?: readonly string[];
  /** At or above this rate a card is a staple and never demoted. */
  stapleBar?: number;
}

/** The last build's cards a take demotes, most flexible first. */
export function demotedCards(input: TakeInput): string[] {
  return takeCards(input).all;
}

/** A take's own demotions (`own`, at most TAKE_SIZE), those plus the earlier
 *  takes' (`all`), the last build's combo pieces it keeps (`combos`), the combos
 *  it keeps (`kept`), and the combos the last build held whole that the chain
 *  does not keep (`unkept`). */
export function takeCards(input: TakeInput): {
  own: string[];
  all: string[];
  combos: string[];
  kept: string[][];
  unkept: string[][];
} {
  if (input.lastBuild.length === 0) return { own: [], all: [], combos: [], kept: [], unkept: [] };
  const built = new Set([...input.lastBuild, ...input.commanders].map(frontFaceName));
  const keep = new Set([...input.kept].map(frontFaceName));
  for (const n of input.landNames) keep.add(frontFaceName(n));
  const chain = input.chainCombos && new Set(input.chainCombos.map(frontFaceName));
  const heads = new Set(input.commanders.map(frontFaceName));
  const pieces = new Set<string>();
  const kept: string[][] = [];
  const unkept: string[][] = [];
  for (const combo of input.combos) {
    const names = combo.cards.map((c) => frontFaceName(c.name));
    if (names.length === 0 || !names.every((p) => built.has(p))) continue;
    if (!chain || names.every((p) => chain.has(p) || heads.has(p))) {
      for (const p of names) pieces.add(p);
      kept.push(names);
    } else unkept.push(names);
  }
  for (const p of pieces) keep.add(p);
  const combos = input.lastBuild.filter((n) => pieces.has(frontFaceName(n)));
  const eligible = (n: string) =>
    !keep.has(frontFaceName(n)) &&
    (input.inclusionOf(n) ?? 0) < (input.stapleBar ?? STAPLE_INCLUSION_BAR);
  const rate = (n: string) => input.inclusionOf(n) ?? -1;
  const own = [...new Set(input.lastBuild.filter(eligible))]
    .sort((a, b) => rate(a) - rate(b) || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, input.size ?? TAKE_SIZE);
  const all = [...new Set([...own, ...(input.earlier ?? []).filter(eligible)])];
  return { own, all, combos, kept, unkept };
}

/** Resolves the take for this build into `state.takeDemoted`. Call once the
 *  page this build reads, its combos and every must-include are in. */
export function resolveTake(state: GenerationState): void {
  const lastBuild = state.context.customization.tempDemotedCards ?? [];
  const lists = state.edhrecData?.cardlists;
  if (lastBuild.length === 0 || !lists) return;
  // A synthetic pool's rates rank playability, not how often decks play a card.
  const stapleBar = state.noEdhrecReason ? Infinity : STAPLE_INCLUSION_BAR;
  const { commander, partnerCommander, customization: cz } = state.context;
  const inclusion = new Map<string, number>();
  for (const row of lists.allNonLand) {
    const face = frontFaceName(row.name);
    inclusion.set(face, Math.max(inclusion.get(face) ?? 0, row.inclusion));
  }
  const pageLands = new Set(lists.lands.map((c) => frontFaceName(c.name)));
  const {
    own,
    all: demoted,
    combos,
    kept: keptCombos,
    unkept,
  } = takeCards({
    lastBuild,
    earlier: cz.tempEarlierTakes?.takes.flat(),
    chainCombos: cz.tempEarlierTakes?.combos,
    // The staple rocks go in every deck (phaseStapleManaRocks.ts): never demoted.
    kept: [
      ...state.mustIncludeNames,
      ...(cz.lockedCards ?? []),
      ...(cz.buildAroundCards ?? []),
      ...STAPLE_ROCK_NAMES,
    ],
    commanders: [commander.name, ...(partnerCommander ? [partnerCommander.name] : [])],
    inclusionOf: (n) => inclusion.get(frontFaceName(n)),
    landNames: new Set([...pageLands, ...(cz.tempTakeLands ?? [])]),
    combos: state.combos,
    stapleBar,
  });
  state.takeOwn = own;
  state.takeCombos = combos;
  state.takeKeptCombos = keptCombos;
  state.takeUnkeptCombos = unkept;
  // The land base's, a spell with a land face it seated included (Sink into
  // Stupor // Soporific Springs: a pick by its front face, a land to the land pass).
  state.takeLands = [
    ...new Set([
      ...(cz.tempTakeLands ?? []),
      ...lastBuild.filter((n) => pageLands.has(frontFaceName(n))),
    ]),
  ];
  // The staples a take keeps, read off the same page and bar as the demotions.
  state.takeStaples = lastBuild.filter((n) => (inclusion.get(frontFaceName(n)) ?? 0) >= stapleBar);
  const faces = new Set(demoted.map(frontFaceName));
  state.takeDemoted = new Set([...demoted, ...faces]);
  // A page row may spell a card in full where the last build has its front face.
  for (const row of lists.allNonLand)
    if (faces.has(frontFaceName(row.name))) state.takeDemoted.add(row.name);
}

/**
 * Why one of the last build's picks that the take did not demote left. A type
 * pass passed it over: the take's own picks filled its mana value (`curve`),
 * its role (`role`), or cost enough that the budget pace priced it out
 * (`budget`); they used up the Game Changer limit or a bracket ceiling
 * (`bracket`) or dropped the cards it depends on (`support`); the pass filled
 * its type before reaching it (`full`); the owned quota was met (`quota`); or
 * a setting keeps it out (`settings`). Or a pass with no swap of its own on
 * record cut it: the size trim (`trim`), the bracket convergence
 * (`bracketCut`), an owned card's eviction (`owned`).
 */
export type TakeCause =
  | 'missing'
  | 'curve'
  | 'role'
  | 'budget'
  | 'bracket'
  | 'support'
  | 'full'
  | 'quota'
  | 'settings'
  | 'trim'
  | 'bracketCut'
  | 'owned';

/** Why a take keeps one of the last build's cards (takeProtect.ts). */
export type TakeKept = 'staple' | 'combo' | 'land';

/** Why a card the take keeps could not be seated: a ban, the color identity,
 *  the collection in an owned-only build, a user cap, or no card data. */
export type TakeYield = 'ban' | 'identity' | 'collection' | 'bracket' | 'settings' | 'missing';

/** What a type pass reads of a take: the demoted cards, and where it records
 *  why it passed over a pick of the last build. */
export interface TakeLedger {
  demoted: ReadonlySet<string>;
  /** `full` never replaces another cause: a pass of another type that never
   *  reached the card says nothing about why it left. */
  onSkip?: (name: string, cause: TakeCause) => void;
  /** After each type pass: the cards it seated, and every cause it recorded per
   *  candidate. A pass that seated a set-aside pick tells what held the new
   *  cards for those slots back (`state.takeReturns`). */
  onPass?: (
    picked: readonly { name: string }[],
    skips: ReadonlyMap<string, ReadonlySet<TakeCause>>
  ) => void;
}

/** The gates a pass can turn a new candidate away by, as against its price. */
export const TAKE_GATES: readonly TakeCause[] = [
  'role',
  'curve',
  'support',
  'bracket',
  'settings',
  'quota',
];

/** What held the new cards back in the slots of the type passes that seated a
 *  set-aside pick: each new candidate one of those passes skipped counts once
 *  per pass, under the gates it hit there, else under price. */
export interface TakeReturns {
  picks: Set<string>;
  priced: number;
  gates: Map<TakeCause, number>;
}

/** The type passes' view of this build's take; undefined with no take, so a
 *  build with none runs the passes as they were. */
export function takeLedger(state: GenerationState): TakeLedger | undefined {
  const last = state.context.customization.tempDemotedCards;
  if (!last?.length) return undefined;
  const lastBuild = new Set(last.map(frontFaceName));
  return {
    demoted: state.takeDemoted,
    onSkip: (name, cause) => {
      // A new pick the budget pace priced out: the budget held the take back.
      if (cause === 'budget' && !lastBuild.has(frontFaceName(name))) state.takeBudgetSkips++;
      if (cause !== 'full' || !state.takeCauses.has(name)) recordTakeCut(state, name, cause);
    },
    onPass: (picked, skips) => {
      const own = new Set(state.takeOwn.map(frontFaceName));
      const back = picked.filter((c) => own.has(frontFaceName(c.name)));
      if (back.length === 0) return;
      const r = (state.takeReturns ??= { picks: new Set(), priced: 0, gates: new Map() });
      back.forEach((c) => r.picks.add(frontFaceName(c.name)));
      const seated = new Set(picked.map((c) => c.name));
      for (const [name, causes] of skips) {
        if (seated.has(name) || lastBuild.has(frontFaceName(name)) || state.takeDemoted.has(name))
          continue;
        const hit = TAKE_GATES.filter((g) => causes.has(g));
        hit.forEach((g) => r.gates.set(g, (r.gates.get(g) ?? 0) + 1));
        if (hit.length === 0 && causes.has('budget')) r.priced++;
      }
    },
  };
}

/** Records why one of the last build's picks left, unless the take demoted it.
 *  Seating the card again clears it (state.ts's TakeSeatedNames). */
export function recordTakeCut(state: GenerationState, name: string, cause: TakeCause): void {
  const last = state.context.customization.tempDemotedCards;
  if (!last?.some((n) => n === name || frontFaceName(n) === name)) return;
  if (!isDemoted(state, name)) state.takeCauses.set(name, cause);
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
