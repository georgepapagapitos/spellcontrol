/**
 * Callers that pick one copy per card (import, bulk edit, cube binding, box
 * fill) index the collection once, instead of scanning it for every card
 * (E1209).
 */
import { describe, expect, it } from 'vitest';
import { randomScenario } from './derived.fixtures';
import { buildDeckInputFromImport } from '@/lib/import-export/build-deck-from-import';
import { buildBulkEditPlan } from '@/lib/deck/deck-bulk-edit';
import { bindCubeCopies } from '@/lib/cube/bind-cube-copies';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Pick } from '@/lib/cube/generate';
import type { EnrichedCard } from '@/types/index';

function counted(collection: EnrichedCard[]) {
  const count = { passes: 0 };
  const cards = new Proxy(collection, {
    get(target, key, receiver) {
      // Every whole-collection scan starts by reading the first element.
      if (key === '0') count.passes++;
      return Reflect.get(target, key, receiver);
    },
  });
  return { cards, count };
}

const names = Array.from({ length: 100 }, (_, i) => ['Sol Ring', 'Island', 'Counterspell'][i % 3]);
const cardOf = (name: string) =>
  ({
    id: `${name}-1`,
    name,
    color_identity: [],
    type_line: 'Instant',
    legalities: {},
  }) as unknown as ScryfallCard;

describe('picking copies in a loop', () => {
  const { collection, decks } = randomScenario(5);
  const list = names.map(cardOf);

  it('reads the collection once for a 100-card import', () => {
    const { cards, count } = counted(collection);
    const built = buildDeckInputFromImport({ cards: list } as never, null, 'x', 'commander', {
      decks,
      cubes: [],
      collectionCards: cards,
    });
    expect(built.cards).toHaveLength(100);
    expect(count.passes).toBeLessThanOrEqual(1);
  });

  it('reads the collection once for a bulk edit', () => {
    const { cards, count } = counted(collection);
    const plan = buildBulkEditPlan(
      decks[0],
      {
        commanderLines: [],
        main: [{ name: 'Sol Ring', qty: 40 }],
        sideboard: [],
        considering: [],
        malformedLines: [],
      },
      new Map([['sol ring', cardOf('Sol Ring')]]),
      DECK_FORMAT_CONFIGS.commander,
      { decks, cubes: [], collectionCards: cards }
    );
    expect(plan.cards.length).toBeGreaterThan(30);
    expect(count.passes).toBeLessThanOrEqual(1);
  });

  it('reads the collection once to bind a cube', () => {
    const { cards, count } = counted(collection);
    const picks = names.map((name) => ({ card: { name, oracleId: name } }) as unknown as Pick);
    expect(bindCubeCopies(picks, cards, decks, [])).toHaveLength(100);
    expect(count.passes).toBeLessThanOrEqual(1);
  });
});
