import { describe, it, expect } from 'vitest';
import { filterPool, DEFAULT_POOL_FILTERS, type PoolFilters } from './pool-filters';
import type { EnrichedCard } from '@/types';

let n = 0;
const copy = (name: string, p: Partial<EnrichedCard> = {}) =>
  ({ copyId: `c${n++}`, name, rarity: 'rare', purchasePrice: 3, ...p }) as EnrichedCard;

const collection = [
  copy('Sol Ring', { rarity: 'uncommon', purchasePrice: 2 }),
  copy('Sol Ring', { rarity: 'uncommon', purchasePrice: 1.5 }),
  copy('Swords to Plowshares', { rarity: 'uncommon', purchasePrice: 1 }),
  copy('Rhystic Study', { rarity: 'common', purchasePrice: 40 }),
  copy('Llanowar Elves', { rarity: 'common', purchasePrice: 0.25 }),
  copy('Mystery Card', { rarity: 'mythic', purchasePrice: 0 }),
  copy('Committed Card', { rarity: 'common', purchasePrice: 0.5 }),
];
// Everything is free except the one whose only copy sits in a deck.
const available = new Set(collection.map((c) => c.name).filter((x) => x !== 'Committed Card'));
const run = (f: Partial<PoolFilters>) =>
  filterPool(collection, available, { ...DEFAULT_POOL_FILTERS, ...f });

describe('filterPool', () => {
  it('default = available names, one per unique name, committed hidden', () => {
    const { names, hidden } = run({});
    expect(names).toEqual([
      'Sol Ring',
      'Swords to Plowshares',
      'Rhystic Study',
      'Llanowar Elves',
      'Mystery Card',
    ]);
    expect(hidden).toEqual({
      basics: 0,
      sameCard: 0,
      committed: 1,
      singles: 0,
      rarity: 0,
      price: 0,
      unpriced: 0,
      commanderOnly: 0,
      politics: 0,
    });
  });

  it('leaves basic lands out and says so, under every source', () => {
    // The generator never draws basics, so counting them as "cards to draw
    // from" put the pool note 7 ahead of the result's "drawn from" on the dev
    // account (playtest batch 8).
    const withBasics = [...collection, copy('Plains'), copy('Plains'), copy('Snow-Covered Plains')];
    const avail = new Set(withBasics.map((c) => c.name).filter((x) => x !== 'Committed Card'));
    for (const source of ['available', 'spares', 'all'] as const) {
      const { names, hidden } = filterPool(withBasics, avail, { ...DEFAULT_POOL_FILTERS, source });
      expect(names).not.toContain('Plains');
      expect(names).not.toContain('Snow-Covered Plains');
      expect(hidden.basics).toBe(2);
    }
  });

  it('all = every owned name, nothing hidden', () => {
    const { names, hidden } = run({ source: 'all' });
    expect(names).toHaveLength(6);
    expect(hidden.committed).toBe(0);
  });

  it('spares = a copy beyond the one kept (the shared spare rule)', () => {
    const { names, hidden } = run({ source: 'spares' });
    expect(names).toEqual(['Sol Ring']);
    expect(hidden.singles).toBe(4);
    expect(hidden.committed).toBe(1);
  });

  it('two owned copies are not spares when a deck holds one of them', () => {
    // No name has a spare once the claims are applied: the old "two or more
    // owned" count would have listed Sol Ring.
    const { names, hidden } = filterPool(
      collection,
      available,
      { ...DEFAULT_POOL_FILTERS, source: 'spares' },
      () => [],
      new Set<string>()
    );
    expect(names).toEqual([]);
    expect(hidden.singles).toBe(5);
  });

  it('rarity caps read the OWNED copy: peasant keeps common + uncommon, pauper common only', () => {
    expect(run({ rarity: 'peasant' }).names).toEqual([
      'Sol Ring',
      'Swords to Plowshares',
      'Rhystic Study',
      'Llanowar Elves',
    ]);
    const pauper = run({ rarity: 'pauper' });
    expect(pauper.names).toEqual(['Rhystic Study', 'Llanowar Elves']);
    expect(pauper.hidden.rarity).toBe(3);
  });

  it('price ceiling uses the cheapest priced copy and hides the unpriced', () => {
    const { names, hidden } = run({ maxPrice: 1.5 });
    // Sol Ring's cheaper copy ($1.50) clears the bar; Rhystic ($40) does not;
    // Mystery Card has no price yet and is hidden rather than let through.
    expect(names).toEqual(['Sol Ring', 'Swords to Plowshares', 'Llanowar Elves']);
    expect(hidden.price).toBe(1);
    expect(hidden.unpriced).toBe(1);
  });

  it('filters compose, and every hidden name is counted exactly once', () => {
    const { names, hidden } = run({ source: 'spares', rarity: 'pauper', maxPrice: 1 });
    expect(names).toEqual([]);
    const total = Object.values(hidden).reduce((s, v) => s + v, 0);
    expect(total).toBe(6);
  });
});

describe('filterPool — play format', () => {
  const tags: Record<string, string[]> = {
    'Command Tower': [
      'commander-identity-matters',
      'rainbow-land',
      'synergy-commander',
      'commander-matters',
    ],
    'Arcane Signet': ['ramp', 'mana-rock', 'synergy-commander', 'commander-matters'],
    'Secret Rendezvous': ['burst-draw', 'group-hug', 'draw'],
    'Lightning Bolt': ['burn', 'removal'],
  };
  const tagsOf = (name: string) => tags[name] ?? [];
  const cards = [
    copy('Command Tower', { rarity: 'common', purchasePrice: 0.5 }),
    copy('Arcane Signet', { rarity: 'uncommon', purchasePrice: 0.6 }),
    copy('Secret Rendezvous', { rarity: 'uncommon', purchasePrice: 0.3 }),
    copy('Lightning Bolt', { rarity: 'uncommon', purchasePrice: 1 }),
    copy('Untagged Card', { rarity: 'common', purchasePrice: 0.1 }),
  ];
  const all = new Set(cards.map((c) => c.name));

  it('limited (the default) leaves Commander-only and politics cards out, counted apart', () => {
    const { names, hidden } = filterPool(cards, all, DEFAULT_POOL_FILTERS, tagsOf);
    expect(names).toEqual(['Lightning Bolt', 'Untagged Card']);
    expect(hidden.commanderOnly).toBe(2);
    expect(hidden.politics).toBe(1);
  });

  it('commander keeps them all', () => {
    const { names, hidden } = filterPool(
      cards,
      all,
      { ...DEFAULT_POOL_FILTERS, format: 'commander' },
      tagsOf
    );
    expect(names).toHaveLength(5);
    expect(hidden.commanderOnly).toBe(0);
    expect(hidden.politics).toBe(0);
  });

  it('ownership is judged before format, so a committed Signet counts as committed', () => {
    const { hidden } = filterPool(cards, new Set(['Lightning Bolt']), DEFAULT_POOL_FILTERS, tagsOf);
    expect(hidden.committed).toBe(4);
    expect(hidden.commanderOnly).toBe(0);
  });
});

// E1199: the build page counted 3,825 cards to draw from, then drew from 3,809.
describe('filterPool counts cards, not names', () => {
  it('counts a second name for one card, and a basic with an unfamiliar name, once', () => {
    const row = (name: string, oracleId: string, typeLine = 'Artifact') =>
      ({ name, oracleId, typeLine, rarity: 'common' }) as Parameters<typeof filterPool>[0][number];
    const { names, hidden } = filterPool(
      [
        row('Sol Ring', 'ring'),
        row('Sol Ring (other name)', 'ring'),
        row('Frozen Grove', 'snow', 'Basic Snow Land — Forest'),
      ],
      new Set(),
      { ...DEFAULT_POOL_FILTERS, source: 'all' }
    );
    expect(names).toEqual(['Sol Ring']);
    expect(hidden.sameCard).toBe(1);
    expect(hidden.basics).toBe(1);
  });
});
