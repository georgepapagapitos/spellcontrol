// E1142 suspect 8: a color the spells need gets a source while a land that fits
// can make it, and the note says which color has none when nothing can. Real
// Scryfall cards (Island, Forest, Seat of the Synod, Counterspell) from the
// pinned invariant fixture, since the floor reads mana costs and produced mana.
import { describe, it, expect } from 'vitest';
import type { DeckCategory, ScryfallCard } from '@/deck-builder/types';
import { card } from '../__fixtures__/invariant-deck';
import { floorColorSources, type ColorSourceFloorContext } from './colorSourceFloor';
import type { GenerationState } from './state';

const CATEGORIES: DeckCategory[] = [
  'ramp',
  'cardDraw',
  'singleRemoval',
  'boardWipes',
  'creatures',
  'synergy',
  'utility',
  'lands',
];

function deck(opts: {
  lands: ScryfallCard[];
  spells?: ScryfallCard[];
  banned?: string[];
  owned?: string[];
}): Pick<GenerationState, 'categories' | 'usedNames' | 'bannedCards' | 'context'> {
  const categories = Object.fromEntries(CATEGORIES.map((c) => [c, [] as ScryfallCard[]])) as Record<
    DeckCategory,
    ScryfallCard[]
  >;
  categories.lands = opts.lands;
  categories.utility = opts.spells ?? [card('Counterspell'), card('Cultivate')];
  const all = Object.values(categories).flat();
  return {
    categories,
    usedNames: new Set(all.map((c) => c.name)),
    bannedCards: new Set(opts.banned ?? []),
    context: {
      colorIdentity: ['G', 'U'],
      collectionNames: opts.owned ? new Set(opts.owned) : undefined,
    } as GenerationState['context'],
  };
}

const forests = (n: number) => Array.from({ length: n }, () => card('Forest'));
const getBasic =
  (banned: string[] = []) =>
  async (name: string) =>
    banned.includes(name) ? null : card(name);
// "Only mine" with free Forests and no free Island.
const onlyMine = (extra: Partial<ColorSourceFloorContext> = {}): ColorSourceFloorContext => ({
  spares: [],
  getBasic: getBasic(),
  ownedOnly: true,
  freeCopies: (name) => (name === 'Forest' ? 30 : 0),
  ...extra,
});
const count = (lands: ScryfallCard[], name: string) => lands.filter((c) => c.name === name).length;

describe('floorColorSources (E1142)', () => {
  it('seats a basic the player does not own for a color with no source, and says so', async () => {
    const state = deck({ lands: forests(12), owned: ['Forest', 'Counterspell', 'Cultivate'] });
    const out = await floorColorSources(state, onlyMine());
    expect(count(state.categories.lands, 'Island')).toBe(1);
    expect(count(state.categories.lands, 'Forest')).toBe(11);
    expect(state.categories.lands).toHaveLength(12);
    expect(out.repairs).toEqual([
      {
        cut: 'Forest',
        added: 'Island',
        reason: 'Swapped Forest for Island. Nothing else in the deck made blue mana.',
      },
    ]);
    expect(out.note).toBe(
      "You have no free Island, so one Island you don't own is in the deck for its blue cards."
    );
  });

  it('takes a fixing land the player owns before a basic they do not', async () => {
    const state = deck({
      lands: forests(12),
      owned: ['Forest', 'Seat of the Synod', 'Counterspell', 'Cultivate'],
    });
    const out = await floorColorSources(state, onlyMine({ spares: [card('Seat of the Synod')] }));
    expect(count(state.categories.lands, 'Seat of the Synod')).toBe(1);
    expect(count(state.categories.lands, 'Island')).toBe(0);
    expect(out.note).toBeUndefined();
  });

  it('never takes a fixer an owned-only player does not own', async () => {
    const state = deck({ lands: forests(12), owned: ['Forest', 'Counterspell', 'Cultivate'] });
    await floorColorSources(state, onlyMine({ spares: [card('Seat of the Synod')] }));
    expect(count(state.categories.lands, 'Seat of the Synod')).toBe(0);
    expect(count(state.categories.lands, 'Island')).toBe(1);
  });

  it('names the color with no source when its basic is excluded and nothing else makes it', async () => {
    const state = deck({ lands: forests(12), banned: ['Island'], owned: ['Forest'] });
    const out = await floorColorSources(state, onlyMine({ getBasic: getBasic(['Island']) }));
    expect(count(state.categories.lands, 'Forest')).toBe(12);
    expect(out.repairs).toEqual([]);
    expect(out.note).toBe(
      'No blue source: Island is excluded, and no other land that fits makes blue.'
    );
  });

  it('never gives up a must-include or the last source of another color', async () => {
    const state = deck({ lands: [card('Forest'), card('Forest', { isMustInclude: true })] });
    state.categories.lands[0].mustIncludeSource = 'user';
    const out = await floorColorSources(state, {
      spares: [],
      getBasic: getBasic(),
      ownedOnly: false,
      freeCopies: undefined,
    });
    expect(count(state.categories.lands, 'Forest')).toBe(2);
    expect(out.note).toBe(
      "No blue source: every land in the deck is a must-include or another color's only source."
    );
  });

  it('in a build from any card, seats the basic with no ownership note', async () => {
    const state = deck({ lands: forests(12) });
    const out = await floorColorSources(state, {
      spares: [],
      getBasic: getBasic(),
      ownedOnly: false,
      freeCopies: undefined,
    });
    expect(count(state.categories.lands, 'Island')).toBe(1);
    expect(out.repairs).toHaveLength(1);
    expect(out.note).toBeUndefined();
  });

  it('leaves a deck alone when every demanded color has a source', async () => {
    const lands = [...forests(11), card('Island')];
    const state = deck({ lands });
    const out = await floorColorSources(state, onlyMine());
    expect(state.categories.lands).toEqual(lands);
    expect(out).toEqual({ repairs: [], note: undefined });
  });
});
