// @vitest-environment happy-dom
/**
 * Tab B saves a deck and its push is still out. Tab A has nothing left to pull
 * (its own echo came back earlier), so it never read the device again and its
 * next edit of that deck wrote over B's, on the device and on the server.
 */
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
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

/** Every pull from here on, not just the next: another tab's would take that. */
function everyPull(answer: () => unknown) {
  for (let n = 1; n <= 50; n++) server.before.set(server.served + n, answer);
}
const hang = () => everyPull(() => pending());

/** Holds the next `times` device writes of this tab's saves, one `release` each. */
function holdWrites(tab: Tab, times = 1) {
  const releases: (() => void)[] = [];
  const write = tab.estore.rewriteMany;
  const spy = vi.spyOn(tab.estore, 'rewriteMany');
  for (let i = 0; i < times; i++) {
    const gate = Promise.race([new Promise<void>((r) => releases.push(r)), pending()]);
    spy.mockImplementationOnce(async (...args) => {
      await gate;
      return write(...args);
    });
  }
  return { spy, release: (i = 0) => releases[i]() };
}

const triggers: [string, (tab: Tab) => unknown][] = [
  ['the focus check', () => window.dispatchEvent(new Event('focus'))],
  ['a pull', (tab) => void tab.sync.refreshNow()],
];
/** A pull trigger needs its pull to answer; the focus check must not. */
const quiet = (by: string) => by === 'the focus check' && hang();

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
    ['fails', () => everyPull(() => Promise.reject(new Error('network')))],
    // Held: the check must not wait behind it.
    ['is slow', hang],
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
    everyPull(() => Promise.reject(new Error('offline')));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(names(inStore(a))).toContain('Duress'));
    vi.restoreAllMocks();
    await bothSurvive(a);
  });

  it.each(triggers)('does not undo an edit made while %s reads', async (by, trigger) => {
    const { a, b } = await twoTabs();
    await bWritesUnsent(a, b);
    gone(b);
    quiet(by);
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
    trigger(a);
    await vi.waitFor(() => expect(edited).toBe(true));
    await a.settle();
    expect(inStore(a).name).toBe('One');
    a.useDecksStore.getState().updateDeck('d1', { color: '#fff' });
    await a.settle();
    expect(onServer().name).toBe('One');
  });

  it.each(triggers)(
    'keeps an edit still on its way to the device when %s runs',
    async (by, trigger) => {
      const { a, b } = await twoTabs();
      await bWritesUnsent(a, b);
      gone(b);
      quiet(by);
      const writes = holdWrites(a);
      a.useDecksStore.getState().renameDeck('d1', 'One');
      await vi.waitFor(() => expect(writes.spy).toHaveBeenCalled());
      trigger(a);
      await a.settle();
      expect(inStore(a).name).toBe('One');
      writes.release();
      await a.settle();
      expect(inStore(a).name).toBe('One');
      a.useDecksStore.getState().updateDeck('d1', { color: '#fff' });
      await a.settle();
      expect(onServer().name).toBe('One');
    }
  );

  it('waits for a save that starts while it is waiting for another', async () => {
    const { a, b } = await twoTabs();
    await bWritesUnsent(a, b);
    gone(b);
    hang();
    const writes = holdWrites(a, 2);
    a.useDecksStore.getState().renameDeck('d1', 'One');
    await vi.waitFor(() => expect(writes.spy).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event('focus'));
    await a.settle();
    a.useDecksStore.getState().renameDeck('d1', 'Two');
    await a.settle();
    writes.release(0);
    await a.settle();
    expect(inStore(a).name).toBe('Two');
    writes.release(1);
    await a.settle();
    expect(inStore(a).name).toBe('Two');
  });

  it('is read on focus while an earlier pull is still waiting for the server', async () => {
    const { a, b } = await twoTabs();
    hang();
    void a.sync.refreshNow();
    await a.settle();
    await bWritesUnsent(a, b);
    gone(b);
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(names(inStore(a))).toContain('Duress'));
  });

  it('is left to a pull that holds rows it has not shown', async () => {
    const { a, b } = await twoTabs();
    for (const id of ['d7', 'd8', 'd9']) put('deck', id, deck(id, []));
    server.pageSize = 2;
    let release = () => {};
    const gate = Promise.race([new Promise<void>((r) => (release = r)), pending()]);
    server.before.set(server.served + 2, () => gate);
    const pulling = a.sync.refreshNow();
    await vi.waitFor(async () => expect(await a.estore.getById('deck', 'd8')).toBeDefined());
    await bWritesUnsent(a, b);
    gone(b);
    const count = rebuilds(a);
    window.dispatchEvent(new Event('focus'));
    await a.settle();
    expect(count()).toBe(0);
    release();
    await pulling;
    await a.settle();
    expect(count()).toBe(1);
    expect(names(inStore(a))).toContain('Duress');
    expect(decks(a).map((d) => d.id)).toContain('d9');
  });

  it('reads nothing once another tab has handed the device over', async () => {
    const { a, b } = await twoTabs();
    hang();
    // The message that says so never arrives.
    await b.estore.wipeAll('the-next-account');
    const theirs = { id: 'theirs', data: deck('theirs', []), rev: 1, deletedAt: null };
    // Written as the next account's tab would: b's own write is now refused.
    const db = await openDB('spellcontrol-sync');
    await db.put('decks', theirs);
    db.close();
    expect((await a.estore.getById('deck', 'theirs'))!.data).toBeDefined();
    gone(b);
    const reads = vi.spyOn(a.estore, 'readWriterMarks');
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(reads).toHaveBeenCalled());
    await a.settle();
    expect(decks(a).map((d) => d.id)).not.toContain('theirs');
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
