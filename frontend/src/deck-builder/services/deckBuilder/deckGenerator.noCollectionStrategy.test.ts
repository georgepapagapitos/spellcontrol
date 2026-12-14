// E1142 item 2: with no collection in play, the stored collection strategy is
// a setting the player cannot see ("Cards from: Any card" writes only
// collectionMode), so it must change nothing. The build runs as 'none', which
// keeps what the default "Any card" build (stored 'available') always ran: the
// Scryfall-fill re-rank by deck fit and the shortage tail. A thin page makes
// the build reach for Scryfall fills, and tagger tags give the re-rank
// something to reorder.
//
// The default build is pinned to the deck main built before the fix
// (__fixtures__/no-collection-default.fixture.json, recorded at f5a5f1b4a with
// NO_COLLECTION_RECORD=<file>).
import './__fixtures__/settings-mocks';
import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CollectionStrategy, GeneratedDeck } from '@/deck-builder/types';
import { KIN_CARDS, THIN_COMMANDER, customization } from './__fixtures__/settings-universe';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { createState } from './deckGeneration/state';
import { disclosureText } from './deckInvariants';
import { defaultCustomization } from '@/deck-builder/store';
import { searchCards } from '@/deck-builder/services/scryfall/client';
import { getCardTags } from '@/deck-builder/services/tagger/client';
import recorded from './__fixtures__/no-collection-default.fixture.json';

const RECORD = process.env.NO_COLLECTION_RECORD;
const STRATEGIES: CollectionStrategy[] = ['full', 'available', 'prefer', 'partial', 'exclude'];
const SHORTAGE_QUERY = '(t:creature OR t:instant OR t:sorcery OR t:artifact OR t:enchantment)';

async function anyCardBuild(
  strategy: CollectionStrategy,
  collectionNames?: Set<string>
): Promise<GeneratedDeck> {
  clearGenerationCache();
  return generateDeck({
    commander: THIN_COMMANDER,
    partnerCommander: null,
    colorIdentity: ['G'],
    customization: customization({
      landCount: defaultCustomization.landCount,
      nonBasicLandCount: defaultCustomization.nonBasicLandCount,
      collectionMode: !!collectionNames,
      collectionStrategy: strategy,
      collectionOwnedPercent: 30,
    }),
    selectedThemes: [],
    collectionNames,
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

/** Fills come back in Kin order; only the last ten share the deck's tag, so the
 *  re-rank moves them to the front. `shortageOnly`: only the shortage tail's
 *  generic query finds anything, so every Kin card came from that tail. */
function mockFills(shortageOnly: boolean): void {
  const fills = KIN_CARDS.map((c) => c.card);
  vi.mocked(searchCards).mockImplementation(async (q: string) => {
    const data = !shortageOnly || q.startsWith(SHORTAGE_QUERY) ? fills : [];
    return { object: 'list', total_cards: data.length, has_more: false, data } as never;
  });
  const tagged = new Set(fills.slice(-10).map((c) => c.name));
  vi.mocked(getCardTags).mockImplementation((name: string) =>
    name.startsWith('Thin_') || tagged.has(name) ? ['tokens'] : []
  );
}

afterEach(() => {
  vi.mocked(searchCards).mockImplementation(async () => ({ data: [] }) as never);
  vi.mocked(getCardTags).mockReturnValue([]);
});

describe('no collection: the stored strategy changes nothing', () => {
  it("every strategy runs as 'none' with no collection, or an empty one", () => {
    for (const collectionStrategy of STRATEGIES) {
      for (const collectionNames of [undefined, new Set<string>()]) {
        const state = createState({
          commander: THIN_COMMANDER,
          partnerCommander: null,
          colorIdentity: ['G'],
          customization: customization({ collectionMode: !!collectionNames, collectionStrategy }),
          collectionNames,
        });
        expect(state.cfg.collectionStrategy, collectionStrategy).toBe('none');
      }
    }
    const owned = createState({
      commander: THIN_COMMANDER,
      partnerCommander: null,
      colorIdentity: ['G'],
      customization: customization({ collectionMode: true, collectionStrategy: 'prefer' }),
      collectionNames: new Set(['Thin_1']),
    });
    expect(owned.cfg.collectionStrategy).toBe('prefer');
  });

  it.each([
    ['re-ranked fills', false],
    ['the shortage tail', true],
  ] as const)(
    'the default build (stored available, %s) is the deck main built',
    async (name, shortageOnly) => {
      mockFills(shortageOnly);
      const deck = fingerprint(await anyCardBuild('available'));
      expect(deck).toMatch(/Kin_/); // the fills ran
      if (RECORD) {
        writeFileSync(RECORD, JSON.stringify({ ...recorded, [name]: deck }, null, 2) + '\n');
        return;
      }
      expect(deck).toBe((recorded as Record<string, string>)[name]);
    },
    240_000
  );

  it.each([false, true])(
    'a full deck is the same under every stored strategy (shortage tail only: %s)',
    async (shortageOnly) => {
      mockFills(shortageOnly);
      const decks = new Map<CollectionStrategy, string>();
      for (const s of STRATEGIES) decks.set(s, fingerprint(await anyCardBuild(s)));
      for (const s of STRATEGIES) expect(decks.get(s), s).toBe(decks.get('available'));
      // An empty collection ("Mine first" with every copy committed) too.
      expect(fingerprint(await anyCardBuild('prefer', new Set()))).toBe(decks.get('available'));
    },
    240_000
  );
});
