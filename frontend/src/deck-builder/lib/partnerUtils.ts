import type { ScryfallCard } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';

export type PartnerType =
  | 'none'
  | 'partner' // Generic "Partner" keyword
  | 'partner-with' // "Partner with [Name]"
  | 'friends-forever' // "Friends forever" keyword
  | 'partner-variant' // "Partner—<variant>" (Survivors, Father & son, …): pairs only within its variant
  | 'choose-background' // Commander that can choose a Background
  | 'background' // Background enchantment (partner for choose-background commanders)
  | 'doctors-companion' // "Doctor's companion" keyword (pairs with a Doctor)
  | 'doctor'; // Creature with Doctor type (pairs with Doctor's companion)

// Local helper to get oracle text (avoids circular dependency with scryfall/client)
function getOracleText(card: ScryfallCard): string {
  if (card.oracle_text) {
    return card.oracle_text;
  }
  if (card.card_faces) {
    return card.card_faces
      .map((face) => face.oracle_text || '')
      .filter(Boolean)
      .join('\n\n');
  }
  return '';
}

/**
 * The card's ability lines (every face), each with its reminder text cut:
 * "Partner", "Partner with Toothy, Imaginary Friend", "Partner—Survivors",
 * "Friends forever", "Doctor's companion". The one parse every pairing check
 * reads, so the keyword fallback and the named abilities can't disagree.
 */
function abilityLines(card: ScryfallCard): string[] {
  return getOracleText(card)
    .split('\n')
    .map((line) => line.replace(/\s*\(.*$/, '').trim());
}

/**
 * Whether the card has a pairing keyword ability. Reads Scryfall's `keywords`
 * when the card carries them, else an ability line led by the keyword, the
 * way Scryfall assigns it ("Partner", "Partner with itself"): a deck saved
 * before cards kept `keywords` (#2011, 2026-09-20) stores commanders without
 * them, and a legal pair must not turn illegal.
 */
function hasPairingKeyword(card: ScryfallCard, keyword: string, lines: string[]): boolean {
  if (card.keywords) return card.keywords.includes(keyword);
  return lines.some(
    (l) => l === keyword || l.startsWith(`${keyword} `) || l.startsWith(`${keyword}—`)
  );
}

/**
 * Determines the partner type of a commander card
 */
export function getPartnerType(card: ScryfallCard): PartnerType {
  const lines = abilityLines(card);
  const oracleText = lines.join('\n');
  const typeLine = card.type_line || '';

  // "Choose a Background" first: Faceless One is itself a Background creature
  // AND chooses one, and as a commander it's the side that picks — checking
  // the type line first left it offering commanders instead of Backgrounds.
  if (oracleText.includes('Choose a Background')) {
    return 'choose-background';
  }

  // Background type (the partners for "Choose a Background" commanders)
  if (typeLine.includes('Background')) {
    return 'background';
  }

  // Check for "Doctor's companion" keyword
  if (hasPairingKeyword(card, "Doctor's companion", lines)) {
    return 'doctors-companion';
  }

  // Check for Doctor creature type (Time Lord Doctor — pairs with Doctor's companion)
  if (typeLine.includes('—')) {
    const subtypes = typeLine.split('—')[1] || '';
    if (/\bDoctor\b/.test(subtypes)) {
      return 'doctor';
    }
  }

  // Check for "Friends forever" in oracle text (before generic Partner check)
  // Note: Scryfall returns keywords: ["Partner"] for Friends forever cards,
  // so we must check oracle text to distinguish them from generic Partner
  if (oracleText.includes('Friends forever')) {
    return 'friends-forever';
  }

  // Check for "Partner with [Name]" in oracle text (before generic Partner check)
  if (/Partner with [A-Z]/.test(oracleText)) {
    return 'partner-with';
  }

  // A named Partner variant ("Partner—Survivors"). Scryfall gives these the
  // plain Partner keyword too, so this must come before the generic check.
  if (variantOf(lines)) {
    return 'partner-variant';
  }

  // Check for generic "Partner" keyword (after excluding Friends forever and Partner with)
  if (hasPairingKeyword(card, 'Partner', lines)) {
    return 'partner';
  }

  return 'none';
}

/**
 * The variant of a "Partner—<variant>" ability, or null. Scryfall writes it as
 * its own line, "Partner" then an em dash then the variant, with reminder
 * text in parentheses that some printings omit: "Partner—Survivors (You can
 * have two commanders if both have this ability.)", "Partner—Character
 * select". Read generically, so a variant printed later needs no list.
 * Friends forever is one too; getPartnerType still names it on its own.
 */
export function getPartnerVariant(card: ScryfallCard): string | null {
  return variantOf(abilityLines(card));
}

function variantOf(lines: string[]): string | null {
  const line = lines.find((l) => l.startsWith('Partner—'));
  return line ? line.slice('Partner—'.length).trim() || null : null;
}

/**
 * Extracts the specific partner name from "Partner with [Name]" cards
 * Returns null if not a "Partner with" card
 */
export function getPartnerWithName(card: ScryfallCard): string | null {
  // Match "Partner with [Name]" pattern
  // The name is everything after "Partner with " until end of line or "("
  const match = abilityLines(card)
    .join('\n')
    .match(/Partner with ([A-Z][^(\n]+)/);

  if (match) {
    return match[1].trim();
  }

  return null;
}

/**
 * The partner a deck list itself named under its Commander header, when it
 * really pairs with `commander` (Partner, Partner with, Friends forever, a
 * Background). Anything else gets null and simply stays in the 99, where the
 * import already put it, rather than being paired against the rules.
 */
export function namedPartner(
  commander: ScryfallCard | null,
  named: ScryfallCard | null | undefined
): ScryfallCard | null {
  return commander && named && areValidPartners(commander, named) ? named : null;
}

/**
 * Checks if a card can have a partner
 */
export function canHavePartner(card: ScryfallCard): boolean {
  const partnerType = getPartnerType(card);
  return partnerType !== 'none';
}

/**
 * Checks if two cards are valid partner pairs
 */
export function areValidPartners(card1: ScryfallCard, card2: ScryfallCard): boolean {
  const type1 = getPartnerType(card1);
  const type2 = getPartnerType(card2);

  // Names compare on the front face: a reversible printing is named
  // "Okaun, Eye of Chaos // Okaun, Eye of Chaos".
  const name1 = frontFaceName(card1.name);
  const name2 = frontFaceName(card2.name);

  // Can't partner with itself
  if (name1 === name2) {
    return false;
  }

  // Generic Partner pairs with generic Partner
  if (type1 === 'partner' && type2 === 'partner') {
    return true;
  }

  // A named variant pairs only with the same variant (Survivors with
  // Survivors), never with plain Partner or another variant.
  if (type1 === 'partner-variant' && type2 === 'partner-variant') {
    return getPartnerVariant(card1) === getPartnerVariant(card2);
  }

  // Partner with X pairs only with that specific card
  if (type1 === 'partner-with') {
    const partnerName = getPartnerWithName(card1);
    return partnerName === name2;
  }
  if (type2 === 'partner-with') {
    const partnerName = getPartnerWithName(card2);
    return partnerName === name1;
  }

  // Friends forever pairs with Friends forever
  if (type1 === 'friends-forever' && type2 === 'friends-forever') {
    return true;
  }

  // Choose a Background pairs with any Background — read off the type line
  // rather than `type2 === 'background'`, since a Background that also chooses
  // one (Faceless One) classifies as the chooser.
  const isBackground = (c: ScryfallCard) => (c.type_line || '').includes('Background');
  if (type1 === 'choose-background' && isBackground(card2)) {
    return true;
  }
  if (type2 === 'choose-background' && isBackground(card1)) {
    return true;
  }

  // Doctor's companion pairs with Doctor
  if (type1 === 'doctors-companion' && type2 === 'doctor') {
    return true;
  }
  if (type1 === 'doctor' && type2 === 'doctors-companion') {
    return true;
  }

  return false;
}

/**
 * The Prismatic Piper, Clara Oswald and Faceless One: "If ~ is your
 * commander, choose a color before the game begins. ~ is the chosen color."
 * Scryfall gives them an empty color identity, so without a choice the deck
 * would be built (and validated) as colorless.
 */
export function choosesColorBeforeGame(card: ScryfallCard | null | undefined): boolean {
  return !!card && /choose a color before the game begins/i.test(getOracleText(card));
}

/**
 * The commander as it plays once its color is chosen: that color is both its
 * color and its color identity. Stamped onto the card itself (not kept beside
 * it) because a saved deck stores its commander card, and every identity
 * check in the app reads `commander.color_identity`.
 */
export function withChosenColor(card: ScryfallCard, color: string): ScryfallCard {
  return { ...card, colors: [color], color_identity: [color] };
}

/** The color already stamped onto a choose-a-color commander, if any. */
export function chosenColorOf(card: ScryfallCard | null | undefined): string | null {
  if (!card || !choosesColorBeforeGame(card)) return null;
  return card.color_identity?.length === 1 ? card.color_identity[0] : null;
}

/**
 * The card's own pairing ability, as UI copy names it: "Partner (Survivors)",
 * "Partner with Toothy, Imaginary Friend", "Friends forever". A variant keeps
 * its printed name in parentheses rather than the em dash the card prints.
 */
export function partnerAbilityLabel(card: ScryfallCard): string {
  const type = getPartnerType(card);
  if (type === 'partner-variant') return `Partner (${getPartnerVariant(card)})`;
  const withName = type === 'partner-with' ? getPartnerWithName(card) : null;
  return withName ? `Partner with ${withName}` : getPartnerTypeLabel(type);
}

/**
 * Gets a human-readable label for the partner type
 */
export function getPartnerTypeLabel(partnerType: PartnerType): string {
  switch (partnerType) {
    case 'partner':
      return 'Partner';
    case 'partner-with':
      return 'Partner with';
    case 'friends-forever':
      return 'Friends forever';
    case 'partner-variant':
      return 'Partner';
    case 'choose-background':
      return 'Choose a Background';
    case 'background':
      return 'Background';
    case 'doctors-companion':
      return "Doctor's companion";
    case 'doctor':
      return 'Doctor';
    default:
      return '';
  }
}
