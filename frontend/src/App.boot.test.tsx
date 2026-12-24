// @vitest-environment happy-dom
/**
 * The order of a signed-in launch. `/api/auth/me` is held here, so these show
 * what happens while it is out: the device's rows are read and the landing
 * page's files are fetched (never imported: a failed import would reload the
 * app), and none of it reaches a store or the screen until
 * the answer says whose it is (lib/sync/boot-read).
 */
import 'fake-indexeddb/auto';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Outlet } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({
  events: [] as string[],
  /** The booted tab's collection store: the page mock outlives a module reset. */
  store: null as null | typeof import('./store/collection').useCollectionStore,
}));
const me = vi.hoisted(() => ({
  answer: null as null | ((user: string | null) => void),
  fail: null as null | (() => void),
}));

vi.mock('@/lib/account/auth-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/account/auth-api')>()),
  fetchMe: vi.fn(
    () =>
      new Promise((resolve, reject) => {
        log.events.push('me asked');
        me.answer = (id) => {
          log.events.push('me answered');
          resolve(
            id && {
              user: { id, username: id, role: 'user' },
              autoLinkedAt: null,
              inboxSeenAt: null,
              emailVerified: true,
              hasEmail: true,
              profile: null,
            }
          );
        };
        me.fail = () => {
          log.events.push('me failed');
          reject(new TypeError('Failed to fetch'));
        };
      })
  ),
  pullSync: vi.fn().mockResolvedValue({ rows: [], cursor: 0, hasMore: false }),
  pushSync: vi.fn().mockResolvedValue({ applied: [], cursor: 0 }),
}));
vi.mock('@/components/app-shell/Layout', () => ({ Layout: () => <Outlet /> }));
vi.mock('@/components/collection/CollectionHubLayout', () => ({
  CollectionHubLayout: () => <Outlet />,
}));
vi.mock('@/components/account/AutoLinkBanner', () => ({ AutoLinkBanner: () => null }));
vi.mock('@/components/account/RecoveryBanner', () => ({ RecoveryBanner: () => null }));
vi.mock('@/lib/home/use-first-run-gate', () => ({ useFirstRunGate: () => {} }));
vi.mock('@/lib/trade/use-trade-settlement', () => ({ useTradeSettlement: () => {} }));
vi.mock('@/lib/cards/refresh-image-versions', () => ({ refreshImageVersions: async () => {} }));
vi.mock('./pages/CollectionPage', async () => {
  log.events.push('page imported');
  return {
    CollectionPage: () => (
      <p data-testid="rows">{log.store!((s) => s.binders.map((b) => b.id).join(' '))}</p>
    ),
  };
});

const OWNER_KEY = 'spellcontrol-sync-owner';
const CHUNK = '/assets/CollectionPage-a1.js';

/** The build's list of page files (scripts/page-chunks.mjs), and the files. */
async function serve(url: string): Promise<Response> {
  if (url === '/page-chunks.json') {
    return Response.json({ build: __BUILD_ID__, pages: { '/collection': [CHUNK] }, boot: {} });
  }
  if (url !== CHUNK) return new Response('', { status: 404 });
  log.events.push('page files fetched');
  return new Response('x');
}

/** A device signed in as `owner`, holding one binder row of theirs. */
async function deviceOf(owner: string | null) {
  const estore = await import('./lib/sync/entity-store');
  await estore.putMany('binder', [
    { id: 'their-binder', data: { id: 'their-binder' }, rev: 3, deletedAt: null },
  ]);
  if (!owner) return;
  localStorage.setItem(OWNER_KEY, owner);
  localStorage.setItem('spellcontrol:auth-user', JSON.stringify({ id: owner, username: owner }));
}

/** Boots the app on `/collection` with `/me` held, as a fresh page load does. */
async function boot() {
  vi.resetModules();
  const estore = await import('./lib/sync/entity-store');
  const read = vi.spyOn(estore, 'getAllLive');
  const { useCollectionStore } = await import('./store/collection');
  log.store = useCollectionStore;
  useCollectionStore.setState({ autoRefreshStalePrices: async () => {} } as never);
  const inStore = new Set<string>();
  useCollectionStore.subscribe((s) => {
    for (const b of s.binders) inStore.add(b.id);
    if (s.binders.length > 0 && !log.events.includes('rows in the store'))
      log.events.push('rows in the store');
  });
  const { default: App } = await import('./App');
  render(
    <MemoryRouter initialEntries={['/collection']}>
      <App />
    </MemoryRouter>
  );
  await vi.waitFor(() => expect(me.answer).not.toBeNull());
  const binderReads = () => read.mock.calls.filter(([kind]) => kind === 'binder').length;
  return { estore, inStore, binderReads };
}

/** Long enough for the read ahead and the lazy page, were either going to happen. */
const settle = () => new Promise((r) => setTimeout(r, 400));

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(serve));
  log.events.length = 0;
  me.answer = me.fail = null;
  localStorage.clear();
  vi.resetModules();
  const estore = await import('./lib/sync/entity-store');
  await estore.wipeAll().catch(() => {});
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a signed-in launch', () => {
  it('reads the device and fetches the page while /me is out, and shows nothing', async () => {
    await deviceOf('alice');
    const app = await boot();
    await vi.waitFor(() => expect(app.binderReads()).toBe(1));
    await vi.waitFor(() => expect(log.events).toContain('page files fetched'));
    await settle();
    expect(log.events).not.toContain('page imported');
    expect(log.events).not.toContain('me answered');
    expect([...app.inStore]).toEqual([]);
    expect(screen.queryByText(/their-binder/)).toBeNull();

    me.answer!('alice');
    expect(await screen.findByText('their-binder')).toBeTruthy();
    expect(log.events.indexOf('rows in the store')).toBeGreaterThan(
      log.events.indexOf('me answered')
    );
    // Read once: the hydrate used the rows that were already here.
    expect(app.binderReads()).toBe(1);
  });

  it('a session that ended: the rows read ahead reach no store and are let go', async () => {
    await deviceOf('alice');
    const app = await boot();
    await vi.waitFor(() => expect(app.binderReads()).toBe(1));
    const { _holdsBootReadForTests } = await import('./lib/sync/boot-read');
    expect(_holdsBootReadForTests()).toBe(true);
    me.answer!(null);
    await settle();
    expect([...app.inStore]).toEqual([]);
    expect(screen.queryByText(/their-binder/)).toBeNull();
    // The ended session's rows don't stay in this tab's memory either.
    expect(_holdsBootReadForTests()).toBe(false);
  });

  it('another account answers: nothing of the first one is ever in a store', async () => {
    await deviceOf('alice');
    const app = await boot();
    await vi.waitFor(() => expect(app.binderReads()).toBe(1));
    me.answer!('bob');
    // The stores were hydrated for bob, and from the device as it is now.
    await vi.waitFor(() => expect(app.binderReads()).toBe(2));
    await settle();
    expect(localStorage.getItem(OWNER_KEY)).toBe('bob');
    expect([...app.inStore]).toEqual([]);
  });

  it('another tab signs out after the session check: the rows it wiped stay gone', async () => {
    await deviceOf('alice');
    const app = await boot();
    await vi.waitFor(() => expect(app.binderReads()).toBe(1));
    // The last step of startSync before it takes the held rows, so only the
    // checks on that take stand between them and the stores.
    const last = vi.spyOn(app.estore, 'deleteLegacyDatabasesOnce').mockImplementation(async () => {
      await app.estore.wipeAll('signed-out-elsewhere').catch(() => {});
      localStorage.removeItem(OWNER_KEY);
    });
    me.answer!('alice');
    await vi.waitFor(() => expect(last).toHaveBeenCalled());
    await settle();
    expect([...app.inStore]).toEqual([]);
    expect(screen.queryByText(/their-binder/)).toBeNull();
  });

  it('offline, the remembered account still sees its own rows', async () => {
    await deviceOf('alice');
    const app = await boot();
    await settle();
    me.fail!();
    expect(await screen.findByText('their-binder')).toBeTruthy();
    expect(app.binderReads()).toBe(1);
  });

  it('a guest device reads nothing and fetches no page before /me', async () => {
    await deviceOf(null);
    const app = await boot();
    await settle();
    expect(app.binderReads()).toBe(0);
    expect(log.events).toEqual(['me asked']);
    expect(fetch).not.toHaveBeenCalled();
  });
});
