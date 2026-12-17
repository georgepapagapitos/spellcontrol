// @vitest-environment happy-dom
//
// A first pull that never answers (E1166). Before the stall timer, a GET
// /api/sync that hung kept `useAwaitingFirstPull` true, so every index page sat
// on its loader for good, and `retryAccountLoad` never settled either. These
// drive the real sync driver against a `pullSync` that never answers (the
// mock reports no headers, so the header limit is the one that fires).
import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/account/auth-api', () => ({
  pullSync: vi.fn(),
  pushSync: vi.fn(),
  clearCollectionSync: vi.fn(),
}));

import { pullSync, pushSync, type SyncPullPage } from '@/lib/account/auth-api';
import {
  _setAutoPushEnabledForTests,
  hasPullError,
  refreshNow,
  startSync,
  stopSyncAndWipeLocal,
  waitForPullQuiescent,
} from './';
import * as estore from './entity-store';
import * as queue from './mutation-queue';
import { PULL_HEADERS_TIMEOUT_MS } from './pull-page';
import { FirstPullState, useFirstPull } from '@/components/shared/AccountLoadError';
import { useAuth } from '@/store/auth';
import { useCollectionStore } from '@/store/collection';

const mockPull = pullSync as unknown as ReturnType<typeof vi.fn>;
const mockPush = pushSync as unknown as ReturnType<typeof vi.fn>;
const EMPTY: SyncPullPage = { rows: [], cursor: 0, hasMore: false };

/** A pull request the test answers by hand (or never). */
function deferredPull() {
  let answer!: (p: SyncPullPage) => void;
  const promise = new Promise<SyncPullPage>((r) => (answer = r));
  return { promise, answer };
}

/** What an index page renders for the account's decks. */
function DecksIndex() {
  const state = useFirstPull();
  return state ? <FirstPullState state={state} noun="decks" /> : <p>No decks yet.</p>;
}

/**
 * Let IndexedDB and the driver's awaits run while the fake clock stands still.
 * fake-indexeddb schedules on setImmediate, which stays real here.
 */
const tick = () =>
  act(async () => {
    await new Promise((r) => setImmediate(r));
    await vi.advanceTimersByTimeAsync(0);
  });
const settle = async () => {
  for (let i = 0; i < 20; i++) await tick();
};
async function until(check: () => boolean) {
  for (let i = 0; i < 2000 && !check(); i++) await tick();
  expect(check()).toBe(true);
}

beforeEach(async () => {
  _setAutoPushEnabledForTests(false);
  vi.clearAllMocks();
  estore._resetDbPromiseForTests();
  queue._resetDbPromiseForTests();
  localStorage.clear();
  await estore.wipeAll();
  await queue.clear();
  mockPush.mockResolvedValue({ applied: [], cursor: 0 });
  useAuth.setState({ status: 'authed' });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
  vi.useRealTimers();
  await stopSyncAndWipeLocal();
  _setAutoPushEnabledForTests(true);
});

describe('a first pull that never answers', () => {
  it('turns the loader into the first-pull error, and Retry recovers', async () => {
    const hung = deferredPull();
    mockPull.mockReturnValueOnce(hung.promise).mockResolvedValue(EMPTY);
    render(<DecksIndex />);
    const started = startSync('user-1');
    await until(() => mockPull.mock.calls.length > 0);
    expect(screen.getByRole('status').textContent).toBe('Loading your decks…');

    // Single flight: a focus or refresh while the page hangs starts no second request.
    void refreshNow();
    await settle();
    expect(mockPull).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(PULL_HEADERS_TIMEOUT_MS));
    await started;
    await waitForPullQuiescent();
    expect(hasPullError()).toBe(true);
    expect(screen.getByText("Couldn't load your decks.")).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await until(() => screen.queryByText('No decks yet.') !== null);
    expect(screen.getByText('No decks yet.')).toBeTruthy();
    expect(mockPull).toHaveBeenCalledTimes(2);
    expect(hasPullError()).toBe(false);
    hung.answer(EMPTY);
  });

  it('never applies a response that lands after the stall', async () => {
    localStorage.setItem('spellcontrol-sync-cursor', '3');
    const hung = deferredPull();
    mockPull.mockReturnValueOnce(hung.promise).mockResolvedValue({ ...EMPTY, cursor: 3 });
    const started = startSync('user-1');
    await until(() => mockPull.mock.calls.length > 0);
    await act(() => vi.advanceTimersByTimeAsync(PULL_HEADERS_TIMEOUT_MS));
    await started;
    expect(hasPullError()).toBe(true);

    hung.answer({
      rows: [{ kind: 'binder', id: 'late', data: { id: 'late' }, rev: 9, deletedAt: null }],
      cursor: 9,
      hasMore: false,
    });
    await settle();
    expect(await estore.getAllLive('binder')).toEqual([]);
    expect(localStorage.getItem('spellcontrol-sync-cursor')).toBe('3');
  });

  it('keeps the pages that landed and resumes from them', async () => {
    const hung = deferredPull();
    mockPull
      .mockResolvedValueOnce({
        rows: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1' }, rev: 4, deletedAt: null }],
        cursor: 4,
        hasMore: true,
      })
      .mockReturnValueOnce(hung.promise)
      .mockResolvedValue({ ...EMPTY, cursor: 4 });
    const started = startSync('user-1');
    await until(() => mockPull.mock.calls.length > 1);
    await act(() => vi.advanceTimersByTimeAsync(PULL_HEADERS_TIMEOUT_MS));
    await started;
    expect(hasPullError()).toBe(true);
    expect((await estore.getAllLive('binder')).map((r) => r.id)).toEqual(['b-1']);
    expect(localStorage.getItem('spellcontrol-sync-cursor')).toBe('4');
    // Page 1 reached the in-memory store too, before any resume: otherwise its
    // rows sit in IDB only and the pull never reads as settled.
    expect(useCollectionStore.getState().binders.map((b) => b.id)).toEqual(['b-1']);
    let quiet = false;
    void waitForPullQuiescent().then(() => (quiet = true));
    for (let i = 0; i < 50 && !quiet; i++) await act(() => vi.advanceTimersByTimeAsync(100));
    expect(quiet).toBe(true);
    expect(mockPull).toHaveBeenCalledTimes(2);

    const retry = refreshNow();
    await until(() => mockPull.mock.calls.length > 2);
    await retry;
    expect(mockPull.mock.calls[2][0]).toBe(4);
    expect(hasPullError()).toBe(false);
    hung.answer(EMPTY);
  });
});
