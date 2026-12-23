// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The server's owner check (E1126), end to end through the real request layer.
// A tab that still holds account A's rows can send them after another tab
// signed in as B; the cookie then says B. The client names the account it acts
// for, the server refuses a mismatch with 412 `owner_mismatch`, and the tab
// ends up exactly where a tab that heard of the hand-over ends up: foreign, so
// no save-failure toast, no retry, no revert, no pull cursor moved.
//
// `fetch` is the server here (same rules as routes/sync.ts and owner-guard.ts),
// so auth-api and fetch-utils run for real. The stores are fakes routed to
// whichever tab is being driven, as in cross-tab-session.test.ts.

type Row = { kind: string; id: string; data: unknown; rev: number; deletedAt: number | null };

const server = vi.hoisted(() => ({
  /** Whose cookie the browser holds; null once signed out. */
  session: null as string | null,
  rev: 0,
  rows: new Map<string, Map<string, unknown>>(),
  calls: [] as Array<{ method: string; path: string; owner: string | null; status: number }>,
  /** Runs while a request is on the wire, before the server reads the cookie. */
  onWire: null as null | ((n: number) => Promise<void>),
  fetches: 0,
}));

const tabState = vi.hoisted(() => ({
  current: 0,
  /** Each tab's own guarded fetch, as each real tab has its own window. */
  fetches: [] as Array<typeof fetch>,
  stores: [] as Array<Record<string, Record<string, unknown>>>,
}));

function accountRows(user: string): Map<string, Row> {
  let rows = server.rows.get(user);
  if (!rows) server.rows.set(user, (rows = new Map()));
  return rows as Map<string, Row>;
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function fakeServer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  const method = init?.method ?? 'GET';
  const owner = new Headers(init?.headers).get('X-SpellControl-Owner');
  const n = ++server.fetches;
  await server.onWire?.(n);
  const answer = (status: number, body: unknown) => {
    server.calls.push({ method, path: url.pathname, owner, status });
    return reply(status, body);
  };
  if (!server.session) return answer(401, { error: 'Authentication required.' });
  if (owner && owner !== server.session) {
    return answer(412, {
      error: 'This tab was signed in as a different account.',
      code: 'owner_mismatch',
    });
  }
  const rows = accountRows(server.session);
  if (method === 'GET') {
    const since = Number(url.searchParams.get('since') ?? 0);
    const page = [...rows.values()].filter((r) => r.rev > since);
    return answer(200, { rows: page, cursor: server.rev, hasMore: false });
  }
  const body = JSON.parse(String(init?.body)) as {
    upserts?: Array<{ kind: string; id: string; data: unknown }>;
    deletions?: Array<{ kind: string; id: string }>;
  };
  const applied = [];
  for (const u of body.upserts ?? []) {
    const row = { kind: u.kind, id: u.id, data: u.data, rev: ++server.rev, deletedAt: null };
    rows.set(`${u.kind}:${u.id}`, row);
    applied.push({ kind: u.kind, id: u.id, rev: row.rev, deletedAt: null });
  }
  for (const d of body.deletions ?? []) {
    const row = { kind: d.kind, id: d.id, data: null, rev: ++server.rev, deletedAt: Date.now() };
    rows.set(`${d.kind}:${d.id}`, row);
    applied.push({ kind: d.kind, id: d.id, rev: row.rev, deletedAt: row.deletedAt });
  }
  return answer(200, { applied, cursor: server.rev });
}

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

/** One browser tab: a fresh copy of the sync layer and of everything it imports. */
async function openTab(index: number) {
  vi.resetModules();
  tabState.current = index;
  const sync = await import('./');
  const estore = await import('./entity-store');
  const queue = await import('./mutation-queue');
  const session = await import('./device-session');
  const { useToastsStore } = await import('@/store/toasts');
  sync._setAutoPushEnabledForTests(false);
  // This tab's own owner guard, wrapped over the server.
  const guard = await import('./owner-header');
  globalThis.fetch = fakeServer as typeof fetch;
  guard.installOwnerGuard();
  tabState.fetches[index] = globalThis.fetch;
  // Whichever tab is being driven sends the request.
  globalThis.fetch = ((input, init) =>
    tabState.fetches[tabState.current](input, init)) as typeof fetch;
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
let tabs: Tab[] = [];
let reload: ReturnType<typeof vi.fn<() => void>>;

const liveOnServer = (user: string): string[] =>
  [...accountRows(user).values()]
    .filter((r) => r.kind === 'binder' && r.deletedAt == null)
    .map((r) => r.id)
    .sort();

function seed(user: string, id: string): void {
  accountRows(user).set(`binder:${id}`, {
    kind: 'binder',
    id,
    data: { id, name: id },
    rev: ++server.rev,
    deletedAt: null,
  });
}

beforeEach(async () => {
  server.session = null;
  server.rev = 0;
  server.rows.clear();
  server.calls = [];
  server.onWire = null;
  server.fetches = 0;
  localStorage.clear();
  tabs = [];
  tabState.stores = [];
  reload = vi.fn<() => void>();
  vi.spyOn(window.location, 'reload').mockImplementation(reload);
  vi.stubGlobal('indexedDB', new IDBFactory());
  // No message between tabs: a frozen or throttled tab hears nothing.
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('fetch', fakeServer);
  tabState.fetches = [];
});

afterEach(async () => {
  for (const t of tabs) {
    await t
      .as()
      .stopSyncAndWipeLocal()
      .catch(() => {});
    t.session._resetDeviceSessionForTests();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Both tabs signed in as A, loaded and settled. */
async function twoTabsAsA(): Promise<[Tab, Tab]> {
  server.session = 'A';
  seed('A', 'b-a1');
  const t1 = await openTab(0);
  tabs.push(t1);
  await t1.as().startSync('A');
  // Opened after tab 1's sign-in announced itself, like a tab opened later.
  const t2 = await openTab(1);
  tabs.push(t2);
  await t2.as().startSync('A');
  expect(t1.binders()).toEqual(['b-a1']);
  return [t1, t2];
}

/** Tab 2 signs out and B signs in there, while tab 1 hears nothing. */
async function handOverToB(t2: Tab): Promise<void> {
  tabState.current = 1;
  await t2.as().stopSyncAndWipeLocal();
  server.session = 'B';
  await t2.as().startSync('B');
}

describe('a stale tab whose cookie changed hands mid-push', () => {
  it('a later slice refused as owner_mismatch ends foreign: no failure toast, no retry, nothing for B', async () => {
    const [t1, t2] = await twoTabsAsA();
    server.calls = [];
    server.fetches = 0;
    // 2001 new binders: two slices (the chunk is 2000). The hand-over lands
    // while the second slice is on the wire, after the start-of-push check
    // and the in-memory stale check both passed.
    server.onWire = async (n) => {
      if (n !== 2) return;
      server.onWire = null;
      await handOverToB(t2);
      tabState.current = 0;
    };
    const next = [{ id: 'b-a1' }, ...Array.from({ length: 2001 }, (_, i) => ({ id: `n-${i}` }))];
    await t1.as().persistBindersState(next);
    await t1.as().flushSync();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

    const pushes = server.calls.filter((c) => c.method === 'POST' && c.path === '/api/sync');
    // Every push named A; the first landed on A's own account, the second was refused.
    expect(pushes.map((c) => [c.owner, c.status])).toEqual([
      ['A', 200],
      ['A', 412],
    ]);
    expect(liveOnServer('B')).toEqual([]);
    // The refused slice never landed anywhere: A's binder plus 2001 would be 2002.
    expect(liveOnServer('A').length).toBeLessThan(2002);
    expect(liveOnServer('A').length).toBeGreaterThanOrEqual(2000);
    // Foreign, like a tab that heard of the hand-over: nothing reported.
    expect(t1.session.isForeignSession()).toBe(true);
    expect(t1.toasts()).toEqual([]);
    expect(t1.as().hasSyncError()).toBe(false);
    // No retry is left to fire: the foreign tab sends nothing more.
    const sent = server.calls.filter((c) => c.method === 'POST').length;
    await t1.as().pushUnsyncedRows();
    await t1.as().refreshNow();
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(sent);
  });

  it('a refused delete is not reverted and says nothing', async () => {
    const [t1, t2] = await twoTabsAsA();
    let revert: ReturnType<typeof vi.spyOn> | undefined;
    server.onWire = async () => {
      server.onWire = null;
      // Spied from here: the save's own writes are done, a revert is not.
      revert = vi.spyOn(t1.estore, 'rewriteMany');
      await handOverToB(t2);
      tabState.current = 0;
    };
    await t1.as().persistBindersState([]);
    await t1.as().flushSync();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(revert).toBeDefined();
    expect(revert).not.toHaveBeenCalled();
    expect(t1.toasts()).toEqual([]);
    expect(t1.as().hasSyncError()).toBe(false);
    // The refused delete was never applied to anyone's account.
    expect(liveOnServer('A')).toEqual(['b-a1']);
    // Not even a tombstone for B: the push was refused, not applied to B.
    expect([...accountRows('B').keys()]).toEqual([]);
    expect(server.calls.filter((c) => c.method === 'POST').map((c) => c.status)).toEqual([412]);
  });

  it('a pull answered owner_mismatch applies nothing and keeps the cursor', async () => {
    // The cookie moves to B while the GET is on the wire, and nothing tells
    // this tab (no message, no stamp change: only the server can). Its first
    // push-time checks have long passed, so the 412 is all that stands between
    // B's rows and this tab's stores.
    const [t1] = await twoTabsAsA();
    const cursorKey = 'spellcontrol-sync-cursor';
    seed('B', 'b-b1');
    const cursor = localStorage.getItem(cursorKey);
    server.calls = [];
    server.onWire = async () => {
      server.onWire = null;
      server.session = 'B';
    };
    await t1.as().refreshNow();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    const pulls = server.calls.filter((c) => c.method === 'GET');
    expect(pulls.map((c) => [c.owner, c.status])).toEqual([['A', 412]]);
    expect(t1.binders()).toEqual(['b-a1']);
    expect((await t1.estore.getAllLive('binder')).map((r) => r.id)).toEqual(['b-a1']);
    expect(localStorage.getItem(cursorKey)).toBe(cursor);
    expect(t1.toasts()).toEqual([]);
    expect(t1.as().hasSyncError()).toBe(false);
    expect(t1.session.isForeignSession()).toBe(true);
  });
});

describe('a guest signing in', () => {
  it('promotes the queued work: the push names the account that just signed in, and lands', async () => {
    const t1 = await openTab(0);
    tabs.push(t1);
    await t1.as().hydrateLocal();
    await t1.as().recordUpsert('binder', 'b-guest', { id: 'b-guest' });
    expect(await t1.queue.size()).toBe(1);
    // As a guest nothing is sent, and nothing names an account.
    expect(server.calls).toEqual([]);

    server.session = 'A';
    await t1.as().startSync('A');
    const pushes = server.calls.filter((c) => c.method === 'POST');
    expect(pushes.map((c) => [c.owner, c.status])).toEqual([['A', 200]]);
    expect(liveOnServer('A')).toEqual(['b-guest']);
    expect(await t1.queue.size()).toBe(0);
    expect(t1.session.isForeignSession()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
