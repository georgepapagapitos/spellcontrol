import { describe, it, expect } from 'vitest';
import type { GameAction } from '@spellcontrol/game-core';
import { createRefusals } from './flush-queue';

const tap = (): GameAction => ({ type: 'life', seat: 0, delta: -1, actorSeat: 0 });

describe('createRefusals', () => {
  it('answers a dropped action before the flush ends, and the rest after it', async () => {
    const refusals = createRefusals();
    const [first, second] = [tap(), tap()];
    let end!: () => void;
    const flush = new Promise<void>((r) => (end = r));
    const answers: string[] = [];
    const a = refusals.answer([first], flush).then((ok) => answers.push(`first ${ok}`));
    const b = refusals.answer([second], flush).then((ok) => answers.push(`second ${ok}`));
    refusals.add([first]);
    await a;
    expect(answers).toEqual(['first false']);
    end();
    await b;
    expect(answers).toEqual(['first false', 'second true']);
  });
});
