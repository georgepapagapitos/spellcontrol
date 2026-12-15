import { describe, it, expect, vi } from 'vitest';

// bracketEstimator.ts pulls these from the tagger — mock so the reconciliation
// tests below only exercise Game Changer classification, not tagger data.
vi.mock('@/deck-builder/services/tagger/client', () => ({
  hasTag: vi.fn().mockReturnValue(false),
  isMassLandDenial: vi.fn().mockReturnValue(false),
  isExtraTurn: vi.fn().mockReturnValue(false),
  getCardRole: vi.fn().mockReturnValue(null),
}));

import { bracketCeilings, ceilingsAreOpen, BracketGuard } from './bracketGuard';
import { estimateBracket, isGameChangerCard } from './bracketEstimator';

describe('bracketCeilings', () => {
  it('is open (all Infinity) when no bracket is targeted', () => {
    expect(ceilingsAreOpen(bracketCeilings(undefined))).toBe(true);
    expect(ceilingsAreOpen(bracketCeilings('all'))).toBe(true);
  });

  // E1153: the ceilings follow the December 2026 floors: Game Changers 3/6
  // at Brackets 3/4, fast mana Game Changers none below 4 and three at 4,
  // mass land denial only at 5, and one extra-turn card through Bracket 3.
  it('caps each floor signal tighter as the target bracket lowers', () => {
    expect(bracketCeilings(2)).toEqual({
      gameChangers: 0,
      fastManaGameChangers: 0,
      massLandDenial: 0,
      extraTurns: 1,
      stax: 2,
    });
    expect(bracketCeilings(3)).toEqual({
      gameChangers: 3,
      fastManaGameChangers: 0,
      massLandDenial: 0,
      extraTurns: 1,
      stax: 4,
    });
    expect(bracketCeilings(4)).toEqual({
      gameChangers: 6,
      fastManaGameChangers: 3,
      massLandDenial: 0,
      extraTurns: Infinity,
      stax: Infinity,
    });
    // Bracket 1 behaves like the lowest band.
    expect(bracketCeilings(1)).toEqual(bracketCeilings(2));
  });

  it('binds at bracket 4 and not at bracket 5', () => {
    expect(ceilingsAreOpen(bracketCeilings(4))).toBe(false);
    expect(ceilingsAreOpen(bracketCeilings(5))).toBe(true);
  });
});

describe('BracketGuard', () => {
  it('counts a fast mana Game Changer under both of its ceilings', () => {
    const gcs = new Set([
      'Mana Vault',
      'Ancient Tomb',
      'Grim Monolith',
      'Mox Diamond',
      'Cyclonic Rift',
    ]);
    const b3 = new BracketGuard(bracketCeilings(3), gcs);
    // None at Bracket 3, even with Game Changer room left.
    expect(b3.exceedsCeiling('Mana Vault')).toBe(true);
    expect(b3.exceedsCeiling('Cyclonic Rift')).toBe(false);
    expect(b3.category('Mana Vault')).toBe('fastManaGameChangers');

    const b4 = new BracketGuard(bracketCeilings(4), gcs);
    for (const n of ['Mana Vault', 'Ancient Tomb', 'Grim Monolith']) b4.record(n);
    // A fourth fast mana one would floor the deck at 5.
    expect(b4.exceedsCeiling('Mox Diamond')).toBe(true);
    // The three also count as Game Changers: three more fit under six.
    expect(b4.exceedsCeiling('Cyclonic Rift')).toBe(false);
    expect(b4.categories('Mana Vault')).toEqual(['fastManaGameChangers', 'gameChangers']);
  });

  it('blocks a seventh Game Changer at bracket 4', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const guard = new BracketGuard(bracketCeilings(4), new Set(names));
    for (const n of names.slice(0, 6)) guard.record(n);
    expect(guard.exceedsCeiling('G')).toBe(true);
  });

  it('blocks a game changer only once the bracket-3 ceiling (3) is reached', () => {
    const guard = new BracketGuard(bracketCeilings(3), new Set(['A', 'B', 'C', 'D']));
    expect(guard.exceedsCeiling('A')).toBe(false); // 0 < 3
    guard.record('A');
    guard.record('B');
    guard.record('C'); // count now 3
    expect(guard.exceedsCeiling('D')).toBe(true); // 3 >= 3
  });

  it('blocks every game changer at bracket 2 (ceiling 0)', () => {
    const guard = new BracketGuard(bracketCeilings(2), new Set(['Mana Crypt']));
    expect(guard.exceedsCeiling('Mana Crypt')).toBe(true); // 0 >= 0, nothing recorded
  });

  it('counts stax pieces via the hardcoded set, no tagger data needed', () => {
    const guard = new BracketGuard(bracketCeilings(2), new Set()); // stax ceiling 2
    expect(guard.exceedsCeiling('Winter Orb')).toBe(false);
    guard.record('Winter Orb');
    guard.record('Static Orb'); // both real STAX_PIECES → count now 2
    expect(guard.exceedsCeiling('Stasis')).toBe(true); // 2 >= 2
  });

  it('never blocks an unremarkable card', () => {
    const guard = new BracketGuard(bracketCeilings(2), new Set());
    expect(guard.exceedsCeiling('Llanowar Elves')).toBe(false);
    guard.record('Llanowar Elves');
    expect(guard.exceedsCeiling('Llanowar Elves')).toBe(false);
  });

  it('clone() copies counts so far without linking to the original', () => {
    const guard = new BracketGuard(bracketCeilings(3), new Set(['A', 'B', 'C', 'D']));
    guard.record('A');
    guard.record('B');
    const clone = guard.clone();
    expect(clone.exceedsCeiling('C')).toBe(false); // 2 < 3, matches the original so far

    clone.record('C'); // clone now at 3 — the original must be untouched
    expect(clone.exceedsCeiling('D')).toBe(true);
    expect(guard.exceedsCeiling('D')).toBe(false);
  });
});

describe('GC-list reconciliation (E104)', () => {
  // BracketGuard.category() and estimateBracket's own counting loop both key
  // off isGameChangerCard() now (a thin shared wrapper, not two separately
  // inlined `.has()` checks) — pin that they agree given the SAME Set,
  // whether the name is in it or not.
  it('BracketGuard and estimateBracket agree a real Game Changer counts', () => {
    const gcNames = new Set(['The One Ring']);
    expect(isGameChangerCard('The One Ring', gcNames)).toBe(true);

    const guard = new BracketGuard(bracketCeilings(2), gcNames);
    expect(guard.exceedsCeiling('The One Ring')).toBe(true); // ceiling 0 at bracket <= 2

    const estimation = estimateBracket(
      ['The One Ring'],
      undefined,
      3,
      undefined,
      undefined,
      gcNames
    );
    expect(estimation.breakdown.gameChangerCount).toBe(1);
    expect(estimation.breakdown.gameChangerNames).toEqual(['The One Ring']);
  });

  it('BracketGuard and estimateBracket agree a non-member never counts', () => {
    const gcNames = new Set(['The One Ring']);
    expect(isGameChangerCard('Llanowar Elves', gcNames)).toBe(false);

    const guard = new BracketGuard(bracketCeilings(2), gcNames);
    expect(guard.exceedsCeiling('Llanowar Elves')).toBe(false);

    const estimation = estimateBracket(
      ['Llanowar Elves'],
      undefined,
      3,
      undefined,
      undefined,
      gcNames
    );
    expect(estimation.breakdown.gameChangerCount).toBe(0);
  });
});
