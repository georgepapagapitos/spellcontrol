import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Publication } from './publications-client';

const getResourcePublication = vi.fn();
const publishResource = vi.fn();
vi.mock('./publications-client', () => ({
  getResourcePublication: (...a: unknown[]) => getResourcePublication(...a),
  publishResource: (...a: unknown[]) => publishResource(...a),
}));
const flushSync = vi.fn(async () => {});
vi.mock('@/lib/sync', () => ({ flushSync: () => flushSync() }));
let owner: string | null = 'user-1';
vi.mock('@/lib/sync/settled-owner', () => ({ settledOwner: () => owner }));
const warn = vi.fn();
vi.mock('@/lib/util/logger', () => ({ logger: { warn: (...a: unknown[]) => warn(...a) } }));

import { noticeRestoredPrivate } from './restored-visibility';
import { useToastsStore } from '@/store/toasts';

const DELETED_AT = 1_700_000_000_000;
const pub = (unpublishedAt: number | null): Publication => ({
  slug: 'artifacts-1a2b3c4d',
  url: 'https://spellcontrol.com/b/artifacts-1a2b3c4d',
  publishedAt: DELETED_AT - 86_400_000,
  updatedAt: DELETED_AT - 86_400_000,
  unpublishedAt,
  viewCount: 0,
  copyCount: 0,
});
const toasts = () => useToastsStore.getState().toasts;

beforeEach(() => {
  owner = 'user-1';
  getResourcePublication.mockReset();
  publishResource.mockReset();
  flushSync.mockClear();
  warn.mockClear();
  useToastsStore.setState({ toasts: [] });
});

describe('noticeRestoredPrivate', () => {
  it('one public binder the delete unpublished: one toast whose action republishes it', async () => {
    getResourcePublication.mockResolvedValue(pub(DELETED_AT + 300));
    publishResource.mockResolvedValue(pub(null));
    await noticeRestoredPrivate([{ kind: 'binder', id: 'b-1' }], DELETED_AT);

    // The delete's push lands before the lookup asks.
    expect(flushSync.mock.invocationCallOrder[0]).toBeLessThan(
      getResourcePublication.mock.invocationCallOrder[0]
    );
    expect(toasts()).toHaveLength(1);
    const t = toasts()[0];
    expect(t.message).toBe('Restored as private.');
    expect(t.actionLabel).toBe('Make public');
    t.onAction!();
    await vi.waitFor(() => expect(publishResource).toHaveBeenCalledWith('binder', 'b-1'));
    expect(toasts().filter((x) => x.tone === 'error')).toHaveLength(0);
  });

  it('several at once: one toast with a count, and Make public republishes all of them', async () => {
    getResourcePublication.mockResolvedValue(pub(DELETED_AT + 50));
    publishResource.mockResolvedValue(pub(null));
    const restored = [
      { kind: 'list' as const, id: 'l-1' },
      { kind: 'list' as const, id: 'l-2' },
      { kind: 'list' as const, id: 'l-3' },
    ];
    await noticeRestoredPrivate(restored, DELETED_AT);

    expect(toasts()).toHaveLength(1);
    expect(toasts()[0].message).toBe('Restored 3 as private.');
    toasts()[0].onAction!();
    await vi.waitFor(() => expect(publishResource).toHaveBeenCalledTimes(3));
    for (const r of restored) expect(publishResource).toHaveBeenCalledWith('list', r.id);
  });

  it('counts only the ones that were public until the delete', async () => {
    getResourcePublication
      .mockResolvedValueOnce(pub(DELETED_AT + 10)) // the delete took it down
      .mockResolvedValueOnce(null) // never published
      .mockResolvedValueOnce(pub(DELETED_AT - 3_600_000)); // private an hour before
    await noticeRestoredPrivate(
      [
        { kind: 'binder', id: 'b-1' },
        { kind: 'binder', id: 'b-2' },
        { kind: 'binder', id: 'b-3' },
      ],
      DELETED_AT
    );
    expect(toasts().map((t) => t.message)).toEqual(['Restored as private.']);
    toasts()[0].onAction!();
    await vi.waitFor(() => expect(publishResource).toHaveBeenCalledTimes(1));
    expect(publishResource).toHaveBeenCalledWith('binder', 'b-1');
  });

  it('a resource made private before it was deleted gets no toast', async () => {
    getResourcePublication.mockResolvedValue(pub(DELETED_AT - 3_600_000));
    await noticeRestoredPrivate([{ kind: 'list', id: 'l-1' }], DELETED_AT);
    expect(toasts()).toHaveLength(0);
  });

  it('a still-live or never-published resource gets no toast', async () => {
    getResourcePublication.mockResolvedValueOnce(pub(null)).mockResolvedValueOnce(null);
    await noticeRestoredPrivate(
      [
        { kind: 'list', id: 'l-1' },
        { kind: 'list', id: 'l-2' },
      ],
      DELETED_AT
    );
    expect(toasts()).toHaveLength(0);
  });

  it('a failed lookup stays silent and logs', async () => {
    getResourcePublication.mockRejectedValue(new Error('Failed to fetch'));
    await expect(
      noticeRestoredPrivate([{ kind: 'binder', id: 'b-1' }], DELETED_AT)
    ).resolves.toBeUndefined();
    expect(toasts()).toHaveLength(0);
    expect(warn).toHaveBeenCalled();
  });

  it('signed out: no lookup at all', async () => {
    owner = null;
    await noticeRestoredPrivate([{ kind: 'binder', id: 'b-1' }], DELETED_AT);
    expect(flushSync).not.toHaveBeenCalled();
    expect(getResourcePublication).not.toHaveBeenCalled();
    expect(toasts()).toHaveLength(0);
  });

  it('Make public failing shows an error toast', async () => {
    getResourcePublication.mockResolvedValue(pub(DELETED_AT + 10));
    publishResource.mockRejectedValue(new Error('Failed to fetch'));
    await noticeRestoredPrivate([{ kind: 'binder', id: 'b-1' }], DELETED_AT);
    toasts()[0].onAction!();
    await vi.waitFor(() =>
      expect(toasts().find((t) => t.tone === 'error')?.message).toBe(
        "Couldn't make it public. Try again."
      )
    );
  });

  it('Make public failing for several uses the plural copy', async () => {
    getResourcePublication.mockResolvedValue(pub(DELETED_AT + 10));
    publishResource
      .mockResolvedValueOnce(pub(null))
      .mockRejectedValueOnce(new Error('Failed to fetch'));
    await noticeRestoredPrivate(
      [
        { kind: 'list', id: 'l-1' },
        { kind: 'list', id: 'l-2' },
      ],
      DELETED_AT
    );
    toasts()[0].onAction!();
    await vi.waitFor(() =>
      expect(toasts().find((t) => t.tone === 'error')?.message).toBe(
        "Couldn't make them public. Try again."
      )
    );
  });
});
