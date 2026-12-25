import { describe, it, expect } from 'vitest';
import { planUpgrades, type LandChange, type UpgradePlanContext } from './upgrade-plan';
import { withoutDismissed } from './dismissed-suggestions';
import type { Change } from './deck-change';

// The land margins (E1230), with the deck's reading of each land given.

const land = (name: string, inName = 'Mountain', extra: Partial<Change> = {}): Change => ({
  id: `lands:swap:${inName}→${name}`,
  type: 'swap',
  lane: 'lands',
  name,
  inName,
  role: 'land',
  typeLine: 'Land',
  deltaScore: 56,
  ownership: 'unowned',
  ...extra,
});
const cutRow = (name: string): Change => ({
  id: `cut:${name}`,
  type: 'cut',
  lane: 'upgrade',
  name,
  typeLine: 'Land',
});

/** One engine row (the dear land) carrying the cheaper ones for the same cut. */
function run(
  rows: { name: string; worth: number; price: number }[],
  budget: number,
  { cutWorth = 20, inName = 'Mountain' } = {}
) {
  const [first, ...rest] = rows;
  const move: LandChange = {
    ...land(first.name, inName),
    ...(rest.length > 0 && { landOptions: rest.map((r) => land(r.name, inName)) }),
  };
  const worth: Record<string, number> = { [inName]: cutWorth };
  for (const r of rows) worth[r.name] = r.worth;
  const ctx: UpgradePlanContext = {
    moves: [move],
    cuts: [cutRow(inName)],
    roleCounts: {},
    roleTargets: {},
    openSlots: 0,
    priceOf: (n) => rows.find((r) => r.name === n)?.price ?? null,
    raisesBracket: () => false,
    isGameChanger: () => false,
    gameChangerRoom: Infinity,
    ceiling: 5,
    basics: 10,
    landWorth: (n) => worth[n] ?? null,
  };
  const plan = planUpgrades(ctx, { budget, goal: 'any', ownedFree: true });
  return { plan, picks: plan.picks.map((p) => p.change.name) };
}

const dear = (worth: number, price: number) => ({ name: 'Dear', worth, price });
const cheap = (worth: number, price: number) => ({ name: 'Cheap', worth, price });

describe('the margin a dear land needs', () => {
  it.each([
    [39, ['Cheap']],
    [41, ['Dear']],
  ])('on a thrifty budget is a third of a full land (worth %i)', (worth, expected) => {
    expect(run([dear(worth + 0, 12), cheap(20, 1)], 50, { cutWorth: 0 }).picks).toEqual(expected);
  });

  it('shrinks in proportion to a larger budget', () => {
    const rows = [dear(50, 12), cheap(35, 1)];
    expect(run(rows, 50).picks).toEqual(['Cheap']);
    expect(run(rows, 100).picks).toEqual(['Dear']);
    expect(run(rows, 500).picks).toEqual(['Dear']);
  });

  it('never shrinks to nothing: a land doing the same job stays out', () => {
    expect(run([dear(40, 40), cheap(35, 1)], 500).picks).toEqual(['Cheap']);
  });

  it.each([
    // "Much cheaper" is at most a quarter of the dear land's price.
    [3.9, ['Cheap']],
    [4.1, ['Dear']],
  ])('counts a land at $%f against a $16 one', (price, expected) => {
    expect(run([dear(56, 16), cheap(50, price)], 50, { cutWorth: 0 }).picks).toEqual(expected);
  });

  it('on a large budget only a truly cheap land holds a dear one back', () => {
    // A $9 land is much cheaper than a $40 one on $50, not on $500.
    const rows = [dear(56, 40), cheap(54, 9)];
    expect(run(rows, 50, { cutWorth: 0 }).picks).toEqual(['Cheap']);
    expect(run(rows, 500, { cutWorth: 0 }).picks).toEqual(['Dear']);
  });

  it('puts in no land that reads worse than its cut, however cheap', () => {
    expect(run([dear(19, 1)], 50).picks).toEqual([]);
    expect(run([dear(21, 1)], 50).picks).toEqual(['Dear']);
    // Nor as the stand-in for a dearer one.
    expect(run([dear(21, 40), cheap(19, 1)], 50).picks).toEqual([]);
  });

  it('names the land it declined, and what it was measured against', () => {
    const { plan } = run([dear(56, 40), cheap(51, 1)], 500);
    expect(plan.leftOut).toMatchObject([
      { reason: 'land', cost: 40, against: { name: 'Cheap', cost: 1 }, better: true },
    ]);
    expect(plan.leftOut[0].change.name).toBe('Dear');
  });
});

describe('a land the player hid', () => {
  const row: LandChange = { ...land('Dear'), landOptions: [land('Cheap'), land('Other')] };
  const hidden = [{ name: 'Cheap', surface: 'coach' as never }];

  it('is not carried along as a stand-in', () => {
    const [kept] = withoutDismissed([row], hidden);
    expect(kept.landOptions?.map((c) => c.name)).toEqual(['Other']);
  });

  it('nor one the deck settings break', () => {
    const [kept] = withoutDismissed([row], undefined, (c) => c.name !== 'Other');
    expect(kept.landOptions?.map((c) => c.name)).toEqual(['Cheap']);
  });
});
