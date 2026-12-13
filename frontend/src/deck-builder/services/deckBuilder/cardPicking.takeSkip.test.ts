// E1116: each place a type pass passes over a candidate records the cause there,
// and nowhere else: a scan that seats nothing records none.
import { describe, it, expect } from 'vitest';
import { pickFromPrefetchedWithCurve, type RoleCapConfig } from './cardPicking';
import type { BudgetTracker } from './budgetTracker';
import type { EDHRECCard, ScryfallCard } from '@/deck-builder/types';
import type { TakeCause } from './deckGeneration/anotherTake';

const ec = (name: string, inclusion: number, synergy = 0): EDHRECCard => ({
  name,
  sanitized: name,
  primary_type: 'Instant',
  inclusion,
  synergy,
  num_decks: 100,
});
const sc = (name: string, usd = '0.10'): ScryfallCard => ({
  id: name,
  oracle_id: name,
  name,
  cmc: 2,
  type_line: 'Instant',
  oracle_text: '',
  color_identity: ['U'],
  keywords: [],
  rarity: 'common',
  set: 'tst',
  set_name: 'Test',
  prices: { usd },
  legalities: { commander: 'legal' },
});

interface Pass {
  pool: EDHRECCard[];
  count?: number;
  prices?: Record<string, string>;
  curve?: { targets: Record<number, number>; counts: Record<number, number>; strict?: boolean };
  maxCardPrice?: number | null;
  budgetCap?: number;
  gameChangers?: string[];
  owned?: string[];
  roles?: Record<string, 'removal'>;
  allowed?: (card: ScryfallCard) => boolean;
  demoted?: string[];
}

/** One type pass, in the live argument order (typePassPick.ts); the causes it records. */
function causes(p: Pass): Map<string, TakeCause> {
  const recorded = new Map<string, TakeCause>();
  const cardMap = new Map(p.pool.map((c) => [c.name, sc(c.name, p.prices?.[c.name])]));
  const tracker = p.budgetCap
    ? ({ getEffectiveCap: () => p.budgetCap, deductCard: () => {} } as unknown as BudgetTracker)
    : null;
  const roleCap: RoleCapConfig | undefined = p.roles && {
    cardRoleMap: new Map(Object.entries(p.roles)),
    roleTargets: { ramp: 10, removal: 1, boardwipe: 3, cardDraw: 10 },
    currentRoleCounts: { ramp: 0, removal: 10, boardwipe: 0, cardDraw: 0 },
    overflowCounts: {},
  };
  pickFromPrefetchedWithCurve(
    p.pool,
    cardMap,
    p.count ?? 1,
    new Set<string>(),
    ['U'],
    p.curve?.targets ?? { 2: 20 },
    p.curve?.counts ?? {},
    new Set(),
    'Instant',
    p.maxCardPrice ?? null,
    p.gameChangers ? 0 : Infinity,
    { value: 0 },
    null,
    null,
    tracker,
    p.owned && new Set(p.owned),
    undefined,
    'USD',
    new Set(p.gameChangers ?? []),
    false,
    !!p.curve?.strict,
    p.owned ? 'partial' : 'full',
    100,
    false,
    false,
    undefined,
    p.allowed,
    undefined,
    roleCap,
    false,
    undefined,
    undefined,
    0.5,
    undefined,
    undefined,
    undefined,
    false,
    false,
    new Set(p.demoted ?? []),
    (name, cause) => recorded.set(name, cause)
  );
  return recorded;
}

describe('the picker records why it passed over a candidate, where it did', () => {
  it('bracket: the Game Changer limit is reached', () => {
    expect(causes({ pool: [ec('X', 30)], gameChangers: ['X'] }).get('X')).toBe('bracket');
  });

  it('quota: the unowned share is full', () => {
    expect(causes({ pool: [ec('X', 30)], owned: [] }).get('X')).toBe('quota');
  });

  it('role: its role is past the cap, and a pick of another role fills the pass', () => {
    const pool = [ec('X', 30), ec('A', 20)];
    expect(causes({ pool, roles: { X: 'removal' } }).get('X')).toBe('role');
  });

  it('budget: the budget pace prices it out, under the card cap', () => {
    const pool = [ec('X', 30), ec('A', 20)];
    expect(causes({ pool, prices: { X: '5.00' }, budgetCap: 1 }).get('X')).toBe('budget');
  });

  it('settings, not budget: over the static card cap', () => {
    const pool = [ec('X', 30), ec('A', 20)];
    expect(causes({ pool, prices: { X: '5.00' }, maxCardPrice: 1 }).get('X')).toBe('settings');
  });

  it('support: the dependency gate turns it away', () => {
    const pool = [ec('X', 30), ec('A', 20)];
    expect(causes({ pool, allowed: (c) => c.name !== 'X' }).get('X')).toBe('support');
  });

  it('curve: its mana value is full, with targets the player set', () => {
    const curve = { targets: { 2: 1 }, counts: { 2: 2 }, strict: true };
    expect(causes({ pool: [ec('X', 30)], curve }).get('X')).toBe('curve');
  });

  it('curve: its mana value is full, and it is no staple or theme card', () => {
    const curve = { targets: { 2: 1 }, counts: { 2: 2 } };
    expect(causes({ pool: [ec('X', 30)], curve }).get('X')).toBe('curve');
  });

  it('full: the pass filled before reaching it', () => {
    expect(causes({ pool: [ec('A', 30), ec('X', 20)] }).get('X')).toBe('full');
  });

  it('records nothing for a seated card', () => {
    expect(causes({ pool: [ec('X', 30)] }).has('X')).toBe(false);
  });

  it("records nothing from the take's role scan: an unreached card is only full", () => {
    // The scan for the demoted card's role reads the gates for every candidate;
    // X never reaches the pick loop, so the budget never turned it away there.
    const pool = [ec('A', 30), ec('X', 20), ec('D', 10)];
    const got = causes({ pool, prices: { X: '5.00' }, budgetCap: 1, demoted: ['D'] });
    expect(got.get('X')).toBe('full');
  });
});
