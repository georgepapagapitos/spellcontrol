// E1142 item 2: with no collection in play, the stored collection strategy is
// a setting the player cannot see ("Cards from: Any card" writes only
// collectionMode), so it must change nothing. A thin page makes the build reach
// for Scryfall fills, and tagger tags give the owned-only re-rank (scryfallFill)
// something to reorder, so a strategy that leaks would seat other cards.
import './__fixtures__/settings-mocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CollectionStrategy, GeneratedDeck } from '@/deck-builder/types';
import { KIN_CARDS, THIN_COMMANDER, customization } from './__fixtures__/settings-universe';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { createState } from './deckGeneration/state';
import { disclosureText } from './deckInvariants';
import { defaultCustomization } from '@/deck-builder/store';
import { searchCards } from '@/deck-builder/services/scryfall/client';
import { getCardTags } from '@/deck-builder/services/tagger/client';

const STRATEGIES: CollectionStrategy[] = ['full', 'available', 'prefer', 'partial', 'exclude'];

async function anyCardBuild(strategy: CollectionStrategy): Promise<GeneratedDeck> {
  clearGenerationCache();
  return generateDeck({
    commander: THIN_COMMANDER,
    partnerCommander: null,
    colorIdentity: ['G'],
    customization: customization({
      landCount: defaultCustomization.landCount,
      nonBasicLandCount: defaultCustomization.nonBasicLandCount,
      collectionMode: false,
      collectionStrategy: strategy,
      collectionOwnedPercent: 30,
    }),
    selectedThemes: [],
  });
}

function fingerprint(deck: GeneratedDeck): string {
  const buckets = Object.entries(deck.categories)
    .map(
      ([k, cards]) =>
        `${k}: ${cards
          .map((c) => c.name)
          .sort()
          .join(', ')}`
    )
    .sort();
  return [...buckets, disclosureText(deck)].join('\n');
}

afterEach(() => {
  vi.mocked(searchCards).mockImplementation(async () => ({ data: [] }) as never);
  vi.mocked(getCardTags).mockReturnValue([]);
});

describe('no collection: the stored strategy changes nothing', () => {
  it('every strategy reads as unconstrained in the build config', () => {
    for (const collectionStrategy of STRATEGIES) {
      const state = createState({
        commander: THIN_COMMANDER,
        partnerCommander: null,
        colorIdentity: ['G'],
        customization: customization({ collectionMode: false, collectionStrategy }),
      });
      expect(state.cfg.collectionStrategy, collectionStrategy).toBe(
        createState({
          commander: THIN_COMMANDER,
          partnerCommander: null,
          colorIdentity: ['G'],
          customization: customization({ collectionMode: false, collectionStrategy: 'exclude' }),
        }).cfg.collectionStrategy
      );
    }
  });

  it('a full any-card deck with Scryfall fills is the same under every stored strategy', async () => {
    // Fills come back in Kin order; only the last ten share the deck's tag, so
    // the owned-only re-rank would move them to the front.
    const fills = KIN_CARDS.map((c) => c.card);
    vi.mocked(searchCards).mockImplementation(
      async () =>
        ({ object: 'list', total_cards: fills.length, has_more: false, data: fills }) as never
    );
    const tagged = new Set(fills.slice(-10).map((c) => c.name));
    vi.mocked(getCardTags).mockImplementation((name: string) =>
      name.startsWith('Thin_') || tagged.has(name) ? ['tokens'] : []
    );

    const decks = new Map<CollectionStrategy, string>();
    for (const s of STRATEGIES) decks.set(s, fingerprint(await anyCardBuild(s)));
    // Precondition: the build did reach for fills.
    expect(decks.get('exclude')).toMatch(/Kin_/);
    for (const s of STRATEGIES) expect(decks.get(s), s).toBe(decks.get('exclude'));
  }, 240_000);
});
