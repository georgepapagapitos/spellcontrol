// The three client boundaries the mocked generation matrices replace
// (deckGenerator.settings and deckGenerator.pairwise): EDHREC answers with the
// fixture universe's page for the commander, Scryfall with its cards, and the
// tagger with no data. Import this FIRST in a matrix module, before anything
// that loads a client: vi.mock registers when this module runs, so a client
// imported earlier would already be the real one.
//
// `H` lets a test recolor the pool or fail a basic's lookup
// (deckGenerator.settingsEdges). Its defaults leave the matrices' lookups as
// they are: reset it in a `beforeEach` when a test changes it.
import { vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { FOREST, POOL, commanderPage, mkSC } from './settings-universe';

const BASIC_IDENTITY: Record<string, string[]> = {
  Plains: ['W'],
  Island: ['U'],
  Swamp: ['B'],
  Mountain: ['R'],
  Forest: ['G'],
  Wastes: [],
};
const BASICS = new Map<string, ScryfallCard>(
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
  /** Applied to every nonbasic card the Scryfall mock hands out. */
  transform: null as null | ((c: ScryfallCard) => ScryfallCard),
  /** Basic names whose lookups fail (cache miss, and getCardByName throws). */
  failBasics: new Set<string>(),
  /** Every basic looks up as itself, colored by its own identity. Off, a name
   *  the pool lacks answers as Forest and only Forest is cached. */
  allBasics: false,
  reset() {
    this.transform = null;
    this.failBasics.clear();
    this.allBasics = false;
  },
};

function lookup(name: string): ScryfallCard | undefined {
  const base = (H.allBasics ? BASICS.get(name) : undefined) ?? POOL.scMap.get(name);
  if (!base) return undefined;
  return H.transform && !(name in BASIC_IDENTITY) ? H.transform(base) : base;
}

function cached(name: string): ScryfallCard | undefined {
  if (H.failBasics.has(name)) return undefined;
  if (H.allBasics) return BASICS.get(name);
  return name === 'Forest' ? FOREST : undefined;
}

vi.mock('@/deck-builder/services/edhrec/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/edhrec/client')>()),
  fetchCommanderData: vi.fn(async (name: string) => commanderPage(name)),
  fetchCommanderThemeData: vi.fn(async (name: string) => commanderPage(name)),
  fetchPartnerCommanderData: vi.fn(async (name: string) => commanderPage(name)),
  fetchPartnerThemeData: vi.fn(async (name: string) => commanderPage(name)),
  fetchCommanderCombos: vi.fn(async () => []),
  fetchCommanderCombosRaw: vi.fn(async () => []),
  fetchSaltIndex: vi.fn(async () => new Map()),
  fetchAverageDeckMultiCopies: vi.fn(async () => null),
  fetchCardLiftPool: vi.fn(async () => []),
  fetchTagPageData: vi.fn(async () => null),
}));

vi.mock('@/deck-builder/services/scryfall/client', async (orig) => {
  const actual = await orig<typeof import('@/deck-builder/services/scryfall/client')>();
  return {
    ...actual,
    searchCards: vi.fn(async () => ({ data: [] })),
    getCardByName: vi.fn(async (name: string) => {
      const c = H.failBasics.has(name) ? undefined : lookup(name);
      if (c) return c;
      if (H.allBasics || H.failBasics.has(name)) throw new Error(`not found: ${name}`);
      return FOREST;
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
    getCachedCard: vi.fn(cached),
    getGameChangerNames: vi.fn(async () => new Set<string>()),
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
    // The real functions (no tagger data loaded here), as spies one case
    // re-points to model a loaded tagger (E528).
    validateCardRole: vi.fn(actual.validateCardRole),
    getCardDrawSubtype: vi.fn(actual.getCardDrawSubtype),
    getCardTags: vi.fn(actual.getCardTags),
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
