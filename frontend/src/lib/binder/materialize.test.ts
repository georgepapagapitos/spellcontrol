/**
 * Guard for E276: materializing the collection is the single most expensive
 * synchronous thing a signed-in page does (~11.5k cards sorted per binder), and
 * several surfaces ask for the same answer in one render or on a re-mount. The
 * shim must hand back the SAME result for the same inputs and only recompute
 * when a reference or an option value actually changes.
 */
import { describe, expect, it } from 'vitest';
import { __testing, materializeBinders, routeBinders } from './materialize';
import type { BinderDef, EnrichedCard } from '@/types/index';

const card = (name: string, copyId: string): EnrichedCard =>
  ({
    copyId,
    name,
    scryfallId: `${copyId}-sf`,
    setCode: 'lea',
    setName: 'Alpha',
    typeLine: 'Creature — Elf',
    colorIdentity: ['G'],
    cmc: 1,
    quantity: 1,
  }) as unknown as EnrichedCard;

const def: BinderDef = {
  id: 'b1',
  name: 'Elves',
  position: 0,
  filterGroups: [{ filter: {} }],
  sorts: [],
  pocketSize: 9,
  doubleSided: false,
  fixedCapacity: null,
  color: '#888',
  createdAt: 1,
  updatedAt: 1,
};

describe('materializeBinders memo', () => {
  it('returns the identical result for the same references and option values', () => {
    const cards = [card('Llanowar Elves', 'c1'), card('Elvish Mystic', 'c2')];
    const defs = [def];
    const first = materializeBinders(cards, defs, { search: '' });
    const second = materializeBinders(cards, defs, { search: '' });
    expect(second).toBe(first);
    expect(first.binders[0].totalCards).toBe(2);
  });

  it('recomputes when a reference or an option value changes', () => {
    const cards = [card('Llanowar Elves', 'c1')];
    const defs = [def];
    const base = materializeBinders(cards, defs, { search: '' });
    expect(materializeBinders([...cards], defs, { search: '' })).not.toBe(base);
    expect(materializeBinders(cards, [...defs], { search: '' })).not.toBe(base);
    expect(materializeBinders(cards, defs, { search: 'llan' })).not.toBe(base);
    // Bounded: the window never grows past its limit.
    expect(__testing.recent.length).toBeLessThanOrEqual(4);
  });

  // Every deck edit rebuilds the allocation map, so `allocatedCopyIds` is a new
  // Set each time. Only a binder that swallows deck-allocated copies reads it;
  // for any other binder a new Set re-laid the whole collection out for an
  // identical answer, about 175 ms per edit at 4x CPU on 9.7k cards (E1049).
  it('ignores the allocated ids when no binder reads them', () => {
    const cards = [card('Llanowar Elves', 'c1')];
    const defs = [def];
    const base = materializeBinders(cards, defs, { search: '', allocatedCopyIds: new Set() });
    expect(materializeBinders(cards, defs, { search: '', allocatedCopyIds: new Set(['c1']) })).toBe(
      base
    );
  });

  it('recomputes on new allocated ids when a binder swallows allocated copies', () => {
    const cards = [card('Llanowar Elves', 'c1')];
    const defs = [{ ...def, hideDeckAllocated: false }];
    const base = materializeBinders(cards, defs, { search: '', allocatedCopyIds: new Set() });
    const swallowed = materializeBinders(cards, defs, {
      search: '',
      allocatedCopyIds: new Set(['c1']),
    });
    expect(swallowed).not.toBe(base);
    expect(swallowed.binders[0].totalCards).toBe(0);
  });
});

describe('routeBinders memo', () => {
  const copies = (routed: ReturnType<typeof routeBinders>) =>
    routed.map((b) => [b.def.id, b.cards.map((c) => c.copyId).sort()]);

  it('returns the identical result for the same inputs, within its limit', () => {
    const cards = [card('Llanowar Elves', 'c1')];
    const defs = [def];
    const first = routeBinders(cards, defs, new Set());
    // No binder hides deck cards, so a new allocation set is the same answer.
    expect(routeBinders(cards, defs, new Set(['c1']))).toBe(first);
    expect(routeBinders([...cards], defs)).not.toBe(first);
    for (let i = 0; i < 6; i++) routeBinders([...cards], defs);
    expect(__testing.recentRoutes.length).toBeLessThanOrEqual(4);
  });

  it('reads the answer off a full layout already held for the same inputs', () => {
    const cards = [card('Llanowar Elves', 'c1'), card('Elvish Mystic', 'c2')];
    const defs = [def];
    const full = materializeBinders(cards, defs, { search: '' });
    const routed = routeBinders(cards, defs);
    expect(routed[0].def).toBe(full.binders[0].def);
    expect(copies(routed)).toEqual([['b1', ['c1', 'c2']]]);
  });

  it('never reads a searched layout, which shows only the matches', () => {
    const cards = [card('Llanowar Elves', 'c1'), card('Elvish Mystic', 'c2')];
    const defs = [def];
    materializeBinders(cards, defs, { search: 'llan' });
    expect(copies(routeBinders(cards, defs))).toEqual([['b1', ['c1', 'c2']]]);
  });
});
