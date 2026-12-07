// @vitest-environment node
//
// E1139: how a step of the whole-deck search picks among the moves it judged
// in full. The moves arrive in fast-estimate order, which leaves out the two
// simulated terms, so the first to clear its margin is not the best.
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { bestPick, pickKey, type JudgedMove, type Move } from './searchMoves';
import type { ConstraintViolation, ObjectiveDeck, ObjectiveScore } from './types';

const card = (name: string) => ({ name }) as ScryfallCard;
const deck: ObjectiveDeck = {
  commanders: [],
  cards: ['Silver Myr', 'Cryptic Command', 'Mystic Confluence'].map(card),
};
const score = (total: number, violations: ConstraintViolation[] = []) =>
  ({ total, violations }) as unknown as ObjectiveScore;
const pick = (inName: string, out: number, total: number, violations?: ConstraintViolation[]) => {
  const move: Move = { out: [out], in: [card(inName)], kind: 'improve', estimate: 0 };
  return { move, score: score(total, violations), key: pickKey(move, deck) } satisfies JudgedMove;
};

describe('bestPick', () => {
  it('takes the best full score, not the first move met', () => {
    const picks = [
      pick('Case of the Ransacked Lab', 0, 70.22),
      pick('Mana Drain', 1, 70.39),
      pick('Mana Drain', 2, 70.41),
    ];
    expect(picks[0].key).toBe('Case of the Ransacked Lab for Silver Myr');
    expect(bestPick(picks).key).toBe('Mana Drain for Mystic Confluence');
  });

  it('breaks a tie by name, whatever order the moves came in', () => {
    const a = pick('Mystical Tutor', 1, 70);
    const b = pick('Mystical Tutor', 2, 70);
    expect(bestPick([a, b]).key).toBe('Mystical Tutor for Cryptic Command');
    expect(bestPick([b, a]).key).toBe('Mystical Tutor for Cryptic Command');
  });

  it('ranks a deck that breaks less above a higher total, as compareScores does', () => {
    const broken = [
      { check: 'budget', magnitude: 1, cards: [] },
    ] as unknown as ConstraintViolation[];
    const picks = [pick('Mana Drain', 1, 80, broken), pick('Counterspell', 2, 70)];
    expect(bestPick(picks).key).toBe('Counterspell for Mystic Confluence');
  });

  it('with one pick, takes it: bestOf 1 is the old first-improvement rule', () => {
    const only = pick('Case of the Ransacked Lab', 0, 70.22);
    expect(bestPick([only])).toBe(only);
  });
});
