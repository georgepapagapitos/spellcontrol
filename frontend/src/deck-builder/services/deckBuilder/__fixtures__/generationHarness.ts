// Offline generation harness for whole-deck tests that need a shaped universe
// (deckGenerator.e1142.test.ts). The same three mocked client boundaries as
// deckGenerator.settings.test-matrix.ts, made configurable through the mutable
// `H` object so each test can shape the EDHREC pages, combos, basics and card
// identities it needs. vi.mock is hoisted within this module, above its own
// imports of the mocked clients, so a test imports this module first.
import { vi } from 'vitest';
import type { ScryfallCard, EDHRECCommanderData, EDHRECCombo } from '@/deck-builder/types';
import type { EDHRECTagPageData } from '@/deck-builder/services/edhrec/client';
import { POOL, edhrecData, mkSC } from './settings-universe';

const BASIC_IDENTITY: Record<string, string[]> = {
  Plains: ['W'],
  Island: ['U'],
  Swamp: ['B'],
  Mountain: ['R'],
  Forest: ['G'],
  Wastes: [],
};
export const BASICS = new Map<string, ScryfallCard>(
  Object.entries(BASIC_IDENTITY).map(([n, ci]) => [
    n,
    {
      ...mkSC(n, n === 'Wastes' ? 'Basic Land' : `Basic Land — ${n}`, 0, 0),
      colors: [],
      color_identity: ci,
      prices: { usd: null },
    },
  ])
);

export const H = {
  /** EDHREC commander page by commander name; default = the fixture page. */
  commanderPages: new Map<string, () => EDHRECCommanderData>(),
  /** EDHREC commander+theme page by theme slug; default = the fixture page. */
  themePages: new Map<string, () => EDHRECCommanderData>(),
  tagPages: new Map<string, EDHRECTagPageData>(),
  combos: [] as EDHRECCombo[],
  extraCards: new Map<string, ScryfallCard>(),
  /** Applied to every card the scryfall mock hands out (e.g. recolor the pool). */
  transform: null as null | ((c: ScryfallCard) => ScryfallCard),
  /** Basic names whose lookups fail (cache miss + getCardByName throws). */
  failBasics: new Set<string>(),
  gameChangers: new Set<string>(),
  reset() {
    this.commanderPages.clear();
    this.themePages.clear();
    this.tagPages.clear();
    this.combos = [];
    this.extraCards.clear();
    this.transform = null;
    this.failBasics.clear();
    this.gameChangers = new Set();
  },
};

export function lookup(name: string): ScryfallCard | undefined {
  const base = H.extraCards.get(name) ?? BASICS.get(name) ?? POOL.scMap.get(name);
  if (!base) return undefined;
  return H.transform && !BASICS.has(name) ? H.transform(base) : base;
}

vi.mock('@/deck-builder/services/edhrec/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/edhrec/client')>()),
  fetchCommanderData: vi.fn(async (name: string) => (H.commanderPages.get(name) ?? edhrecData)()),
  fetchCommanderThemeData: vi.fn(async (_c: string, slug: string) =>
    (H.themePages.get(slug) ?? edhrecData)()
  ),
  fetchPartnerCommanderData: vi.fn(async () => edhrecData()),
  fetchPartnerThemeData: vi.fn(async () => edhrecData()),
  fetchCommanderCombos: vi.fn(async () => []),
  fetchCommanderCombosRaw: vi.fn(async () => H.combos),
  fetchSaltIndex: vi.fn(async () => new Map()),
  fetchAverageDeckMultiCopies: vi.fn(async () => null),
  fetchCardLiftPool: vi.fn(async () => []),
  fetchTagPageData: vi.fn(async (slug: string) => H.tagPages.get(slug) ?? null),
}));

vi.mock('@/deck-builder/services/scryfall/client', async (orig) => {
  const actual = await orig<typeof import('@/deck-builder/services/scryfall/client')>();
  return {
    ...actual,
    searchCards: vi.fn(async () => ({ data: [] })),
    getCardByName: vi.fn(async (name: string) => {
      if (H.failBasics.has(name)) throw new Error(`lookup failed: ${name}`);
      const c = lookup(name);
      if (!c) throw new Error(`not found: ${name}`);
      return c;
    }),
    getCardsByNames: vi.fn(async (names: string[]) => {
      const m = new Map<string, ScryfallCard>();
      for (const n of names) {
        const c = lookup(n);
        if (c) m.set(n, c);
      }
      return m;
    }),
    prefetchBasicLands: vi.fn(async () => {}),
    getCachedCard: vi.fn((name: string) =>
      BASICS.has(name) && !H.failBasics.has(name) ? BASICS.get(name) : undefined
    ),
    getGameChangerNames: vi.fn(async () => new Set(H.gameChangers)),
    upgradeCardPrintings: vi.fn(async () => {}),
    fetchMultiCopyCardNames: vi.fn(async () => new Map()),
  };
});

vi.mock('@/deck-builder/services/tagger/client', async (orig) => {
  const actual = await orig<typeof import('@/deck-builder/services/tagger/client')>();
  return {
    ...actual,
    loadTaggerData: vi.fn(async () => {}),
    hasTaggerData: vi.fn(() => false),
    getCardRole: vi.fn(() => null),
    getCardSubtype: vi.fn(() => null),
    validateCardRole: vi.fn(actual.validateCardRole),
    getCardDrawSubtype: vi.fn(actual.getCardDrawSubtype),
    isTapland: vi.fn(() => false),
    isProtectionPiece: vi.fn(() => false),
    isFreeInteraction: vi.fn(() => false),
    isUntapProducer: vi.fn(() => false),
    isBlinkProducer: vi.fn(() => false),
    isExileProducer: vi.fn(() => false),
    isExtraCombatPiece: vi.fn(() => false),
    isOneSidedWipe: vi.fn(() => false),
    isExtraTurn: vi.fn(() => false),
    getWipeScope: vi.fn(() => ({
      creatures: false,
      artifacts: false,
      enchantments: false,
      planeswalkers: false,
      all: false,
    })),
  };
});

export type Deck = Awaited<ReturnType<typeof import('../deckGenerator').generateDeck>>;
export function namesOf(deck: Deck): string[] {
  return Object.values(deck.categories)
    .flat()
    .map((c) => c.name)
    .sort();
}
