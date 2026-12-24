// @vitest-environment happy-dom
// The editor hands the commander analysis two sizes: the format's (99), which
// the role tables and the build plan key off as in generation, and the
// mainboard target (98 with a partner), which only says when the deck is
// full. 94b4f680a passed the 98 as the format size, so every partner deck was
// graded against the 60-card role table and a generated one lost its plan.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Deck } from '@/store/decks';
import partnerPairs from '@/lib/deck/__fixtures__/partner-pairs.json';

vi.mock('@/deck-builder/services/deckBuilder/commanderDeckAnalysis', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/deckBuilder/commanderDeckAnalysis')>()),
  analyzeCommanderDeck: vi.fn(async () => null),
  detectCombosForAnalysis: vi.fn(async () => []),
}));
vi.mock('@/lib/deck-analysis/deck-analysis-cache', () => ({
  readCachedAnalysis: vi.fn(async () => null),
  writeCachedAnalysis: vi.fn(),
}));

import { analyzeCommanderDeck } from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { useDeckAnalysisData } from './use-deck-analysis-data';

const real = (name: string): ScryfallCard => {
  const found = (partnerPairs as Partial<ScryfallCard>[]).find((c) => c.name === name);
  if (!found) throw new Error(`${name} is missing from partner-pairs.json`);
  return { id: `sf-${name}`, oracle_id: `oid-${name}`, cmc: 2, ...found } as ScryfallCard;
};

function deckOf(format: 'commander' | 'brawl', partner: boolean, size: number): Deck {
  return {
    id: `d-${format}-${partner}`,
    name: 'Test',
    source: 'manual',
    format,
    commander: real('Thrasios, Triton Hero'),
    partnerCommander: partner ? real('Tymna the Weaver') : null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards: Array.from({ length: size }, (_, i) => ({
      slotId: `s${i}`,
      card: { id: `c${i}`, name: `Card ${i}`, color_identity: [], type_line: 'Instant' },
      allocatedCopyId: null,
    })),
    sideboard: [],
    considering: [],
    generationContext: null,
    color: '#000',
    createdAt: 0,
    updatedAt: 0,
  } as unknown as Deck;
}

async function analyzedWith(deck: Deck) {
  renderHook(() =>
    useDeckAnalysisData({
      deck,
      zoneComboData: null,
      mainboardComboData: null,
      comboData: { loading: false } as never,
      commanderColorIdentity: ['W', 'U', 'B', 'G'],
      collectionCards: [],
      printingAllocationMap: new Map(),
      formatConfig: DECK_FORMAT_CONFIGS[deck.format],
      planOpen: false,
      ownedNames: new Set(),
      mainboardLimit: 99,
      ownershipFor: () => 'unowned' as never,
      ownedOnly: false,
    })
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  return vi.mocked(analyzeCommanderDeck).mock.calls.at(-1)?.[0];
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(analyzeCommanderDeck).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useDeckAnalysisData: the analysis reads the format size, and full at the mainboard target', () => {
  it.each([
    ['commander', false, 99, 99, 99],
    ['commander', true, 98, 99, 98],
    ['brawl', false, 59, 59, 59],
    ['brawl', true, 58, 59, 58],
  ] as const)(
    '%s, partner %s, %i cards: deckSize %i, full at %i',
    async (format, partner, size, deckSize, mainboardTarget) => {
      const call = await analyzedWith(deckOf(format, partner, size));
      expect(call).toMatchObject({ deckSize, mainboardTarget });
    }
  );
});

// The analysis cuts its "cards to consider" to what the settings allow only
// when the page hands it both checks.
describe('useDeckAnalysisData: the deck settings reach the analysis', () => {
  const capped = (cap: number | null) =>
    ({
      ...deckOf('commander', false, 99),
      generationContext: cap === null ? null : { customization: { maxCardPrice: cap } },
    }) as unknown as Deck;
  const row = (price: string | null) =>
    ({ name: 'Grave Pact', price, inclusion: 50, typeLine: 'Enchantment' }) as never;

  it('under a price cap: the cut before pricing and the cut after it', async () => {
    const call = (await analyzedWith(capped(5)))!;
    expect(call.gapFit!(row(null))).toBe(true);
    expect(call.gapFit!(row('9'))).toBe(false);
    expect(call.pricedGapFit!(row(null))).toBe(false);
    expect(call.pricedGapFit!(row('4'))).toBe(true);
  });

  it('with no setting on money, no second cut', async () => {
    expect((await analyzedWith(capped(null)))!.pricedGapFit).toBeUndefined();
  });
});
