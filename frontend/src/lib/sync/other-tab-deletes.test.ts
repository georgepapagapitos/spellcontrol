// @vitest-environment happy-dom
/**
 * One tab must not delete another tab's rows (E1185). Two real driver
 * instances, with their own stores, over one IndexedDB. A save diffs the
 * tab's snapshot against IndexedDB, which the other tab writes too.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Op {
  kind: string;
  id: string;
  data?: unknown;
}

const server = vi.hoisted(() => ({
  rows: new Map<string, { kind: string; id: string; data: unknown; rev: number }>(),
  rev: 0,
  deletions: [] as string[],
  down: false,
}));

vi.mock('@/lib/account/auth-api', () => ({
  clearCollectionSync: vi.fn(),
  pullSync: async (since: number) => {
    const rows = [...server.rows.values()]
      .filter((r) => r.rev > since)
      .sort((a, b) => a.rev - b.rev)
      .map((r) => ({ ...r, deletedAt: r.data === null ? 1 : null }));
    return { rows, hasMore: false, cursor: rows.at(-1)?.rev ?? since };
  },
  pushSync: async ({ upserts, deletions }: { upserts: Op[]; deletions: Op[] }) => {
    if (server.down) throw new Error('network');
    const applied: unknown[] = [];
    for (const [op, gone] of [
      ...upserts.map((u) => [u, false] as const),
      ...deletions.map((d) => [d, true] as const),
    ]) {
      const data = gone ? null : structuredClone(op.data);
      server.rows.set(`${op.kind}:${op.id}`, { kind: op.kind, id: op.id, data, rev: ++server.rev });
      if (gone) server.deletions.push(`${op.kind}:${op.id}`);
      applied.push({ kind: op.kind, id: op.id, rev: server.rev, deletedAt: gone ? 1 : null });
    }
    return { applied, conflicts: [], cursor: server.rev };
  },
}));
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const KINDS = ['card', 'import', 'list', 'binder', 'deck', 'cube'] as const;
type Kind = (typeof KINDS)[number];
type Row = { id?: string; copyId?: string };

const make = (kind: Kind, id: string) => ({
  ...(kind === 'card' ? { copyId: id, scryfallId: `sf-${id}`, importId: '' } : { id }),
  name: id,
  cards: [],
  sideboard: [],
});

/** A tab: fresh modules over the same IndexedDB and localStorage. */
async function openTab() {
  vi.resetModules();
  const sync = await import('./');
  const estore = await import('./entity-store');
  const queue = await import('./mutation-queue');
  const { useCollectionStore } = await import('@/store/collection');
  const { useDecksStore } = await import('@/store/decks');
  const { useCubeStore } = await import('@/store/cube');
  const rows = (kind: Kind): Row[] => {
    const c = useCollectionStore.getState();
    return {
      card: c.cards,
      import: c.importHistory,
      list: c.lists,
      binder: c.binders,
      deck: useDecksStore.getState().decks,
      cube: useCubeStore.getState().saved,
    }[kind] as Row[];
  };
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 10));
      await sync.writeThroughSettled();
    }
  };
  /** What a store mutator does: hand the tab's whole snapshot to the driver. */
  const save = async (kind: Kind, next: Row[]) => {
    const persist = {
      card: (r: Row[]) => sync.persistCardsState(r as never),
      import: sync.persistImportsState,
      list: sync.persistListsState,
      binder: sync.persistBindersState,
      deck: sync.persistDecksState,
      cube: sync.persistCubesState,
    }[kind] as (r: Row[]) => Promise<void>;
    await persist(next);
    await settle();
  };
  const ids = async (kind: Kind) => (await estore.getAllLive(kind)).map((r) => r.id).sort();
  return { sync, estore, queue, rows, save, ids, settle };
}

beforeEach(async () => {
  // No broadcast: the window between another tab's write and this one hearing.
  vi.stubGlobal('BroadcastChannel', undefined);
  localStorage.clear();
  const { wipeAll } = await import('./entity-store');
  const { clear } = await import('./mutation-queue');
  await wipeAll();
  await clear();
  server.rows.clear();
  server.rev = 0;
  server.deletions.length = 0;
  server.down = false;
});

describe.each(KINDS)('two tabs, %s rows', (kind) => {
  async function twoTabs(boot: (tab: Awaited<ReturnType<typeof openTab>>) => Promise<unknown>) {
    const seed = await openTab();
    await boot(seed);
    await seed.save(kind, [make(kind, 'shared'), make(kind, 'doomed')]);
    const a = await openTab();
    await boot(a);
    await a.settle();
    const b = await openTab();
    await boot(b);
    await b.settle();
    return { a, b };
  }
  const signedIn = (t: Awaited<ReturnType<typeof openTab>>) => t.sync.startSync('u1');
  const guest = (t: Awaited<ReturnType<typeof openTab>>) => {
    t.sync._setAutoPushEnabledForTests(false);
    return t.sync.hydrateLocal();
  };

  it('a save leaves a row the other tab added, and sends no delete', async () => {
    const { a, b } = await twoTabs(signedIn);
    await b.save(kind, [...b.rows(kind), make(kind, 'theirs')]);

    await a.save(kind, [...a.rows(kind), make(kind, 'mine')]);

    expect(server.deletions).toEqual([]);
    expect(await a.ids(kind)).toEqual(['doomed', 'mine', 'shared', 'theirs']);
  });

  it('keeps a row the other tab could not send yet', async () => {
    const { a, b } = await twoTabs(signedIn);
    server.down = true;
    await b.save(kind, [...b.rows(kind), make(kind, 'theirs')]);
    server.down = false;

    await a.save(kind, [...a.rows(kind), make(kind, 'mine')]);

    expect(server.deletions).toEqual([]);
    expect(await a.ids(kind)).toContain('theirs');
  });

  it('queues no delete for it when signed out', async () => {
    const { a, b } = await twoTabs(guest);
    await b.save(kind, [...b.rows(kind), make(kind, 'theirs')]);

    await a.save(kind, [...a.rows(kind), make(kind, 'mine')]);

    expect((await a.queue.peekBatch(1000)).filter((q) => q.m.op === 'delete')).toEqual([]);
    expect(await a.ids(kind)).toContain('theirs');
  });

  it('still sends a real delete, and the other tab gets it', async () => {
    const { a, b } = await twoTabs(signedIn);

    await a.save(
      kind,
      a.rows(kind).filter((r) => (r.copyId ?? r.id) !== 'doomed')
    );
    expect(server.deletions).toEqual([`${kind}:doomed`]);

    await b.sync.refreshNow();
    await b.settle();
    expect(b.rows(kind).map((r) => r.copyId ?? r.id)).toEqual(['shared']);
    await b.save(kind, b.rows(kind));
    expect(await b.ids(kind)).toEqual(['shared']);
    expect(server.rows.get(`${kind}:doomed`)!.data).toBeNull();
  });

  it('still queues a real delete when signed out', async () => {
    const { a } = await twoTabs(guest);

    await a.save(
      kind,
      a.rows(kind).filter((r) => (r.copyId ?? r.id) !== 'doomed')
    );

    const queued = (await a.queue.peekBatch(1000))
      .map((q) => q.m as { op: string; kind: string; id: string })
      .filter((m) => m.op === 'delete');
    expect(queued.map((m) => `${m.kind}:${m.id}`)).toEqual([`${kind}:doomed`]);
    expect(await a.ids(kind)).toEqual(['shared']);
  });

  it('deletes a row it added itself, then removed', async () => {
    const { a } = await twoTabs(signedIn);
    await a.save(kind, [...a.rows(kind), make(kind, 'brief')]);

    await a.save(kind, a.rows(kind));

    expect(server.deletions).toEqual([`${kind}:brief`]);
  });
});
