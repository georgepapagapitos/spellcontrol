/**
 * The creature-type resource, read by tribe (E1139). Card facts carry one
 * resource for every typal card, so matched as-is a Goblin payoff was fed by
 * any card that says "choose a creature type" (Banner of Kinship) and by none
 * of the deck's Goblins. Here a payoff is fed by its tribe:
 *
 *   - A payoff that names a tribe ("for each Goblin you control": Krenko)
 *     reads that tribe. One that doesn't ("the chosen type": Morophon, "shares
 *     a creature type": Coat of Arms) reads the deck's dominant tribe: the
 *     named tribe with the most members, or with no tribe named, the creature
 *     type the most of the deck's creatures share.
 *   - A card that chooses a creature type rewards the tribe it is pointed at,
 *     so it is a payoff of the dominant tribe, never a producer.
 *   - A tribe is fed by its members (front-face creatures and kindred cards of
 *     the type, and changelings), by cards that find it ("search your library
 *     for a Goblin card") and by cards that give every creature type. Members
 *     follow the E511 rule (synergy/axes.ts tribalMembership): they confirm an
 *     engine the text shows and never invent one, so a tribe's member supply
 *     is capped at the number of payoffs that read it. The cap scales every
 *     member alike, so no deck order decides which members count.
 */
import type { ScryfallCard } from '@/deck-builder/types';
import type { CardFacts } from '@/deck-builder/services/cardFacts';
import { classifyCard } from '@/deck-builder/services/synergy/classify';
import { tribeMembership, typalReasonType } from '@/deck-builder/services/synergy/axes';
import { resolveCreatureType } from '@/deck-builder/services/synergy/text';
import type { ObjectiveDeck } from '../types';
import { isBasicLand } from '../context';

const CHOOSES = 'chooses a creature type';
const EVERY_TYPE = 'changeling / every creature type';

export interface TribalFeeder {
  name: string;
  w: number;
}

export interface TribalRead {
  /** Every creature-type payoff, one per copy, with the tribe it reads. */
  payoffs: Array<{ name: string; conf: number; tribe: string | undefined }>;
  /** What feeds `tribe`, other than the card named `except`. */
  feed(tribe: string, except: string): TribalFeeder[];
  /** The tribe a card's creature-type payoff reads, if it has one. */
  tribeOf(name: string): string | undefined;
}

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
 * per copy, commanders included; a commander's own feed counts
 * `commanderFeed` times, as every producer's does in the synergy term.
 */
export function readTribes(
  cards: readonly ScryfallCard[],
  factsOf: (card: ScryfallCard) => CardFacts,
  commanderNames: ReadonlySet<string>,
  commanderFeed: number
): TribalRead {
  const payoffs: TribalRead['payoffs'] = [];
  // Producers that name what they feed: a tribe, or '*' for every tribe.
  const producers: Array<{ name: string; tribe: string; w: number }> = [];
  const producerNames = new Set<string>();
  for (const card of cards) {
    const facts = factsOf(card);
    const made = facts.produces.filter((p) => p.r === 'creature-type');
    const paid = facts.payoffs.filter((p) => p.r === 'creature-type');
    if (made.length === 0 && paid.length === 0) continue;
    const roles = tribalRoles(card);
    const cmd = commanderNames.has(card.name) ? commanderFeed : 1;
    const madeW = Math.max(0, ...made.map((p) => p.conf * (p.repeat === 'once' ? 0.5 : 1) * cmd));
    if (paid.length > 0) {
      const named = roles.payoff ? typalReasonType(roles.payoff) : undefined;
      payoffs.push({ name: card.name, conf: Math.max(...paid.map((p) => p.conf)), tribe: named });
    } else if (roles.producer === CHOOSES && made.length > 0) {
      payoffs.push({
        name: card.name,
        conf: Math.max(...made.map((p) => p.conf)),
        tribe: undefined,
      });
    }
    if (made.length === 0 || !roles.producer || roles.producer === CHOOSES) continue;
    const tribe = roles.producer === EVERY_TYPE ? '*' : typalReasonType(roles.producer);
    if (!tribe) continue;
    producers.push({ name: card.name, tribe, w: madeW });
    producerNames.add(card.name);
  }

  // Members by tribe, read lazily: only the tribes some payoff reads.
  const memberCount = new Map<string, number>();
  const membersOf = (tribe: string) =>
    cards.filter((c) => tribeMembership(c, new Set([tribe])) !== undefined);
  const countOf = (tribe: string) => {
    if (!memberCount.has(tribe)) memberCount.set(tribe, membersOf(tribe).length);
    return memberCount.get(tribe)!;
  };
  const named = [...new Set(payoffs.map((p) => p.tribe).filter((t): t is string => !!t))];
  let dominant: string | undefined;
  if (payoffs.some((p) => !p.tribe)) {
    const candidates = named.length ? named : [...new Set(cards.flatMap((c) => creatureTypes(c)))];
    let best = 0;
    for (const t of candidates.sort()) {
      const n = countOf(t);
      if (n > best) [dominant, best] = [t, n];
    }
  }
  for (const p of payoffs) p.tribe ??= dominant;

  const feeders = new Map<string, TribalFeeder[]>();
  const feedersOf = (tribe: string): TribalFeeder[] => {
    let list = feeders.get(tribe);
    if (list) return list;
    // Members that aren't already producers (E511), scaled to the cap.
    const members = membersOf(tribe)
      .filter((c) => !producerNames.has(c.name))
      .map((c) => ({ name: c.name, w: commanderNames.has(c.name) ? commanderFeed : 1 }));
    const total = members.reduce((s, m) => s + m.w, 0);
    const cap = payoffs.filter((p) => p.tribe === tribe).length;
    const scale = total > cap ? cap / total : 1;
    list = [
      ...members.map((m) => ({ name: m.name, w: m.w * scale })),
      ...producers
        .filter((p) => p.tribe === tribe || p.tribe === '*')
        .map((p) => ({ name: p.name, w: p.w })),
    ];
    feeders.set(tribe, list);
    return list;
  };
  const tribeByName = new Map(payoffs.map((p) => [p.name, p.tribe]));
  return {
    payoffs,
    feed: (tribe, except) => feedersOf(tribe).filter((f) => f.name !== except),
    tribeOf: (name) => tribeByName.get(name),
  };
}

/**
 * Reason truth for a creature-type note (reasonCheck.ts): null when `payer`
 * rewards a tribe of the deck and every one of `feeders` is a member of it,
 * finds it or gives every type, else what is wrong.
 */
export function tribalFeedProblem(
  deck: ObjectiveDeck,
  factsOf: (card: ScryfallCard) => CardFacts,
  payer: string,
  feeders: readonly string[]
): string | null {
  const cards = [...deck.commanders, ...deck.cards.filter((c) => !isBasicLand(c))];
  const read = readTribes(cards, factsOf, new Set(deck.commanders.map((c) => c.name)), 1);
  const tribe = read.tribeOf(payer);
  if (!tribe) return `${payer} rewards no tribe of this deck`;
  const fed = new Set(read.feed(tribe, payer).map((f) => f.name));
  const not = feeders.filter((n) => !fed.has(n));
  return not.length ? `${not.join(', ')} is no ${tribe} and finds none` : null;
}
