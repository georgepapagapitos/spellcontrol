// Offline generateDeck harness over the settings-universe pool: the same three
// mocked client boundaries as deckGenerator.settings.test-matrix.ts, made
// configurable through `H` so a test can recolor the pool or fail a basic's
// lookup. Import it before './deckGenerator': vi.mock is hoisted within this
// module, above its own imports of the mocked clients.
import { vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { POOL, edhrecData, mkSC } from './settings-universe';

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
  reset() {
    this.transform = null;
    this.failBasics.clear();
  },
};

function lookup(name: string): ScryfallCard | undefined {
  const base = BASICS.get(name) ?? POOL.scMap.get(name);
  if (!base) return undefined;
  return H.transform && !BASICS.has(name) ? H.transform(base) : base;
}

vi.mock('@/deck-builder/services/edhrec/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/edhrec/client')>()),
  fetchCommanderData: vi.fn(async () => edhrecData()),
  fetchCommanderThemeData: vi.fn(async () => edhrecData()),
  fetchPartnerCommanderData: vi.fn(async () => edhrecData()),
  fetchPartnerThemeData: vi.fn(async () => edhrecData()),
  fetchCommanderCombos: vi.fn(async () => []),
  fetchCommanderCombosRaw: vi.fn(async () => []),
  fetchSaltIndex: vi.fn(async () => new Map()),
  fetchAverageDeckMultiCopies: vi.fn(async () => null),
  fetchCardLiftPool: vi.fn(async () => []),
  fetchTagPageData: vi.fn(async () => null),
}));

vi.mock('@/deck-builder/services/scryfall/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/scryfall/client')>()),
  searchCards: vi.fn(async () => ({ data: [] })),
  getCardByName: vi.fn(async (name: string) => {
    const c = H.failBasics.has(name) ? undefined : lookup(name);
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
  getGameChangerNames: vi.fn(async () => new Set<string>()),
  upgradeCardPrintings: vi.fn(async () => {}),
  fetchMultiCopyCardNames: vi.fn(async () => new Map()),
}));

vi.mock('@/deck-builder/services/tagger/client', async (orig) => {
  const actual = await orig<typeof import('@/deck-builder/services/tagger/client')>();
  return {
    ...actual,
    loadTaggerData: vi.fn(async () => {}),
    hasTaggerData: vi.fn(() => false),
    getCardRole: vi.fn(() => null),
    getCardSubtype: vi.fn(() => null),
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
