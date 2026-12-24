// @vitest-environment happy-dom
// A run whose card lookups didn't finish was saved as a finished analysis and
// reused for good: 0 of 30 suggestions priced, "Nothing to coach" under a price
// cap, unchanged after reloads until a card or the target bracket changed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useState } from 'react';
import type { Deck } from '@/store/decks';

vi.mock('@/deck-builder/services/deckBuilder/commanderDeckAnalysis', () => ({
  analyzeCommanderDeck: vi.fn(),
  detectCombosForAnalysis: vi.fn(async () => []),
}));
const cache = vi.hoisted(() => new Map<string, unknown>());
vi.mock('./deck-analysis-cache', () => ({
  readCachedAnalysis: vi.fn(async (id: string) => cache.get(id) ?? null),
  writeCachedAnalysis: vi.fn((id: string, a: unknown) => void cache.set(id, a)),
}));
const writes = vi.hoisted(() => [] as boolean[]);

import { analyzeCommanderDeck } from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import { isApplyingAnalysis } from '@/lib/sync/applying-analysis';
import { readCachedAnalysis } from './deck-analysis-cache';
import { useCommanderBracketAnalysis } from './use-commander-bracket-analysis';

const result = (grade: string, over: object = {}) => ({
  deckGrade: { letter: grade, headline: grade },
  bracketEstimation: { bracket: 3 },
  ...over,
});
const partial = (settled: Promise<unknown> = Promise.resolve()) =>
  result('C', { partial: true, settled });

const base = {
  id: 'd1',
  source: 'manual',
  commander: { name: 'Boss' },
  partnerCommander: null,
  cards: [{ card: { name: 'Sol Ring' } }],
} as unknown as Deck;

/** The hook over a deck that keeps what the hook writes to it, as the store does. */
function mount(initial: Deck = base) {
  return renderHook(() => {
    const [deck, setDeck] = useState(initial);
    const hook = useCommanderBracketAnalysis({
      deck,
      comboData: null,
      combosLoading: false,
      formatMainboardSize: 99,
      mainboardTarget: 99,
      hasCommander: true,
      colorIdentity: ['R'],
      updateDeck: (_id, updates) => {
        writes.push(isApplyingAnalysis());
        setDeck((d) => ({ ...d, ...updates }));
      },
    });
    return { deck, hook };
  });
}

// One act per step, so React renders (and arms the next timer) along the way.
async function wait(ms: number) {
  const step = Math.max(500, Math.floor(ms / 60));
  for (let t = 0; t < ms; t += step) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(step, ms - t));
    });
  }
}
const runs = () => vi.mocked(analyzeCommanderDeck).mock.calls.length;
const answer = (value: unknown) =>
  vi.mocked(analyzeCommanderDeck).mockResolvedValue(value as never);

beforeEach(() => {
  vi.useFakeTimers();
  cache.clear();
  localStorage.clear();
  writes.length = 0;
  vi.mocked(analyzeCommanderDeck).mockReset();
});
afterEach(() => vi.useRealTimers());

describe('useCommanderBracketAnalysis: a partial result', () => {
  it('is marked, and runs once more after the cut-off lookups end', async () => {
    let end = () => {};
    vi.mocked(analyzeCommanderDeck)
      .mockResolvedValueOnce(partial(new Promise<void>((r) => (end = r))) as never)
      .mockResolvedValueOnce(result('A') as never);
    const { result: r } = mount();
    await wait(600);
    expect(r.current.deck.gradeBracketSignature).toMatch(/#partial$/);
    await wait(120_000);
    expect(runs()).toBe(1); // the lookups are still going
    end();
    await wait(6_000);
    expect(runs()).toBe(2);
    expect(r.current.deck.deckGrade?.letter).toBe('A');
    expect(r.current.deck.gradeBracketSignature).not.toMatch(/#partial$/);
    await wait(3_600_000);
    expect(runs()).toBe(2);
  });

  it('never loops on lookups that keep failing, and backs off across visits', async () => {
    answer(partial());
    let saved = base;
    const visit = async () => {
      const view = mount(saved);
      await wait(60_000);
      saved = view.result.current.deck;
      view.unmount();
    };
    const counts: number[] = [];
    for (const later of [0, 0, 0, 5 * 60_000, 5 * 60_000, 5 * 60_000, 60 * 60_000]) {
      await wait(later);
      await visit();
      counts.push(runs());
    }
    // The first visit runs twice; the next runs once; then 5 minutes apart,
    // then an hour apart.
    expect(counts).toEqual([2, 3, 3, 4, 5, 5, 6]);
  });

  it('keeps to the backoff when the cache restore is slower than the debounce', async () => {
    answer(partial());
    let saved = base;
    for (let i = 0; i < 2; i++) {
      const view = mount(saved);
      await wait(60_000);
      saved = view.result.current.deck;
      view.unmount();
    }
    expect(runs()).toBe(3);
    // A reload: nothing on the deck, and the restore answers late.
    vi.mocked(readCachedAnalysis).mockImplementationOnce(
      () => new Promise((r) => setTimeout(() => r((cache.get('d1') as never) ?? null), 5_000))
    );
    const { result: r } = mount(base);
    await wait(30_000);
    expect(runs()).toBe(3);
    expect(r.current.deck.gradeBracketSignature).toMatch(/#partial$/);
  });

  it('runs again on demand, whatever the backoff says', async () => {
    answer(partial());
    const { result: r } = mount();
    await wait(60_000);
    act(() => r.current.hook.retry());
    await wait(600);
    expect(runs()).toBe(3);
  });

  it('is replaced by the finished analysis this device holds, not run over it', async () => {
    // Another device's partial row arrives over a finished one.
    answer(result('A'));
    const first = mount();
    await wait(600);
    const finished = first.result.current.deck.gradeBracketSignature!;
    first.unmount();
    const { result: r } = mount({ ...base, gradeBracketSignature: `${finished}#partial` });
    await wait(10_000);
    expect(runs()).toBe(1);
    expect(r.current.deck.gradeBracketSignature).toBe(finished);
    expect(r.current.deck.deckGrade?.letter).toBe('A');
  });

  it('never overwrites a finished analysis of the same content', async () => {
    answer(result('A'));
    const first = mount();
    await wait(600);
    const finished = first.result.current.deck.gradeBracketSignature!;
    first.unmount();
    // A stale signature on the deck (an older row pulled in) runs again.
    answer(partial());
    const { result: r } = mount({ ...base, gradeBracketSignature: 'older' });
    await wait(60_000);
    expect(r.current.deck.gradeBracketSignature).toBe(finished);
    expect((cache.get('d1') as Deck).gradeBracketSignature).toBe(finished);
    expect(runs()).toBe(2);
  });

  it('writes every result as analysis, so a re-run alone pushes nothing', async () => {
    vi.mocked(analyzeCommanderDeck)
      .mockResolvedValueOnce(partial() as never)
      .mockResolvedValueOnce(result('A') as never);
    mount();
    await wait(10_000);
    expect(writes).toEqual([true, true]);
  });

  it('leaves a finished analysis alone', async () => {
    answer(result('A'));
    const { result: r } = mount();
    await wait(3_600_000);
    expect(runs()).toBe(1);
    expect(r.current.deck.gradeBracketSignature).not.toMatch(/#/);
  });
});

describe('useCommanderBracketAnalysis: coming back online', () => {
  const online = () => act(() => void window.dispatchEvent(new Event('online')));

  // 20 events gave 20 runs, 8 at once, whatever the backoff said.
  it('runs one at a time and keeps to the backoff', async () => {
    let end: (v: unknown) => void = () => {};
    answer(partial());
    mount();
    await wait(60_000);
    expect(runs()).toBe(2);
    vi.mocked(analyzeCommanderDeck).mockImplementation(
      () => new Promise((r) => (end = r)) as never
    );
    const burst = async () => {
      for (let i = 0; i < 20; i++) {
        online();
        await wait(1_000);
      }
    };
    await burst();
    expect(runs()).toBe(3); // one, still going
    end(partial());
    await wait(30_000);
    await burst();
    expect(runs()).toBe(3); // three partial runs: waiting out the backoff
    await wait(5 * 60_000);
    await burst();
    expect(runs()).toBe(4);
  });

  it('says a retry is being answered until it is', async () => {
    answer(partial());
    const { result: r } = mount();
    await wait(60_000);
    let end: (v: unknown) => void = () => {};
    vi.mocked(analyzeCommanderDeck).mockImplementation(
      () => new Promise((done) => (end = done)) as never
    );
    act(() => r.current.hook.retry());
    await wait(2_000);
    expect(r.current.hook.retrying).toBe(true);
    end(result('A'));
    await wait(2_000);
    expect(r.current.hook.retrying).toBe(false);
  });
});
