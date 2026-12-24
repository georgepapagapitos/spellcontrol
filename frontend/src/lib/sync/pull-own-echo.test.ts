// @vitest-environment happy-dom
/**
 * A pull that left before an edit was made here can arrive after it, with the
 * row as it was. It must not put that back over the edit or a delete, and it
 * must still bring whatever another device wrote (E1205, stale-pulls.ts).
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
    add: (row: Row) => write([...rows(), row]),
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
    expect((await tab.estore.getById(kind, 'x'))?.data ?? null).toBeNull();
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

  it('keeps an Undo made after the delete was answered', async () => {
    const { tab, s } = await synced(kind);
    await s.edit({ name: 'first' });
    const row = s.row()!;
    await s.drop();
    await tab.settle();
    // Read with the tombstone in it; the Undo's row has no base of its own.
    await pullAround(tab, () => void s.add({ ...row, name: 'back' }));
    expect(s.row()).toMatchObject({ name: 'back' });
  });

  it('brings another device’s row when the delete made here is undone', async () => {
    const { tab, s } = await synced(kind);
    put(kind, 'x', { ...seed(kind), name: 'theirs' });
    await pullAround(tab, async () => {
      server.pushFails = true;
      await s.drop().catch(() => {});
    });
    server.pushFails = false;
    // The failed delete is put back as it was; theirs is newer, and still lands.
    await again(tab);
    expect(s.row()).toMatchObject({ name: 'theirs' });
  });
});

describe('across pages, tabs and a sign-in', () => {
  /** Two edits in a row, and a page read between the two answers. */
  async function between(kind: Kind, second: 'taken' | 'refused') {
    const { tab, s } = await synced(kind);
    const gate = () => {
      let open = () => {};
      return { shut: new Promise<void>((done) => (open = done)), open: () => open() };
    };
    const one = gate();
    const two = gate();
    server.answerGate = one.shut;
    void s.edit({ name: 'one' });
    await tab.settleIdb();
    void s.edit({ name: 'two' });
    await tab.settleIdb();
    // Holds the second request until the page has landed.
    server.pushGate = two.shut;
    server.after.set(server.served + 1, async () => {
      server.answerGate = null;
      one.open();
      await tab.settleIdb();
    });
    await tab.sync.refreshNow();
    const held = (await tab.estore.getById(kind, 'x'))!.data as Row;
    const cursor = Number(localStorage.getItem('spellcontrol-sync-cursor'));
    const firstRev = server.rev;
    server.pushFails = second === 'refused';
    server.pushGate = null;
    two.open();
    await tab.settle();
    server.pushFails = false;
    return { tab, s, held, cursor, firstRev };
  }

  it.each(['binder', 'deck'] as const)(
    '%s: keeps the second of two edits when the first comes back between their answers',
    async (kind) => {
      const { tab, s, held, cursor, firstRev } = await between(kind, 'taken');
      expect(held).toMatchObject({ name: 'two' });
      // The row left out is asked for again.
      expect(cursor).toBeLessThan(firstRev);
      await again(tab);
      expect(s.row()).toMatchObject({ name: 'two' });
      expect(serverData(kind)).toMatchObject({ name: 'two' });
    }
  );

  it('keeps an edit that then fails, and sends it later', async () => {
    const { tab, s } = await between('binder', 'refused');
    await again(tab);
    expect(s.row()!.name).toBe(serverData('binder').name);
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
 * that once things are quiet. A delete that could not be sent is put back, so it
 * does not count.
 */
describe.each(['list', 'binder', 'cube'] as const)('%s: late pulls and failing pushes', (kind) => {
  it.each([1, 2, 3, 4, 5, 6])('seed %i', async (seed) => {
    const next = rng(seed * 7919 + kind.length);
    const { tab, s } = await synced(kind);
    let want: string | null = 'old';
    const trail: string[] = [];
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
      const what = next(5);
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
      } else await act(step);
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
