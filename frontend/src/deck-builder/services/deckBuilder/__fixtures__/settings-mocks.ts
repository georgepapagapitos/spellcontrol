// The three client boundaries the mocked generation matrices replace
// (deckGenerator.settings and deckGenerator.pairwise): EDHREC answers with the
// fixture universe's page for the commander, Scryfall with its cards, and the
// tagger with no data. Import this FIRST in a matrix module, before anything
// that loads a client: vi.mock registers when this module runs, so a client
// imported earlier would already be the real one.
import { vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { FOREST, POOL, commanderPage } from './settings-universe';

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
    getCardByName: vi.fn(async (name: string) => POOL.scMap.get(name) ?? FOREST),
    getCardsByNames: vi.fn(async (names: string[]) => {
      const m = new Map<string, ScryfallCard>();
      for (const n of names) {
        const c = POOL.scMap.get(n);
        if (c) m.set(n, c);
      }
      return m;
    }),
    prefetchBasicLands: vi.fn(async () => {}),
    getCachedCard: vi.fn((name: string) => (name === 'Forest' ? FOREST : undefined)),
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
