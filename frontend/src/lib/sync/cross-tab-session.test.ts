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
      pendingResults: [],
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
  const { useToastsStore } = await import('@/store/toasts');
  sync._setAutoPushEnabledForTests(false);
  /** Drive this tab: the stores the driver touches from now on are its own. */
  const as = () => {
    tabState.current = index;
    return sync;
  };
  const binders = () =>
    ((tabState.stores[index]?.collection?.binders ?? []) as Array<{ id: string }>).map((b) => b.id);
  const toasts = () => useToastsStore.getState().toasts.map((t) => t.message);
  return { as, estore, queue, session, binders, toasts };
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

describe('two tabs locked after the session expired (E1125)', () => {
  /** A's session ended with one unsaved binder on the device; both tabs boot locked. */
  async function twoLockedTabs(): Promise<[Tab, Tab]> {
    server.session = null;
    localStorage.setItem('spellcontrol-sync-owner', 'A');
    const t1 = await tab();
    await t1.estore.putMany('binder', [
      { id: 'b-unsaved', data: { id: 'b-unsaved' }, rev: 0, deletedAt: null },
    ]);
    await expect(t1.as().hydrateLocal()).resolves.toEqual({ unsynced: 1, games: 0 });
    const t2 = await tab();
    await expect(t2.as().hydrateLocal()).resolves.toEqual({ unsynced: 1, games: 0 });
    return [t1, t2];
  }

  it('a sign-in after a full page load still tells the other locked tab, whose Clear then deletes nothing', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [, t2] = await twoLockedTabs();
    // Tab 1 leaves for Google and comes back: a fresh page, signed in as A.
    server.session = 'A';
    const back = await tab();
    await back.as().startSync('A');
    expect(liveOnServer('A')).toEqual(['b-unsaved']);
    // Tab 2 never heard (no channel, no cross-tab storage event here) and
    // presses Clear this device.
    await expect(t2.as().clearLockedDevice()).resolves.toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect((await back.estore.getAllLive('binder')).map((r) => r.id)).toEqual(['b-unsaved']);
  });

  it('a lock that outlived its tab still hands over on the sign-in that follows', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [t1] = await twoLockedTabs();
    server.session = 'A';
    const back = await tab();
    await back.as().startSync('A');
    // Tab 1 (still locked in memory) finds the stamp moved on its next check.
    await expect(t1.estore.confirmDeviceSession()).resolves.toBe(false);
  });
});

describe('an owner key that cannot be written (E1125)', () => {
  it('does not hand over on every boot, so tabs never reload each other', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const real = localStorage;
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => real.getItem(k),
      removeItem: (k: string) => real.removeItem(k),
      clear: () => real.clear(),
      setItem: (k: string, v: string) => {
        if (k === 'spellcontrol-sync-owner') throw new Error('QuotaExceededError');
        real.setItem(k, v);
      },
    });
    server.session = 'A';
    const t1 = await tab();
    await t1.as().startSync('A');
    const t2 = await tab();
    await t2.as().startSync('A');
    const t3 = await tab();
    await t3.as().startSync('A');
    // No hand-over was announced, so nothing would reload the others.
    expect(real.getItem('spellcontrol-device-session')).toBeNull();
    await expect(t1.estore.confirmDeviceSession()).resolves.toBe(true);
    await expect(t2.estore.confirmDeviceSession()).resolves.toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a tab that lost the device to another tab (E1125)', () => {
  it("signing out there deletes none of the guest's queued work and says nothing", async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [t1, t2] = await twoTabsSignedInAsA();
    server.session = null;
    await t1.as().stopSyncAndWipeLocal();
    await t1.as().hydrateLocal();
    // The guest now on tab 1 builds something: queued for their sign-in.
    await t1.as().recordUpsert('binder', 'b-guest', { id: 'b-guest' });
    expect(await t1.queue.size()).toBe(1);
    // Tab 2 never heard, and its own sign-out runs the wipe.
    await expect(t2.as().stopSyncAndWipeLocal()).rejects.toThrow();
    expect(await t1.queue.size()).toBe(1);
    expect((await t1.estore.getAllLive('binder')).map((r) => r.id)).toEqual(['b-guest']);
    expect(t2.toasts().filter((m) => /couldn't be cleared/.test(m))).toEqual([]);
    expect(localStorage.getItem('spellcontrol-sync-wipe-pending')).toBeNull();
  });
});

describe('a session check that raced a same-account sign-in in another tab (E1125)', () => {
  it('asks again instead of locking the device that tab just signed back in', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    server.session = null;
    localStorage.setItem('spellcontrol-sync-owner', 'A');
    const locked = await tab();
    await locked.as().hydrateLocal();
    // Tab 2 boots: its /me goes out (the checkpoint is read first)...
    const late = await tab();
    const checkpoint = await late.as().deviceCheckpoint();
    // ...and before the 401 comes back, the locked tab signs back in as A.
    server.session = 'A';
    await locked.as().startSync('A');
    // Either way it doesn't lock the device that was just signed back in: it
    // asks again, or (having adopted the stamp when it read the checkpoint,
    // E1127) finds the sign-in's new one and reloads.
    const found = await late.as().hydrateLocal(checkpoint);
    expect(found === 'recheck' || (found === null && reload.mock.calls.length === 1)).toBe(true);
    expect(localStorage.getItem('spellcontrol-session-locked')).toBeNull();
  });
});

/** What a tab on a build from before stamps does to the copies: its clears
 *  take a store's copy with them and write none back. */
function dropStampCopies(stores: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('spellcontrol-sync');
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(stores, 'readwrite');
      for (const s of stores) tx.objectStore(s).delete('\u0000device-session');
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

/** Every store's stamp copy that is present. */
function stampCopies(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('spellcontrol-sync');
    req.onsuccess = () => {
      const db = req.result;
      const names = [...db.objectStoreNames];
      const tx = db.transaction(names, 'readonly');
      const found: string[] = [];
      let left = names.length;
      for (const n of names) {
        const r = tx.objectStore(n).get('\u0000device-session');
        r.onsuccess = () => {
          if (r.result) found.push(r.result.stamp);
          if (--left === 0) {
            db.close();
            resolve(found);
          }
        };
      }
    };
    req.onerror = () => reject(req.error);
  });
}

/** Overwrite one store's copy, as a divergent older copy would read. */
function putStampCopy(store: string, stamp: string, at: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('spellcontrol-sync');
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put({
        id: '\u0000device-session',
        data: null,
        rev: 0,
        deletedAt: 1,
        stamp,
        at,
      });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

describe('stamp copies that disagree, during a rollout (review of #3267)', () => {
  async function writesEverywhere(t: Tab, suffix: string) {
    await t.as().recordUpsert('deck', `d-${suffix}`, { id: `d-${suffix}`, cards: [] });
    await t.as().recordUpsert('card', `c-${suffix}`, { copyId: `c-${suffix}` }, 'imp');
    await t.as().recordUpsert('binder', `b-${suffix}`, { id: `b-${suffix}` });
  }

  it("an old build's Clear collection (three copies gone): no tab reloads, and the next write heals them", async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [t1] = await twoTabsSignedInAsA();
    await dropStampCopies(['cards', 'imports', 'lists']);
    expect(await stampCopies()).toHaveLength(4);
    await writesEverywhere(t1, '1');
    expect(await stampCopies()).toHaveLength(7);
    const fresh = await tab();
    await fresh.as().startSync('A');
    await writesEverywhere(fresh, '2');
    await writesEverywhere(t1, '3');
    expect(reload).not.toHaveBeenCalled();
    expect(liveOnServer('A')).toEqual(['b-1', 'b-2', 'b-3', 'b-a1']);
  });

  it("an old build's sign-out wipe (every copy gone) is a hand-over: the old tab stops, a new one boots, no loop", async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [t1] = await twoTabsSignedInAsA();
    await dropStampCopies(['imports', 'cards', 'binders', 'decks', 'games', 'lists', 'cubes']);
    // Tab 1's next write finds every copy gone: it writes nothing and reloads.
    await t1.as().recordUpsert('binder', 'b-stale', { id: 'b-stale' });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(liveOnServer('A')).toEqual(['b-a1']);
    // The reload boots fresh: it stamps the device and writes normally, and
    // nothing reloads again.
    const fresh = await tab();
    await fresh.as().startSync('A');
    await writesEverywhere(fresh, '2');
    await writesEverywhere(fresh, '3');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(liveOnServer('A')).toEqual(['b-2', 'b-3', 'b-a1']);
  });

  it('a device that never had a stamp gets one at boot, and a guest writes normally on it', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const guest = await tab();
    await guest.as().hydrateLocal();
    expect(await stampCopies()).toHaveLength(7);
    await guest.as().recordUpsert('binder', 'b-guest', { id: 'b-guest' });
    expect(reload).not.toHaveBeenCalled();
    expect((await guest.estore.getAllLive('binder')).map((r) => r.id)).toEqual(['b-guest']);
  });

  it('a boot finding an older copy in one store keeps the newest everywhere, and writes go through', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    await twoTabsSignedInAsA();
    await putStampCopy('cards', 'an-older-stamp', 1);
    const fresh = await tab();
    await fresh.as().startSync('A');
    await writesEverywhere(fresh, '2');
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a tab that boots while another signs out (E1127)', () => {
  it('reloads instead of keeping what it loaded before the sign-out', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [t1] = await twoTabsSignedInAsA();
    // Tab 3 starts loading (its stores read storage now)...
    const booting = await tab();
    // ...then tab 1 signs out, and tab 3's boot adopts the new stamp.
    server.session = null;
    await t1.as().stopSyncAndWipeLocal();
    await expect(booting.as().hydrateLocal()).resolves.toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('a failed rebuild, then the reload its notice offers (E1127)', () => {
  it('the fresh page is still locked, and tombstones nothing', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    server.session = null;
    localStorage.setItem('spellcontrol-sync-owner', 'A');
    const t1 = await tab();
    await t1.estore.putMany('binder', [
      { id: 'b-1', data: { id: 'b-1' }, rev: 3, deletedAt: null },
      { id: 'b-2', data: { id: 'b-2' }, rev: 4, deletedAt: null },
    ]);
    await t1.as().hydrateLocal();
    // Signing back in: the rebuild can't read the device.
    server.session = 'A';
    const realGetAllLive = t1.estore.getAllLive;
    vi.spyOn(t1.estore, 'getAllLive').mockRejectedValueOnce(new Error('IDB read failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await t1.as().startSync('A');
    // Reload: a fresh page, whose rebuild fails the same way.
    const reloaded = await tab();
    vi.spyOn(reloaded.estore, 'getAllLive').mockRejectedValueOnce(new Error('IDB read failed'));
    await reloaded.as().startSync('A');
    await reloaded.as().persistBindersState([]);
    expect((await realGetAllLive('binder')).map((r) => r.id).sort()).toEqual(['b-1', 'b-2']);
    expect(Object.keys(Object.fromEntries(accountRows('A')))).toEqual([]);
  });
});

describe("a stale tab's own sign-out (review of #3268)", () => {
  it('a refused wipe announces nothing, and the tab that holds the device does not reload', async () => {
    // The real BroadcastChannel: tab 1 would hear any announcement.
    const [t1, t2] = await twoTabsSignedInAsA();
    // Tab 1 signs out and B signs in there: tab 1 holds the device now.
    server.session = null;
    await t1.as().stopSyncAndWipeLocal();
    server.session = 'B';
    await t1.as().startSync('B');
    await new Promise((r) => setTimeout(r, 50));
    const announced = localStorage.getItem('spellcontrol-device-session');
    // Tab 2 is stale (it heard tab 1 and is reloading), and its own
    // sign-out runs the wipe anyway: refused.
    await expect(t2.as().stopSyncAndWipeLocal()).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 50));
    expect(localStorage.getItem('spellcontrol-device-session')).toBe(announced);
    expect(t1.session.isForeignSession()).toBe(false);
    await t1.as().recordUpsert('binder', 'b-b1', { id: 'b-b1' });
    expect(liveOnServer('B')).toEqual(['b-b1']);
  });

  it("the second token never trips the same tab's next account: it writes normally", async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [t1] = await twoTabsSignedInAsA();
    server.session = null;
    await t1.as().stopSyncAndWipeLocal();
    server.session = 'B';
    await t1.as().startSync('B');
    await t1.as().recordUpsert('binder', 'b-b1', { id: 'b-b1' });
    await t1.as().recordUpsert('deck', 'd-b1', { id: 'd-b1', cards: [] });
    expect(t1.session.isForeignSession()).toBe(false);
    expect(liveOnServer('B')).toEqual(['b-b1']);
  });
});
