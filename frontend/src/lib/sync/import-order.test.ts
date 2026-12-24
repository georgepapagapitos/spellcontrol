// @vitest-environment happy-dom
/**
 * A Replace import lost the collection. The import row and the card rows were
 * pushed by separate saves, in whichever order their IndexedDB work ended; with
 * the import first, the server deleted the old import's cards, the card push's
 * printing checks then named copies that were gone, and the re-imported copies
 * were refused. The fake server here has the real route's cascade and checks.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card, openTab, resetFake, server, type Tab } from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

let tab: Tab;
let undo: (() => void) | undefined;
let slow = false;
let cardWritesFail = false;

/** A file of `n` printings, under copy ids of its own. */
const file = (prefix: string, n: number) => ({
  cards: Array.from({ length: n }, (_, i) => card(`${prefix}${i}`, `Card ${i}`)),
  scryfallHits: n,
  scryfallMisses: 0,
  detectedFormat: 'plain',
  unresolvedNames: [],
  fetchErrors: [],
});

const store = () => tab.useCollectionStore.getState();
const importFile = async (prefix: string, n: number, mode: 'replace' | 'merge' = 'replace') => {
  const id = await store().importCards(file(prefix, n) as never, `${prefix}.csv`, mode);
  await tab.settle();
  return id;
};

const liveIds = (kind: string) =>
  [...server.rows.values()]
    .filter((r) => r.kind === kind && r.deletedAt == null)
    .map((r) => r.id)
    .sort();

/** The server, the device and the screen hold exactly these copies. */
async function expectCopies(expected: string[]): Promise<void> {
  const want = [...expected].sort();
  expect(liveIds('card'), 'on the server').toEqual(want);
  expect((await tab.estore.getAllLive('card')).map((r) => r.id).sort(), 'on the device').toEqual(
    want
  );
  expect(
    store()
      .cards.map((c) => c.copyId)
      .sort(),
    'on screen'
  ).toEqual(want);
}
const copies = (prefix: string, n: number) => file(prefix, n).cards.map((c) => c.copyId);

/** A new tab over the same device, as after a reload. */
async function reload(): Promise<void> {
  tab = await open();
  await tab.sync.startSync('u1');
  await tab.settle();
}

/** A tab whose card writes can be made the slowest work of a save. */
async function open(): Promise<Tab> {
  const next = await openTab();
  const real = next.estore.rewriteMany;
  vi.spyOn(next.estore, 'rewriteMany').mockImplementation(async (kind, ids, decide) => {
    if (cardWritesFail && kind === 'card') throw new Error('quota');
    if (slow && kind === 'card') await new Promise((r) => setTimeout(r, 30));
    return real(kind, ids, decide);
  });
  const { toast } = await import('@/store/toasts');
  vi.spyOn(toast, 'show').mockImplementation(((t: { onAction?: () => void }) => {
    if (t.onAction) undo = t.onAction;
    return '';
  }) as never);
  return next;
}

/** Where each request put its card changes and its import deletions. */
const requestOrder = () =>
  server.pushed.flatMap((p, request) =>
    [...p.upserts, ...p.deletions].map((op) => ({
      request,
      card: op.kind === 'card',
      importDelete: op.kind === 'import' && p.deletions.includes(op),
    }))
  );
function expectCardsBeforeImportDeletes(): void {
  const ops = requestOrder();
  const firstDelete = ops.find((o) => o.importDelete)?.request ?? Infinity;
  expect(Math.max(...ops.filter((o) => o.card).map((o) => o.request))).toBeLessThanOrEqual(
    firstDelete
  );
}

/** Keep the first push of `act` at the server until `meanwhile` has begun. */
async function whileSending(act: () => Promise<unknown>, meanwhile: () => unknown) {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  let reached = false;
  server.beforePush = () => {
    server.beforePush = undefined;
    reached = true;
    return held;
  };
  await act();
  await vi.waitFor(() => expect(reached).toBe(true));
  const next = meanwhile();
  await new Promise((r) => setTimeout(r, 100));
  release();
  await next;
  await tab.settle();
}

beforeEach(async () => {
  await resetFake();
  server.pageSize = 10_000;
  slow = false;
  cardWritesFail = false;
  undo = undefined;
  await reload();
});
afterEach(() => vi.restoreAllMocks());

describe.each([
  ['', false],
  [', with the card save the slowest', true],
])('signed in%s', (_name, delayed) => {
  beforeEach(async () => {
    await importFile('a', 20);
    server.pushed.length = 0;
    slow = delayed;
  });

  it('keeps every card of a Replace import, in one request', async () => {
    await importFile('b', 21);
    expectCardsBeforeImportDeletes();
    expect(server.pushed).toHaveLength(1);
    expect(server.conflicted).toEqual([]);
    await expectCopies(copies('b', 21));
    expect(liveIds('import')).toHaveLength(1);
    await reload();
    await expectCopies(copies('b', 21));
  });

  it('brings the old cards back with Undo', async () => {
    await importFile('b', 21);
    server.pushed.length = 0;
    undo!();
    await tab.settle();
    expectCardsBeforeImportDeletes();
    expect(server.conflicted).toEqual([]);
    await expectCopies(copies('a', 20));
  });

  it('keeps both files on a merge', async () => {
    await importFile('b', 21, 'merge');
    await expectCopies([...copies('a', 20), ...copies('b', 21)]);
    expect(liveIds('import')).toHaveLength(2);
  });

  it('deletes one import and brings it back with Undo', async () => {
    const id = await importFile('b', 21, 'merge');
    server.pushed.length = 0;
    await store().deleteImports([id]);
    await tab.settle();
    expectCardsBeforeImportDeletes();
    await expectCopies(copies('a', 20));
    undo!();
    await tab.settle();
    expect(server.conflicted).toEqual([]);
    await expectCopies([...copies('a', 20), ...copies('b', 21)]);
    expect(liveIds('import')).toHaveLength(2);
  });

  it('restores a backup made before a Replace', async () => {
    const backup = store().buildBackupSnapshot();
    await importFile('b', 21);
    await store().restoreFromBackup(backup as never);
    await tab.settle();
    expect(server.conflicted).toEqual([]);
    await expectCopies(copies('a', 20));
  });

  // A pull delivers the removed copies' tombstones to the device. A copy
  // brought back over one was counted as already on the server, so the printing
  // checks named it and the server refused the copy.
  it.each([
    ['Undo', () => undo!()],
    ['a backup restore', (backup: unknown) => store().restoreFromBackup(backup as never)],
  ])('brings the old cards back with %s after a pull', async (_name, bringBack) => {
    const backup = store().buildBackupSnapshot();
    // The device's cursor is past the file, so the next pull hands it the
    // tombstones of the copies the Replace removed.
    await tab.sync.refreshNow();
    await importFile('b', 21);
    await tab.sync.refreshNow();
    await tab.settle();
    server.conflicted.length = 0;
    await bringBack(backup);
    await tab.settle();
    expect(server.conflicted).toEqual([]);
    await expectCopies(copies('a', 20));
  });

  const replaceAgain = () => store().importCards(file('b', 21) as never, 'b.csv', 'replace');

  it('keeps every card when Undo comes while the Replace is still being sent', async () => {
    await whileSending(replaceAgain, () => undo!());
    await expectCopies(copies('a', 20));
  });

  it('empties the account for good while an import is still being sent', async () => {
    await whileSending(replaceAgain, () => store().clearCards());
    await expectCopies([]);
    expect(liveIds('import')).toEqual([]);
  });

  it('loses nothing when the request fails, and sends the new cards again', async () => {
    server.pushFails = true;
    await importFile('b', 21);
    // Nothing went out, so the server still has the old file.
    expect(liveIds('card')).toEqual(copies('a', 20).sort());
    server.pushFails = false;
    await tab.sync.refreshNow();
    await tab.settle();
    // The refused removals were put back: both files, nothing missing.
    await expectCopies([...copies('a', 20), ...copies('b', 21)]);
  });

  it('keeps the old import when the new cards can’t be written to the device', async () => {
    cardWritesFail = true;
    await store().importCards(file('b', 21) as never, 'b.csv', 'replace');
    await tab.settle();
    expect(server.pushed.flatMap((p) => p.deletions)).toEqual([]);
    expect(liveIds('card')).toEqual(copies('a', 20).sort());
  });
});

describe('a save cut into several requests', () => {
  beforeEach(async () => {
    // One printing each would pass the server's 500-check limit (E1216), so a
    // few printings, many copies.
    await importBig('a');
    server.pushed.length = 0;
  });
  const big = (prefix: string) => ({
    ...file(prefix, 2100),
    cards: Array.from({ length: 2100 }, (_, i) => card(`${prefix}${i}`, `Card ${i % 40}`)),
  });
  const bigIds = (prefix: string) => big(prefix).cards.map((c) => c.copyId);
  async function importBig(prefix: string) {
    await store().importCards(big(prefix) as never, `${prefix}.csv`, 'replace');
    await tab.settle();
  }

  it('sends the import deletion after every card change', async () => {
    slow = true;
    await importBig('b');
    expect(server.pushed.length).toBeGreaterThan(1);
    expectCardsBeforeImportDeletes();
    expect(server.conflicted).toEqual([]);
    await expectCopies(bigIds('b'));
  });

  it.each([2, 3])('loses nothing when request %i fails', async (failing) => {
    let n = 0;
    server.beforePush = () => {
      if (++n === failing) throw new Error('network');
    };
    await importBig('b');
    await tab.sync.refreshNow();
    await tab.settle();
    expect(n).toBeGreaterThanOrEqual(failing);
    const live = new Set(liveIds('card'));
    expect(bigIds('b').filter((id) => !live.has(id))).toEqual([]);
  });
});

describe('a guest signing in', () => {
  it('keeps every card after a Replace and its Undo, drained in batches', async () => {
    await resetFake();
    server.pageSize = 10_000;
    tab = await open();
    await tab.sync.hydrateLocal();
    tab.sync._setAutoPushEnabledForTests(false);
    await importFile('a', 150);
    await importFile('b', 151);
    undo!();
    await tab.settle();
    await tab.sync.startSync('u1');
    await tab.settle();
    await expectCopies(copies('a', 150));
  });
});
