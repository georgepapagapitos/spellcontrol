import { describe, it, expect } from 'vitest';
import type { HordeLogEntry } from '@spellcontrol/game-core';
import { heldDamageLine } from './held-line';

const hit = (n: number, seat: number): HordeLogEntry => ({ k: 'damage', n, seat, ts: 1 });
const players = [
  { seat: 0, name: 'Ana' },
  { seat: 1, name: 'Ben' },
];

describe('heldDamageLine', () => {
  it('gives the total and whose it is', () => {
    expect(heldDamageLine([hit(20, 0), hit(4, 1), hit(6, 1)], players, 1)).toBe(
      '30 damage waits for this reveal (Ana 20, you 10)'
    );
  });

  it('names one dealer without repeating the number', () => {
    expect(heldDamageLine([hit(7, 0)], players, 1)).toBe('7 damage waits for this reveal (Ana)');
    expect(heldDamageLine([hit(7, 1)], players, 1)).toBe('7 damage waits for this reveal (you)');
  });

  it('says nothing when nothing waits', () => {
    expect(heldDamageLine(undefined, players, 0)).toBeNull();
    expect(heldDamageLine([], players, 0)).toBeNull();
  });
});
