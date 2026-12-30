// @vitest-environment happy-dom
/**
 * A removal of more than 500 cards goes in several requests. When an answer is
 * lost the server may hold the removal: screen, device, server and message must
 * agree, an Undo offered must work, and a closed tab must not bring cards back.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { card, openTab, put, putCard, resetFake, server, type Tab } from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

beforeEach(resetFake);

/** `count` cards of their own printings under one import, and one that stays. */
function seed(count: number): void {
  put('import', 'big', { id: 'big', name: 'big', count });
  put('import', 'keep', { id: 'keep', name: 'keep', count: 1 });
  for (let i = 0; i < count; i++) {
    putCard({ ...card(`c${i}`, `Card ${i}`), importId: 'big' });
    server.rows.get(`card:c${i}`)!.importId = 'big';
  }
  putCard({ ...card('stays', 'Opt'), importId: 'keep' });
  server.rows.get('card:stays')!.importId = 'keep';
}

const live = (kind: string) =>
  [...server.rows.values()].filter((r) => r.kind === kind && r.deletedAt == null);

async function quiet(tab: Tab): Promise<void> {
  for (let i = 0; i < 3; i++) {
    for (let t = 0; t < 30; t++) await new Promise<void>((r) => setImmediate(r));
    await tab.sync.writeThroughSettled();
  }
}

async function held(tab: Tab) {
  return {
    screen: tab.useCollectionStore.getState().cards.length,
    device: (await tab.estore.getAllLive('card')).length,
    server: live('card').length,
  };
}
const all = (n: number) => ({ screen: n, device: n, server: n });
/** A store action nobody awaits (an Undo) finishes in its own time. */
const settlesOn = (tab: Tab, n: number) =>
  vi.waitFor(async () => expect(await held(tab)).toEqual(all(n)), {
    timeout: 15_000,
    interval: 20,
  });

async function toasts() {
  const { useToastsStore } = await import('@/store/toasts');
  return useToastsStore.getState().toasts;
}
const messages = async () => (await toasts()).map((t) => t.message);
async function press(label: string): Promise<void> {
  const toast = (await toasts()).find((t) => t.actionLabel === label);
  expect(toast, `a toast offering ${label}`).toBeDefined();
  toast!.onAction!();
}

async function signedIn(count: number): Promise<Tab> {
  seed(count);
  server.pageSize = 5000;
  const tab = await openTab();
  await tab.sync.startSync('u1');
  await quiet(tab);
  (await import('@/store/toasts')).useToastsStore.getState().clear();
  return tab;
}

/**
 * Lose the answer of request `n` from now (the server still takes it). With
 * `gone`, nothing is answered from then on.
 */
function loseAnswer(n: number, gone = false): void {
  let calls = 0;
  server.beforePush = () => {
    calls++;
    if (calls === n) server.lostAnswers = 1;
    if (gone && calls > n) server.pushFails = true;
  };
}

function reconnect(): void {
  server.beforePush = undefined;
  server.pushFails = false;
  server.lostAnswers = 0;
}

/** 1,101 cards: three requests (500 printings each). */
const COUNT = 1101;

describe.each([
  ['first', 1],
  ['middle', 2],
  ['last', 3],
])('a removal whose %s answer is lost', (_name, at) => {
  it('is asked again at once, says nothing went wrong, and its Undo works', async () => {
    const tab = await signedIn(COUNT);
    loseAnswer(at);
    await tab.useCollectionStore.getState().deleteImports(['big']);
    await quiet(tab);
    expect(await held(tab)).toEqual(all(1));
    expect(await messages()).toEqual([`Removed ${COUNT} cards`]);
    await press('Undo');
    await settlesOn(tab, COUNT + 1);
  });

  it('stays removed and queued while the server is away, and finishes later', async () => {
    const tab = await signedIn(COUNT);
    loseAnswer(at, true);
    await tab.useCollectionStore.getState().deleteImports(['big']);
    await quiet(tab);
    expect(await held(tab)).toMatchObject({ screen: 1, device: 1 });
    expect((await messages()).filter((m) => m.startsWith("Couldn't save "))).toEqual([
      expect.stringMatching(/^Couldn't save [\d,]+ changes\. Kept on this device\.$/),
    ]);
    expect(tab.sync.getPendingCount()).toBeGreaterThan(0);
    reconnect();
    await press('Retry');
    await quiet(tab);
    await tab.sync.refreshNow();
    await quiet(tab);
    expect(await held(tab)).toEqual(all(1));
    expect(live('import').map((r) => r.id)).toEqual(['keep']);
    expect(tab.sync.getPendingCount()).toBe(0);
  });

  it('can be undone while the server is away', async () => {
    const tab = await signedIn(COUNT);
    loseAnswer(at, true);
    await tab.useCollectionStore.getState().deleteImports(['big']);
    await quiet(tab);
    await press('Undo');
    await quiet(tab);
    expect(await held(tab)).toMatchObject({ screen: COUNT + 1, device: COUNT + 1 });
    reconnect();
    await tab.sync.refreshNow();
    await quiet(tab);
    await tab.sync.refreshNow();
    await quiet(tab);
    expect(await held(tab)).toEqual(all(COUNT + 1));
    expect(live('import')).toHaveLength(2);
    expect(server.conflicted).toEqual([]);
  });

  it('is finished by the next launch', async () => {
    const tab = await signedIn(COUNT);
    loseAnswer(at, true);
    await tab.useCollectionStore.getState().deleteImports(['big']);
    await quiet(tab);
    reconnect();
    const next = await openTab();
    await next.sync.startSync('u1');
    await quiet(next);
    expect(await held(next)).toEqual(all(1));
    expect(live('import').map((r) => r.id)).toEqual(['keep']);
  });
});

/** Hold request `n` unanswered until released. */
function hang(n: number) {
  let release!: () => void;
  const answered = new Promise<void>((r) => (release = r));
  let reached!: () => void;
  const hung = new Promise<void>((r) => (reached = r));
  let calls = 0;
  server.beforePush = async () => {
    if (++calls !== n) return;
    reached();
    await answered;
    throw new Error('network');
  };
  return { hung, release };
}

/** What a closed tab leaves: nothing more of it runs. */
async function close(tab: Tab, release: () => void): Promise<void> {
  const { lockWrites } = await import('@/lib/sync/wipe-epoch');
  lockWrites();
  server.beforePush = undefined;
  release();
  await tab.sync.writeThroughSettled();
}

it.each([1, 2, 3])('a tab closed at request %i of a removal still removes it all', async (n) => {
  const tab = await signedIn(COUNT);
  const closeTab = await import('@/lib/sync/wipe-epoch');
  const { hung, release } = hang(n);
  void tab.useCollectionStore.getState().deleteImports(['big']);
  await hung;
  closeTab.lockWrites();
  server.beforePush = undefined;
  release();
  await tab.sync.writeThroughSettled();
  const next = await openTab();
  await next.sync.startSync('u1');
  await quiet(next);
  expect(await held(next)).toEqual(all(1));
});

/** Signed in, with the drain of a queued batch waiting for an answer. */
async function behindADrain() {
  seed(3);
  server.pageSize = 5000;
  const tab = await openTab();
  await tab.sync.hydrateLocal();
  await tab.sync.recordUpsert('binder', 'guest', { id: 'guest' });
  const drain = hang(1);
  void tab.sync.startSync('u1');
  await drain.hung;
  return { tab, ...drain };
}

describe('clearing behind a queued batch that gets no answer', () => {
  /** Signed in and loaded, then a change queued and its drain hung. */
  async function loadedBehindADrain() {
    const tab = await signedIn(3);
    const queue = await import('./mutation-queue');
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b', data: { id: 'b' } });
    const drain = hang(1);
    void tab.sync.flushSync();
    await drain.hung;
    return { tab, ...drain };
  }
  const CLEARS = {
    'the collection': (tab: Tab) => tab.useCollectionStore.getState().clearCards(),
    'the last import': (tab: Tab) =>
      tab.useCollectionStore.getState().deleteImports(['big', 'keep']),
  };

  it.each(Object.entries(CLEARS))('%s: offers its Undo at once', async (_name, clear) => {
    const { tab, release } = await loadedBehindADrain();
    await clear(tab);
    expect((await toasts()).some((t) => t.actionLabel === 'Undo')).toBe(true);
    release();
    await quiet(tab);
    await tab.sync.refreshNow();
    await quiet(tab);
    expect(await held(tab)).toEqual(all(0));
  });

  it.each(Object.entries(CLEARS))('%s: stays cleared after a closed tab', async (_name, clear) => {
    const { tab, release } = await loadedBehindADrain();
    void clear(tab);
    await quietWithoutChain();
    await close(tab, release);
    const next = await openTab();
    await next.sync.startSync('u1');
    await quiet(next);
    expect(await held(next)).toEqual(all(0));
  });

  it.each(Object.entries(CLEARS))('%s: its Undo works', async (_name, clear) => {
    const { tab, release } = await loadedBehindADrain();
    await clear(tab);
    await press('Undo');
    release();
    await quiet(tab);
    await tab.sync.refreshNow();
    await quiet(tab);
    expect(await held(tab)).toEqual(all(4));
  });
});

async function quietWithoutChain(): Promise<void> {
  for (let t = 0; t < 60; t++) await new Promise<void>((r) => setImmediate(r));
}

it('a removal that waited behind a drain is stored and survives a closed tab', async () => {
  const { tab, release } = await behindADrain();
  void tab.sync.recordDelete('binder', 'never');
  await quietWithoutChain();
  const queue = await import('./mutation-queue');
  expect((await queue.queuedDeletes()).map((m) => m.id)).toEqual(['never']);
  release();
  await quiet(tab);
});

it('a copy added while a removal is unanswered is not refused', async () => {
  seed(1);
  putCard({ ...card('two', 'Card 0'), importId: 'keep' });
  server.pageSize = 5000;
  const tab = await openTab();
  await tab.sync.startSync('u1');
  await quiet(tab);
  loseAnswer(1, true);
  const cards = () => tab.useCollectionStore.getState().cards;
  await tab.useCollectionStore.getState().replaceAllCards(cards().filter((c) => c.copyId !== 'c0'));
  await quiet(tab);
  reconnect();
  await tab.useCollectionStore
    .getState()
    .replaceAllCards([...cards(), { ...card('three', 'Card 0'), importId: 'keep' } as never]);
  await quiet(tab);
  expect(server.conflicted).toEqual([]);
  expect(live('card').map((r) => r.id)).toContain('three');
});

describe('a removal the server refuses', () => {
  it('is put back, and says which part was', async () => {
    const tab = await signedIn(COUNT);
    let calls = 0;
    server.beforePush = () => {
      if (++calls === 2) server.refusal = { status: 400, message: 'no' };
    };
    await tab.useCollectionStore.getState().deleteImports(['big']);
    await quiet(tab);
    server.refusal = undefined;
    expect(await held(tab)).toEqual(all(COUNT + 1 - 500));
    expect(await messages()).toContain(`Couldn't save 602 of 1,102 changes. Try again.`);
    expect(tab.sync.getPendingCount()).toBe(0);
  });
});

it.each([
  ['the collection', (tab: Tab) => tab.useCollectionStore.getState().clearCards()],
  [
    'the last import',
    (tab: Tab) => tab.useCollectionStore.getState().deleteImports(['big', 'keep']),
  ],
] as const)('a refused clear of %s puts it back and offers no Undo', async (_name, clear) => {
  const tab = await signedIn(3);
  const api = await import('@/lib/account/auth-api');
  vi.spyOn(api, 'clearCollectionSync').mockRejectedValueOnce(
    Object.assign(new Error('no'), { status: 400 })
  );
  await clear(tab);
  await quiet(tab);
  expect(await held(tab)).toEqual(all(4));
  expect((await toasts()).filter((t) => t.actionLabel === 'Undo')).toEqual([]);
  expect(tab.useCollectionStore.getState().error).toBe(
    "Couldn't clear your collection. Try again."
  );
});

describe('a clear after a removal that got no answer', () => {
  /** A card added by hand (no import's removal covers it) and removed, unanswered. */
  async function removedUnanswered(): Promise<Tab> {
    putCard(card('loose', 'Ponder'));
    const tab = await signedIn(3);
    server.pushFails = true;
    const col = tab.useCollectionStore.getState();
    await col.replaceAllCards(col.cards.filter((c) => c.copyId !== 'loose'));
    await quiet(tab);
    expect(await held(tab)).toMatchObject({ device: 4, server: 5 });
    return tab;
  }

  it('keeps that removal when the clear gets none either', async () => {
    const tab = await removedUnanswered();
    const api = await import('@/lib/account/auth-api');
    vi.spyOn(api, 'clearCollectionSync').mockRejectedValue(new Error('network'));
    await tab.useCollectionStore.getState().clearCards();
    await quiet(tab);
    reconnect();
    await tab.sync.refreshNow();
    await quiet(tab);
    expect(await held(tab)).toEqual(all(0));
  });

  it('keeps it when the clear is refused', async () => {
    const tab = await removedUnanswered();
    const api = await import('@/lib/account/auth-api');
    vi.spyOn(api, 'clearCollectionSync').mockRejectedValueOnce(
      Object.assign(new Error('no'), { status: 400 })
    );
    await tab.useCollectionStore.getState().clearCards();
    await quiet(tab);
    reconnect();
    await tab.sync.refreshNow();
    await quiet(tab);
    expect(await held(tab)).toEqual(all(4));
  });
});

it('a clear waiting behind a slow push is not sent for the account that signs in next', async () => {
  const tab = await signedIn(3);
  const api = await import('@/lib/account/auth-api');
  const clear = vi.spyOn(api, 'clearCollectionSync');
  const queue = await import('./mutation-queue');
  await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b', data: { id: 'b' } });
  const { hung, release } = hang(1);
  void tab.sync.flushSync();
  await hung;
  await tab.useCollectionStore.getState().clearCards();
  await tab.sync.stopSyncAndWipeLocal();
  server.beforePush = undefined;
  await tab.sync.startSync('u2');
  release();
  await quiet(tab);
  expect(clear).not.toHaveBeenCalled();
  expect(await queue.size()).toBe(0);
});
