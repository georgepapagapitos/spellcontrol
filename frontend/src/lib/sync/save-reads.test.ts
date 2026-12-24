// @vitest-environment happy-dom
/**
 * What one save reads back from IndexedDB, over a real-size collection (E1209).
 * It read the whole card store twice to save one card.
 */
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { card, put, resetFake, server, synced, type Tab } from '@/test/fake-sync-server';

/** The printing checks of the last push. A tab is fresh modules, so they land here. */
const sent = vi.hoisted(() => ({ checks: [] as unknown[] }));
vi.mock('@/lib/account/auth-api', async () => {
  const { authApi } = await import('@/test/fake-sync-server');
  return {
    ...authApi,
    pushSync: (body: Parameters<typeof authApi.pushSync>[0] & { cardGroupChecks?: unknown[] }) => {
      sent.checks = body.cardGroupChecks ?? [];
      return authApi.pushSync(body);
    },
  };
});
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const SIZE = 13_000;
type Card = ReturnType<typeof card> & { condition?: string };

/** Rows the card store hands back, by any read. */
let read = 0;
const restore: (() => void)[] = [];

function countCardReads() {
  const proto = IDBObjectStore.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const method of ['get', 'getAll']) {
    const real = proto[method];
    proto[method] = function (this: IDBObjectStore, ...args: unknown[]) {
      const request = real.apply(this, args) as IDBRequest;
      if (this.name === 'cards') {
        request.addEventListener('success', () => {
          const result = request.result as unknown;
          read += Array.isArray(result) ? result.length : result ? 1 : 0;
        });
      }
      return request;
    };
    restore.push(() => (proto[method] = real));
  }
}

let tab: Tab;
const cards = () => tab.useCollectionStore.getState().cards as unknown as Card[];
/** One save, as a store action makes it; returns the card rows it read. */
async function save(next: (list: Card[]) => Card[]): Promise<number> {
  read = 0;
  sent.checks = [];
  await tab.useCollectionStore.getState().replaceAllCards(next(cards()) as never);
  await tab.sync.writeThroughSettled();
  return read;
}

beforeAll(async () => {
  await resetFake();
  for (let i = 0; i < SIZE - 3; i++) put('card', `bulk${i}`, card(`bulk${i}`, `Card ${i}`));
  tab = await synced(); // adds "ring" and "spare": 13,000 in all with the one below
  put('card', 'twin', card('twin', 'Opt'));
  await tab.sync.refreshNow();
  await tab.settle();
  countCardReads();
}, 300_000);

afterAll(() => restore.splice(0).forEach((undo) => undo()));

describe('a save of one card out of 13,000', () => {
  it('reads only that card for an edit', async () => {
    const n = await save((list) =>
      list.map((c) => (c.copyId === 'ring' ? { ...c, condition: 'lp' } : c))
    );
    expect(server.rows.get('card:ring')!.data).toMatchObject({ condition: 'lp' });
    expect(n).toBeLessThan(10);
  });

  // The server's check names every copy of the printing, which only the whole
  // store has, so the send still reads it once.
  it('reads the store once to add a copy of an owned printing', async () => {
    const n = await save((list) => [...list, card('third', 'Opt')]);
    expect(sent.checks).toEqual([
      { scryfallId: 'sf-Opt', finish: 'nonfoil', baseline: ['spare', 'twin'] },
    ]);
    expect(n).toBeGreaterThanOrEqual(SIZE);
    expect(n).toBeLessThan(SIZE + 20);
  });

  it('reads the store once to remove a copy', async () => {
    const n = await save((list) => list.filter((c) => c.copyId !== 'third'));
    expect(sent.checks).toEqual([
      { scryfallId: 'sf-Opt', finish: 'nonfoil', baseline: ['spare', 'third', 'twin'] },
    ]);
    expect(n).toBeLessThan(SIZE + 20);
  });

  // A bulk save reads the store to find its rows and again as it writes them.
  // The first read answers which printings are owned, so there is no third one
  // for that (E1209 review).
  it('reads the store twice to add 300 new printings', async () => {
    const n = await save((list) => [
      ...list,
      ...Array.from({ length: 300 }, (_, i) => card(`new${i}`, `New ${i}`)),
    ]);
    expect(n).toBeLessThan(2 * SIZE + 1_000);
  });

  it('reads it once more to add 300 copies of owned printings, for the checks', async () => {
    const n = await save((list) => [
      ...list,
      ...Array.from({ length: 300 }, (_, i) => card(`again${i}`, `Card ${i}`)),
    ]);
    expect(sent.checks).toHaveLength(300);
    expect(n).toBeLessThan(3 * SIZE + 3_000);
  });

  it('counts a copy another tab saved, which this one has never seen', async () => {
    const theirs = card('theirs', 'Ponder');
    await tab.estore.putMany('card', [
      { id: 'theirs', data: theirs, rev: 1, syncedRev: 1, deletedAt: null, importId: '' },
    ]);
    await save((list) => [...list, card('mine', 'Ponder')]);
    expect(sent.checks).toEqual([
      { scryfallId: 'sf-Ponder', finish: 'nonfoil', baseline: ['theirs'] },
    ]);
  });
});
