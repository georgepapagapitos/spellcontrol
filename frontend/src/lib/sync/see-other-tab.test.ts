// @vitest-environment happy-dom
/**
 * Tab B saves a deck and its push is still out. Tab A has nothing left to pull
 * (its own echo came back earlier), so it never read the device again and its
 * next edit of that deck wrote over B's, on the device and on the server.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  card,
  deck,
  openTab,
  put,
  resetFake,
  server,
  slot,
  synced,
  type Tab,
} from '@/test/fake-sync-server';
import { pending } from '@/test/pending';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

type D = ReturnType<typeof deck>;
const decks = (tab: Tab) => tab.useDecksStore.getState().decks as unknown as D[];
const names = (d: D) => d.cards.map((c) => c.card.name);
const onServer = () => server.rows.get('deck:d1')!.data as unknown as D;
const onDevice = async (tab: Tab) => (await tab.estore.getById('deck', 'd1'))!.data as D;
const inStore = (tab: Tab) => decks(tab).find((d) => d.id === 'd1')!;
const extra = slot('d1', 9, 'Duress', null);

/** The person's edit in the tab opened last (a store's lazy imports resolve to it). */
async function rename(tab: Tab, id: string, name: string) {
  tab.useDecksStore.getState().renameDeck(id, name);
  await tab.settle();
}
/** A save in an earlier tab: its own driver, as its store would call it. */
const save = (tab: Tab, id: string, change: (d: D) => Partial<D>) =>
  tab.sync.persistDecksState(decks(tab).map((d) => (d.id === id ? { ...d, ...change(d) } : d)));
const addCard = (tab: Tab) => save(tab, 'd1', (d) => ({ cards: [...d.cards, extra] }));
async function pull(tab: Tab) {
  await tab.sync.refreshNow();
  await tab.settle();
}
/** A save or a rebuild; a rebuild reads all six kinds. */
function rebuilds(tab: Tab) {
  const reads = vi.spyOn(tab.estore, 'getAllLive');
  return () => reads.mock.calls.filter(([kind]) => kind === 'cube').length;
}

/** Two tabs, each with nothing left to pull. */
async function twoTabs() {
  const b = await synced();
  const a = await openTab();
  await a.sync.startSync('u1');
  await a.settle();
  await rename(a, 'd3', 'Three');
  await pull(a);
  return { a, b };
}

/**
 * Tab B saves and its push is held in the server's lap. Through the fake's own
 * hook: each tab imports its own `authApi`, so a spy on this file's misses it.
 */
async function bWritesUnsent(a: Tab, b: Tab) {
  let release = () => {};
  // Let go after the test at the latest, or retiring tab B waits for ever.
  const gate = Promise.race([new Promise<void>((r) => (release = r)), pending()]);
  let held = false;
  server.beforePush = () => {
    server.beforePush = undefined;
    held = true;
    return gate;
  };
  const sent = addCard(b);
  await vi.waitFor(() => expect(held).toBe(true));
  expect(names(await onDevice(a))).toContain('Duress');
  expect(names(onServer())).not.toContain('Duress');
  return { sent, release: () => release() };
}

/** Closed: it answers no more events. */
const gone = (tab: Tab) => vi.spyOn(tab.estore, 'readWriterMarks').mockReturnValue(pending());

async function bothSurvive(a: Tab) {
  await rename(a, 'd1', 'One');
  for (const d of [onServer(), await onDevice(a)]) {
    expect(d.name).toBe('One');
    expect(names(d)).toContain('Duress');
  }
}

beforeEach(resetFake);

describe('an unsent edit of another tab, with nothing left to pull', () => {
  it('survives the writer being closed mid-push', async () => {
    const { a, b } = await twoTabs();
    await bWritesUnsent(a, b);
    await pull(a);
    await bothSurvive(a);
  });

  it('survives its push landing after this tab’s next edit', async () => {
    const { a, b } = await twoTabs();
    const { sent, release } = await bWritesUnsent(a, b);
    await pull(a);
    await rename(a, 'd1', 'One');
    release();
    await sent;
    await a.settle();
    await pull(a);
    expect(onServer().name).toBe('One');
    expect(names(onServer())).toContain('Duress');
  });

  it.each([
    ['fails', () => (server.failAt = server.served + 1)],
    // Held: the check must not wait behind it.
    ['is slow', () => server.before.set(server.served + 1, () => pending())],
  ])('is read on focus when the pull %s', async (_, arrange) => {
    const { a, b } = await twoTabs();
    await bWritesUnsent(a, b);
    gone(b);
    arrange();
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(names(inStore(a))).toContain('Duress'));
    await bothSurvive(a);
  });

  it('is read on focus with no network at all', async () => {
    const { a, b } = await twoTabs();
    await bWritesUnsent(a, b);
    gone(b);
    server.before.set(server.served + 1, () => Promise.reject(new Error('offline')));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(names(inStore(a))).toContain('Duress'));
    vi.restoreAllMocks();
    await bothSurvive(a);
  });

  it('does not undo an edit made while the other tab is being read', async () => {
    const { a, b } = await twoTabs();
    await bWritesUnsent(a, b);
    gone(b);
    server.before.set(server.served + 1, () => pending());
    const read = a.estore.getAllLive;
    let edited = false;
    const spy = vi.spyOn(a.estore, 'getAllLive').mockImplementation(async (kind) => {
      const rows = await read(kind);
      if (kind !== 'deck' || edited) return rows;
      edited = true;
      // The rows are read; the person's edit is saved before they are shown.
      await rename(a, 'd1', 'One');
      spy.mockRestore();
      return rows;
    });
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(edited).toBe(true));
    await a.settle();
    expect(inStore(a).name).toBe('One');
    a.useDecksStore.getState().updateDeck('d1', { color: '#fff' });
    await a.settle();
    expect(onServer().name).toBe('One');
  });

  it('survives between two signed-out tabs, which never pull', async () => {
    vi.stubGlobal('BroadcastChannel', (await import('node:worker_threads')).BroadcastChannel);
    const seed = await openTab();
    await seed.estore.putMany('deck', [
      { id: 'd1', data: deck('d1', []), rev: 0, deletedAt: null },
    ]);
    const b = await openTab();
    await b.sync.hydrateLocal();
    const a = await openTab();
    await a.sync.hydrateLocal();
    await addCard(b);
    await vi.waitFor(() => expect(names(inStore(a))).toContain('Duress'));
    await rename(a, 'd1', 'One');
    expect(names(await onDevice(a))).toContain('Duress');
    expect((await onDevice(a)).name).toBe('One');
  });
});

describe('what it costs', () => {
  it('rebuilds nothing for one tab alone, over 13,000 cards', async () => {
    for (let i = 0; i < 13_000 - 2; i++) put('card', `bulk${i}`, card(`bulk${i}`, `Card ${i}`));
    const tab = await synced();
    await pull(tab);
    const count = rebuilds(tab);
    for (let i = 0; i < 5; i++) {
      await rename(tab, 'd3', `Three ${i}`);
      await pull(tab); // its echo
      await pull(tab); // nothing
      window.dispatchEvent(new Event('focus'));
      await tab.settle();
    }
    expect(count()).toBe(0);
  }, 300_000);

  it('rebuilds once per switch when two tabs edit in turn, over 13,000 cards', async () => {
    for (let i = 0; i < 13_000 - 2; i++) put('card', `bulk${i}`, card(`bulk${i}`, `Card ${i}`));
    const { a, b } = await twoTabs();
    const count = rebuilds(a);
    for (let i = 0; i < 4; i++) {
      await save(b, 'd2', () => ({ name: `B ${i}` }));
      await b.settle();
      await pull(a);
      await rename(a, 'd3', `A ${i}`);
      await pull(b);
    }
    const turns = count();
    expect(turns).toBeLessThanOrEqual(4);
    // Nobody wrote since: empty pulls settle, they don't feed each other.
    await pull(a);
    await pull(b);
    const settled = count();
    for (let i = 0; i < 3; i++) {
      await pull(a);
      await pull(b);
    }
    expect(count()).toBe(settled);
  }, 300_000);

  it('rebuilds once on a switch after the other tab’s save reached the server', async () => {
    const { a, b } = await twoTabs();
    await save(b, 'd2', () => ({ name: 'Pushed' }));
    await b.settle();
    gone(b);
    const count = rebuilds(a);
    // The focus check reads it; the pull that brings the row then has nothing to add.
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(server.served).toBeGreaterThan(0));
    await a.settle();
    await a.settle();
    expect(decks(a).find((d) => d.id === 'd2')!.name).toBe('Pushed');
    expect(count()).toBe(1);
  });

  it('reads the other tab once, though focus and visibility both fire', async () => {
    const { a, b } = await twoTabs();
    await bWritesUnsent(a, b);
    gone(b);
    const count = rebuilds(a);
    const read = vi.spyOn(a.estore, 'readWriterMarks');
    server.before.set(server.served + 1, () => pending());
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(names(inStore(a))).toContain('Duress'));
    await a.settle();
    expect(read).toHaveBeenCalled();
    expect(count()).toBe(1);
  });
});
