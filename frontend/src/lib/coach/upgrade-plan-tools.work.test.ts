// A plan asks about the same lands and pairs for every slot and budget, and the
// card cache hands out a new copy on every read (E1230): each card is read once.
import { describe, expect, it, vi } from 'vitest';
import { buildUpgradePlanTools } from './upgrade-plan-tools';

const read = vi.hoisted(() => vi.fn());
vi.mock('@/deck-builder/services/scryfall/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/scryfall/client')>()),
  getCachedCard: (name: string) => {
    read(name);
    return name === 'Uncached'
      ? undefined
      : { id: name, name, type_line: 'Land', oracle_text: '{T}: Add {G}.', color_identity: ['G'] };
  },
}));

describe('buildUpgradePlanTools: what a re-plan reads', () => {
  it('reads a card from the cache once, and again only while it is not there', () => {
    const tools = buildUpgradePlanTools({
      deckCards: [],
      commanderNames: ['Meren of Clan Nel Toth'],
      commanders: [
        {
          id: 'm',
          name: 'Meren of Clan Nel Toth',
          type_line: 'Legendary Creature',
          color_identity: ['B', 'G'],
        } as never,
      ],
      combos: null,
      roleCounts: {},
      estimate: 2,
      stated: null,
    });
    const worth = tools.landWorth('Llanowar Wastes');
    expect(tools.landWorth('Llanowar Wastes')).toBe(worth);
    expect(read).toHaveBeenCalledTimes(1);
    tools.landWorth('Uncached');
    tools.landWorth('Uncached');
    expect(read).toHaveBeenCalledTimes(3);
  });
});
