/**
 * The hard rules a suggestion may never break (E1209 follow-up): legal in the
 * deck's format, inside the commander's color identity (a colorless commander
 * takes colorless cards only), not the commander or its partner/background, and
 * within the copy limit.
 *
 * Every suggestion surface drops the cards that break one as candidates come in,
 * and every suggestion apply asks again against the deck as it is now, so a row
 * worked out a moment ago can't add what the deck can no longer take. Cards a
 * person adds by hand don't come through here: they keep today's freedom.
 *
 * Data we don't have never blocks: no legalities, no color identity, or a
 * preview card that reads not legal only until release.
 */
import type { ScryfallCard } from '@/deck-builder/types';
import type { Deck } from '@/store/decks';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { frontFaceName } from '@/lib/cards/card-text';
import { getReleaseDate } from '@/lib/cards/card-release-dates';
import { isPreviewOnlyIllegal } from './card-release';
import { deckColorIdentity, getMaxCopies, sideboardCountsForLegality } from './deck-validation';

export type RuleBreak = 'commander' | 'copies' | 'banned' | 'not-legal' | 'color';

/** What the rules read off a card. A name alone is checked for the commander
 *  and the copy limit; the rest needs the data. */
export type RuleCard = Partial<
  Pick<ScryfallCard, 'color_identity' | 'oracle_text' | 'released_at'>
> & {
  name: string;
  legalities?: Record<string, string>;
  /** A collection row's date and printing: the date is on the row or in the device's cache. */
  releasedAt?: string;
  scryfallId?: string;
};

export type RuleDeck = Pick<Deck, 'format' | 'commander' | 'partnerCommander' | 'cards'> & {
  sideboard?: Deck['sideboard'];
};

export interface RuleOptions {
  /** A slot the move takes out, so its card doesn't count. */
  removingSlotId?: string;
  /** The format's live ban list, when loaded: stored card data can be older. */
  bannedNames?: ReadonlySet<string> | null;
}

/** "A // B" and "A" are one card to the copy rules and the command zone. */
const nameKey = (name: string): string => frontFaceName(name).toLowerCase();

/** The commander and partner (or background), by name. */
export function commandZoneNames(deck: Pick<Deck, 'commander' | 'partnerCommander'>): string[] {
  return [deck.commander?.name, deck.partnerCommander?.name].filter((n): n is string => !!n);
}

/**
 * The colors a suggestion must stay inside: null when nothing restricts them
 * (no commander, or a format without one). `[]` is a colorless commander, and
 * means colorless cards only, never "anything".
 */
export function identityLimit(
  deck: Pick<Deck, 'format' | 'commander' | 'partnerCommander'>
): string[] | null {
  if (!DECK_FORMAT_CONFIGS[deck.format].hasCommander) return null;
  if (!deck.commander && !deck.partnerCommander) return null;
  return [...deckColorIdentity(deck.commander, deck.partnerCommander)];
}

/** Copies of `name` the deck already counts (sideboard too where the format does). */
export function copiesInDeck(name: string, deck: RuleDeck, removingSlotId?: string): number {
  const key = nameKey(name);
  const zones = sideboardCountsForLegality(DECK_FORMAT_CONFIGS[deck.format])
    ? [...deck.cards, ...(deck.sideboard ?? [])]
    : deck.cards;
  return zones.filter((c) => c.slotId !== removingSlotId && nameKey(c.card.name) === key).length;
}

/** The format rules alone: the ban list and the card's own legality. */
export function formatBreak(
  card: RuleCard,
  format: RuleDeck['format'],
  bannedNames?: ReadonlySet<string> | null
): 'banned' | 'not-legal' | null {
  const key = DECK_FORMAT_CONFIGS[format].legalityKey;
  const status = card.legalities?.[key];
  if (status === 'banned' || bannedNames?.has(card.name)) return 'banned';
  if (status === 'not_legal') {
    const releasedAt =
      card.releasedAt ?? (card.scryfallId ? getReleaseDate(card.scryfallId) : undefined);
    if (!isPreviewOnlyIllegal({ ...card, releasedAt }, key)) return 'not-legal';
  }
  return null;
}

/** The first rule that stops the deck taking one more `card`, or null. */
export function ruleBreak(
  card: RuleCard,
  deck: RuleDeck,
  { removingSlotId, bannedNames }: RuleOptions = {}
): RuleBreak | null {
  const config = DECK_FORMAT_CONFIGS[deck.format];
  const key = nameKey(card.name);
  if (config.hasCommander && commandZoneNames(deck).some((n) => nameKey(n) === key)) {
    return 'commander';
  }
  const held = copiesInDeck(card.name, deck, removingSlotId);
  if (held > 0) {
    // A name-only row reads "any number" off the copy already in the deck.
    const text =
      card.oracle_text ?? deck.cards.find((c) => nameKey(c.card.name) === key)?.card.oracle_text;
    if (held >= getMaxCopies({ name: card.name, oracle_text: text }, config.isSingleton)) {
      return 'copies';
    }
  }
  const illegal = formatBreak(card, deck.format, bannedNames);
  if (illegal) return illegal;
  const limit = identityLimit(deck);
  if (limit && card.color_identity?.some((c) => !limit.includes(c))) return 'color';
  return null;
}

/** One short line saying why a suggestion wasn't applied. */
export function ruleBreakMessage(broken: RuleBreak, name: string, deck: RuleDeck): string {
  const config = DECK_FORMAT_CONFIGS[deck.format];
  switch (broken) {
    case 'commander':
      return `${name} is already your commander.`;
    case 'copies':
      return config.isSingleton
        ? `${name} is already in the deck.`
        : `${name} is already at its copy limit.`;
    case 'banned':
      return `${name} is banned in ${config.label}.`;
    case 'not-legal':
      return `${name} isn't legal in ${config.label}.`;
    case 'color':
      return `${name} is outside your commander's color identity.`;
  }
}

/** Why the deck can't take `card`, or null when it can. */
export function refusal(card: RuleCard, deck: RuleDeck, opts?: RuleOptions): string | null {
  const broken = ruleBreak(card, deck, opts);
  return broken && ruleBreakMessage(broken, card.name, deck);
}

/** The cards of a batch the deck can take, each counted against the ones before it. */
export function takeAllowed<T extends ScryfallCard>(cards: readonly T[], deck: RuleDeck): T[] {
  const slots = [...deck.cards];
  return cards.filter((card, i) => {
    if (ruleBreak(card, { ...deck, cards: slots })) return false;
    slots.push({ slotId: `batch-${i}`, card, allocatedCopyId: null });
    return true;
  });
}

/**
 * For a prompt or panel that was opened on a card: true when the deck gained a
 * copy since then and can't take another. A deliberate duplicate or off-color
 * card a person chose stays allowed; only the change under them is caught.
 */
export function addedMeanwhile(card: RuleCard, deck: RuleDeck, copiesAtOpen: number): boolean {
  if (copiesInDeck(card.name, deck) <= copiesAtOpen) return false;
  const broken = ruleBreak(card, deck);
  return broken === 'copies' || broken === 'commander';
}
