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
// the land count holds: under a budget the land base is paced against what the
// spells left, and the take's pricier picks once turned a utility land into a
// basic with no swap recorded.
//
// Then the take's report line: how many of the last build's picks it swapped,
// the picks that gave up their slots with no other recorded reason, and a plain
// line when few fresh picks are left. Inert with no take.
import { getCardPrice, getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { getCardRole, type RoleKey } from '@/deck-builder/services/tagger/client';
import { frontFaceName } from '@/lib/cards/card-text';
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
import { STAPLE_ROCK_NAMES } from './phaseStapleManaRocks';
import { markUsed, protectedMustIncludeNames, type GenerationState } from './state';

/** Under this many swapped picks, the report says few fresh picks are left. */
export const TAKE_FEW_PICKS = 15;

export interface TakeKeepOptions {
  /** The picker's card lookup: the pool fetched with the query and preferred set. */
  cards: ReadonlyMap<string, ScryfallCard>;
  bracketGuard?: { exceedsCeiling(name: string): boolean } | null;
  /** The synergy dependency gate the picker applies. */
  cardAllowed?: (card: ScryfallCard) => boolean;
  isSaltBlocked?: (name: string) => boolean;
  /** The land base's card lookup, for a last-build land the take lost. */
  getLand?: (name: string) => Promise<ScryfallCard | null>;
  /** Every swap list the build recorded so far: a staple one of them cut stays cut. */
  recorded: ReadonlyArray<readonly CoherenceRepair[] | undefined>;
}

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
  if (lastBuild.length === 0 || !state.edhrecData) return [];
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
  const fits = (card: ScryfallCard, outRole: RoleKey | null, bands: number) => {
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
    if (
      state.gameChangerNames.has(card.name) &&
      state.gameChangerCount.value >= cfg.maxGameChangers
    )
      return false;
    if (opts.bracketGuard?.exceedsCeiling(card.name)) return false;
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
    opts.recorded.flatMap((list) => list ?? []).map((r) => frontFaceName(r.cut))
  );
  const budget = cfg.deckBudget;
  const ceiling = budget == null ? Infinity : Math.max(budget, total());
  const sym = cfg.currency === 'EUR' ? '€' : '$';
  const repairs: CoherenceRepair[] = [];
  const out = { budget: [] as string[], room: [] as string[], settings: [] as string[] };
  const deckNow = inDeck();
  const lost = state.takeStaples.filter(
    (n) => !deckNow.has(frontFaceName(n)) && !recordedCuts.has(frontFaceName(n))
  );

  // One restore: the swap, then the give-back while over the ceiling; rolled
  // back whole if the deck still ends over it.
  const restore = (name: string, kept: CoherenceRepair, doSwap: () => void) => {
    const snap = snapshot();
    const mine = [kept];
    doSwap();
    while (total() > ceiling) {
      const here = inDeck();
      let best: { out: Seat; card: ScryfallCard; saving: number } | null = null;
      const demoted = [...state.takeDemoted].filter((n) => built.has(frontFaceName(n))).sort();
      for (const back of demoted) {
        const returning = opts.cards.get(back);
        if (!returning || here.has(frontFaceName(back))) continue;
        const backRole = getCardRole(back);
        for (const seat of seated()) {
          if (typeOf(seat.card) !== typeOf(returning)) continue;
          if (!canLeave(seat.card, backRole, here)) continue;
          if (!fits(returning, getCardRole(seat.card.name), 1)) continue;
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
        reason: `Brought ${best.card.name} back from the last build to stay within your ${sym}${budget} budget.`,
      });
    }
    if (total() > ceiling) {
      rollback(snap);
      out.budget.push(name);
      return;
    }
    repairs.push(...mine);
  };

  for (const name of lost) {
    const card = opts.cards.get(name);
    const role = getCardRole(name);
    if (!card || !fits(card, role, STAPLE_CEILING_BAND)) {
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
          canLeave(s.card, role, deck) && fits(card, getCardRole(s.card.name), STAPLE_CEILING_BAND)
      )
      .sort((a, b) => rank(b) - rank(a) || price(b.card) - price(a.card) || byName(a, b))[0];
    if (!victim) {
      out.room.push(name);
      continue;
    }
    const reason = `Kept ${card.name} from the last build: a staple of this commander's page. Another take only swaps flexible picks.`;
    restore(name, { cut: victim.card.name, added: card.name, reason }, () => swap(victim, card));
  }

  // The last build's nonbasic lands come back for a basic, so the land count holds.
  const lostLands = (context.customization.tempTakeLands ?? []).filter(
    (n) => !deckNow.has(frontFaceName(n)) && !recordedCuts.has(frontFaceName(n))
  );
  for (const name of lostLands) {
    const land = await opts.getLand?.(name);
    const landOk =
      !!land &&
      isLand(land) &&
      !state.bannedCards.has(name) &&
      !opts.isSaltBlocked?.(name) &&
      fitsColorIdentity(land, context.colorIdentity) &&
      !(
        constrainsToCollection(cfg.collectionStrategy) &&
        notInCollection(name, context.collectionNames)
      ) &&
      !violatesUserCaps(land, cfg, context.collectionNames);
    if (!land || !landOk) {
      out.settings.push(name);
      continue;
    }
    const basics = state.categories.lands.filter((l) => l.type_line.includes('Basic'));
    const copies = (n: string) => basics.filter((b) => b.name === n).length;
    const basic = [...basics].sort(
      (a, b) => copies(b.name) - copies(a.name) || (a.name < b.name ? -1 : 1)
    )[0];
    if (!basic) {
      out.room.push(name);
      continue;
    }
    const reason = `Kept ${name} from the last build: another take keeps the land base.`;
    restore(name, { cut: basic.name, added: name, reason }, () => {
      state.categories.lands[state.categories.lands.indexOf(basic)] = land;
      markUsed(state, name);
    });
  }

  state.takeNote = takeLine(state, lastBuild, [...recordedCuts, ...repairs.map((r) => r.cut)], {
    ...out,
    sym: `${sym}${budget ?? ''}`,
  });
  return repairs;
}

/** The take's line in the build report. */
function takeLine(
  state: GenerationState,
  lastBuild: readonly string[],
  recordedCuts: readonly string[],
  out: { budget: string[]; room: string[]; settings: string[]; sym: string }
): string {
  const deck = new Set(
    Object.values(state.categories)
      .flat()
      .flatMap((c) => [c.name, frontFaceName(c.name)])
  );
  const picks = [...new Set(lastBuild)];
  const left = picks.filter((n) => !deck.has(frontFaceName(n)));
  const cut = new Set(recordedCuts.map(frontFaceName));
  const stayedOut = new Set([...out.budget, ...out.room, ...out.settings]);
  const displaced = left.filter(
    (n) =>
      !state.takeDemoted.has(n) &&
      !state.takeDemoted.has(frontFaceName(n)) &&
      !cut.has(frontFaceName(n)) &&
      !stayedOut.has(n)
  );
  const them = (names: string[]) => (names.length === 1 ? 'it' : 'them');
  const parts = [`Another take swapped ${left.length} of the last build's ${picks.length} picks.`];
  if (displaced.length > 0)
    parts.push(
      `${listed(displaced)} gave up ${displaced.length === 1 ? 'its slot' : 'their slots'} to the new picks.`
    );
  if (left.length < TAKE_FEW_PICKS)
    parts.push('Few fresh picks are left for this commander at these settings.');
  if (out.budget.length > 0)
    parts.push(
      `${listed(out.budget)} stayed out: no room for ${them(out.budget)} in your ${out.sym} budget.`
    );
  if (out.room.length > 0)
    parts.push(
      `${listed(out.room)} stayed out: no new pick could give up a slot for ${them(out.room)}.`
    );
  if (out.settings.length > 0)
    parts.push(`${listed(out.settings)} stayed out under these settings.`);
  return parts.join(' ');
}
