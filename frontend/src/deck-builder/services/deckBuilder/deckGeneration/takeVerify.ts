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
//
// A card that left with no reason on record is a defect in a pass, not a line
// for the player: it is logged as a warning (the tests fail on it), never thrown.
import { frontFaceName } from '@/lib/cards/card-text';
import { formatMoney } from '@/lib/collection/format-money';
import { logger } from '@/lib/util/logger';
import type { CoherenceRepair, GeneratedDeck } from '@/deck-builder/types';
import { TAKE_GATES, type TakeCause, type TakeYield } from './anotherTake';
import { hasNoEdhrecPool } from './noEdhrecPool';
import type { GenerationState } from './state';
import { isTake } from './takeBudgetOrder';

/** Under this many swapped picks, the report says why. */
export const TAKE_FEW_PICKS = 15;

/** The warning a departure with no reason on record logs (tests watch for it). */
export const TAKE_UNEXPLAINED = '[DeckGen] Another take: left with no reason on record:';

/** With no pool at all a take has nothing to rank the picks against. */
export function takeNoPage(state: Pick<GenerationState, 'edhrecData'>): string {
  return state.edhrecData
    ? 'Another take could not vary the picks: EDHREC has no decks for this commander to rank them against.'
    : "Another take could not vary the picks: EDHREC couldn't be reached to rank them against.";
}

/** With a synthetic pool (noEdhrecPool.ts) the take ranked the picks without the page. */
export const TAKE_NO_EDHREC =
  'With no EDHREC data, the take ranked the picks by card function and overall Commander play.';

/** Names in a sentence. Three or more where a name holds a comma ("Atraxa,
 *  Praetors' Voice") are split by semicolons, so no name reads as two. */
export const listed = (names: readonly string[]) => {
  if (names.length <= 2) return names.join(' and ');
  const sep = names.some((n) => n.includes(',')) ? '; ' : ', ';
  return `${names.slice(0, -1).join(sep)}${sep === '; ' ? ';' : ''} and ${names[names.length - 1]}`;
};

/** Each gate a new candidate was turned away by, as "<owner> <what>", so two
 *  with one owner share it ("the deck's roles or mana curve"). */
const GATE_WORDS: Partial<Record<TakeCause, [string, string]>> = {
  role: ["the deck's", 'roles'],
  curve: ["the deck's", 'mana curve'],
  support: ["the deck's", 'synergies'],
  bracket: ['your', 'bracket'],
  settings: ['your', 'settings'],
  quota: ['your', 'collection settings'],
};

/** The (at most) two gates that turned away the most new candidates, in words. */
export function gateWords(gates: ReadonlyMap<TakeCause, number>): string {
  const top = TAKE_GATES.filter((g) => (gates.get(g) ?? 0) > 0)
    .sort((a, b) => gates.get(b)! - gates.get(a)!)
    .slice(0, 2)
    .map((g) => GATE_WORDS[g]!);
  if (top.length === 1) return top[0].join(' ');
  const [[o1, w1], [o2, w2]] = top;
  return o1 === o2 ? `${o1} ${w1} or ${w2}` : `${o1} ${w1} or ${o2} ${w2}`;
}

/** How each cause reads after "gave up its slot:" / "gave up their slots:". */
const CAUSE_TEXT: Record<Exclude<TakeCause, 'settings' | 'missing'>, (one: boolean) => string> = {
  curve: (one) => `the new picks filled ${one ? 'its mana value' : 'their mana values'}`,
  role: (one) => `the new picks filled ${one ? 'its role' : 'their roles'}`,
  full: (one) => `the deck already had enough cards of ${one ? 'its type' : 'their types'}`,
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
  bracket: (one) => `: your bracket's limits keep ${one ? 'it' : 'them'} out`,
  settings: () => ' under these settings',
  missing: (one) => `: ${one ? 'it' : 'they'} could not be loaded`,
};

/**
 * Writes the take's line in the build report to `state.takeNote`. Inert with no take.
 * `budgetRepairs`: the budget pass's swaps (a kept card one cut stayed out for the
 * budget). `reportedCuts`: cards a pass cut that its own line names (the land
 * squeeze). `recorded`: every other swap list (the whole-deck search's is read
 * off the state): its own line says why it cut a card. `overBudget`: the deck
 * still ends over its budget, which the budget note says; the take's line then
 * never says the budget held new picks back, so the two agree. `comboPieces`:
 * the cards the combo audit's completions and the combo floor seated as combo
 * pieces, so a kept card the budget cut after one came in says which.
 */
export function verifyTake(
  state: GenerationState,
  budgetRepairs: readonly CoherenceRepair[],
  reportedCuts: readonly string[] = [],
  recorded: ReadonlyArray<readonly { cut: string }[] | undefined> = [],
  overBudget = false,
  comboPieces: readonly string[] = []
): void {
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
  const budgetCuts = new Set(budgetRepairs.map((r) => face(r.cut)));
  const otherCuts = new Set(
    [
      ...[...recorded, state.wholeDeckSearch?.swaps].flatMap((l) => (l ?? []).map((r) => r.cut)),
      ...reportedCuts,
    ].map(face)
  );
  const filtered = state.cfg.arenaOnly || !!state.cfg.preferredSet;
  const cause = (n: string) => {
    const c = state.takeCauses.get(n) ?? state.takeCauses.get(face(n));
    return c === 'missing' && filtered ? 'settings' : c;
  };
  const add = <K>(map: Map<K, string[]>, key: K, n: string) =>
    map.set(key, [...(map.get(key) ?? []), n]);

  const left = picks.filter(gone);
  state.takeSwapped = left.length;
  const forBudget: string[] = [];
  const stayedOut = new Map<TakeYield, string[]>();
  const byCause = new Map<TakeCause, string[]>();
  const unexplained: string[] = [];
  for (const n of [...state.takeProtected.keys()].filter(gone)) {
    const why = state.takeYield.get(n);
    if (why) add(stayedOut, why, n);
    else if (budgetCuts.has(face(n))) forBudget.push(n);
    else if (!otherCuts.has(face(n))) unexplained.push(n);
  }
  for (const n of left) {
    if (state.takeProtected.has(n) || demoted(n)) continue;
    if (budgetCuts.has(face(n)) || otherCuts.has(face(n))) continue;
    const c = cause(n);
    if (c === 'settings' || c === 'missing') add(stayedOut, c, n);
    else if (c) add(byCause, c, n);
    else unexplained.push(n);
  }
  if (unexplained.length > 0) logger.warn(TAKE_UNEXPLAINED, unexplained.join(', '));

  const budget = cz.deckBudget;
  const money =
    budget == null
      ? ''
      : formatMoney(budget, {
          currency: state.cfg.currency,
          wholeDollars: Number.isInteger(budget),
        });
  // The line states how the counts relate: the take set aside N picks, M came
  // back, so it swapped N - M, plus any other pick that left for a reason below.
  const setAside = state.takeOwn.length;
  const cameBack = state.takeOwn.filter((n) => !gone(n)).length;
  const others = left.length - (setAside - cameBack);
  const parts = [
    cameBack > 0 && others >= 0
      ? `Another take set aside ${setAside} of the last build's ${picks.length} picks and ${cameBack} came back, so it swapped ${left.length}${
          others > 0
            ? `: ${setAside - cameBack} it set aside and ${others} ${others === 1 ? 'other' : 'others'}`
            : ''
        }.`
      : `Another take swapped ${left.length} of the last build's ${picks.length} picks.`,
  ];
  if (state.noEdhrecReason) parts.push(TAKE_NO_EDHREC);
  for (const c of CAUSE_ORDER) {
    const names = byCause.get(c);
    if (!names) continue;
    const one = names.length === 1;
    parts.push(
      `${listed(names)} gave up ${one ? 'its slot' : 'their slots'}: ${CAUSE_TEXT[c](one)}.`
    );
  }
  // A combo piece this take brought in took budget the kept cards needed
  // (Krenko $100's third take: Phyrexian Altar, $56). Named only while one of
  // its combos is whole in the final deck.
  const whole = state.combos
    .map((c) => c.cards.map((p) => p.name))
    .filter((cards) => cards.length > 0 && !cards.some(gone));
  const comboIn = [
    ...new Set(
      comboPieces.filter(
        (n) =>
          !gone(n) &&
          !state.takeProtected.has(n) &&
          !state.takeProtected.has(face(n)) &&
          whole.some((cards) => cards.some((p) => p === n || face(p) === face(n)))
      )
    ),
  ];
  const comboCount = whole.filter((cards) =>
    cards.some((p) => comboIn.some((n) => p === n || face(p) === face(n)))
  ).length;
  if (forBudget.length > 0)
    parts.push(
      `${listed(forBudget)} stayed out: no room in your ${money} budget${
        comboIn.length > 0
          ? ` after ${listed(comboIn)} came in for ${comboIn.length === 1 ? 'its' : 'their'} ${comboCount === 1 ? 'combo' : 'combos'}`
          : ''
      }.`
    );
  for (const [why, names] of stayedOut)
    parts.push(`${listed(names)} stayed out${YIELD_TEXT[why](names.length === 1)}.`);
  // What the line says of each card, as data (`takeReasons` on the deck).
  state.takeReasons = new Map([
    ...[...byCause].flatMap(([c, names]) => names.map((n) => [n, `gaveUp:${c}`] as const)),
    ...forBudget.map((n) => [n, 'stayedOut:budget'] as const),
    ...[...stayedOut].flatMap(([why, names]) => names.map((n) => [n, `stayedOut:${why}`] as const)),
  ]);
  // The combos the last build held whole that the chain does not keep, and this
  // take broke, then those it keeps that its budget cuts broke: each combo's
  // cards joined by "+" (a name can hold a comma), combos by "; ", and the
  // budget's in a sentence of its own.
  const combosOf = (list: string[][]) => list.map((c) => c.join(' + ')).join('; ');
  const broken = state.takeUnkeptCombos.filter((combo) => combo.some(gone));
  const cutBroken = (state.takeKeptCombos ?? []).filter((combo) =>
    combo.some((n) => gone(n) && budgetCuts.has(face(n)))
  );
  const keptPart = (lead: string) =>
    `${lead} ${cutBroken.length === 1 ? 'a combo' : 'combos'} the take kept: ${combosOf(cutBroken)}`;
  if (broken.length > 0)
    parts.push(
      `A take keeps only the combos its first build held, so ${broken.length === 1 ? 'this combo is' : 'these combos are'} broken: ${combosOf(broken)}.`
    );
  if (cutBroken.length > 0)
    parts.push(
      `${keptPart(broken.length > 0 ? `Your ${money} budget also broke` : `Your ${money} budget broke`)}.`
    );

  if (left.length < TAKE_FEW_PICKS) {
    // The take's own demoted picks the build seated anyway: nothing else fit their slots.
    const own = state.takeOwn.filter((n) => !gone(n));
    // Held back by the budget: the pace priced new picks out, or a budget swap
    // brought one of them back in place of a pricier new pick. The line then
    // counts every one that came back, the swaps' apart, and says what held the
    // new cards back in the slots of the type passes that seated the rest
    // (state.takeReturns): price, the gates, both, or too few new cards.
    const mine = new Set(own.map(face));
    const viaSwap = new Set(
      budgetRepairs.filter((r) => mine.has(face(r.added))).map((r) => face(r.added))
    );
    const held = budget != null && !overBudget && (state.takeBudgetSkips > 0 || viaSwap.size > 0);
    const fitBack = own.filter((n) => !viaSwap.has(face(n))).length;
    if (held && own.length > 0) {
      // Three groups: back by a budget swap; back by a type pass, explained by
      // what that pass turned away; back by a later step (a role surplus's
      // conversion, a fill), with no cause on record for its slot.
      const byPass = state.takeReturns?.picks ?? new Set<string>();
      const swapped = own.filter((n) => viaSwap.has(face(n))).length;
      const passed = own.filter((n) => !viaSwap.has(face(n)) && byPass.has(face(n))).length;
      const later = own.length - swapped - passed;
      const priced = state.takeReturns?.priced ?? 0;
      const gates = state.takeReturns?.gates ?? new Map<TakeCause, number>();
      const gated = [...gates.values()].some((n) => n > 0);
      const slots = (n: number) => (n === 1 ? 'its slot' : 'their slots');
      const perCard = `cost more than your ${money} budget allowed per card`;
      const why = (n: number) =>
        priced > 0 && gated
          ? `some new cards for ${slots(n)} ${perCard}, and the rest didn't fit ${gateWords(gates)}`
          : priced > 0
            ? `the new cards for ${slots(n)} ${perCard}`
            : gated
              ? `the new cards for ${slots(n)} didn't fit ${gateWords(gates)}`
              : `there were too few new cards for ${slots(n)}`;
      const tooFew = (n: number) => `there were too few new cards for ${slots(n)}`;
      // The lead says how many came back; these say why, by group.
      const n = own.length;
      const all = n === 1 ? 'the one that came back' : `the ${n} that came back`;
      const bySwap = `when your ${money} budget swapped out pricier new picks`;
      const other = (k: number) => `the other ${k === 1 ? 'one' : k}`;
      if (swapped === n) parts.push(`${n === 1 ? 'It' : `All ${n}`} came back ${bySwap}.`);
      else if (passed === n) parts.push(`For ${all}, ${why(passed)}.`);
      else if (later === n) parts.push(`For ${all}, ${tooFew(later)}.`);
      else {
        if (swapped > 0) parts.push(`${swapped} of the ${n} came back ${bySwap}.`);
        if (passed > 0)
          parts.push(
            `For ${later > 0 || swapped === 0 ? `${passed} of the ${n}` : other(passed)}, ${why(passed)}.`
          );
        if (later > 0) parts.push(`For ${other(later)}, ${tooFew(later)}.`);
      }
    }
    if (state.takeOwn.length < TAKE_FEW_PICKS)
      parts.push('Few fresh picks are left for this commander at these settings.');
    else if (!held && fitBack > 0)
      parts.push(
        `For ${
          fitBack === own.length
            ? own.length === 1
              ? 'the one that came back'
              : `the ${fitBack} that came back`
            : `${fitBack} of the ${own.length} that came back`
        }, no other card fit ${fitBack === 1 ? 'its slot' : 'their slots'}.`
      );
  }
  state.takeNote = parts.join(' ');
}

/** The take's fields of the generated deck, each only when set. */
export function takeResult(
  state: GenerationState
): Pick<GeneratedDeck, 'takeDemoted' | 'takeNote' | 'takeCombos' | 'takeSwapped' | 'takeReasons'> {
  if (!isTake(state)) return {};
  return {
    ...(state.takeOwn.length > 0 && { takeDemoted: state.takeOwn }),
    ...(state.takeNote && { takeNote: state.takeNote }),
    takeCombos: state.takeCombos,
    ...(state.takeSwapped !== undefined && { takeSwapped: state.takeSwapped }),
    ...(state.takeReasons && { takeReasons: Object.fromEntries(state.takeReasons) }),
  };
}
