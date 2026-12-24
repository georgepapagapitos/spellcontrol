// @vitest-environment happy-dom
/**
 * One change over more than 500 owned printings carried more than 500 printing
 * checks in one request. The server takes 500 and answers 400, so deleted
 * cards came back and added ones stayed unsent (E1216).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { card, put, resetFake, server, synced, type Tab } from '@/test/fake-sync-server';

/** The sizes of each request's printing checks. A tab is fresh modules. */
const sent = vi.hoisted(() => ({ checks: [] as number[] }));
vi.mock('@/lib/account/auth-api', async () => {
  const { authApi } = await import('@/test/fake-sync-server');
  return {
    ...authApi,
    pushSync: async (
      body: Parameters<typeof authApi.pushSync>[0] & { cardGroupChecks?: unknown[] }
    ) => {
      const checks = body.cardGroupChecks?.length ?? 0;
      sent.checks.push(checks);
      // backend/src/routes/sync.ts, MAX_GROUP_CHECKS
      if (checks > 500) throw Object.assign(new Error('Too many cardGroupChecks'), { status: 400 });
      return authApi.pushSync(body);
    },
  };
});
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const PRINTINGS = 1_100;
const onServer = () =>
  [...server.rows.values()].filter((r) => r.kind === 'card' && r.deletedAt == null).length;

beforeEach(resetFake);

async function collection(): Promise<Tab> {
  for (let i = 0; i < PRINTINGS; i++) put('card', `c${i}`, card(`c${i}`, `Card ${i}`));
  const tab = await synced(); // adds two more
  sent.checks.length = 0;
  return tab;
}
type Cards = ReturnType<typeof card>[];
async function change(tab: Tab, next: (list: Cards) => Cards) {
  const col = tab.useCollectionStore.getState();
  await col.replaceAllCards(next(col.cards as unknown as Cards) as never);
  await tab.settle();
}

describe('one change over more than 500 owned printings', () => {
  it('removes them all', async () => {
    const tab = await collection();
    await change(tab, () => []);
    expect(sent.checks.filter(Boolean)).toEqual([500, 500, 102]);
    expect(onServer()).toBe(0);
    expect(tab.useCollectionStore.getState().cards).toEqual([]);
  }, 60_000);

  it('adds a copy of each', async () => {
    const tab = await collection();
    await change(tab, (list) => [
      ...list,
      ...list.map((c) => ({ ...c, copyId: `again-${c.copyId}` })),
    ]);
    expect(sent.checks.filter(Boolean)).toEqual([500, 500, 102]);
    expect(onServer()).toBe(2 * (PRINTINGS + 2));
  }, 60_000);
});
