/**
 * A pulled page reads about a page of the device's rows, however many newer
 * ones the device holds: its own pushed rows sit above every page of a catch-up
 * (E1205). Counted, not timed.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncRow } from '@/lib/account/auth-api';
import * as estore from './entity-store';
import { applyIncoming, stampAcks } from './incoming-rows';

const row = (id: string, rev: number, name = 'x') => ({
  id,
  data: { copyId: id, name },
  rev,
  syncedRev: rev,
  deletedAt: null,
});
const pulled = (id: string, rev: number): SyncRow => ({
  kind: 'card',
  id,
  data: { copyId: id, name: 'theirs' },
  rev,
  deletedAt: null,
  importId: '',
});
const nameOf = async (id: string) =>
  ((await estore.getById('card', id))!.data as { name: string }).name;

beforeEach(() => estore.wipeAll());
afterEach(() => vi.restoreAllMocks());

/** Rows handed back to the caller, by any read of a value. */
function countRows(): () => number {
  let n = 0;
  const count = (request: IDBRequest) =>
    request.addEventListener('success', () => {
      const r = request.result as unknown;
      n += Array.isArray(r) ? r.length : r ? 1 : 0;
    });
  for (const [proto, method] of [
    [IDBIndex.prototype, 'getAll'],
    [IDBObjectStore.prototype, 'getAll'],
    [IDBObjectStore.prototype, 'get'],
  ] as const) {
    const real = (proto as unknown as Record<string, (...a: unknown[]) => IDBRequest>)[method];
    vi.spyOn(proto as unknown as Record<string, typeof real>, method).mockImplementation(function (
      this: unknown,
      ...args: unknown[]
    ) {
      const request = real.apply(this, args);
      count(request);
      return request;
    });
  }
  return () => n;
}

describe('a pulled page', () => {
  it('reads about a page of rows with 1,400 newer ones on the device', async () => {
    // Ours, pushed: revs above the page. One of them is in the page at an older rev.
    await estore.putMany(
      'card',
      Array.from({ length: 1400 }, (_, i) => row(`own${i}`, 10_000 + i, 'mine'))
    );
    // Held before: rows the page rewrites, at revs inside and below its span.
    await estore.putMany('card', [row('p0', 5, 'old'), row('p1', 101, 'old')]);
    const page = Array.from({ length: 200 }, (_, i) => pulled(`p${i}`, 100 + i));
    page.push(pulled('own7', 300));

    const read = countRows();
    await applyIncoming(page, { force: false, stale: () => false });
    const rows = read();
    vi.restoreAllMocks();

    expect(rows).toBeLessThan(250);
    expect(await nameOf('p0')).toBe('theirs');
    expect(await nameOf('p1')).toBe('theirs');
    expect(await nameOf('p199')).toBe('theirs');
    expect(await nameOf('own7')).toBe('mine');
  });
});

describe('an answer older than the row', () => {
  it('does not move the base back', async () => {
    await estore.putMany('card', [row('a', 20, 'theirs')]);
    await stampAcks(
      [{ kind: 'card', id: 'a', rev: 10, deletedAt: null }],
      [{ kind: 'card', id: 'a', data: { copyId: 'a', name: 'mine' } }],
      () => false
    );
    expect(await estore.getById('card', 'a')).toMatchObject({ rev: 20, syncedRev: 20 });
  });
});
