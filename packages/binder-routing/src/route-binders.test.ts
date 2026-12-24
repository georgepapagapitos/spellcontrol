import { describe, expect, it } from 'vitest';
import { materializeBinders, routeBinders } from './materialize.js';
import { printingFinishKey } from './sorting.js';
import type { BinderDef, EnrichedCard } from './types.js';

/** `routeBinders` skips sorting and pagination, never a routing decision: on
 *  random collections and binders it must hold exactly the copies the full
 *  layout shows in each binder. Seeded, so a failure replays. */
function random(seed: number) {
  let s = seed;
  const next = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]) => xs[int(xs.length)];
  const some = <T>(xs: readonly T[], p: number) => xs.filter(() => next() < p);
  const chance = (p: number) => next() < p;
  return { int, pick, some, chance };
}

function scenario(seed: number) {
  const r = random(seed);
  const cards = Array.from({ length: r.int(60) }, (_, i) => {
    const name = r.pick(['Sol Ring', 'Opt', 'Forest', 'Delver // Aberration', 'Fire // Ice']);
    const finish = r.pick(['nonfoil', 'foil'] as const);
    return {
      // Now and then two cards share an id, as a bad import can.
      copyId: `c${r.chance(0.05) ? 0 : i}`,
      name,
      oracleId: r.chance(0.9) ? `o-${name}` : undefined,
      scryfallId: `sf-${name}-${r.int(3)}`,
      setCode: r.pick(['aaa', 'bbb']),
      collectorNumber: String(r.int(5)),
      rarity: r.pick(['common', 'rare']),
      finish,
      foil: finish === 'foil',
      typeLine: r.pick(['Instant', 'Artifact', 'Basic Land', 'Creature']),
      cmc: r.int(5),
      purchasePrice: r.pick([0, 0.5, 4.6, 4.8, 5, 5.2, 20]),
    } as unknown as EnrichedCard;
  });
  const ids = cards.map((c) => c.copyId);
  const filters = [
    {},
    { priceMin: 5 },
    { priceMax: 5 },
    { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
    { finishes: { chips: [{ value: 'foil', negate: false }], joiners: [] } },
    { cmcMin: 3 },
    { nameContains: 'o' },
  ];
  const binders = Array.from({ length: r.int(5) }, (_, i) => {
    const groups = r.chance(0.1)
      ? []
      : Array.from({ length: 1 + r.int(2) }, () => ({ filter: r.pick(filters) }));
    return {
      id: `b${i}`,
      name: `b${i}`,
      position: r.int(10),
      filterGroups: groups,
      sorts: r.chance(0.5) ? [{ field: r.pick(['name', 'price', 'color']), dir: 'asc' }] : [],
      pocketSize: r.pick([null, 4, 9]),
      doubleSided: false,
      fixedCapacity: null,
      mode: r.chance(0.15) ? 'manual' : undefined,
      sectionMode: r.chance(0.2) ? 'group' : undefined,
      packSections: r.pick([undefined, true, 'continuous'] as const),
      pageBreakDepth: r.pick([undefined, 2]),
      pinnedCopyIds: r.some(ids, 0.08),
      excludedCopyIds: r.some(ids, 0.08),
      manualOrder: r.chance(0.15) ? r.some(ids, 0.3) : undefined,
      keepPrintingsTogether: r.chance(0.3),
      hideDeckAllocated: r.pick([undefined, true, false]),
      lastReviewedSnapshot: r.chance(0.4)
        ? { keys: r.some(cards, 0.3).map(printingFinishKey) }
        : undefined,
    } as unknown as BinderDef;
  });
  return { cards, binders, allocated: new Set(r.some(ids, 0.2)) };
}

describe('routeBinders', () => {
  it('holds exactly what the full layout shows, binder by binder', () => {
    let filed = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const { cards, binders, allocated } = scenario(seed);
      const full = materializeBinders(cards, binders, {
        search: '',
        allocatedCopyIds: allocated,
      }).binders;
      const routed = routeBinders(cards, binders, allocated);
      const ids = (list: readonly EnrichedCard[]) => [...new Set(list.map((c) => c.copyId))].sort();
      expect(
        routed.map((b) => [b.def.id, ids(b.cards)]),
        `seed ${seed}`
      ).toEqual(full.map((b) => [b.def.id, ids(b.sections.flatMap((s) => s.cards))]));
      filed += full.reduce((n, b) => n + b.totalCards, 0);
    }
    // The scenarios must actually file cards, or the test proves nothing.
    expect(filed).toBeGreaterThan(5000);
  });
});
