/**
 * The creature-type resource, read by tribe (E1139). Card facts carry one
 * resource for every typal card, so matched as-is a Goblin payoff was fed by
 * any card that says "choose a creature type" (Banner of Kinship) and by none
 * of the deck's Goblins. Here a payoff is fed by its tribe:
 *
 *   - A payoff that names a tribe ("for each Goblin you control": Krenko)
 *     reads that tribe. One that names none ("the chosen type": Morophon,
 *     "shares a creature type": Coat of Arms) and a card that chooses a type
 *     (Herald's Horn) read the deck's dominant tribe: the creature type the
 *     most of its cards share (a named tribe wins a tie, then the alphabet),
 *     and only once that tribe has more than TRIBE_FLOOR members. It counts
 *     only the supply above the floor, so with no tribe in the deck it is
 *     unfed and a second chooser adds nothing.
 *   - A card that chooses a type rewards that tribe: a payoff, never a
 *     producer. A card that MAKES creatures the chosen type (Arcane
 *     Adaptation, Conspiracy, Xenograft) is a grant, like Maskwood Nexus.
 *   - A tribe's supply is its members (front-face creature and kindred cards
 *     of the type, changelings), cards that find it ("search your library for
 *     a Goblin card") and grants. Payoffs never add supply: a Goblin lord feeds
 *     only as one more Goblin.
 *   - How well a payoff is fed saturates in that supply: fed = s² / (s² +
 *     TRIBE_HALF²). Two incidental Elves feed an Elf payoff 3%; a 31-Goblin
 *     Krenko deck feeds its payoffs 87%. One more member is worth little in
 *     both, so no single creature carries a tribe.
 *   - Payoffs of one tribe share a redundancy ladder, and its step shrinks as
 *     the tribe grows past TRIBE_HALF (`spread` = TRIBE_HALF / supply): a lord
 *     pumps every member, so twenty lords over thirty-one Goblins overlap less
 *     than twenty over twelve. On the plain ladder (0.85 per payoff) the
 *     twentieth Goblin payoff kept 4% of its value: in a 2026-12 Krenko build
 *     Goblin King's marginal was 0.059 and Kindred Discovery's 0.013, against
 *     0.205 for Impact Tremors. With the spread they read 0.231 and 0.092.
 */
import type { ScryfallCard } from '@/deck-builder/types';
import type { CardFacts } from '@/deck-builder/services/cardFacts';
import { classifyCard } from '@/deck-builder/services/synergy/classify';
import { tribeMembership, typalReasonType } from '@/deck-builder/services/synergy/axes';
import { resolveCreatureType } from '@/deck-builder/services/synergy/text';
import type { ObjectiveDeck } from '../types';
import { isBasicLand } from '../context';
import { rulesText } from '../factsReading';
import { softSat } from './shared';

/** Supply at which a tribe feeds a payoff that names it half. */
export const TRIBE_HALF = 12;
/**
 * Members a deck holds of one type by accident: in the 2026-12 panel the
 * most of one type in a deck that isn't typal is 7 to 14 (Wizards in
 * Talrand; Humans in Meren, Sythis and Isshin; Phyrexians in Atraxa's
 * default build), against 17 to 39 in the typal ones (Ninjas, Eldrazi,
 * Dragons, Goblins, Elves). A
 * payoff that names no tribe, and a chooser, count only the supply above
 * this: unfed in a deck with no tribe, and rising smoothly, so no one member
 * is the step that turns them on.
 */
export const TRIBE_FLOOR = 12;

const CHOOSES = 'chooses a creature type';
const EVERY_TYPE = 'changeling / every creature type';
// "Creatures you control are the chosen type" (Arcane Adaptation, Conspiracy)
// or "Each creature you control is the chosen type" (Xenograft).
const SETS_TYPE = /\bcreatures? you control (?:are|is) the chosen type\b/i;

export interface TribalFeeder {
  name: string;
  w: number;
}

export interface TribalFeed {
  feeders: TribalFeeder[];
  /** Σ feeder weight. */
  supply: number;
  /** How well the tribe feeds a payoff, 0 to 1. */
  fed: number;
  /** The redundancy ladder's step for this tribe: 1 at TRIBE_HALF members or fewer. */
  spread: number;
}

export interface TribalRead {
  /** Every creature-type payoff, one per copy, with the tribe it reads (none: unfed). */
  payoffs: Array<{ name: string; conf: number; tribe: string | undefined }>;
  /** What feeds `tribe`, other than the card named `except`. */
  feed(tribe: string | undefined, except: string): TribalFeed;
  /** The tribe a card's creature-type payoff reads, if it has one. */
  tribeOf(name: string): string | undefined;
}

const UNFED: TribalFeed = { feeders: [], supply: 0, fed: 0, spread: 1 };

function tribalRoles(card: ScryfallCard) {
  const cs = classifyCard(card);
  return {
    payoff: cs.payoffs.find((r) => r.axis === 'tribal')?.reason,
    producer: cs.producers.find((r) => r.axis === 'tribal')?.reason,
  };
}

/** The creature types on a card's front face, if it is a creature or kindred card. */
function creatureTypes(card: ScryfallCard): string[] {
  const line = (card.card_faces?.[0]?.type_line ?? card.type_line ?? '').toLowerCase();
  const [types, subtypes = ''] = line.split(/\s[—–]\s/);
  if (!/\b(?:creature|kindred|tribal)\b/.test(types)) return [];
  return subtypes
    .split(/\s+/)
    .map((w) => resolveCreatureType(w))
    .filter((t): t is string => t !== undefined);
}

/**
 * Read the deck's creature-type payoffs and feeders. `cards` holds one entry
 * per copy, commanders included.
 */
export function readTribes(
  cards: readonly ScryfallCard[],
  factsOf: (card: ScryfallCard) => CardFacts
): TribalRead {
  const payoffs: TribalRead['payoffs'] = [];
  // Producers that name what they feed: a tribe, or '*' for every tribe.
  const producers = new Map<string, { tribe: string; w: number }>();
  for (const card of cards) {
    const facts = factsOf(card);
    const made = facts.produces.filter((p) => p.r === 'creature-type');
    const paid = facts.payoffs.filter((p) => p.r === 'creature-type');
    if (made.length === 0 && paid.length === 0) continue;
    const roles = tribalRoles(card);
    const madeConf = Math.max(0, ...made.map((p) => p.conf));
    const sets = roles.producer === CHOOSES && SETS_TYPE.test(rulesText(card));
    if (paid.length > 0) {
      const named = roles.payoff ? typalReasonType(roles.payoff) : undefined;
      payoffs.push({ name: card.name, conf: Math.max(...paid.map((p) => p.conf)), tribe: named });
    } else if (roles.producer === CHOOSES && !sets && made.length > 0) {
      payoffs.push({ name: card.name, conf: madeConf, tribe: undefined });
    }
    if (made.length === 0 || !roles.producer) continue;
    // ponytail: a grant (Maskwood Nexus, Arcane Adaptation) counts as one
    // feeder, not as turning the deck's other creatures into members. Upgrade:
    // count the deck's creatures outside the tribe as members while it is in.
    const tribe =
      roles.producer === EVERY_TYPE || sets
        ? '*'
        : roles.producer === CHOOSES
          ? undefined
          : typalReasonType(roles.producer);
    if (!tribe) continue;
    const w = Math.max(...made.map((p) => p.conf * (p.repeat === 'once' ? 0.5 : 1)));
    producers.set(card.name, { tribe, w });
  }

  // ponytail: a token maker counts as the one card it is, so Krenko's Goblin
  // tokens never add members. Upgrade: read the token's creature type off the
  // creature-token tuple and count a repeating maker as a few members.
  const memberCount = new Map<string, number>();
  const isMember = (card: ScryfallCard, tribe: string) =>
    tribeMembership(card, new Set([tribe])) !== undefined;
  const countOf = (tribe: string) => {
    if (!memberCount.has(tribe))
      memberCount.set(tribe, cards.filter((c) => isMember(c, tribe)).length);
    return memberCount.get(tribe)!;
  };
  const named = new Set(payoffs.map((p) => p.tribe).filter((t): t is string => !!t));
  let dominant: string | undefined;
  const unnamed = new Set(payoffs.filter((p) => !p.tribe).map((p) => p.name));
  if (unnamed.size > 0) {
    let best = TRIBE_FLOOR;
    const candidates = [...new Set(cards.flatMap((c) => creatureTypes(c)))].sort(
      (a, b) => Number(named.has(b)) - Number(named.has(a)) || a.localeCompare(b)
    );
    for (const t of candidates) {
      const n = countOf(t);
      if (n > best) [dominant, best] = [t, n];
    }
  }
  for (const p of payoffs) p.tribe ??= dominant;

  const feeds = new Map<string, TribalFeeder[]>();
  const feedersOf = (tribe: string): TribalFeeder[] => {
    let list = feeds.get(tribe);
    if (!list) {
      list = [];
      for (const c of cards) {
        const prod = producers.get(c.name);
        if (isMember(c, tribe)) list.push({ name: c.name, w: 1 });
        else if (prod && (prod.tribe === tribe || prod.tribe === '*'))
          list.push({ name: c.name, w: prod.w });
      }
      feeds.set(tribe, list);
    }
    return list;
  };
  const tribeByName = new Map(payoffs.map((p) => [p.name, p.tribe]));
  return {
    payoffs,
    feed: (tribe, except) => {
      if (!tribe) return UNFED;
      const all = feedersOf(tribe);
      const feeders = all.filter((f) => f.name !== except);
      const supply = feeders.reduce((s, f) => s + f.w, 0);
      const counted = unnamed.has(except) ? Math.max(0, supply - TRIBE_FLOOR) : supply;
      const whole = all.reduce((s, f) => s + f.w, 0);
      return {
        feeders,
        supply,
        fed: softSat(counted, TRIBE_HALF),
        spread: Math.min(1, TRIBE_HALF / whole),
      };
    },
    tribeOf: (name) => tribeByName.get(name),
  };
}

/**
 * Reason truth for a creature-type note (reasonCheck.ts): null when `payer`
 * rewards a tribe of the deck and every one of `feeders` is a member of it,
 * finds it or gives every type, else what is wrong. The tribe is the term's
 * claim; the checks on it are read off the cards' own text and type lines:
 * a payer that names a tribe must name this one, one that names none needs
 * the tribe past TRIBE_FLOOR members, and each feeder must be of the tribe,
 * find it or grant every type.
 */
export function tribalFeedProblem(
  deck: ObjectiveDeck,
  factsOf: (card: ScryfallCard) => CardFacts,
  payer: string,
  feeders: readonly string[]
): string | null {
  const cards = [...deck.commanders, ...deck.cards.filter((c) => !isBasicLand(c))];
  const tribe = readTribes(cards, factsOf).tribeOf(payer);
  if (!tribe) return `${payer} rewards no tribe of this deck`;
  const one = new Set([tribe]);
  const payerCard = cards.find((c) => c.name === payer);
  const named = payerCard && tribalRoles(payerCard).payoff;
  const namedTribe = named ? typalReasonType(named) : undefined;
  if (namedTribe && namedTribe !== tribe) return `${payer} rewards ${namedTribe}, not ${tribe}`;
  if (!namedTribe) {
    const members = cards.filter((c) => tribeMembership(c, one) !== undefined).length;
    if (members <= TRIBE_FLOOR) return `${tribe} has ${members} members, too few to choose`;
  }
  const feeds = (name: string) => {
    const c = cards.find((x) => x.name === name);
    if (!c) return false;
    if (tribeMembership(c, one) !== undefined) return true;
    const { producer } = tribalRoles(c);
    if (producer === EVERY_TYPE) return true;
    if (producer === CHOOSES) return SETS_TYPE.test(rulesText(c));
    return !!producer && typalReasonType(producer) === tribe;
  };
  const not = feeders.filter((n) => !feeds(n));
  return not.length ? `${not.join(', ')} is no ${tribe} and finds none` : null;
}
