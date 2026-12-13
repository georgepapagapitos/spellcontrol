// E1116: the take's report line, checked against what the build did.
//
// A take keeps the last build's staples, whole combos and nonbasic lands
// (takeProtect.ts) and demotes its most flexible picks (anotherTake.ts). This
// runs after the last card-moving step and compares the deck with the last
// build. A kept card that is missing is named with its real reason: it could
// not be seated (a ban, the color identity, the collection, a setting), or the
// budget pass cut it. Every other pick that left without being demoted is
// named with the cause its pass recorded. A pick a recorded swap cut is not
// named again: that swap's own line says why.
//
// Under TAKE_FEW_PICKS swapped picks, a line says why, by its cause: the budget
// held new picks back, or few flexible picks are left, or the picks set aside
// came back because nothing else fit.
import { frontFaceName } from '@/lib/cards/card-text';
import { formatMoney } from '@/lib/collection/format-money';
import type { CoherenceRepair } from '@/deck-builder/types';
import type { TakeCause, TakeYield } from './anotherTake';
import { hasNoEdhrecPool } from './noEdhrecPool';
import type { GenerationState } from './state';

/** Under this many swapped picks, the report says why. */
export const TAKE_FEW_PICKS = 15;

/** With no pool at all a take has nothing to rank the picks against. */
export function takeNoPage(state: Pick<GenerationState, 'edhrecData'>): string {
  return state.edhrecData
    ? 'Another take could not vary the picks: EDHREC has no decks for this commander to rank them against.'
    : "Another take could not vary the picks: EDHREC couldn't be reached to rank them against.";
}

/** With a synthetic pool (noEdhrecPool.ts) the take ranked the picks without the page. */
export const TAKE_NO_EDHREC =
  'With no EDHREC data, the take ranked the picks by card function and overall Commander play.';

export interface TakeVerifyOptions {
  /** The budget pass's swaps: a kept card one of them cut stayed out for the budget. */
  budgetRepairs: readonly CoherenceRepair[];
  /** Every other swap list the build recorded (the whole-deck search's is read
   *  off the state): its own line says why it cut a card. */
  recorded: ReadonlyArray<readonly { cut: string }[] | undefined>;
  /** Cards a pass cut that its own report line names (the land squeeze). */
  reportedCuts?: readonly string[];
}

const listed = (names: string[]) =>
  names.length <= 2
    ? names.join(' and ')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** How each cause reads after "gave up its slot:" / "gave up their slots:". */
const CAUSE_TEXT: Record<Exclude<TakeCause, 'settings'>, (one: boolean) => string> = {
  curve: (one) => `the new picks filled ${one ? 'its mana value' : 'their mana values'}`,
  role: (one) => `the new picks filled ${one ? 'its role' : 'their roles'}`,
  full: (one) =>
    `${one ? 'its card type' : 'their card types'} filled before the pass reached ${one ? 'it' : 'them'}`,
  budget: (one) => `the new picks spent the budget ${one ? 'it' : 'they'} needed`,
  bracket: () => "the new picks reached your bracket's limits",
  support: (one) => `the new picks dropped the cards ${one ? 'it depends' : 'they depend'} on`,
  quota: () => 'the new picks filled the owned and unowned shares',
  trim: (one) => `the deck ran over its size and ${one ? 'it' : 'they'} ranked lowest`,
  bracketCut: () => 'cut to bring the deck down to your bracket',
  owned: (one) => (one ? 'an owned card took it' : 'owned cards took them'),
};
const CAUSE_ORDER = Object.keys(CAUSE_TEXT) as Array<keyof typeof CAUSE_TEXT>;

/** Why a kept card stayed out, after "X stayed out" / "X and Y stayed out". */
const YIELD_TEXT: Record<TakeYield, (one: boolean) => string> = {
  ban: (one) => `: ${one ? 'it is' : 'they are'} on your ban list`,
  identity: (one) => `: ${one ? 'it is' : 'they are'} outside the commander's color identity`,
  collection: (one) => `: ${one ? 'it is' : 'they are'} not in your collection`,
  settings: () => ' under these settings',
  missing: (one) => `: ${one ? 'it' : 'they'} could not be loaded`,
};

/** Writes the take's line in the build report to `state.takeNote`. Inert with no take. */
export function verifyTake(state: GenerationState, opts: TakeVerifyOptions): void {
  const cz = state.context.customization;
  const picks = [...new Set(cz.tempDemotedCards ?? [])];
  if (picks.length === 0) return;
  if (hasNoEdhrecPool(state.edhrecData)) {
    state.takeNote = takeNoPage(state);
    return;
  }
  const { commander, partnerCommander } = state.context;
  const face = (n: string) => frontFaceName(n);
  const held = [...Object.values(state.categories).flat(), commander];
  if (partnerCommander) held.push(partnerCommander);
  const deck = new Set(held.flatMap((c) => [c.name, face(c.name)]));
  const gone = (n: string) => !deck.has(n) && !deck.has(face(n));
  const demoted = (n: string) => state.takeDemoted.has(n) || state.takeDemoted.has(face(n));
  const budgetCuts = new Set(opts.budgetRepairs.map((r) => face(r.cut)));
  const otherCuts = new Set(
    [
      ...[...opts.recorded, state.wholeDeckSearch?.swaps].flatMap((l) =>
        (l ?? []).map((r) => r.cut)
      ),
      ...(opts.reportedCuts ?? []),
    ].map(face)
  );
  const cause = (n: string) => state.takeCauses.get(n) ?? state.takeCauses.get(face(n));
  const add = <K>(map: Map<K, string[]>, key: K, n: string) =>
    map.set(key, [...(map.get(key) ?? []), n]);

  const left = picks.filter(gone);
  const forBudget: string[] = [];
  const stayedOut = new Map<TakeYield, string[]>();
  const byCause = new Map<TakeCause, string[]>();
  for (const n of [...state.takeProtected.keys()].filter(gone)) {
    const why = state.takeYield.get(n);
    if (why) add(stayedOut, why, n);
    else if (budgetCuts.has(face(n))) forBudget.push(n);
  }
  for (const n of left) {
    if (state.takeProtected.has(n) || demoted(n)) continue;
    if (budgetCuts.has(face(n)) || otherCuts.has(face(n))) continue;
    const c = cause(n);
    if (c === 'settings') add(stayedOut, 'settings', n);
    else if (c) add(byCause, c, n);
  }

  const budget = cz.deckBudget;
  const money =
    budget == null
      ? ''
      : formatMoney(budget, {
          currency: state.cfg.currency,
          wholeDollars: Number.isInteger(budget),
        });
  const parts = [`Another take swapped ${left.length} of the last build's ${picks.length} picks.`];
  if (state.noEdhrecReason) parts.push(TAKE_NO_EDHREC);
  for (const c of CAUSE_ORDER) {
    const names = byCause.get(c);
    if (!names) continue;
    const one = names.length === 1;
    parts.push(
      `${listed(names)} gave up ${one ? 'its slot' : 'their slots'}: ${CAUSE_TEXT[c](one)}.`
    );
  }
  if (forBudget.length > 0)
    parts.push(`${listed(forBudget)} stayed out: no room in your ${money} budget.`);
  for (const [why, names] of stayedOut)
    parts.push(`${listed(names)} stayed out${YIELD_TEXT[why](names.length === 1)}.`);

  if (left.length < TAKE_FEW_PICKS) {
    // The take's own demoted picks the build seated anyway: nothing else fit
    // their slots, and under a budget that priced picks out, the budget is why.
    const back = state.takeOwn.filter((n) => !gone(n)).length;
    const budgetHeld =
      budget != null && (state.takeBudgetSkips > 0 || opts.budgetRepairs.length > 0);
    const heldBack = budgetHeld ? back : 0;
    if (heldBack > 0)
      parts.push(
        `Your ${money} budget held back ${heldBack} new ${heldBack === 1 ? 'pick' : 'picks'}.`
      );
    if (state.takeOwn.length < TAKE_FEW_PICKS)
      parts.push('Few fresh picks are left for this commander at these settings.');
    else if (heldBack === 0 && back > 0)
      parts.push(
        `${back} of the picks this take set aside came back: no other card fit ${back === 1 ? 'its slot' : 'their slots'}.`
      );
  }
  state.takeNote = parts.join(' ');
}

/** The take's fields of the generated deck, each only when set. */
export function takeResult(state: GenerationState): { takeDemoted?: string[]; takeNote?: string } {
  return {
    ...(state.takeOwn.length > 0 && { takeDemoted: state.takeOwn }),
    ...(state.takeNote && { takeNote: state.takeNote }),
  };
}
