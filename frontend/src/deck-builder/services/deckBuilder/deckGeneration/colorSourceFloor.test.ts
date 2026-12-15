// E1142 suspect 8: a color the spells need gets a source while a land that fits
// can make it, and the note says which color has none when nothing can. Real
// Scryfall cards (Island, Forest, Seat of the Synod, Counterspell) from the
// pinned invariant fixture, since the floor reads mana costs and produced mana.
import { describe, it, expect } from 'vitest';
import type { DeckCategory, ScryfallCard } from '@/deck-builder/types';
import { card } from '../__fixtures__/invariant-deck';
import { FETCH_LANDS } from '../__fixtures__/fetch-lands';
import { deckColorSourceCounts } from '../manabaseMath';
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
  excludedOwned?: string[];
  commander?: ScryfallCard;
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
      excludedOwnedNames: opts.excludedOwned ? new Set(opts.excludedOwned) : undefined,
      commander: opts.commander,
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
      "You have no free Island, so one Island you don't own is in the deck for your blue cards."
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
      "No blue source: every land in the deck is a must-include, part of the deck's plan or a combo, or another color's only source."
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

  const anyCard = (extra: Partial<ColorSourceFloorContext> = {}): ColorSourceFloorContext => ({
    spares: [],
    getBasic: getBasic(),
    ownedOnly: false,
    freeCopies: undefined,
    ...extra,
  });

  it('counts a fetch only for a color the deck holds a land for it to find', () => {
    const ids = new Set(['G', 'U']);
    for (const fetch of Object.values(FETCH_LANDS)) {
      expect(deckColorSourceCounts([fetch, card('Forest')], ids).U).toBe(0);
      expect(deckColorSourceCounts([fetch, card('Island')], ids).U).toBe(2);
    }
    // Evolving Wilds finds any basic; Polluted Delta only an Island or Swamp.
    expect(deckColorSourceCounts([FETCH_LANDS['Evolving Wilds'], card('Forest')], ids).G).toBe(2);
    expect(deckColorSourceCounts([FETCH_LANDS['Polluted Delta'], card('Forest')], ids).G).toBe(1);
  });

  it('seats an Island when the only blue "source" is a fetch with no Island to find', async () => {
    for (const fetch of Object.values(FETCH_LANDS)) {
      const state = deck({ lands: [fetch, ...forests(11)] });
      const out = await floorColorSources(state, anyCard());
      expect(count(state.categories.lands, 'Island')).toBe(1);
      expect(count(state.categories.lands, fetch.name)).toBe(1);
      expect(out.repairs).toHaveLength(1);
    }
  });

  it('never cuts the only basic a fetch relies on for a color the spells need', async () => {
    const wilds = FETCH_LANDS['Evolving Wilds'];
    const state = deck({ lands: [card('Forest'), wilds] });
    await floorColorSources(state, anyCard());
    expect(count(state.categories.lands, 'Forest')).toBe(1);
    expect(count(state.categories.lands, wilds.name)).toBe(0);
    expect(count(state.categories.lands, 'Island')).toBe(1);
  });

  it('never cuts a combo piece', async () => {
    const lands = () => [card('Forest'), card('Forest'), card('Wastes')];
    const kept = deck({ lands: lands() });
    await floorColorSources(kept, anyCard({ comboPieces: new Set(['Wastes']) }));
    expect(count(kept.categories.lands, 'Wastes')).toBe(1);
    expect(count(kept.categories.lands, 'Forest')).toBe(1);
    const free = deck({ lands: lands() });
    await floorColorSources(free, anyCard());
    expect(count(free.categories.lands, 'Wastes')).toBe(0);
  });

  it("reads the commander's pips as demand", async () => {
    const state = deck({
      lands: forests(12),
      spells: [card('Cultivate')],
      commander: card('Tatyova, Benthic Druid'),
    });
    await floorColorSources(state, anyCard());
    expect(count(state.categories.lands, 'Island')).toBe(1);
  });

  it('under "Skip my cards" never picks an owned spare', async () => {
    const state = deck({ lands: forests(12), excludedOwned: ['Seat of the Synod'] });
    await floorColorSources(
      state,
      anyCard({ spares: [card('Seat of the Synod')], getBasic: getBasic(['Island']) })
    );
    expect(count(state.categories.lands, 'Seat of the Synod')).toBe(0);
  });
});
