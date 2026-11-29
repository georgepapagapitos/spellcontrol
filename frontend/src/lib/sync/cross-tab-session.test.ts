// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Two tabs of one browser (E1125): two instances of the sync layer, each with
// its own module state, over the one IndexedDB and localStorage they share in
// a real browser, and one session cookie (`server.session`). Account A's rows
// must never reach account B, whatever the tabs hear of each other, and a
// guest's own queued work must still reach the account it signs in to.
//
// The stores are fakes routed to whichever tab the test is driving
// (`tabState.current`): the driver imports them lazily, and after
// `vi.resetModules()` a lazy import from the first tab would otherwise get a
// copy that belongs to neither tab (and runs a third sync layer of its own).

type Row = { kind: string; id: string; data: unknown; rev: number; deletedAt: number | null };

const server = vi.hoisted(() => ({
  /** Whose cookie the browser holds; null once signed out. */
  session: null as string | null,
  rev: 0,
  rows: new Map<string, Map<string, Row>>(),
}));

function unauthorized(): Error {
  return Object.assign(new Error('Not authenticated.'), { status: 401 });
}

function accountRows(user: string): Map<string, Row> {
  let rows = server.rows.get(user);
  if (!rows) server.rows.set(user, (rows = new Map()));
  return rows;
}

vi.mock('@/lib/account/auth-api', () => ({
  pullSync: vi.fn(async (since: number) => {
    if (!server.session) throw unauthorized();
    const rows = [...accountRows(server.session).values()].filter((r) => r.rev > since);
    return { rows, cursor: server.rev, hasMore: false };
  }),
  pushSync: vi.fn(
    async (body: {
      upserts: Array<{ kind: string; id: string; data: unknown }>;
      deletions: Array<{ kind: string; id: string }>;
    }) => {
      if (!server.session) throw unauthorized();
      const rows = accountRows(server.session);
      const applied = [];
      for (const u of body.upserts) {
        const row = { kind: u.kind, id: u.id, data: u.data, rev: ++server.rev, deletedAt: null };
        rows.set(`${u.kind}:${u.id}`, row);
        applied.push({ kind: u.kind, id: u.id, rev: row.rev, deletedAt: null });
      }
      for (const d of body.deletions) {
        const row = {
          kind: d.kind,
          id: d.id,
          data: null,
          rev: ++server.rev,
          deletedAt: Date.now(),
        };
        rows.set(`${d.kind}:${d.id}`, row);
        applied.push({ kind: d.kind, id: d.id, rev: row.rev, deletedAt: row.deletedAt });
      }
      return { applied, cursor: server.rev };
    }
  ),
  clearCollectionSync: vi.fn(),
}));

const tabState = vi.hoisted(() => ({
  current: 0,
  stores: [] as Array<Record<string, Record<string, unknown>>>,
}));

vi.mock('@/store/collection', () => ({ useCollectionStore: fakeStore('collection') }));
vi.mock('@/store/decks', () => ({ useDecksStore: fakeStore('decks') }));
vi.mock('@/store/cube', () => ({ useCubeStore: fakeStore('cube') }));
vi.mock('@/store/play', () => ({ usePlayStore: fakeStore('play') }));
vi.mock('@/store/deck-history', () => ({
  deckHistory: { clear() {}, invalidate() {}, hasHistory: () => false },
}));
vi.mock('@/lib/deck/deck-since-store', () => ({ clearAllRecords() {} }));
vi.mock('@/lib/cards/refresh-image-versions', () => ({ refreshImageVersions: async () => {} }));

/** A store whose state is the driven tab's. */
function fakeStore(name: string) {
  const state = () => ((tabState.stores[tabState.current] ??= {})[name] ??= {});
  return {
    getState: () => ({
      ...state(),
      reset() {},
      updateSaved() {},
      remapAllocations() {},
    }),
    setState: (patch: Record<string, unknown>) => Object.assign(state(), patch),
    subscribe: () => () => {},
  };
}

/** One browser tab: a fresh copy of the sync layer. */
async function openTab(index: number) {
  vi.resetModules();
  tabState.current = index;
  const sync = await import('./');
  const estore = await import('./entity-store');
  const queue = await import('./mutation-queue');
  const session = await import('./device-session');
  sync._setAutoPushEnabledForTests(false);
  /** Drive this tab: the stores the driver touches from now on are its own. */
  const as = () => {
    tabState.current = index;
    return sync;
  };
  const binders = () =>
    ((tabState.stores[index]?.collection?.binders ?? []) as Array<{ id: string }>).map((b) => b.id);
  return { as, estore, queue, session, binders };
}

type Tab = Awaited<ReturnType<typeof openTab>>;

/** Ids of the live binders the server holds for `user`. */
function liveOnServer(user: string): string[] {
  return [...accountRows(user).values()]
    .filter((r) => r.kind === 'binder' && r.deletedAt == null)
    .map((r) => r.id)
    .sort();
}

let tabs: Tab[] = [];
let reload: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  server.session = null;
  server.rev = 0;
  server.rows.clear();
  localStorage.clear();
  tabs = [];
  tabState.stores = [];
  // A tab that learns another tab handed the device over reloads; here the
  // reload is only counted, and the tab keeps running so its writes can be
  // checked.
  reload = vi.fn<() => void>();
  vi.spyOn(window.location, 'reload').mockImplementation(reload);
  // Start each test on an empty device: a fresh IndexedDB that every tab
  // opened in this test shares.
  vi.stubGlobal('indexedDB', new IDBFactory());
});

afterEach(async () => {
  for (const tab of tabs) {
    await tab
      .as()
      .stopSyncAndWipeLocal()
      .catch(() => {});
    // One window stands in for every tab: take this tab's listeners off it.
    tab.session._resetDeviceSessionForTests();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function tab(): Promise<Tab> {
  const t = await openTab(tabs.length);
  tabs.push(t);
  return t;
}

/** Account A has one binder; two tabs are signed in to it and loaded. */
async function twoTabsSignedInAsA(): Promise<[Tab, Tab]> {
  server.session = 'A';
  accountRows('A').set('binder:b-a1', {
    kind: 'binder',
    id: 'b-a1',
    data: { id: 'b-a1', name: "A's binder" },
    rev: ++server.rev,
    deletedAt: null,
  });
  const t1 = await tab();
  await t1.as().startSync('A');
  const t2 = await tab();
  await t2.as().startSync('A');
  expect(t1.binders()).toEqual(['b-a1']);
  expect(t2.binders()).toEqual(['b-a1']);
  return [t1, t2];
}

describe('signing out in one tab while another still shows the account', () => {
  async function scenario() {
    const [t1, t2] = await twoTabsSignedInAsA();
    // Tab 1: sign out (the server ended the session, then the wipe).
    server.session = null;
    await t1.as().stopSyncAndWipeLocal();
    // Tab 2 still shows A and the person edits there: its diff runs against
    // the IndexedDB tab 1 just emptied.
    await t2.as().persistBindersState([{ id: 'b-a1' }, { id: 'b-a2' }]);
    // Account B signs in on tab 1 without a reload, and tab 2 retries.
    server.session = 'B';
    await t1.as().startSync('B');
    await t2.as().refreshNow();
    await t1.as().refreshNow();
    return { t1, t2 };
  }

  it("without any message between the tabs, none of A's rows reach B's account", async () => {
    // No BroadcastChannel, and a same-window storage event never fires, so
    // tab 2 hears nothing: only the stored stamp stands in its way.
    vi.stubGlobal('BroadcastChannel', undefined);
    const { t1 } = await scenario();
    expect(liveOnServer('B')).toEqual([]);
    expect((await t1.estore.getAllLive('binder')).map((r) => r.id)).toEqual([]);
    expect(t1.binders()).toEqual([]);
    // Nor are they left for a guest: tab 1 signs out again and loads as one.
    server.session = null;
    await t1.as().stopSyncAndWipeLocal();
    await t1.as().hydrateLocal();
    expect(t1.binders()).toEqual([]);
  });

  it('the BroadcastChannel message alone makes tab 2 reload, before it writes anything', async () => {
    const [t1, t2] = await twoTabsSignedInAsA();
    server.session = null;
    await t1.as().stopSyncAndWipeLocal();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    // From here tab 2 writes nothing, not even to a device no one has touched.
    await t2.as().recordUpsert('binder', 'b-late', { id: 'b-late' });
    expect(await t2.estore.getAllLive('binder')).toEqual([]);
  });

  it('without BroadcastChannel, the storage event does the same', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [t1] = await twoTabsSignedInAsA();
    server.session = null;
    await t1.as().stopSyncAndWipeLocal();
    expect(reload).not.toHaveBeenCalled();
    // What the browser delivers to every OTHER tab after the write.
    const key = 'spellcontrol-device-session';
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }));
    // Tab 1 made that token and ignores it; tab 2 never held it.
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('an old message about a token a tab already holds does nothing', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [t1] = await twoTabsSignedInAsA();
    const key = 'spellcontrol-device-session';
    // Tab 1's sign-in announced the token both tabs booted with.
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }));
    await t1.as().recordUpsert('binder', 'b-ok', { id: 'b-ok' });
    expect(reload).not.toHaveBeenCalled();
    expect(liveOnServer('A')).toEqual(['b-a1', 'b-ok']);
  });

  it("A's own rows stay on A's account", async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    await scenario();
    expect(liveOnServer('A')).toEqual(['b-a1']);
  });
});

describe('signing in in one tab while another is a guest', () => {
  it("promotes the guest's queued work and never deletes the account's rows", async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    accountRows('A').set('binder:b-a1', {
      kind: 'binder',
      id: 'b-a1',
      data: { id: 'b-a1' },
      rev: ++server.rev,
      deletedAt: null,
    });
    const t1 = await tab();
    await t1.as().hydrateLocal();
    const t2 = await tab();
    await t2.as().hydrateLocal();
    // The guest builds something in tab 2: queued, as a guest's work is.
    await t2.as().recordUpsert('binder', 'b-guest', { id: 'b-guest' });
    expect(await t2.queue.size()).toBe(1);
    // A signs in on tab 1, which drains the queue and pulls A's binder.
    server.session = 'A';
    await t1.as().startSync('A');
    expect(liveOnServer('A')).toEqual(['b-a1', 'b-guest']);
    // Tab 2, still a guest in memory, persists its own view, which has never
    // seen A's binder. Its diff must not delete it.
    await t2.as().persistBindersState([{ id: 'b-guest' }]);
    await t1.as().refreshNow();
    expect(liveOnServer('A')).toEqual(['b-a1', 'b-guest']);
    expect((await t1.estore.getAllLive('binder')).map((r) => r.id).sort()).toEqual([
      'b-a1',
      'b-guest',
    ]);
  });
});

describe('tabs that only reload', () => {
  it('a tab booting into the account already signed in hands nothing over', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [t1, t2] = await twoTabsSignedInAsA();
    const t3 = await tab();
    await t3.as().startSync('A');
    expect(reload).not.toHaveBeenCalled();
    // The first two still write: no stamp moved under them.
    await t1.as().recordUpsert('binder', 'b-1', { id: 'b-1' });
    await t2.as().recordUpsert('binder', 'b-2', { id: 'b-2' });
    expect(liveOnServer('A')).toEqual(['b-1', 'b-2', 'b-a1']);
    expect(reload).not.toHaveBeenCalled();
  });
});
