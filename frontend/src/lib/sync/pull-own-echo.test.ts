// @vitest-environment happy-dom
/**
 * A pull that left before an edit was made here can arrive after it, with the
 * row as it was. It must not put that back over the edit or a delete, and a row
 * it holds back must not be lost if the push then fails (E1205).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  card,
  deck,
  openTab,
  put,
  putDeck,
  remove,
  resetFake,
  server,
  type Tab,
} from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const KINDS = ['card', 'import', 'list', 'binder', 'cube', 'deck'] as const;
type Kind = (typeof KINDS)[number];
type Row = Record<string, unknown>;

const seed = (kind: Kind, id = 'x'): Row => ({
  ...(kind === 'card' ? card(id, 'Opt') : kind === 'deck' ? deck(id, []) : { id }),
  name: 'old',
  note: 'old',
});
const onServer = (kind: Kind) => server.rows.get(`${kind}:x`);
const serverData = (kind: Kind) => onServer(kind)!.data as unknown as Row;

async function store(tab: Tab, kind: Kind) {
  const { useCubeStore } = await import('@/store/cube');
  const { setApplyingServer } = await import('./applying-server');
  const field = {
    card: 'cards',
    import: 'importHistory',
    list: 'lists',
    binder: 'binders',
  } as const;
  const rows = (): Row[] => {
    if (kind === 'cube') return useCubeStore.getState().saved as unknown as Row[];
    if (kind === 'deck') return tab.useDecksStore.getState().decks as unknown as Row[];
    return tab.useCollectionStore.getState()[field[kind]] as unknown as Row[];
  };
  const persist = {
    card: (r: Row[]) => tab.sync.persistCardsState(r as never),
    import: tab.sync.persistImportsState,
    list: tab.sync.persistListsState,
    binder: tab.sync.persistBindersState,
    cube: tab.sync.persistCubesState,
    deck: tab.sync.persistDecksState,
  }[kind] as (r: Row[]) => Promise<void>;
  const write = (next: Row[]) => {
    setApplyingServer(true); // the store's own subscriber stays out
    if (kind === 'cube') useCubeStore.setState({ saved: next as never });
    else if (kind === 'deck') tab.useDecksStore.setState({ decks: next as never });
    else tab.useCollectionStore.setState({ [field[kind]]: next });
    setApplyingServer(false);
    return persist(next);
  };
  const mine = () => rows().find((r) => (r.copyId ?? r.id) === 'x');
  return {
    row: mine,
    edit: (patch: Row) => write(rows().map((r) => (r === mine() ? { ...r, ...patch } : r))),
    drop: () => write(rows().filter((r) => r !== mine())),
  };
}

async function synced(kind: Kind) {
  put(kind, 'x', seed(kind));
  server.pageSize = 100;
  const tab = await openTab();
  await tab.sync.startSync('u1');
  await tab.settle();
  return { tab, s: await store(tab, kind) };
}

/** A pull whose answer is read now and delivered after `meanwhile`. */
async function pullAround(tab: Tab, meanwhile: () => unknown) {
  server.after.set(server.served + 1, async () => {
    await meanwhile();
    await tab.settle();
  });
  await tab.sync.refreshNow();
  await tab.settle();
}

const again = async (tab: Tab) => {
  await tab.sync.refreshNow();
  await tab.settle();
};

beforeEach(resetFake);

describe.each(KINDS)('%s', (kind) => {
  it('keeps an edit acknowledged while the pull was out', async () => {
    const { tab, s } = await synced(kind);
    await s.edit({ name: 'first' }); // the next pull brings this back
    await pullAround(tab, () => void s.edit({ name: 'second' }));
    expect(s.row()).toMatchObject({ name: 'second' });
    await s.edit({ note: 'later' });
    await tab.settle();
    expect(serverData(kind)).toMatchObject({ name: 'second', note: 'later' });
  });

  it('keeps an edit the server takes only after the page has been applied', async () => {
    const { tab, s } = await synced(kind);
    await s.edit({ name: 'first' });
    let release = () => {};
    let saved: Promise<void> | undefined;
    // Nothing here may wait for the push: the server takes it after the page.
    server.after.set(server.served + 1, async () => {
      server.pushGate = new Promise<void>((done) => (release = done));
      saved = s.edit({ name: 'second' });
      await new Promise((r) => setTimeout(r, 50));
    });
    await tab.sync.refreshNow();
    expect((await tab.estore.getById(kind, 'x'))!.data).toMatchObject({ name: 'second' });
    server.pushGate = null;
    release();
    await saved;
    await tab.settle();
    await again(tab);
    expect(s.row()).toMatchObject({ name: 'second' });
    expect(serverData(kind)).toMatchObject({ name: 'second' });
  });

  it('keeps an edit whose push failed, and sends it later', async () => {
    const { tab, s } = await synced(kind);
    await s.edit({ name: 'first' });
    server.pushFails = true;
    await s.edit({ name: 'unsent' });
    await tab.settle();
    await again(tab);
    expect(s.row()).toMatchObject({ name: 'unsent' });
    server.pushFails = false;
    await again(tab);
    expect(serverData(kind)).toMatchObject({ name: 'unsent' });
    expect(s.row()).toMatchObject({ name: 'unsent' });
  });

  it('does not bring back a row deleted while the pull was out', async () => {
    const { tab, s } = await synced(kind);
    await s.edit({ name: 'first' });
    await pullAround(tab, () => void s.drop());
    expect(s.row()).toBeUndefined();
    expect(await tab.estore.getById(kind, 'x')).toMatchObject({ data: null });
    expect(onServer(kind)!.deletedAt).not.toBeNull();
    await again(tab);
    expect(s.row()).toBeUndefined();
  });

  it('lets an edit win over a delete from another device still unseen', async () => {
    const { tab, s } = await synced(kind);
    remove(kind, 'x');
    await pullAround(tab, () => void s.edit({ name: 'mine' }));
    await again(tab);
    // A deck's write is checked against the rev it was made on: the server
    // refuses it and its delete stands.
    if (kind === 'deck') expect(s.row()).toBeUndefined();
    else {
      expect(s.row()).toMatchObject({ name: 'mine' });
      expect(serverData(kind)).toMatchObject({ name: 'mine' });
    }
  });

  it('delivers a held-back row again when the push that beat it is undone', async () => {
    const { tab, s } = await synced(kind);
    put(kind, 'x', { ...seed(kind), name: 'theirs' });
    await pullAround(tab, async () => {
      server.pushFails = true;
      await s.drop().catch(() => {});
    });
    server.pushFails = false;
    // The failed delete is put back as it was; the pull owes this tab theirs.
    await again(tab);
    expect(s.row()).toMatchObject({ name: 'theirs' });
  });
});

describe('across pages, tabs and a sign-in', () => {
  it('keeps a held-back row beside the edit, and does not ask for it again', async () => {
    const { tab, s } = await synced('binder');
    put('binder', 'x', { ...seed('binder'), name: 'theirs' });
    const theirs = server.rev;
    putDeck(deck('z1', []));
    putDeck(deck('z2', []));
    server.pageSize = 1;
    server.pushFails = true;
    await pullAround(tab, () => void s.edit({ name: 'mine' }));
    expect(s.row()).toMatchObject({ name: 'mine' });
    expect(tab.useDecksStore.getState().decks.map((d) => d.id)).toEqual(['z1', 'z2']);
    const kept = async () => (await tab.estore.getById('binder', 'x'))!.held;
    expect(await kept()).toMatchObject({ rev: theirs, data: { name: 'theirs' } });
    server.asked.length = 0;
    await again(tab);
    expect(server.asked[0]).toBeGreaterThanOrEqual(theirs);
    server.pushFails = false;
    await again(tab);
    expect(await kept()).toBeUndefined();
    expect(serverData('binder')).toMatchObject({ name: 'mine' });
  });

  it('keeps another tab’s edit that the pulling tab has not heard of', async () => {
    put('binder', 'x', seed('binder'));
    server.pageSize = 100;
    const a = await openTab();
    await a.sync.startSync('u1');
    await a.settle();
    await (await store(a, 'binder')).edit({ name: 'first' });
    const b = await openTab();
    await b.sync.startSync('u1');
    await b.settle();
    const other = await store(b, 'binder');
    put('binder', 'y', seed('binder', 'y'));
    server.after.set(server.served + 1, async () => {
      await other.edit({ name: 'from b' });
      await b.settle();
    });
    await a.sync.refreshNow();
    await a.settle();
    expect((await a.estore.getById('binder', 'x'))!.data).toMatchObject({ name: 'from b' });
    expect(serverData('binder')).toMatchObject({ name: 'from b' });
  });

  it('keeps a signed-out edit at sign-in when its first push fails', async () => {
    put('binder', 'x', seed('binder'));
    const tab = await openTab();
    await tab.sync.hydrateLocal();
    tab.sync._setAutoPushEnabledForTests(false);
    const binder = { ...seed('binder'), name: 'guest' };
    tab.useCollectionStore.setState({ binders: [binder] as never });
    await tab.sync.persistBindersState([binder] as never);
    server.pushFails = true;
    await tab.sync.startSync('u1');
    await tab.settle();
    expect((await tab.estore.getById('binder', 'x'))!.data).toMatchObject({ name: 'guest' });
    server.pushFails = false;
    await again(tab);
    expect(serverData('binder')).toMatchObject({ name: 'guest' });
  });

  it('does not bring a cleared collection back with a page read before the clear', async () => {
    const { tab, s } = await synced('card');
    await s.edit({ name: 'first' });
    await pullAround(tab, () => tab.sync.clearCollectionRemote());
    expect(await tab.estore.getAllLive('card')).toEqual([]);
  });

  /** A rewrite of the app's own that the server never gets. */
  async function rewrite(tab: Tab) {
    const held = await import('./held-rows');
    const rows = tab.useCollectionStore.getState().binders as unknown as Row[];
    const next = rows.map((r) => ({ ...r, note: 'rewritten' }));
    held.carryDerived('binder', rows as object[], next);
    const { setApplyingServer } = await import('./applying-server');
    setApplyingServer(true);
    tab.useCollectionStore.setState({ binders: next as never });
    setApplyingServer(false);
    await tab.sync.persistBindersState(next as never);
    await tab.settle();
  }

  it('lets an unsent rewrite of the app’s own give way to a newer row', async () => {
    const { tab, s } = await synced('binder');
    server.pushFails = true;
    await rewrite(tab);
    put('binder', 'x', { ...seed('binder'), name: 'theirs' });
    await again(tab);
    expect(s.row()).toMatchObject({ name: 'theirs' });
  });

  it('keeps an unsent edit that such a rewrite sits on', async () => {
    const { tab, s } = await synced('binder');
    server.pushFails = true;
    await s.edit({ name: 'mine' });
    await rewrite(tab);
    put('binder', 'x', { ...seed('binder'), name: 'theirs' });
    await again(tab);
    expect(s.row()).toMatchObject({ name: 'mine', note: 'rewritten' });
  });

  it('lets a refused write be replaced by the server’s row', async () => {
    const { tab, s } = await synced('deck');
    putDeck({ ...deck('x', []), name: 'theirs' });
    await s.edit({ name: 'mine' }); // stale rev: the server reports a conflict
    await tab.settle();
    expect(s.row()).toMatchObject({ name: 'theirs' });
  });
});

// ── Seeded histories ────────────────────────────────────────────────────────

/** Deterministic, so a failing seed reproduces. */
function rng(seed: number) {
  let s = seed;
  return (n: number) => (s = (s * 48271) % 2147483647) % n;
}

/**
 * One device whose pulls keep arriving late, with pushes that sometimes fail.
 * It shows whatever the person did last after every step, and the server holds
 * that once things are quiet, through tabs closed with a request on the wire. A
 * delete that could not be sent is put back, so it does not count.
 */
describe.each(['list', 'binder', 'cube'] as const)('%s: late pulls and failing pushes', (kind) => {
  it.each([1, 2, 3, 4, 5, 6])('seed %i', async (seed) => {
    const next = rng(seed * 7919 + kind.length);
    let { tab, s } = await synced(kind);
    let want: string | null = 'old';
    const trail: string[] = [];
    /** A change goes out, the tab closes before the answer, and one opens. */
    const close = async (step: number) => {
      if (!s.row()) return;
      server.dies = next(2) ? 'unsent' : 'unanswered';
      const drop = next(3) === 0;
      trail.push(`${drop ? 'delete' : `edit n${step}`}, closed ${server.dies}`);
      want = drop ? null : `n${step}`;
      void (drop ? s.drop() : s.edit({ name: want })).catch(() => {});
      await tab.settleIdb();
      tab.kill();
      server.dies = null;
      tab = await openTab();
      await tab.sync.startSync('u1');
      await tab.settle();
      s = await store(tab, kind);
    };
    const act = async (step: number) => {
      const what = next(3);
      if (what === 0 && s.row()) {
        trail.push(`delete${server.pushFails ? ' (unsent)' : ''}`);
        if (!server.pushFails) want = null;
        await s.drop();
      } else if (s.row()) {
        want = `n${step}`;
        trail.push(`edit ${want}`);
        await s.edit({ name: want });
      }
    };
    for (let step = 0; step < 14; step++) {
      const what = next(6);
      if (what === 0) {
        server.pushFails = !server.pushFails;
        trail.push(server.pushFails ? 'offline' : 'online');
      } else if (what === 1) {
        trail.push('pull');
        await again(tab);
      } else if (what === 2) {
        trail.push('late pull [');
        await pullAround(tab, () => void act(step));
        trail.push(']');
      } else if (what === 3) await close(step);
      else await act(step);
      await tab.settle();
      // With one device, what it shows is always what the person did last.
      expect((s.row()?.name as string | undefined) ?? null, trail.join(', ')).toBe(want);
    }
    server.pushFails = false;
    await again(tab);
    await again(tab);
    // Quiet again: the server has it too.
    const why = trail.join(', ');
    expect((s.row()?.name as string | undefined) ?? null, why).toBe(want);
    expect(onServer(kind)!.deletedAt ? null : serverData(kind).name, why).toBe(want);
  });
});
