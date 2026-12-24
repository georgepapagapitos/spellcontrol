// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useCardFactsReady } from './use-card-facts-ready';

const load = vi.fn(async () => false);
vi.mock('@/deck-builder/services/cardFacts', () => ({
  hasCardFacts: () => false,
  loadCardFacts: () => load(),
}));

const tagger = { loaded: true };
vi.mock('@/deck-builder/services/tagger/client', () => ({
  hasTaggerData: () => tagger.loaded,
  loadTaggerData: async () => null,
}));

describe('useCardFactsReady', () => {
  it('waits on the tagger too: without it every role counts 0', async () => {
    tagger.loaded = false;
    load.mockResolvedValueOnce(true);
    const { result } = renderHook(() => useCardFactsReady(true, true));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.ready).toBe(false);
    tagger.loaded = true;
    load.mockClear();
  });

  it('says a failed load, loads again on retry, and keeps one object per state', async () => {
    const { result, rerender } = renderHook(() => useCardFactsReady());
    await waitFor(() => expect(result.current.failed).toBe(true));
    const failed = result.current;
    rerender();
    expect(result.current).toBe(failed);

    load.mockResolvedValueOnce(true);
    result.current.retry();
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.failed).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
