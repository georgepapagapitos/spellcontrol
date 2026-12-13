// E1116: another take never costs a staple, and its report says what it moved.
//
// A take only demotes flexible picks, but its replacements can cost more than
// the cards they replace. Under a deck budget that money comes out of something
// else: the budget pace left an 88% staple unaffordable at pick time (owned-only
// at $150: $7.00 against an effective cap of $6.99), and a skip is not a swap, so
// no repair said so. This runs as the last card-moving step of the build (after
// the budget last resort and the combo seeds) and undoes only what the take
// caused:
//
// - A staple comes back only when it left without a recorded reason. A staple a
//   recorded pass cut (a budget swap, a repair) stays cut: that line already
//   told the player why, and the take does not contradict it.
// - It must pass every gate the picker applies (the picker's own card lookup,
//   so the Scryfall query and preferred set hold; bans, salt, color identity,
//   owned-only, user caps, Game Changers, the bracket ceiling, the synergy
//   dependency gate) and its role's staple ceiling.
// - The card that makes room is one of the take's own replacements whose
//   removal breaks no role floor and no whole combo: nonland for nonland, so the
//   land count holds. Same type and role first. No such card, no restore.
// - Over the budget, the take gives back: a demoted card returns in place of a
//   pricier replacement of its type, the biggest saving first. If the deck
//   still ends over its budget (or further over than it was), that staple's
//   restore is rolled back and the report says it did not fit.
//
// The last build's nonbasic lands come back the same way, each for a basic, so
// the land count holds, but only under a deck budget and only while the take
// holds fewer nonbasics than the last build did: the land base is paced against
// what the spells left, and the take's pricier picks once turned a utility land
// into a basic with no swap recorded. Without that shortfall the land base
// ranked its lands on the take's own spells, and a land it swapped for another
// stays swapped. A restored land passes the Game Changer limit, the bracket
// ceilings, and the colorless-land guard (landGenerator.ts, E1004: one land that
// taps only for {C} in a deck of two or more colors), and never takes the slot
// of a locked or must-include basic.
//
// Then the take's report line: how many of the last build's picks it swapped,
// the picks that gave up their slots and why (the cause each type pass recorded
// when it passed one over, anotherTake.ts's takeLedger), and a plain line when
// few fresh picks are left. Inert with no take; with no commander page it says
// the take could not vary the picks.
import { getCardPrice, getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { getCardRole, type RoleKey } from '@/deck-builder/services/tagger/client';
import { frontFaceName } from '@/lib/cards/card-text';
import { formatMoney } from '@/lib/collection/format-money';
import type { CoherenceRepair, DeckCategory, ScryfallCard } from '@/deck-builder/types';
import {
  constrainsToCollection,
  fitsColorIdentity,
  isOwnedBudgetExempt,
  notInCollection,
  violatesUserCaps,
} from '../deckFilters';
import { categorizeCards, stampRoleSubtypes } from '../categorize';
import { roleCapLimit, STAPLE_CEILING_BAND } from '../roleCapAllowance';
import { isColorlessOnlyLand } from '../landPower';
import type { BracketGuard } from '../bracketGuard';
import type { TakeCause } from './anotherTake';
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';
import { markUsed, protectedMustIncludeNames, type GenerationState } from './state';

/** Under this many swapped picks, the report says few fresh picks are left. */
export const TAKE_FEW_PICKS = 15;

export interface TakeKeepOptions {
  /** The picker's card lookup: the pool fetched with the query and preferred set. */
  cards: ReadonlyMap<string, ScryfallCard>;
  /** The build's bracket guard: a restore is checked against the deck as it
   *  stands (its running count keeps cards a later pass cut), then recorded. */
  bracketGuard?: Pick<BracketGuard, 'recount' | 'record'> | null;
  /** The synergy dependency gate the picker applies. */
  cardAllowed?: (card: ScryfallCard) => boolean;
  isSaltBlocked?: (name: string) => boolean;
  /** The land base's card lookup, for a last-build land the take lost. */
  getLand?: (name: string) => Promise<ScryfallCard | null>;
  /** Every swap list the build recorded so far: a staple one of them cut stays cut. */
  recorded: ReadonlyArray<readonly CoherenceRepair[] | undefined>;
  /** Cards a pass cut that its own report line names (the land squeeze): they stay cut too. */
  reportedCuts?: readonly string[];
  /** The planned count of each card type: a swap across types never takes the
   *  type it cuts below its plan (a tribal deck's creatures). */
  typeTargets?: Readonly<Record<string, number>>;
}

/** With no commander page a take has nothing to rank the picks against. */
export const TAKE_NO_PAGE =
  'Another take could not vary the picks: this commander has no EDHREC page to rank them against.';

type Seat = { card: ScryfallCard; category: DeckCategory };

const TYPES = [
  'creature',
  'planeswalker',
  'battle',
  'instant',
  'sorcery',
  'artifact',
  'enchantment',
];
const typeOf = (card: ScryfallCard) => {
  const line = getFrontFaceTypeLine(card).toLowerCase();
  return TYPES.find((t) => line.includes(t)) ?? '';
};
const isLand = (card: ScryfallCard) => getFrontFaceTypeLine(card).includes('Land');
const byName = (a: Seat, b: Seat) => (a.card.name < b.card.name ? -1 : 1);
const listed = (names: string[]) =>
  names.length <= 2
    ? names.join(' and ')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** Puts back the staples and nonbasic lands the take lost, gives the take back
 *  until the budget fits, and writes the take's report line to `state.takeNote`.
 *  Returns the swaps, for the build report. */
export async function takeKeepsStaples(
  state: GenerationState,
  opts: TakeKeepOptions
): Promise<CoherenceRepair[]> {
  const lastBuild = state.context.customization.tempDemotedCards ?? [];
  if (lastBuild.length === 0) return [];
  if (!state.edhrecData) {
    state.takeNote = TAKE_NO_PAGE;
    return [];
  }
  const { cfg, context } = state;
  const built = new Set(lastBuild.map(frontFaceName));
  const staples = new Set(state.takeStaples.map(frontFaceName));
  const mustInclude = protectedMustIncludeNames(state);
  const commanders = [context.commander.name, context.partnerCommander?.name ?? ''];
  const price = (card: ScryfallCard) =>
    isOwnedBudgetExempt(card.name, context.collectionNames, cfg.ignoreOwnedBudget)
      ? 0
      : parseFloat(getCardPrice(card, cfg.currency) ?? '') || 0;
  const seated = (): Seat[] =>
    (Object.entries(state.categories) as [DeckCategory, ScryfallCard[]][]).flatMap(
      ([category, cards]) => cards.map((card) => ({ card, category }))
    );
  const inDeck = () =>
    new Set(
      [...seated().map(({ card }) => card.name), ...commanders].flatMap((n) => [
        n,
        frontFaceName(n),
      ])
    );
  const total = () => seated().reduce((sum, { card }) => sum + price(card), 0);
  // The lookup found the card asked for, by its front face.
  const named = (card: ScryfallCard | null | undefined, name: string): card is ScryfallCard =>
    !!card && frontFaceName(card.name) === frontFaceName(name);
  // The bracket ceilings, counted on the deck as it stands without the card going out.
  const overCeiling = (name: string, outName?: string) => {
    if (!opts.bracketGuard) return false;
    const deck = [...seated().map(({ card }) => card.name), ...commanders.filter(Boolean)];
    const at = outName ? deck.indexOf(outName) : -1;
    if (at >= 0) deck.splice(at, 1);
    return opts.bracketGuard.recount(deck).exceedsCeiling(name);
  };
  const overGameChangers = (name: string) =>
    state.gameChangerNames.has(name) && state.gameChangerCount.value >= cfg.maxGameChangers;
  // Cards of each type in the deck, against its plan.
  const typeCount = (type: string) => seated().filter(({ card }) => typeOf(card) === type).length;
  const keepsTypePlan = (out: ScryfallCard, incoming: ScryfallCard) => {
    const type = typeOf(out);
    const plan = opts.typeTargets?.[type];
    return type === typeOf(incoming) || plan == null || typeCount(type) > plan;
  };
  const target = (role: RoleKey) => state.roleTargets?.[role];

  // A take's replacement that can make room: it breaks no role floor and no combo
  // the deck holds whole, and nothing protects it.
  const canLeave = (out: ScryfallCard, incomingRole: RoleKey | null, deck: Set<string>) => {
    const face = frontFaceName(out.name);
    if (isLand(out) || built.has(face) || staples.has(face)) return false;
    if (out.isMustInclude || mustInclude.has(out.name.toLowerCase())) return false;
    if (state.comboCardNames.has(out.name) || STAPLE_ROCK_NAMES.has(out.name)) return false;
    const inWholeCombo = state.combos.some(
      (combo) =>
        combo.cards.some((p) => frontFaceName(p.name) === face) &&
        combo.cards.every((p) => deck.has(frontFaceName(p.name)))
    );
    if (inWholeCombo) return false;
    const role = getCardRole(out.name);
    const floor = role ? target(role) : undefined;
    return !role || role === incomingRole || floor == null || state.currentRoleCounts[role] > floor;
  };
  // Every gate the picker applies, plus the card's role cap at `bands` unless the
  // card going out holds the same role.
  const fits = (card: ScryfallCard, outRole: RoleKey | null, bands: number, outName?: string) => {
    if (isLand(card) || state.bannedCards.has(card.name) || opts.isSaltBlocked?.(card.name))
      return false;
    if (!fitsColorIdentity(card, context.colorIdentity)) return false;
    if (
      constrainsToCollection(cfg.collectionStrategy) &&
      notInCollection(card.name, context.collectionNames)
    )
      return false;
    if (violatesUserCaps(card, cfg, context.collectionNames)) return false;
    if (opts.cardAllowed && !opts.cardAllowed(card)) return false;
    if (overGameChangers(card.name) || overCeiling(card.name, outName)) return false;
    const role = getCardRole(card.name);
    const cap = role ? target(role) : undefined;
    return (
      !role ||
      role === outRole ||
      cap == null ||
      state.currentRoleCounts[role] < roleCapLimit(cap, bands)
    );
  };
  const swap = (out: Seat, card: ScryfallCard) => {
    state.categories[out.category] = state.categories[out.category].filter((c) => c !== out.card);
    state.usedNames.delete(out.card.name);
    state.usedNames.delete(frontFaceName(out.card.name));
    const cutRole = getCardRole(out.card.name);
    if (cutRole && state.currentRoleCounts[cutRole] > 0) state.currentRoleCounts[cutRole]--;
    if (state.gameChangerNames.has(out.card.name)) state.gameChangerCount.value--;
    markUsed(state, card.name);
    categorizeCards([card], state.categories);
    const role = getCardRole(card.name);
    if (role) {
      state.currentRoleCounts[role]++;
      card.deckRole = role;
      stampRoleSubtypes(card);
    }
    if (state.gameChangerNames.has(card.name)) state.gameChangerCount.value++;
  };
  // In place: the generator holds these objects by reference.
  const snapshot = () => ({
    categories: Object.entries(state.categories).map(
      ([k, v]) => [k, [...v]] as [string, ScryfallCard[]]
    ),
    usedNames: [...state.usedNames],
    roles: { ...state.currentRoleCounts },
    gameChangers: state.gameChangerCount.value,
  });
  const rollback = (snap: ReturnType<typeof snapshot>) => {
    for (const [k, v] of snap.categories) state.categories[k as DeckCategory] = v;
    state.usedNames.clear();
    for (const n of snap.usedNames) state.usedNames.add(n);
    Object.assign(state.currentRoleCounts, snap.roles);
    state.gameChangerCount.value = snap.gameChangers;
  };

  const recordedCuts = new Set(
    [
      ...opts.recorded.flatMap((list) => list ?? []).map((r) => r.cut),
      ...(opts.reportedCuts ?? []),
    ].map(frontFaceName)
  );
  const budget = cfg.deckBudget;
  const ceiling = budget == null ? Infinity : Math.max(budget, total());
  // Over its budget before anything came back: a give-back keeps it from going further over.
  const wasOver = budget != null && ceiling > budget;
  const money =
    budget == null
      ? ''
      : formatMoney(budget, { currency: cfg.currency, wholeDollars: Number.isInteger(budget) });
  const repairs: CoherenceRepair[] = [];
  const out = {
    budget: [] as string[],
    room: [] as string[],
    settings: [] as string[],
    lands: [] as string[],
    givenBack: 0,
  };
  const deckNow = inDeck();
  const lost = state.takeStaples.filter(
    (n) => !deckNow.has(frontFaceName(n)) && !recordedCuts.has(frontFaceName(n))
  );

  // One restore: the swap, then the give-back while over the ceiling; rolled
  // back whole if the deck still ends over it.
  const restore = (name: string, kept: CoherenceRepair, doSwap: () => void): boolean => {
    const snap = snapshot();
    const mine = [kept];
    doSwap();
    while (total() > ceiling) {
      const here = inDeck();
      let best: { out: Seat; card: ScryfallCard; saving: number } | null = null;
      const demoted = [...state.takeDemoted].filter((n) => built.has(frontFaceName(n))).sort();
      for (const back of demoted) {
        const returning = opts.cards.get(back);
        if (!named(returning, back) || here.has(frontFaceName(back))) continue;
        const backRole = getCardRole(back);
        for (const seat of seated()) {
          if (typeOf(seat.card) !== typeOf(returning)) continue;
          if (!canLeave(seat.card, backRole, here)) continue;
          if (!fits(returning, getCardRole(seat.card.name), 1, seat.card.name)) continue;
          const saving = price(seat.card) - price(returning);
          if (saving > 0 && (!best || saving > best.saving))
            best = { out: seat, card: returning, saving };
        }
      }
      if (!best) break;
      swap(best.out, best.card);
      mine.push({
        cut: best.out.card.name,
        added: best.card.name,
        reason: wasOver
          ? `Brought ${best.card.name} back from the last build to keep the deck from going further over your ${money} budget.`
          : `Brought ${best.card.name} back from the last build to stay within your ${money} budget.`,
      });
    }
    if (total() > ceiling) {
      rollback(snap);
      out.budget.push(name);
      return false;
    }
    repairs.push(...mine);
    out.givenBack += mine.length - 1;
    // Recorded as a pick is, so the next restore reads the running count.
    for (const r of mine) opts.bracketGuard?.record(r.added);
    return true;
  };

  for (const name of lost) {
    const card = opts.cards.get(name);
    const role = getCardRole(name);
    if (!named(card, name) || !fits(card, role, STAPLE_CEILING_BAND)) {
      out.settings.push(name);
      continue;
    }
    const deck = inDeck();
    const rank = (s: Seat) =>
      Number(typeOf(s.card) === typeOf(card)) * 2 +
      Number(!!role && getCardRole(s.card.name) === role);
    const victim = seated()
      .filter(
        (s) =>
          canLeave(s.card, role, deck) &&
          keepsTypePlan(s.card, card) &&
          fits(card, getCardRole(s.card.name), STAPLE_CEILING_BAND, s.card.name)
      )
      .sort((a, b) => rank(b) - rank(a) || price(b.card) - price(a.card) || byName(a, b))[0];
    if (!victim) {
      out.room.push(name);
      continue;
    }
    const reason = `Kept ${card.name} from the last build: a staple of this commander's page. Another take only swaps flexible picks.`;
    restore(name, { cut: victim.card.name, added: card.name, reason }, () => swap(victim, card));
  }

  // The last build's nonbasic lands come back for a basic, so the land count
  // holds: under a budget, and only up to the nonbasics the take is short.
  const lastLands = [...new Set(context.customization.tempTakeLands ?? [])];
  const isBasic = (land: ScryfallCard) => land.type_line.includes('Basic');
  const nonbasics = () => state.categories.lands.filter((l) => !isBasic(l));
  const protectedBasics = new Set([
    ...mustInclude,
    ...(context.customization.lockedCards ?? []).map((n) => n.toLowerCase()),
  ]);
  const multicolor = context.colorIdentity.length >= 2;
  const lostLands =
    budget == null
      ? []
      : lastLands.filter(
          (n) => !deckNow.has(frontFaceName(n)) && !recordedCuts.has(frontFaceName(n))
        );
  for (const name of lostLands) {
    if (nonbasics().length >= lastLands.length) break;
    const land = await opts.getLand?.(name);
    const landOk =
      named(land, name) &&
      isLand(land) &&
      !state.bannedCards.has(name) &&
      !opts.isSaltBlocked?.(name) &&
      fitsColorIdentity(land, context.colorIdentity) &&
      !(
        constrainsToCollection(cfg.collectionStrategy) &&
        notInCollection(name, context.collectionNames)
      ) &&
      !violatesUserCaps(land, cfg, context.collectionNames) &&
      !overGameChangers(land.name);
    if (!named(land, name) || !landOk) {
      out.settings.push(name);
      continue;
    }
    if (
      multicolor &&
      isColorlessOnlyLand(land) &&
      nonbasics().some((l) => isColorlessOnlyLand(l))
    ) {
      out.lands.push(name);
      continue;
    }
    const basics = state.categories.lands.filter(
      (l) => isBasic(l) && !l.isMustInclude && !protectedBasics.has(l.name.toLowerCase())
    );
    const copies = (n: string) => basics.filter((b) => b.name === n).length;
    const basic = [...basics].sort(
      (a, b) => copies(b.name) - copies(a.name) || (a.name < b.name ? -1 : 1)
    )[0];
    if (!basic) {
      out.room.push(name);
      continue;
    }
    if (overCeiling(land.name, basic.name)) {
      out.settings.push(name);
      continue;
    }
    const reason = `Kept ${land.name} from the last build: another take keeps the land base.`;
    restore(name, { cut: basic.name, added: land.name, reason }, () => {
      state.categories.lands[state.categories.lands.indexOf(basic)] = land;
      markUsed(state, land.name);
      if (state.gameChangerNames.has(land.name)) state.gameChangerCount.value++;
    });
  }

  state.takeNote = takeLine(state, lastBuild, [...recordedCuts, ...repairs.map((r) => r.cut)], {
    ...out,
    money,
    wasOver,
  });
  return repairs;
}

/** The take's fields of the generated deck, each only when set. */
export function takeResult(state: GenerationState): { takeDemoted?: string[]; takeNote?: string } {
  return {
    ...(state.takeOwn.length > 0 && { takeDemoted: state.takeOwn }),
    ...(state.takeNote && { takeNote: state.takeNote }),
  };
}

/** How each cause reads after "gave up its slot:" / "gave up their slots:". */
const CAUSE_TEXT: Record<TakeCause, (one: boolean) => string> = {
  curve: (one) => `the new picks filled ${one ? 'its mana value' : 'their mana values'}`,
  role: (one) => `the new picks filled ${one ? 'its role' : 'their roles'}`,
  full: (one) => `the new picks filled ${one ? 'its card type' : 'their card types'}`,
  budget: (one) => `the new picks spent the budget ${one ? 'it' : 'they'} needed`,
  bracket: () => "the new picks reached your bracket's limits",
  quota: () => 'the new picks filled the owned and unowned shares',
};
const CAUSE_ORDER: TakeCause[] = ['curve', 'role', 'full', 'budget', 'bracket', 'quota'];

/** The take's line in the build report. */
function takeLine(
  state: GenerationState,
  lastBuild: readonly string[],
  recordedCuts: readonly string[],
  out: {
    budget: string[];
    room: string[];
    settings: string[];
    lands: string[];
    givenBack: number;
    money: string;
    wasOver: boolean;
  }
): string {
  const deck = new Set(
    Object.values(state.categories)
      .flat()
      .flatMap((c) => [c.name, frontFaceName(c.name)])
  );
  const picks = [...new Set(lastBuild)];
  const left = picks.filter((n) => !deck.has(frontFaceName(n)));
  const cut = new Set(recordedCuts.map(frontFaceName));
  const stayedOut = new Set([...out.budget, ...out.room, ...out.settings, ...out.lands]);
  // A pick that left without being demoted is named only with the cause a type
  // pass recorded when it passed the pick over.
  const byCause = new Map<TakeCause, string[]>();
  for (const n of left) {
    if (state.takeDemoted.has(n) || state.takeDemoted.has(frontFaceName(n))) continue;
    if (cut.has(frontFaceName(n)) || stayedOut.has(n)) continue;
    const cause = state.takeCauses.get(n) ?? state.takeCauses.get(frontFaceName(n));
    if (cause) byCause.set(cause, [...(byCause.get(cause) ?? []), n]);
  }
  const them = (names: string[]) => (names.length === 1 ? 'it' : 'them');
  const parts = [`Another take swapped ${left.length} of the last build's ${picks.length} picks.`];
  for (const cause of CAUSE_ORDER) {
    const names = byCause.get(cause);
    if (!names) continue;
    const one = names.length === 1;
    parts.push(
      `${listed(names)} gave up ${one ? 'its slot' : 'their slots'}: ${CAUSE_TEXT[cause](one)}.`
    );
  }
  if (left.length < TAKE_FEW_PICKS) {
    // The give-back put last-build cards back: the budget held the take back, not the page.
    if (out.givenBack > 0 && left.length + out.givenBack >= TAKE_FEW_PICKS)
      parts.push(
        `Your ${out.money} budget held back ${out.givenBack} new ${out.givenBack === 1 ? 'pick' : 'picks'}.`
      );
    else parts.push('Few fresh picks are left for this commander at these settings.');
  }
  if (out.budget.length > 0)
    parts.push(
      out.wasOver
        ? `${listed(out.budget)} stayed out: the deck is already over your ${out.money} budget.`
        : `${listed(out.budget)} stayed out: no room for ${them(out.budget)} in your ${out.money} budget.`
    );
  if (out.room.length > 0)
    parts.push(
      `${listed(out.room)} stayed out: no new pick could give up a slot for ${them(out.room)}.`
    );
  if (out.lands.length > 0)
    parts.push(
      `${listed(out.lands)} stayed out: the deck already holds a land that taps only for colorless mana.`
    );
  if (out.settings.length > 0)
    parts.push(`${listed(out.settings)} stayed out under these settings.`);
  return parts.join(' ');
}
