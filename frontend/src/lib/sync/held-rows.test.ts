import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { carryDerived, changedSinceHeld, clearHeld, heldRow, replaceHeld } from './held-rows';

type Card = {
  copyId: string;
  name: string;
  purchasePrice?: number;
  pricedAt?: number;
  notes?: string;
  allocation?: string;
};

const card = (copyId: string, over: Partial<Card> = {}): Card => ({
  copyId,
  name: 'Sol Ring',
  purchasePrice: 1,
  pricedAt: 1,
  ...over,
});
const byId = (c: Card) => c.copyId;
/** What a price refresh does: every row replaced, its content unchanged. */
const repriced = (cards: Card[]) => cards.map((c) => ({ ...c, purchasePrice: 2, pricedAt: 2 }));
const hold = (cards: Card[]) =>
  replaceHeld(
    'card',
    cards.map((c) => [c.copyId, c])
  );

beforeEach(clearHeld);
afterEach(() => vi.restoreAllMocks());

describe('changedSinceHeld after a price refresh', () => {
  it('compares each replaced row once, then not again', () => {
    const cards = Array.from({ length: 50 }, (_, i) => card(`c${i}`));
    hold(cards);
    const next = repriced(cards);
    const stringify = vi.spyOn(JSON, 'stringify');

    expect(changedSinceHeld('card', next, byId)).toEqual([]);
    expect(stringify.mock.calls.length).toBeGreaterThan(0);
    stringify.mockClear();

    expect(changedSinceHeld('card', next, byId)).toEqual([]);
    expect(stringify).not.toHaveBeenCalled();
    expect(heldRow('card', 'c7')?.row).toBe(next[7]);
  });

  it('a later edit still starts from the content the tab held', () => {
    const [a] = [card('a')];
    hold([a]);
    const [priced] = repriced([a]);
    changedSinceHeld('card', [priced], byId);
    const edited = { ...priced, notes: 'signed' };

    const [change] = changedSinceHeld('card', [edited], byId);
    expect(change).toMatchObject({ id: 'a', row: edited, derivedFrom: undefined });
    expect(change.base).toBe(priced);
  });

  it('leaves a row with a derived write waiting exactly as it was', () => {
    const a = card('a');
    hold([a]);
    const derived = { ...a, allocation: 'deck-1' };
    carryDerived('card', [a], [derived]);

    const [change] = changedSinceHeld('card', repriced([derived]), byId);
    expect(change.derivedFrom).toBe(a);
  });
});
