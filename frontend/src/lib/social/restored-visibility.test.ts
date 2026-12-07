import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const findRestorable = vi.fn();
const republishRestorable = vi.fn();
vi.mock('./publications-client', () => ({
  findRestorable: (...a: unknown[]) => findRestorable(...a),
  republishRestorable: (...a: unknown[]) => republishRestorable(...a),
}));
const writeThroughSettled = vi.fn(async () => {});
const flushSync = vi.fn(async () => {});
vi.mock('@/lib/sync', () => ({
  writeThroughSettled: () => writeThroughSettled(),
  flushSync: () => flushSync(),
}));
let owner: string | null = 'user-1';
vi.mock('@/lib/sync/settled-owner', () => ({ settledOwner: () => owner }));
const warn = vi.fn();
vi.mock('@/lib/util/logger', () => ({ logger: { warn: (...a: unknown[]) => warn(...a) } }));

import { noticeRestoredPrivate } from './restored-visibility';
import { useToastsStore } from '@/store/toasts';

const toasts = () => useToastsStore.getState().toasts;
const binders = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `b-${i + 1}`, name: `Binder ${i + 1}` }));
/** The server answers with the ids it was asked about, unless told otherwise. */
const echo = (_kind: string, ids: string[]) => Promise.resolve(ids);

beforeEach(() => {
  owner = 'user-1';
  findRestorable.mockReset().mockImplementation(echo);
  republishRestorable.mockReset().mockImplementation(echo);
  writeThroughSettled.mockClear();
  flushSync.mockClear();
  warn.mockClear();
  useToastsStore.setState({ toasts: [] });
});
afterEach(() => vi.unstubAllGlobals());

describe('noticeRestoredPrivate', () => {
  it('one binder: one request, then "Restored as private." whose action publishes it', async () => {
    await noticeRestoredPrivate('binder', binders(1));

    expect(findRestorable).toHaveBeenCalledTimes(1);
    expect(findRestorable).toHaveBeenCalledWith('binder', ['b-1']);
    // The delete's write-through lands first; nothing is re-sent (no logout flush).
    expect(writeThroughSettled.mock.invocationCallOrder[0]).toBeLessThan(
      findRestorable.mock.invocationCallOrder[0]
    );
    expect(flushSync).not.toHaveBeenCalled();
    expect(toasts()).toHaveLength(1);
    const t = toasts()[0];
    expect(t).toMatchObject({ message: 'Restored as private.', tone: 'info' });
    expect(t.actionLabel).toBe('Make public');

    t.onAction!();
    await vi.waitFor(() => expect(republishRestorable).toHaveBeenCalledWith('binder', ['b-1']));
    await vi.waitFor(() =>
      expect(toasts().some((x) => x.message === 'Made Binder 1 public')).toBe(true)
    );
    expect(toasts().find((x) => x.message === 'Made Binder 1 public')?.tone).toBe('success');
  });

  it('Make public waits for the Undo restore push to land before it publishes', async () => {
    await noticeRestoredPrivate('binder', binders(1));
    let landed!: () => void;
    writeThroughSettled
      .mockClear()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (landed = resolve)));
    toasts()[0].onAction!();
    await vi.waitFor(() => expect(writeThroughSettled).toHaveBeenCalledTimes(1));
    // The restore push is still in flight: nothing is sent yet.
    await new Promise((r) => setTimeout(r, 20));
    expect(republishRestorable).not.toHaveBeenCalled();
    landed();
    await vi.waitFor(() => expect(republishRestorable).toHaveBeenCalledWith('binder', ['b-1']));
    await vi.waitFor(() =>
      expect(toasts().some((x) => x.message === 'Made Binder 1 public')).toBe(true)
    );
  });

  it('forty binders: still one lookup and one publish, and the copy names the kind', async () => {
    await noticeRestoredPrivate('binder', binders(40));
    expect(findRestorable).toHaveBeenCalledTimes(1);
    expect(findRestorable.mock.calls[0][1]).toHaveLength(40);
    const t = toasts()[0];
    expect(t.message).toBe('Restored 40 binders as private.');
    t.onAction!();
    await vi.waitFor(() =>
      expect(toasts().some((x) => x.message === 'Made 40 binders public')).toBe(true)
    );
    expect(republishRestorable).toHaveBeenCalledTimes(1);
  });

  it('several lists say lists', async () => {
    await noticeRestoredPrivate('list', [
      { id: 'l-1', name: 'Wants' },
      { id: 'l-2', name: 'Trades' },
      { id: 'l-3', name: 'Foils' },
    ]);
    expect(toasts()[0].message).toBe('Restored 3 lists as private.');
  });

  it('counts only the ones the server says a delete took down', async () => {
    findRestorable.mockResolvedValue(['b-2']);
    await noticeRestoredPrivate('binder', binders(3));
    expect(toasts()[0].message).toBe('Restored as private.');
    toasts()[0].onAction!();
    await vi.waitFor(() => expect(republishRestorable).toHaveBeenCalledWith('binder', ['b-2']));
  });

  it('none of them qualify (private before the delete, never published): no toast', async () => {
    findRestorable.mockResolvedValue([]);
    await noticeRestoredPrivate('binder', binders(2));
    expect(toasts()).toHaveLength(0);
  });

  it('the lookup fails: Undo stays quiet and the failure is logged', async () => {
    findRestorable.mockRejectedValue(new Error('Too many requests'));
    await noticeRestoredPrivate('binder', binders(1));
    expect(toasts()).toHaveLength(0);
    expect(warn).toHaveBeenCalled();
  });

  it('signed out: no request at all', async () => {
    owner = null;
    await noticeRestoredPrivate('binder', binders(1));
    expect(writeThroughSettled).not.toHaveBeenCalled();
    expect(findRestorable).not.toHaveBeenCalled();
    expect(toasts()).toHaveLength(0);
  });

  it('offline: no request at all', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await noticeRestoredPrivate('binder', binders(1));
    expect(findRestorable).not.toHaveBeenCalled();
    expect(toasts()).toHaveLength(0);
  });

  it('Make public fails: an error toast whose Retry tries the same ones again', async () => {
    republishRestorable.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await noticeRestoredPrivate('binder', binders(1));
    toasts()[0].onAction!();
    await vi.waitFor(() => expect(toasts().some((x) => x.tone === 'error')).toBe(true));
    const err = toasts().find((x) => x.tone === 'error')!;
    expect(err.message).toBe("Couldn't make it public.");
    expect(err.actionLabel).toBe('Retry');

    err.onAction!();
    await vi.waitFor(() => expect(republishRestorable).toHaveBeenCalledTimes(2));
    expect(republishRestorable).toHaveBeenLastCalledWith('binder', ['b-1']);
    await vi.waitFor(() =>
      expect(toasts().some((x) => x.message === 'Made Binder 1 public')).toBe(true)
    );
  });

  it('some publish and some do not: a success for those, and Retry for the rest only', async () => {
    republishRestorable.mockResolvedValueOnce(['b-1']);
    await noticeRestoredPrivate('binder', binders(3));
    toasts()[0].onAction!();
    await vi.waitFor(() => expect(toasts().some((x) => x.tone === 'error')).toBe(true));
    expect(toasts().some((x) => x.message === 'Made Binder 1 public')).toBe(true);
    const err = toasts().find((x) => x.tone === 'error')!;
    expect(err.message).toBe("Couldn't make 2 binders public.");
    err.onAction!();
    await vi.waitFor(() =>
      expect(republishRestorable).toHaveBeenLastCalledWith('binder', ['b-2', 'b-3'])
    );
  });
});
