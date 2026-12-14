// E1145: a card the combo audit seats for its combos leaves when a later pass
// breaks every one of them. Krenko bracket 2's audit swapped Reckless Lackey for
// Kiki-Jiki ("Completes 2 more combos"); bracket convergence then cut both
// partners (a piece unique to one combo goes first), and the deck shipped
// Kiki-Jiki with nothing to finish. Here the enabler completes two two-card
// combos at bracket 2, convergence cuts both partners, and the enabler must go
// back to the card it replaced, with the report saying so.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type {
  Customization,
  EDHRECCard,
  EDHRECCombo,
  EDHRECCommanderData,
  ScryfallCard,
} from '@/deck-builder/types';

function mkSC(name: string, typeLine: string, cmc: number): ScryfallCard {
  return {
    id: `id-${name}`,
    oracle_id: `oracle-${name}`,
    name,
    mana_cost: cmc > 0 ? `{${cmc}}{U}` : '',
    cmc,
    type_line: typeLine,
    oracle_text: '',
    colors: ['U'],
    color_identity: ['U'],
    keywords: [],
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test Set',
    prices: { usd: '1.00' },
    legalities: { commander: 'legal' },
  };
}

const COMMANDER = mkSC('Test Commander', 'Legendary Creature — Wizard', 4);
const ENABLER = 'Combo Enabler';
const PARTNERS = ['Combo Partner A', 'Combo Partner B'];

function buildPool() {
  const scMap = new Map<string, ScryfallCard>();
  const ec = (name: string, type: string, inclusion: number): EDHRECCard => ({
    name,
    sanitized: name,
    primary_type: type,
    inclusion,
    num_decks: 1000,
  });
  const gen = (prefix: string, type: string, count: number, cmcOf: (i: number) => number) =>
    Array.from({ length: count }, (_, i) => {
      const name = `${prefix}_${i + 1}`;
      scMap.set(name, mkSC(name, type, cmcOf(i)));
      return ec(name, prefix, Math.max(5, 90 - 2 * i));
    });
  // The partners are played everywhere, so the picks seat them; the enabler is
  // the page's least-played card, so only the combo audit seats it.
  const partners = PARTNERS.map((name) => {
    scMap.set(name, mkSC(name, 'Creature', 3));
    return ec(name, 'Creature', 95);
  });
  scMap.set(ENABLER, mkSC(ENABLER, 'Creature', 3));
  const creatures = [
    ...partners,
    ...gen('Creature', 'Creature', 40, (i) => (i % 6) + 1),
    ec(ENABLER, 'Creature', 1),
  ];
  const instants = gen('Instant', 'Instant', 15, (i) => (i % 4) + 1);
  const sorceries = gen('Sorcery', 'Sorcery', 15, (i) => (i % 4) + 2);
  const artifacts = gen('Artifact', 'Artifact', 15, (i) => (i % 3) + 1);
  const enchantments = gen('Enchantment', 'Enchantment', 15, (i) => (i % 4) + 2);
  const lands = Array.from({ length: 20 }, (_, i) => {
    const name = `Utility Land ${i + 1}`;
    scMap.set(name, mkSC(name, 'Land', 0));
    return ec(name, 'Land', 70 - i);
  });
  return {
    scMap,
    cardlists: {
      creatures,
      instants,
      sorceries,
      artifacts,
      enchantments,
      planeswalkers: [],
      lands,
      allNonLand: [...creatures, ...instants, ...sorceries, ...artifacts, ...enchantments],
    },
  };
}
const POOL = buildPool();

const COMBOS: EDHRECCombo[] = PARTNERS.map((partner, i) => ({
  comboId: `combo-${i}`,
  cards: [
    { name: ENABLER, id: `id-${ENABLER}` },
    { name: partner, id: `id-${partner}` },
  ],
  results: ['Infinite mana'],
  deckCount: 5000 - i,
  rank: i + 1,
  bracket: null,
  bracketTag: null,
  prereqCount: 0,
  cardCount: 2,
  href: null,
}));

function page(): EDHRECCommanderData {
  return {
    themes: [],
    similarCommanders: [],
    stats: {
      avgPrice: 100,
      numDecks: 5000,
      deckSize: 99,
      manaCurve: { 1: 8, 2: 14, 3: 14, 4: 10, 5: 7, 6: 5 },
      typeDistribution: {
        creature: 30,
        instant: 8,
        sorcery: 7,
        artifact: 8,
        enchantment: 6,
        land: 37,
        planeswalker: 0,
        battle: 0,
      },
      landDistribution: { basic: 25, nonbasic: 12, total: 37 },
    },
    cardlists: {
      creatures: [...POOL.cardlists.creatures],
      instants: [...POOL.cardlists.instants],
      sorceries: [...POOL.cardlists.sorceries],
      artifacts: [...POOL.cardlists.artifacts],
      enchantments: [...POOL.cardlists.enchantments],
      planeswalkers: [],
      lands: [...POOL.cardlists.lands],
      allNonLand: [...POOL.cardlists.allNonLand],
    },
  } as EDHRECCommanderData;
}

const basic = (name: string) => ({ ...mkSC(name, `Basic Land — ${name}`, 0), color_identity: [] });

vi.mock('@/deck-builder/services/edhrec/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/edhrec/client')>()),
  fetchCommanderData: vi.fn(async () => page()),
  fetchCommanderThemeData: vi.fn(async () => page()),
  fetchPartnerCommanderData: vi.fn(async () => page()),
  fetchPartnerThemeData: vi.fn(async () => page()),
  fetchCommanderCombos: vi.fn(async () => COMBOS),
  fetchCommanderCombosRaw: vi.fn(async () => COMBOS),
  fetchSaltIndex: vi.fn(async () => new Map()),
  fetchAverageDeckMultiCopies: vi.fn(async () => null),
  fetchCardLiftPool: vi.fn(async () => []),
}));

vi.mock('@/deck-builder/services/scryfall/client', async (orig) => {
  const actual = await orig<typeof import('@/deck-builder/services/scryfall/client')>();
  const lookup = (name: string) => POOL.scMap.get(name);
  return {
    ...actual,
    searchCards: vi.fn(async () => ({ data: [] })),
    getCardByName: vi.fn(async (name: string) => lookup(name) ?? basic(name)),
    getCardsByNames: vi.fn(async (names: string[]) => {
      const m = new Map<string, ScryfallCard>();
      for (const n of names) {
        const c = lookup(n);
        if (c) m.set(n, c);
      }
      return m;
    }),
    getCardsByIds: vi.fn(async () => new Map()),
    prefetchBasicLands: vi.fn(async () => {}),
    getCachedCard: vi.fn((name: string) => (name === 'Island' ? basic(name) : undefined)),
    getGameChangerNames: vi.fn(async () => new Set<string>()),
    upgradeCardPrintings: vi.fn(async () => {}),
    fetchMultiCopyCardNames: vi.fn(async () => new Map()),
  };
});

vi.mock('@/deck-builder/services/tagger/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/tagger/client')>()),
  loadTaggerData: vi.fn(async () => {}),
  hasTaggerData: vi.fn(() => false),
  getCardRole: vi.fn(() => null),
  cardMatchesRole: vi.fn(() => false),
  getCardSubtype: vi.fn(() => null),
  isTapland: vi.fn(() => false),
}));

import { generateDeck, clearGenerationCache } from './deckGenerator';
import { checkDeckInvariants } from './deckInvariants';

function context(targetBracket: Customization['targetBracket']) {
  const customization = {
    deckFormat: 99,
    landCount: 37,
    nonBasicLandCount: 12,
    bannedCards: [],
    banLists: [],
    mustIncludeCards: [],
    tempBannedCards: [],
    tempMustIncludeCards: [],
    maxCardPrice: null,
    deckBudget: null,
    budgetOption: 'any',
    gameChangerLimit: 'unlimited',
    targetBracket,
    maxRarity: null,
    tinyLeaders: false,
    ignoreOwnedBudget: false,
    ignoreOwnedRarity: false,
    collectionMode: false,
    collectionStrategy: 'full',
    collectionOwnedPercent: 100,
    arenaOnly: false,
    scryfallQuery: '',
    comboCount: 1,
    balancedRoles: true,
    currency: 'USD',
    appliedExcludeLists: [],
    appliedIncludeLists: [],
    tempoAutoDetect: true,
    tempoPacing: 'balanced',
    saltTolerance: 2,
    generationMode: 'edhrec',
    artThemeTag: '',
    historicalYear: 2005,
    permanentsOnly: false,
    brewLevel: 0.5,
    // Off: the search trades the 1% enabler away on play rate alone, which hides
    // the shape (Krenko's Kiki-Jiki, at 22%, kept its slot through it).
    wholeDeckSearch: false,
  } as unknown as Customization;
  return {
    commander: COMMANDER,
    partnerCommander: null,
    colorIdentity: ['U'],
    customization,
    selectedThemes: [],
  };
}

const names = (deck: Awaited<ReturnType<typeof generateDeck>>) =>
  Object.values(deck.categories)
    .flat()
    .map((c) => c.name);

beforeEach(() => clearGenerationCache());

describe('generateDeck: a combo add whose combos a later pass broke (E1145)', () => {
  it('goes back to the card it replaced at bracket 2, and the report says so', async () => {
    const ctx = context(2);
    const deck = await generateDeck(ctx);
    const all = names(deck);
    const repairs = deck.coherenceRepairs ?? [];
    // The shape: the audit seated the enabler, then both partners were cut.
    for (const p of PARTNERS) expect(all).not.toContain(p);
    expect(all).not.toContain(ENABLER);
    // The replaced card fits its old slot, so it is the one that comes back.
    const revert = repairs.find((r) => r.cut === ENABLER);
    expect(revert?.kind).toBe('comboKept');
    expect(revert?.reason).toMatch(/^Kept .+: Combo Enabler came in for .+ as a combo piece/);
    expect(all).toContain(revert!.added);
    expect(repairs.filter((r) => r.kind === 'comboDropped' || r.kind === 'comboResidual')).toEqual(
      []
    );
    // No line still says the enabler came in.
    expect(repairs.some((r) => r.added === ENABLER)).toBe(false);
    // Bracket convergence's cuts of the partners are on record too.
    for (const p of PARTNERS) {
      const cut = repairs.find((r) => r.cut === p);
      expect(cut?.kind).toBe('bracket');
      expect(cut?.reason).toMatch(/Bracket 2/);
    }
    expect(all).toHaveLength(99);
    expect(checkDeckInvariants(deck, ctx).filter((v) => v.check === 'combo-add')).toEqual([]);
  });

  it('keeps the enabler with no bracket target, where both combos stay whole', async () => {
    const deck = await generateDeck(context('all'));
    const all = names(deck);
    expect(all).toContain(ENABLER);
    for (const p of PARTNERS) expect(all).toContain(p);
  });
});
