/**
 * Hostile data for every row, tile and meta line (board E1165, STYLE_GUIDE
 * cards-collection § "Rows and tiles survive their data").
 *
 * Reviews, the catalog and the audits used to render one typical card: one
 * copy, a short name, a two-digit price, nonfoil. Two defects shipped past
 * that on one day (2026-12-16): the Home movers' price line broke its dot
 * onto a line of its own (first seen on a row with more than one copy, in a
 * monospace host), and a deck stack broke on a deck holding a foil. This
 * module is the shared answer: one typed set of data states that the catalog
 * (`DataVariantSections.tsx`) and the row guard
 * (`src/test/row-data-variants.test.tsx`) both render.
 *
 * Every card name is a real oracle name. User-typed strings (deck, binder and
 * user names) are as long as the app accepts with no space to break on.
 *
 * Each variant combines several edges, so a compact matrix covers them all:
 * the axes and which variant carries each are listed in `CARD_AXES`, and the
 * guard checks every axis value is carried by at least one variant.
 */
import type { EnrichedCard } from '@/types';
import type { CardMover } from '@/lib/collection/value-history';
import type { Friend } from '@/lib/social/friends-client';
import type { DiscoverDeck } from '@/lib/discover/discover-client';

/** Inline card art: a deterministic gradient plate, so no request is made. */
export function variantArt(hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680" viewBox="0 0 488 680"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 42%)"/><stop offset="1" stop-color="hsl(${hue + 50} 60% 22%)"/></linearGradient></defs><rect width="488" height="680" rx="26" fill="#111"/><rect x="22" y="22" width="444" height="636" rx="14" fill="url(#g)"/><rect x="44" y="52" width="400" height="44" rx="8" fill="#0006"/><rect x="44" y="112" width="400" height="300" rx="8" fill="#ffffff26"/><rect x="44" y="440" width="400" height="150" rx="8" fill="#0005"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** The longest real single-word card name. */
export const LONGEST_WORD_NAME = 'Asmoranomardicadaistinaculdacar';
/** The longest real card name (Unstable), spaces and all. */
export const LONGEST_NAME =
  'Our Market Research Shows That Players Like Really Long Card Names So We Made This Card to Have the Absolute Longest Card Name Ever Elemental';
/** A long set name a set chip or tooltip may carry. */
export const LONG_SET_NAME = "Commander Legends: Battle for Baldur's Gate";
/** The longest username the app accepts (32, `UsernameEditor`), no space to break on. */
export const LONG_USERNAME = 'the_longest_handle_anyone_picked';
/** The longest display name the app accepts (40, `ProfileEditor`). */
export const LONG_DISPLAY_NAME = 'Bartholomew Montgomery-Fitzgerald the 3rd';
/** A deck name typed with no spaces, at the share projection's 80-character cap. */
export const LONG_DECK_NAME =
  'AtraxaPraetorsVoiceSuperfriendsProliferateCountersEverywhereFinalVersionV2Copy';
/** A binder name typed with no spaces. */
export const LONG_BINDER_NAME = 'TradeBinderEverythingOverFiveDollarsDoNotTouch';

export interface CardVariant {
  /** Stable id: the catalog row key and the test name. */
  id: string;
  /** What this variant stresses, in a few words (the catalog's row label). */
  label: string;
  card: EnrichedCard;
  qty: number;
  /** Already-formatted price caption, as the grid passes it; null = no price. */
  caption: string | null;
}

function card(overrides: Partial<EnrichedCard> & Pick<EnrichedCard, 'copyId' | 'name'>) {
  const base: EnrichedCard = {
    copyId: overrides.copyId,
    name: overrides.name,
    setCode: 'M21',
    setName: 'Core Set 2021',
    collectorNumber: '167',
    rarity: 'uncommon',
    scryfallId: `variant-${overrides.copyId}`,
    purchasePrice: 1.25,
    sourceCategory: '',
    sourceFormat: 'plain',
    finish: 'nonfoil',
    foil: false,
    condition: 'nm',
    language: 'en',
    typeLine: 'Artifact',
    manaCost: '{1}',
    colorIdentity: [],
    imageSmall: variantArt(200),
    imageNormal: variantArt(200),
  };
  return { ...base, ...overrides };
}

/**
 * The card variants. The first is the typical row every surface was designed
 * on; each one after it carries several edges at once.
 */
export const CARD_VARIANTS: CardVariant[] = [
  {
    id: 'typical',
    label: 'Typical',
    qty: 1,
    caption: '$1.25',
    card: card({
      copyId: 'v-typical',
      name: 'Sol Ring',
      setCode: 'C21',
      setName: 'Commander 2021',
      collectorNumber: '263',
      typeLine: 'Artifact',
      manaCost: '{1}',
    }),
  },
  {
    id: 'split-foil',
    label: 'Split, foil, 2 copies, $0.01',
    qty: 2,
    caption: '$0.01',
    card: card({
      copyId: 'v-split',
      name: 'Fire // Ice',
      setCode: 'MH2',
      setName: 'Modern Horizons 2',
      collectorNumber: '290',
      rarity: 'uncommon',
      finish: 'foil',
      foil: true,
      purchasePrice: 0.01,
      typeLine: 'Instant // Instant',
      manaCost: '{1}{R} // {1}{U}',
      colorIdentity: ['U', 'R'],
      imageSmall: variantArt(10),
      imageNormal: variantArt(10),
    }),
  },
  {
    id: 'dfc-etched',
    label: 'DFC, etched, 99 copies, LP, Japanese',
    qty: 99,
    caption: '$1,234.56',
    card: card({
      copyId: 'v-dfc',
      name: 'Esika, God of the Tree // The Prismatic Bridge',
      setCode: 'KHM',
      setName: 'Kaldheim',
      collectorNumber: '168',
      rarity: 'mythic',
      finish: 'etched',
      foil: true,
      finishes: ['etched'],
      condition: 'lp',
      language: 'ja',
      purchasePrice: 1234.56,
      typeLine: 'Legendary Creature — God // Legendary Enchantment',
      manaCost: '{1}{G} // {W}{U}{B}{R}{G}',
      colorIdentity: ['W', 'U', 'B', 'R', 'G'],
      layout: 'modal_dfc',
      imageSmall: variantArt(120),
      imageNormal: variantArt(120),
    }),
  },
  {
    id: 'long-word',
    label: 'No-space name, 1,234 copies, $12,345.67, 5-char set, MKM-167',
    qty: 1234,
    caption: '$12,345.67',
    card: card({
      copyId: 'v-long-word',
      name: LONGEST_WORD_NAME,
      setCode: 'PLG21',
      setName: LONG_SET_NAME,
      collectorNumber: 'MKM-167',
      rarity: 'rare',
      purchasePrice: 12345.67,
      typeLine: 'Legendary Creature — Human Wizard',
      manaCost: '{B/R}{B/R}',
      colorIdentity: ['B', 'R'],
      imageSmall: variantArt(0),
      imageNormal: variantArt(0),
    }),
  },
  {
    id: 'long-name-no-art',
    label: 'Longest name, no art, no price, damaged, Chinese',
    qty: 3,
    caption: null,
    card: card({
      copyId: 'v-long-name',
      name: LONGEST_NAME,
      setCode: 'UST',
      setName: 'Unstable',
      collectorNumber: '49',
      rarity: 'common',
      condition: 'damaged',
      language: 'zhs',
      purchasePrice: 0,
      typeLine: 'Creature — Elemental',
      manaCost: '{3}{U}{U}',
      colorIdentity: ['U'],
      imageSmall: undefined,
      imageNormal: undefined,
    }),
  },
  {
    id: 'zero-colorless',
    label: '$0.00, colorless land, 167a, proxy',
    qty: 1,
    caption: '$0.00',
    card: card({
      copyId: 'v-zero',
      name: 'Wastes',
      setCode: 'OGW',
      setName: 'Oath of the Gatewatch',
      collectorNumber: '167a',
      rarity: 'common',
      proxy: true,
      purchasePrice: 0,
      typeLine: 'Basic Land',
      manaCost: '',
      colorIdentity: [],
      imageSmall: variantArt(40),
      imageNormal: variantArt(40),
    }),
  },
  {
    id: 'long-cost',
    label: '10-symbol mana cost, 5 colors',
    qty: 1,
    caption: '$4.50',
    card: card({
      copyId: 'v-long-cost',
      name: 'Progenitus',
      setCode: 'CON',
      setName: 'Conflux',
      collectorNumber: '121',
      rarity: 'mythic',
      purchasePrice: 4.5,
      typeLine: 'Legendary Creature — Hydra Avatar',
      manaCost: '{W}{W}{U}{U}{B}{B}{R}{R}{G}{G}',
      colorIdentity: ['W', 'U', 'B', 'R', 'G'],
      imageSmall: variantArt(280),
      imageNormal: variantArt(280),
    }),
  },
  {
    id: 'override-flavor',
    label: 'Flavor name, manual price, 2 copies',
    qty: 2,
    caption: '$25.00',
    card: card({
      copyId: 'v-flavor',
      name: 'Light Up the Stage',
      setCode: 'FCA',
      setName: 'Final Fantasy Through the Ages',
      collectorNumber: '39',
      rarity: 'uncommon',
      priceOverride: 25,
      purchasePrice: 25,
      typeLine: 'Sorcery',
      manaCost: '{2}{R}',
      colorIdentity: ['R'],
      imageSmall: variantArt(330),
      imageNormal: variantArt(330),
    }),
  },
];

/** Every axis the card variants must cover, and a predicate per value. */
export const CARD_AXES: Record<string, Record<string, (v: CardVariant) => boolean>> = {
  quantity: {
    '1': (v) => v.qty === 1,
    '2': (v) => v.qty === 2,
    '99': (v) => v.qty === 99,
    '1,000+': (v) => v.qty >= 1000,
  },
  name: {
    'longest word': (v) => v.card.name === LONGEST_WORD_NAME,
    longest: (v) => v.card.name === LONGEST_NAME,
    split: (v) => v.card.name.includes(' // ') && !v.card.layout,
    'DFC, both faces': (v) => v.card.name.includes(' // ') && !!v.card.layout,
    'flavor name': (v) => v.card.setCode === 'FCA',
  },
  price: {
    missing: (v) => v.caption === null,
    '$0.00': (v) => v.caption === '$0.00',
    '$0.01': (v) => v.caption === '$0.01',
    '4 digits': (v) => /^\$\d,\d{3}\./.test(v.caption ?? ''),
    '5 digits': (v) => /^\$\d{2},\d{3}\./.test(v.caption ?? ''),
    manual: (v) => v.card.priceOverride !== undefined,
  },
  finish: {
    nonfoil: (v) => v.card.finish === 'nonfoil',
    foil: (v) => v.card.finish === 'foil',
    etched: (v) => v.card.finish === 'etched',
  },
  'color identity': {
    '0': (v) => (v.card.colorIdentity ?? []).length === 0,
    '1': (v) => (v.card.colorIdentity ?? []).length === 1,
    '5': (v) => (v.card.colorIdentity ?? []).length === 5,
  },
  art: {
    none: (v) => !v.card.imageSmall && !v.card.imageNormal,
  },
  'mana cost': {
    none: (v) => !v.card.manaCost,
    'two faces': (v) => (v.card.manaCost ?? '').includes(' // '),
    hybrid: (v) => (v.card.manaCost ?? '').includes('/R}'),
    '10 symbols': (v) => (v.card.manaCost ?? '').split('{').length - 1 >= 10,
  },
  'set code': {
    '3 characters': (v) => v.card.setCode.length === 3,
    '5 characters': (v) => v.card.setCode.length === 5,
  },
  'collector number': {
    '167': (v) => v.card.collectorNumber === '167' || /^\d+$/.test(v.card.collectorNumber),
    '167a': (v) => /^\d+[a-z]$/.test(v.card.collectorNumber),
    'SET-123': (v) => /^[A-Z]+-\d+$/.test(v.card.collectorNumber),
  },
  'condition and language': {
    absent: (v) => v.card.condition === 'nm' && v.card.language === 'en',
    present: (v) => v.card.condition !== 'nm' && v.card.language !== 'en',
  },
  proxy: {
    yes: (v) => !!v.card.proxy,
  },
};

export interface MoverVariant {
  id: string;
  label: string;
  mover: CardMover;
  /** Art for the thumb; absent = the image failed, the thumb shows its skeleton. */
  art?: string;
}

function mover(m: Partial<CardMover> & Pick<CardMover, 'name' | 'before' | 'after'>): CardMover {
  return { scryfallId: `mover-${m.name}`, finish: 'nonfoil', setCode: 'M21', copies: 1, ...m };
}

/**
 * Home's price movers. `before: 0` is a card that had no price at the last
 * refresh: the row shows no percent at all.
 */
export const MOVER_VARIANTS: MoverVariant[] = [
  {
    id: 'typical',
    label: 'Typical, down',
    mover: mover({ name: 'Sol Ring', before: 2.1, after: 1.6 }),
    art: variantArt(200),
  },
  {
    id: 'copies',
    label: '4 copies, up 3 digits',
    mover: mover({ name: 'Fire // Ice', before: 0.5, after: 2.75, copies: 4, finish: 'foil' }),
    art: variantArt(10),
  },
  {
    id: 'big',
    label: '1,234 copies, 5-digit price',
    mover: mover({ name: LONGEST_WORD_NAME, before: 9800, after: 12345.67, copies: 1234 }),
    art: variantArt(0),
  },
  {
    id: 'no-percent',
    label: 'No earlier price, no art',
    mover: mover({ name: LONGEST_NAME, before: 0, after: 0.01 }),
  },
  {
    // The smallest move the log keeps (MIN_MOVE, lib/collection/value-history).
    id: 'smallest',
    label: 'Smallest move, DFC',
    mover: mover({
      name: 'Esika, God of the Tree // The Prismatic Bridge',
      before: 4,
      after: 3.75,
    }),
    art: variantArt(120),
  },
];

/** Facts for a `SeparatedList`, from none to the most any host shows (5: the deck hero). */
/**
 * A figure: a price, a signed move, a count or a percent. Rows print these
 * in `<Figure>` so they never break inside themselves; the row guard
 * (`src/test/row-data-variants.test.tsx`) finds them on screen with this.
 */
export const FIGURE = /[+−-]?[$€£]\s?\d[\d,.]*|×\s?\d[\d,]*|[+−-]?\d[\d,.]*\s?%/;

export const isFigure = (text: string) => FIGURE.test(text);

export const FACT_COUNTS: { id: string; facts: string[] }[] = [
  { id: '0 facts', facts: [] },
  { id: '1 fact', facts: ['$12,345.67'] },
  { id: '2 facts', facts: ['$12,345.67', '×1,234'] },
  {
    id: 'max facts',
    facts: ['Commander', '100 cards', '$12,345.67', 'Bracket 5 · Unlimited', LONG_BINDER_NAME],
  },
];

const LONG_AGO = Date.UTC(2024, 0, 15);

export interface FriendVariant {
  id: string;
  label: string;
  friend: Friend;
}

export const FRIEND_VARIANTS: FriendVariant[] = [
  {
    id: 'typical',
    label: 'Typical',
    friend: {
      id: 'f-typical',
      username: 'mara',
      displayName: 'Mara',
      friendedAt: LONG_AGO,
      cardCount: 640,
      deckCount: 3,
      topCommander: 'Atraxa, Praetors’ Voice',
      topColors: ['W', 'U', 'B', 'G'],
      bannerImage: variantArt(260),
    },
  },
  {
    id: 'long',
    label: 'Longest names, 1,000+ decks, 5 colors',
    friend: {
      id: 'f-long',
      username: LONG_USERNAME,
      displayName: LONG_DISPLAY_NAME,
      friendedAt: LONG_AGO,
      cardCount: 123456,
      deckCount: 1234,
      topCommander: 'Esika, God of the Tree // The Prismatic Bridge',
      topColors: ['W', 'U', 'B', 'R', 'G'],
      bannerImage: variantArt(120),
    },
  },
  {
    id: 'empty',
    label: 'No name, nothing published',
    friend: {
      id: 'f-empty',
      username: LONG_USERNAME.slice(0, 31) + 'x',
      displayName: null,
      friendedAt: LONG_AGO,
      cardCount: 0,
      deckCount: 0,
      topCommander: null,
      topColors: [],
      bannerImage: null,
    },
  },
];

export interface DeckTileVariant {
  id: string;
  label: string;
  deck: DiscoverDeck;
}

function deck(d: Partial<DiscoverDeck> & Pick<DiscoverDeck, 'slug' | 'name'>): DiscoverDeck {
  return {
    ownerUsername: 'mara',
    ownerDisplayName: 'Mara',
    ownerAvatarUrl: null,
    format: 'commander',
    commanderName: 'Sol Ring',
    // The deck's own printing, so the tile never looks its art up by name.
    commanderImageNormal: variantArt(20),
    colorIdentity: ['R'],
    bracket: 3,
    estimatedBracket: 3,
    estimatedValueUsd: 135.97,
    viewCount: 40,
    copyCount: 2,
    likeCount: 5,
    publishedAt: LONG_AGO,
    cardOracleIds: [],
    likedByViewer: false,
    bookmarkedByViewer: false,
    ogArtCrop: variantArt(20),
    ...d,
  };
}

export const DECK_TILE_VARIANTS: DeckTileVariant[] = [
  { id: 'typical', label: 'Typical', deck: deck({ slug: 'typical', name: 'Goblin tribal' }) },
  {
    id: 'long',
    label: 'No-space deck name, longest handle, 5 colors, $12,345',
    deck: deck({
      slug: 'long',
      name: LONG_DECK_NAME,
      ownerUsername: LONG_USERNAME,
      ownerDisplayName: null,
      colorIdentity: ['W', 'U', 'B', 'R', 'G'],
      bracket: 5,
      estimatedBracket: 4,
      estimatedValueUsd: 12345.67,
      viewCount: 123456,
      copyCount: 9876,
      likeCount: 4321,
      commanderImageNormal: variantArt(120),
    }),
  },
  {
    id: 'bare',
    label: 'Colorless, no value, no art, no bracket',
    deck: deck({
      slug: 'bare',
      name: 'Karn',
      colorIdentity: [],
      bracket: null,
      estimatedBracket: null,
      estimatedValueUsd: null,
      viewCount: 0,
      copyCount: 0,
      likeCount: 0,
      commanderName: null,
      commanderImageNormal: null,
      ogArtCrop: null,
    }),
  },
];
