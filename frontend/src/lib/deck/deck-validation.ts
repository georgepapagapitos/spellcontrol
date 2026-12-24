import type { ScryfallCard, DeckFormatConfig } from '@/deck-builder/types';
import type { DeckCard } from '@/store/decks';
import { BASIC_LAND_NAMES } from '@/lib/collection/allocations-core';
import { isPdhCommanderEligible } from './commanders';
import { isPdhUncommonOnlyOnArena } from './pdh-rarity';
import { isLand } from '@/lib/mana-sim/hand-classify';
import { isPreviewOnlyIllegal } from './card-release';
import { areValidPartners } from '@/deck-builder/lib/partnerUtils';
import { frontFaceName } from '@/lib/cards/card-text';

/** Synthetic slot ids for commander-zone issues — the commanders live outside
 *  the mainboard/sideboard slot lists, so they get stable keys of their own. */
export const COMMANDER_SLOT_ID = 'commander';
export const PARTNER_COMMANDER_SLOT_ID = 'partner-commander';
/** Synthetic slot ids for the whole-deck checks the generation gate adds
 *  (validateGeneratedDeck below) — these aren't tied to a single card. */
export const SIZE_SLOT_ID = 'size';
export const LAND_FLOOR_SLOT_ID = 'land-floor';

type LegalityIssueKind =
  | 'not-legal'
  | 'invalid-pair'
  | 'over-copy-limit'
  | 'color-identity'
  | 'over-size'
  | 'under-size'
  | 'land-floor';

export interface LegalityIssue {
  slotId: string;
  cardName: string;
  issue: LegalityIssueKind;
  detail: string;
}

export function isCardLegal(card: ScryfallCard, legalityKey: string): boolean {
  const status = card.legalities?.[legalityKey];
  return status === 'legal' || status === 'restricted';
}

/** Indexed by value. */
const NUMBER_WORDS = 'zero one two three four five six seven eight nine ten eleven twelve'.split(
  ' '
);

export function getMaxCopies(
  card: Pick<ScryfallCard, 'name' | 'oracle_text'>,
  isSingleton: boolean
): number {
  if (BASIC_LAND_NAMES.has(card.name)) return 99;
  const text = card.oracle_text ?? '';
  if (/a deck can have any number of cards named/i.test(text)) return 99;
  // "up to seven" (Seven Dwarves), "up to nine" (Nazgûl).
  const upTo = text.match(/a deck can have up to (\w+)/i)?.[1].toLowerCase();
  const limit = upTo ? Number(upTo) || NUMBER_WORDS.indexOf(upTo) : 0;
  if (limit > 0) return limit;
  return isSingleton ? 1 : 4;
}

/**
 * Returns true if the card's color identity fits inside the allowed set.
 * Allowed is the commander(s)' combined color identity. Colorless cards
 * (empty color_identity) fit any commander.
 */
export function fitsColorIdentity(card: ScryfallCard, allowed: ReadonlySet<string>): boolean {
  const ci = card.color_identity ?? [];
  for (const c of ci) {
    if (!allowed.has(c)) return false;
  }
  return true;
}

/** Commander color identity from the commander(s). Empty for non-commander formats. */
export function deckColorIdentity(
  commander: ScryfallCard | null,
  partnerCommander: ScryfallCard | null
): Set<string> {
  const out = new Set<string>();
  for (const c of commander?.color_identity ?? []) out.add(c);
  for (const c of partnerCommander?.color_identity ?? []) out.add(c);
  return out;
}

/**
 * Effective color identity for any deck. For commander formats this is the
 * commanders' color identity. For non-commander formats it's the union of
 * color_identity across the mainboard and sideboard.
 */
export function effectiveDeckColors(deck: {
  commander: ScryfallCard | null;
  partnerCommander: ScryfallCard | null;
  cards: DeckCard[];
  sideboard?: DeckCard[];
}): Set<string> {
  if (deck.commander || deck.partnerCommander) {
    return deckColorIdentity(deck.commander, deck.partnerCommander);
  }
  const out = new Set<string>();
  for (const dc of deck.cards) {
    for (const c of dc.card.color_identity ?? []) out.add(c);
  }
  for (const dc of deck.sideboard ?? []) {
    for (const c of dc.card.color_identity ?? []) out.add(c);
  }
  return out;
}

/**
 * Per-color usage count across mainboard + sideboard, counting each card
 * once per color it contributes. Commander(s) excluded since they don't
 * meaningfully reflect usage frequency. Use this to order color pips by
 * how much each color shows up in the deck.
 */
export function deckColorFrequency(deck: {
  cards: DeckCard[];
  sideboard?: DeckCard[];
}): Map<string, number> {
  const counts = new Map<string, number>();
  const tally = (dc: DeckCard) => {
    for (const c of dc.card.color_identity ?? []) {
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  };
  for (const dc of deck.cards) tally(dc);
  for (const dc of deck.sideboard ?? []) tally(dc);
  return counts;
}

const WUBRG = ['W', 'U', 'B', 'R', 'G'];

/**
 * A deck's colors in the order its tiles show them (pips and the identity
 * strip): most-used first for a deck without a commander, WUBRG for a
 * commander deck, where every identity color counts the same. One order, so
 * a deck reads the same on Home and on My Decks.
 */
export function deckDisplayColors(deck: {
  commander: ScryfallCard | null;
  partnerCommander: ScryfallCard | null;
  cards: DeckCard[];
  sideboard?: DeckCard[];
}): string[] {
  const freq = deck.commander || deck.partnerCommander ? null : deckColorFrequency(deck);
  return [...effectiveDeckColors(deck)].sort(
    (a, b) =>
      (freq ? (freq.get(b) ?? 0) - (freq.get(a) ?? 0) : 0) || WUBRG.indexOf(a) - WUBRG.indexOf(b)
  );
}

/** Unique card-name count across legality issues — for summary badges. */
export function countFlaggedCards(issues: LegalityIssue[]): number {
  return new Set(issues.map((i) => i.cardName)).size;
}

/** A command zone pairing the partner rules refuse, by display name. */
export interface IllegalPair {
  partner: string;
  commander: string;
}

/** "Tymna the Weaver can't be a second commander with Talrand, Sky Summoner" */
export function illegalPairSentence(pair: IllegalPair): string {
  return `${pair.partner} can't be a second commander with ${pair.commander}`;
}

/**
 * The Power tab's note that a bracket describes a legal deck: the cards not
 * legal in the format, and a pairing the rules refuse, each named, then what
 * has to happen first. Null for a legal deck.
 */
export function legalityCaveat(
  illegalCardNames: string[],
  pair: IllegalPair | null,
  formatLabel: string
): string | null {
  const n = illegalCardNames.length;
  if (n === 0 && !pair) return null;
  const facts = [
    pair ? `${illegalPairSentence(pair)}.` : null,
    n === 1 ? `${illegalCardNames[0]} isn't legal in ${formatLabel}.` : null,
    n > 1 ? `${n} cards aren't legal in ${formatLabel} (${illegalCardNames.join(', ')}).` : null,
  ];
  const fixes = [
    pair ? 'the pair changes' : null,
    n === 0 ? null : n === 1 ? 'it is cut' : 'they are cut',
  ];
  const until = fixes.filter(Boolean).join(' and ');
  return `${facts.filter(Boolean).join(' ')} The deck can't be played at any bracket until ${until}.`;
}

/** The pairing an 'invalid-pair' issue names, if the deck has one. */
export function illegalPairOf(
  issues: LegalityIssue[],
  commander: ScryfallCard | null | undefined
): IllegalPair | null {
  const issue = issues.find((i) => i.issue === 'invalid-pair');
  return issue && commander
    ? { partner: issue.cardName, commander: frontFaceName(commander.name) }
    : null;
}

/** The command zone a deck's size is read against. */
export interface CommandZone {
  commander?: ScryfallCard | null;
  partnerCommander?: ScryfallCard | null;
}

/**
 * The deck's mainboard target: how many mainboard cards it holds when full. A
 * commander format counts the whole command zone toward its total (Commander
 * is 100 cards including the commanders), and `mainboardSize` assumes one
 * commander, so a seated second commander takes one mainboard slot: 98 in
 * Commander, 58 in Brawl. That holds whether or not the pair is legal: the
 * physical deck is still 100 cards, and an illegal pair (one areValidPartners
 * refuses) is flagged once, by validateDeck's 'invalid-pair' issue, rather
 * than also as a card short. So the full threshold never moves when a pair
 * turns invalid.
 *
 * Two different numbers, never swapped: this target answers "is the deck
 * full, how many over or short". Anything keyed to the FORMAT (role target
 * tables, build-plan matching, size scaling) reads `config.mainboardSize`,
 * the number the generator grades with.
 */
export function deckMainboardSize(config: DeckFormatConfig, zone: CommandZone): number {
  const seated = config.hasCommander && !!zone.commander && !!zone.partnerCommander;
  return config.mainboardSize - (seated ? 1 : 0);
}

/**
 * Returns a human-readable warning when the mainboard card count exceeds the
 * deck's size (deckMainboardSize). Sideboard cards are intentionally excluded:
 * they live in a separate zone and don't count toward the main deck limit.
 * Under-count is not flagged here since partially-built decks are normal.
 */
export function validateDeckSize(
  mainboardCount: number,
  config: DeckFormatConfig,
  zone: CommandZone
): string | null {
  const size = deckMainboardSize(config, zone);
  if (mainboardCount > size) {
    const over = mainboardCount - size;
    return `${over} card${over === 1 ? '' : 's'} over the ${config.label} limit (${size})`;
  }
  return null;
}

/**
 * Whether the sideboard is part of the deck for legality. In a 60-card
 * constructed format it is: tournament rules check every card you register,
 * and the four-copy limit spans main and side. In Commander it is not: the
 * deck is the commander and the 99, and a "sideboard" is a holding pile, so
 * an illegal card or an extra copy sitting there must not fail the deck's
 * checks, set its bracket note, or badge a mainboard row.
 */
export function sideboardCountsForLegality(config: DeckFormatConfig): boolean {
  return !config.hasCommander;
}

/**
 * The sideboard cap the format enforces, or null when it enforces none. A
 * 60-card format registers up to 15 sideboard cards; a commander format's
 * sideboard is a holding pile with no cap (its config says Infinity), and the
 * generation-only configs' 0 means "no sideboard", not "flag every card".
 * Considering is never a sideboard, so nothing here reads it.
 */
export function sideboardLimit(config: DeckFormatConfig): number | null {
  if (!sideboardCountsForLegality(config) || !Number.isFinite(config.sideboardSize)) return null;
  return config.sideboardSize;
}

/**
 * The sideboard counterpart to validateDeckSize: a warning when the sideboard
 * holds more cards than the format registers (E468), null otherwise.
 */
export function validateSideboardSize(
  sideboardCount: number,
  config: DeckFormatConfig
): string | null {
  const limit = sideboardLimit(config);
  if (limit === null || sideboardCount <= limit) return null;
  const over = sideboardCount - limit;
  return `${over} card${over === 1 ? '' : 's'} over the ${config.label} sideboard limit (${limit})`;
}

/**
 * The deck's legality issues, split by what they judge. `deck` is what the
 * deck's own verdicts read (the checks, the flagged count, the bracket note,
 * the complete seal); `sideboardOnly` flags sideboard rows the deck doesn't
 * count, so they still show their own badge before they're moved in.
 */
export function validateDeckZones(
  cards: DeckCard[],
  sideboard: DeckCard[],
  config: DeckFormatConfig,
  options: Parameters<typeof validateDeck>[3] = {}
): { deck: LegalityIssue[]; sideboardOnly: LegalityIssue[] } {
  if (sideboardCountsForLegality(config)) {
    return { deck: validateDeck(cards, sideboard, config, options), sideboardOnly: [] };
  }
  return {
    deck: validateDeck(cards, [], config, options),
    sideboardOnly: sideboard.length > 0 ? validateDeck([], sideboard, config, options) : [],
  };
}

export function validateDeck(
  cards: DeckCard[],
  sideboard: DeckCard[],
  config: DeckFormatConfig,
  options: {
    commander?: ScryfallCard | null;
    partnerCommander?: ScryfallCard | null;
    /** The format's current ban list. A deck stores each card as the cache had
     *  it when the card was added, so a card banned since then still reads
     *  `legal` in its own legalities; this catches it. */
    bannedNames?: ReadonlySet<string>;
    /** Cards whose CURRENT data reads legal in the format. The mirror of
     *  `bannedNames`: a card added while it was a preview keeps its stored
     *  `not_legal` after release, and this clears it. */
    currentlyLegalNames?: ReadonlySet<string>;
    /** Today, for the preview check. */
    now?: Date;
  } = {}
): LegalityIssue[] {
  const issues: LegalityIssue[] = [];

  const allCards = [
    ...cards.map((c) => ({ ...c, zone: 'main' as const })),
    ...sideboard.map((c) => ({ ...c, zone: 'side' as const })),
  ];

  // Legality against Scryfall's per-format key, and the live ban list.
  for (const entry of allCards) {
    const banned = options.bannedNames?.has(entry.card.name) ?? false;
    // A previewed card reads `not_legal` until it releases; in a format that
    // takes every set it isn't flagged (the card panel shows the date).
    const illegal =
      !isCardLegal(entry.card, config.legalityKey) &&
      !isPreviewOnlyIllegal(entry.card, config.legalityKey, options.now) &&
      !(options.currentlyLegalNames?.has(entry.card.name) ?? false);
    if (banned || illegal) {
      issues.push({
        slotId: entry.slotId,
        cardName: entry.card.name,
        issue: 'not-legal',
        detail: banned ? `Banned in ${config.label}` : `Not legal in ${config.label}`,
      });
    }
  }
  for (const [card, slotId] of [
    [options.commander, COMMANDER_SLOT_ID],
    [options.partnerCommander, PARTNER_COMMANDER_SLOT_ID],
  ] as const) {
    if (card && options.bannedNames?.has(card.name)) {
      issues.push({
        slotId,
        cardName: card.name,
        issue: 'not-legal',
        detail: `Banned in ${config.label}`,
      });
    }
  }

  // The pairing itself. Two commanders the partner rules don't allow (a
  // commander swapped under a kept partner, say) make an illegal deck at any
  // size, so the second commander carries the issue. Same rule and wording as
  // commanderIneligibility's 'invalid-pair'.
  if (
    config.hasCommander &&
    options.commander &&
    options.partnerCommander &&
    !areValidPartners(options.commander, options.partnerCommander)
  ) {
    issues.push({
      slotId: PARTNER_COMMANDER_SLOT_ID,
      cardName: options.partnerCommander.name,
      issue: 'invalid-pair',
      detail: `Can't be a second commander with ${frontFaceName(options.commander.name)}`,
    });
  }

  // Commander-zone legality (PDH). The commander is validated with the
  // DERIVED predicate, never isCardLegal: PDH commanders are uncommons, which
  // read `not_legal` under Scryfall's paupercommander key — the oracle-level
  // "printed at common" stamp only describes the 99.
  if (config.format === 'paupercommander') {
    const commanderZone = [
      { card: options.commander, slotId: COMMANDER_SLOT_ID },
      { card: options.partnerCommander, slotId: PARTNER_COMMANDER_SLOT_ID },
    ];
    for (const { card, slotId } of commanderZone) {
      if (card && !isPdhCommanderEligible(card)) {
        issues.push({
          slotId,
          cardName: card.name,
          issue: 'not-legal',
          detail: isPdhUncommonOnlyOnArena(card)
            ? 'Not a legal Pauper Commander. It was printed at uncommon only on Arena, and only paper and MTGO printings count'
            : 'Not a legal Pauper Commander. It must be a creature printed at uncommon',
        });
      }
    }
  }

  // Commander color identity. Only enforced for commander-bearing formats
  // when at least one commander is set — otherwise we have no allowed set.
  if (config.hasCommander && (options.commander || options.partnerCommander)) {
    const allowed = deckColorIdentity(options.commander ?? null, options.partnerCommander ?? null);
    const allowedLabel = allowed.size === 0 ? 'colorless' : [...allowed].sort().join('/');
    for (const entry of allCards) {
      if (!fitsColorIdentity(entry.card, allowed)) {
        issues.push({
          slotId: entry.slotId,
          cardName: entry.card.name,
          issue: 'color-identity',
          detail: `Outside commander color identity (${allowedLabel})`,
        });
      }
    }
  }

  // Copy limits (counted across main + side combined).
  const nameCounts = new Map<
    string,
    { card: (typeof allCards)[number]['card']; count: number; slotIds: string[] }
  >();
  for (const entry of allCards) {
    const name = entry.card.name;
    const existing = nameCounts.get(name);
    if (existing) {
      existing.count++;
      existing.slotIds.push(entry.slotId);
    } else {
      nameCounts.set(name, { card: entry.card, count: 1, slotIds: [entry.slotId] });
    }
  }

  for (const [name, { card, count, slotIds }] of nameCounts) {
    const max = getMaxCopies(card, config.isSingleton);
    if (count > max) {
      for (const slotId of slotIds) {
        issues.push({
          slotId,
          cardName: name,
          issue: 'over-copy-limit',
          detail: `${count} copies (max ${max} in ${config.label})`,
        });
      }
    }
  }

  return issues;
}

/**
 * Under-size counterpart to validateDeckSize, for GENERATED decks only.
 * validateDeckSize deliberately skips under-count because a partially-built
 * MANUAL deck is normal (see its own comment) — but a freshly generated deck
 * that landed short of the format's mainboard size is a generation bug (a
 * filter starved the pool, a phase bailed early), not an in-progress state.
 * Never call this from manual-edit display; it's for validateGeneratedDeck.
 */
export function validateGeneratedDeckUnderSize(
  mainboardCount: number,
  config: DeckFormatConfig,
  zone: CommandZone
): string | null {
  const size = deckMainboardSize(config, zone);
  if (mainboardCount < size) {
    const under = size - mainboardCount;
    return `${under} card${under === 1 ? '' : 's'} short of the ${config.label} size (${size})`;
  }
  return null;
}

/**
 * A generated singleton deck's land count is checked against a floor well
 * BELOW the format's real manabase range (Commander runs 32-42 lands — see
 * DECK_FORMAT_CONFIGS' landRange / the DeckCustomizer slider, min 32). This
 * exists only to catch an actual generation bug (e.g. a land-count clamp
 * regression producing a near-landless 100-card deck) — never to second-guess
 * a legitimately aggressive low-land build, so it sits well under the ideal
 * band: 25 of 99 mainboard slots (~25%) for Commander/PDH, scaled
 * proportionally for smaller singleton formats (Brawl, Brawl-40).
 */
export const GENERATED_LAND_FLOOR_RATIO = 25 / 99;

export function validateGeneratedLandFloor(
  landCount: number,
  config: DeckFormatConfig
): string | null {
  if (!config.isSingleton) return null; // floor only meaningful for singleton/commander-style generation
  const floor = Math.round(config.mainboardSize * GENERATED_LAND_FLOOR_RATIO);
  if (landCount < floor) {
    return `Only ${landCount} land${landCount === 1 ? '' : 's'}, below the ${floor}-land floor for a ${config.mainboardSize}-card singleton deck`;
  }
  return null;
}

/**
 * Hard validation gate for a freshly GENERATED deck, run once before it's
 * ever saved (see use-deck-generation.ts). Wraps the display-facing
 * validateDeck (legality / color-identity / copy-limit) and validateDeckSize
 * (over-size) with the two checks that only make sense in a generation
 * context — under-size and the land floor — so generation-time failures are
 * caught before createDeck ever runs, not just flagged afterward on the
 * saved deck's display badge.
 *
 * Companions are NOT modeled anywhere in this codebase (no companion
 * legality concept exists in ScryfallCard/DeckFormatConfig) — deliberately
 * out of scope here too, not an oversight.
 */
export function validateGeneratedDeck(
  mainboardCards: ScryfallCard[],
  config: DeckFormatConfig,
  options: {
    commander?: ScryfallCard | null;
    partnerCommander?: ScryfallCard | null;
  } = {}
): LegalityIssue[] {
  const asDeckCards: DeckCard[] = mainboardCards.map((card, i) => ({
    slotId: `gen-${i}`,
    card,
    allocatedCopyId: null,
  }));

  const issues = validateDeck(asDeckCards, [], config, options);

  const overSize = validateDeckSize(mainboardCards.length, config, options);
  if (overSize) {
    issues.push({
      slotId: SIZE_SLOT_ID,
      cardName: config.label,
      issue: 'over-size',
      detail: overSize,
    });
  }

  const underSize = validateGeneratedDeckUnderSize(mainboardCards.length, config, options);
  if (underSize) {
    issues.push({
      slotId: SIZE_SLOT_ID,
      cardName: config.label,
      issue: 'under-size',
      detail: underSize,
    });
  }

  const landCount = mainboardCards.filter(isLand).length;
  const landFloor = validateGeneratedLandFloor(landCount, config);
  if (landFloor) {
    issues.push({
      slotId: LAND_FLOOR_SLOT_ID,
      cardName: config.label,
      issue: 'land-floor',
      detail: landFloor,
    });
  }

  return issues;
}
