import { describe, it, expect, vi, afterEach } from 'vitest';
import { BudgetTracker, EXHAUSTED_CAP } from './budgetTracker';
import type { ScryfallCard } from '@/deck-builder/types';

function makeCard(overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: 'id-1',
    oracle_id: 'oracle-1',
    name: 'Priced Card',
    cmc: 3,
    type_line: 'Creature',
    oracle_text: '',
    color_identity: [],
    keywords: [],
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
    ...overrides,
  };
}

afterEach(() => vi.restoreAllMocks());

describe('BudgetTracker.getEffectiveCap', () => {
  it('caps a single card at 15% of remaining budget when that is the binding rule', () => {
    // avg = 100/2 = 50, avg*8 = 400; 15% of 100 = 15 -> dynamic cap is 15
    const t = new BudgetTracker(100, 2);
    expect(t.getEffectiveCap(null)).toBeCloseTo(15);
  });

  it('caps at 8x the per-card average when that is the binding rule', () => {
    // many slots: avg = 100/50 = 2, avg*8 = 16; 15% of 100 = 15 -> min is 15
    // tighten so avg*8 binds: budget 10, 50 cards -> avg 0.2, avg*8 = 1.6; 15% = 1.5 -> 1.5 binds
    const t = new BudgetTracker(10, 50);
    expect(t.getEffectiveCap(null)).toBeCloseTo(1.5);
  });

  it('never exceeds the provided static max', () => {
    const t = new BudgetTracker(1000, 1);
    expect(t.getEffectiveCap(5)).toBe(5);
  });

  it('falls back to the static max once no slots remain', () => {
    const t = new BudgetTracker(100, 1);
    t.deductCard(makeCard({ prices: { usd: '10.00' } }));
    expect(t.getEffectiveCap(7)).toBe(7);
  });

  it('caps at an even share of the unspent budget (never $0, never uncapped) once must-includes blew it; a staple prices against the unspent budget shrunk by the hole', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    // 30-card budget deck, must-includes alone cost more than the budget —
    // remainingBudget goes negative and stays negative for every later pick.
    const t = new BudgetTracker(30, 40);
    t.deductMustIncludes([makeCard({ prices: { usd: '80.00' } })]);
    expect(t.remainingBudget).toBeLessThan(0);
    expect(t.getEffectiveCap(null)).toBeCloseTo(0.75);
    expect(t.getEffectiveCap(5)).toBeCloseTo(0.75);
    expect(t.getEffectiveCap(0.1)).toBe(0.1);
    // Unspent shape: min(15% of $30, 8 x $30/40) = $4.50, times 30 / (30 + 50).
    expect(t.getEffectiveCap(null, true)).toBeCloseTo(1.6875);
  });

  it('never drops below the bulk tier however deep the hole', () => {
    const tiny = new BudgetTracker(10, 99);
    tiny.remainingBudget = -100000;
    expect(tiny.getEffectiveCap(null)).toBe(EXHAUSTED_CAP);
    expect(tiny.getEffectiveCap(null, true)).toBe(EXHAUSTED_CAP);
    const t = new BudgetTracker(30, 40);
    t.remainingBudget = -100000;
    expect(t.getEffectiveCap(null)).toBeCloseTo(0.75);
  });

  // E566: the flat $0.25 cap priced these real cards out of $30-$40 builds.
  it.each([
    ['Chaos Warp (52% in Krenko)', 0.33, 30, 70],
    ['Spell Pierce (15% in Yuriko)', 0.31, 40, 70],
    ['Mana Leak (10% in Yuriko)', 0.28, 40, 70],
  ])('seats %s at $%s under an exhausted $%s tracker', (_name, price, budget, slots) => {
    const t = new BudgetTracker(budget, slots);
    t.remainingBudget = -1;
    expect(t.getEffectiveCap(null)).toBeGreaterThanOrEqual(price);
    expect(t.getEffectiveCap(null, true)).toBeGreaterThanOrEqual(price);
  });

  it('holds the nonbasic land picks to the cheapest viable price while in the red (kitchen-sink: Command Tower and shocks at $40)', () => {
    const t = new BudgetTracker(40, 70);
    t.remainingBudget = -20;
    t.planLandPhase(8, 0.35);
    expect(t.getEffectiveCap(null, true)).toBe(0.35);
    t.endLandPhase();
    expect(t.getEffectiveCap(null, true)).toBeGreaterThan(0.35);
  });

  it('lets a staple (Protean Hulk, $8.37, 46% in Meren) compete once a $100 build is in the red', () => {
    const t = new BudgetTracker(100, 70);
    t.remainingBudget = -1;
    expect(t.getEffectiveCap(null, true)).toBeGreaterThan(8.37);
  });
});

describe('BudgetTracker deductions', () => {
  it('deducts a card price and one slot', () => {
    const t = new BudgetTracker(100, 10);
    t.deductCard(makeCard({ prices: { usd: '12.50' } }));
    expect(t.remainingBudget).toBeCloseTo(87.5);
    expect(t.cardsRemaining).toBe(9);
  });

  it('ignores unparseable / missing prices but still consumes a slot', () => {
    const t = new BudgetTracker(100, 10);
    t.deductCard(makeCard({ prices: {} }));
    expect(t.remainingBudget).toBe(100);
    expect(t.cardsRemaining).toBe(9);
  });

  it('deductMustIncludes subtracts all costs and slots at once', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const t = new BudgetTracker(100, 10);
    t.deductMustIncludes([
      makeCard({ prices: { usd: '5.00' } }),
      makeCard({ prices: { usd: '15.00' } }),
    ]);
    expect(t.remainingBudget).toBeCloseTo(80);
    expect(t.cardsRemaining).toBe(8);
  });

  it('clamps cardsRemaining at zero', () => {
    const t = new BudgetTracker(100, 1);
    t.deductCard(makeCard({ prices: { usd: '1.00' } }));
    t.deductCard(makeCard({ prices: { usd: '1.00' } }));
    expect(t.cardsRemaining).toBe(0);
  });

  it('clone() deducts independently of the original, including a genuine 0 floor', () => {
    const t = new BudgetTracker(100, 1);
    t.deductCard(makeCard({ prices: { usd: '1.00' } })); // cardsRemaining -> 0
    const clone = t.clone();
    expect(clone.cardsRemaining).toBe(0); // constructor would have floored this to 1

    clone.deductCard(makeCard({ prices: { usd: '50.00' } }));
    expect(clone.remainingBudget).toBeCloseTo(49);
    expect(t.remainingBudget).toBeCloseTo(99); // original untouched
  });
});

describe('BudgetTracker.relaxedCap', () => {
  it("is the shortage fill's cap: five average slots, fixed while the budget is spent", () => {
    // E1061: the type passes leave slots for staples by this cap, so it has to
    // be the one the shortage fill seats under, and it must not fall as picks
    // spend (getEffectiveCap does).
    const t = new BudgetTracker(50, 69);
    expect(t.relaxedCap(null)).toBeCloseTo((50 / 69) * 5);
    t.deductCard(makeCard({ prices: { usd: '30.00' } }));
    expect(t.relaxedCap(null)).toBeCloseTo((50 / 69) * 5);
    expect(t.relaxedCap(1)).toBe(1);
  });
});
