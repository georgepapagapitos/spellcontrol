// @vitest-environment happy-dom
/**
 * A printing check says "the server holds exactly these copies"; a wrong one
 * gets a new card refused and removed. The signed-out queue drains in several
 * requests, and the ones after the first stated a baseline that left out what
 * the earlier ones had just uploaded, so a new copy vanished at sign-in.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card, openTab, put, resetFake, server, type Tab } from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

let tab: Tab;
let messages: string[] = [];

async function open(): Promise<void> {
  tab = await openTab();
  const { toast } = await import('@/store/toasts');
  vi.spyOn(toast, 'show').mockImplementation(((t: { message: string }) => {
    messages.push(t.message);
    return '';
  }) as never);
}
async function guest(): Promise<void> {
  await open();
  await tab.sync.hydrateLocal();
  tab.sync._setAutoPushEnabledForTests(false);
}
async function signIn(): Promise<void> {
  tab.sync._setAutoPushEnabledForTests(true);
  await tab.sync.startSync('u1');
  await tab.settle();
}

beforeEach(async () => {
  await resetFake();
  server.pageSize = 10_000;
  messages = [];
});
afterEach(() => vi.restoreAllMocks());

const col = () => tab.useCollectionStore.getState();
const cards = () => col().cards as unknown as ReturnType<typeof card>[];
const opt = (id: string) => card(id, 'Opt');

async function importFile(list: ReturnType<typeof card>[], mode: 'replace' | 'merge') {
  const id = await col().importCards(
    {
      cards: list,
      scryfallHits: list.length,
      scryfallMisses: 0,
      detectedFormat: 'plain',
      unresolvedNames: [],
      fetchErrors: [],
    } as never,
    'f.csv',
    mode
  );
  await tab.settle();
  return id;
}
async function change(next: (list: ReturnType<typeof card>[]) => ReturnType<typeof card>[]) {
  await col().replaceAllCards(next(cards()) as never);
  await tab.settle();
}
const add = (id: string) => change((l) => [...l, opt(id)]);
const drop = (id: string) => change((l) => l.filter((c) => c.copyId !== id));

/** Two copies of Opt, one removed and a new one added, split by an import delete. */
async function splitByImportDelete() {
  await importFile([opt('keep')], 'replace');
  await add('a');
  const x = await importFile([card('x', 'Shock')], 'merge');
  await col().deleteImports([x]);
  await tab.settle();
  await drop('a');
  await add('b');
}
/** The same, split by the 500 changes a request takes. */
async function splitBySize() {
  await importFile([opt('keep')], 'replace');
  await add('a');
  await importFile(
    Array.from({ length: 600 }, (_, i) => card(`f${i}`, `Filler ${i}`)),
    'merge'
  );
  await drop('a');
  await add('b');
}

async function expectCopies(want: string[]) {
  const mine = (ids: string[]) => ids.filter((id) => !/^f\d/.test(id)).sort();
  const live = [...server.rows.values()].filter((r) => r.kind === 'card' && r.deletedAt == null);
  expect(mine(live.map((r) => r.id)), 'on the server').toEqual([...want].sort());
  expect(mine(cards().map((c) => c.copyId)), 'on screen').toEqual([...want].sort());
  const device = await tab.estore.getAllLive('card');
  expect(mine(device.map((r) => r.id)), 'on the device').toEqual([...want].sort());
  expect(server.conflicted).toEqual([]);
}
/** The server drops every push from request `n` on (1 = the first). */
function failFrom(n: number) {
  let seen = 0;
  server.beforePush = () => {
    if (++seen >= n) throw new Error('network');
  };
}

describe.each([
  ['an import delete', splitByImportDelete],
  ['500 changes', splitBySize],
])('a signed-out queue split by %s', (_name, make) => {
  beforeEach(guest);

  it('reaches an empty account whole', async () => {
    await make();
    await signIn();
    await expectCopies(['keep', 'b']);
  });

  it('reaches an account that already has a copy of the printing', async () => {
    put('card', 'theirs', opt('theirs'), '');
    await make();
    await signIn();
    await expectCopies(['keep', 'b', 'theirs']);
  });

  it('is resumed after the drain is cut off', async () => {
    put('card', 'theirs', opt('theirs'), '');
    await make();
    failFrom(2);
    await signIn();
    expect(cards().map((c) => c.copyId)).toContain('b');
    server.beforePush = undefined;
    await open();
    await signIn();
    await expectCopies(['keep', 'b', 'theirs']);
  });

  it('is resumed after an answer is lost', async () => {
    put('card', 'theirs', opt('theirs'), '');
    await make();
    server.lostAnswers = 1;
    await signIn();
    await tab.sync.refreshNow();
    await tab.settle();
    await expectCopies(['keep', 'b', 'theirs']);
  });

  it('keeps every card when a request is refused outright', async () => {
    await make();
    server.beforePush = () => {
      throw Object.assign(new Error('Storage is full.'), { status: 413 });
    };
    await signIn();
    expect(cards().map((c) => c.copyId)).toContain('b');
    server.beforePush = undefined;
    await tab.sync.refreshNow();
    await tab.settle();
    await expectCopies(['keep', 'b']);
  });
});

describe('a sign-in upload that was cut off', () => {
  const onServer = () =>
    [...server.rows.values()].filter((r) => r.kind === 'card' && r.deletedAt == null).length;

  /** Signed out with three copies, then a sign-in whose upload is answered 503. */
  async function cutOff() {
    await guest();
    await importFile([opt('a'), opt('b'), opt('c')], 'replace');
    server.beforePush = () => {
      throw Object.assign(new Error('503'), { status: 503 });
    };
    await signIn();
    server.beforePush = undefined;
    expect(onServer()).toBe(0);
    expect(tab.sync.hasSyncError()).toBe(true);
  }
  const expectSent = async () => {
    await vi.waitFor(async () => {
      await tab.settle();
      expect(tab.sync.getPendingCount()).toBe(0);
    });
    expect(tab.sync.hasSyncError()).toBe(false);
    await expectCopies(['a', 'b', 'c']);
  };

  it.each(['focus', 'online'])('is sent again on %s', async (event) => {
    await cutOff();
    window.dispatchEvent(new Event(event));
    await expectSent();
  });

  // The queue sends its rows in order; the unsent-row retry would not.
  it('is left to the queue by the unsent-row retry', async () => {
    await cutOff();
    server.pushed.length = 0;
    await tab.sync.pushUnsyncedRows();
    await tab.settle();
    expect(server.pushed).toEqual([]);
    // Three copies and their import.
    expect(tab.sync.getPendingCount()).toBe(4);
  });

  it('is taken up once another save gets through', async () => {
    await cutOff();
    await add('d');
    await vi.waitFor(async () => {
      await tab.settle();
      expect(onServer()).toBe(4);
      expect(await tab.sync.countPendingNow()).toBe(0);
    });
  });
});

describe('a signed-in device that comes back', () => {
  // The server's older copy is still to be pulled: it must not land first.
  it.each(['focus', 'online'])('sends an unsent edit before it pulls, on %s', async (event) => {
    await open();
    await tab.sync.startSync('u1');
    await tab.settle();
    await add('a');
    server.pushFails = true;
    await col().updateCard('a', { notes: 'mine' } as never);
    await tab.settle();
    server.pushFails = false;
    window.dispatchEvent(new Event(event));
    await vi.waitFor(async () => {
      await tab.settle();
      expect(server.rows.get('card:a')!.data).toMatchObject({ notes: 'mine' });
    });
    expect(cards().find((c) => c.copyId === 'a')).toMatchObject({ notes: 'mine' });
  });
});

describe('a signed-in device', () => {
  beforeEach(async () => {
    put('card', 'keep', opt('keep'), '');
    await open();
    await tab.sync.startSync('u1');
    await tab.settle();
  });

  it('keeps a copy added while the copy it replaces was still being sent', async () => {
    let release = () => {};
    server.beforePush = () => {
      server.beforePush = undefined;
      return new Promise<void>((r) => (release = r));
    };
    const first = col().replaceAllCards([...cards(), opt('a')] as never);
    await vi.waitFor(() => expect(server.beforePush).toBeUndefined());
    const second = col().replaceAllCards([
      ...cards().filter((c) => c.copyId !== 'a'),
      opt('b'),
    ] as never);
    await new Promise((r) => setTimeout(r, 30));
    release();
    await Promise.all([first, second]);
    await tab.settle();
    await expectCopies(['keep', 'b']);
  });

  it('keeps a copy added after an answer was lost', async () => {
    server.lostAnswers = 1;
    await add('a');
    await add('b');
    await tab.sync.pushUnsyncedRows();
    await tab.settle();
    await expectCopies(['keep', 'a', 'b']);
  });

  it('keeps a copy made while the device was offline with one whose answer was lost', async () => {
    server.lostAnswers = 1;
    await add('a');
    server.pushFails = true;
    await add('b');
    server.pushFails = false;
    await tab.sync.pushUnsyncedRows();
    await tab.settle();
    await expectCopies(['keep', 'a', 'b']);
  });

  // The check's own job: another device changed the count.
  it('still refuses an add made on a count that moved, and says so', async () => {
    put('card', 'theirs', opt('theirs'), '');
    await add('b');
    expect(cards().map((c) => c.copyId)).not.toContain('b');
    expect(messages).toContain(
      'A card quantity changed on another device. Kept the server version.'
    );
  });
});

describe('an edit made while the sign-in is still uploading', () => {
  it('is not refused for not having read the account yet', async () => {
    put('card', 'theirs', opt('theirs'), '');
    await guest();
    await splitByImportDelete();
    let release = () => {};
    let sent = 0;
    server.beforePush = () => (++sent === 2 ? new Promise<void>((r) => (release = r)) : undefined);
    tab.sync._setAutoPushEnabledForTests(true);
    const started = tab.sync.startSync('u1');
    await vi.waitFor(() => expect(sent).toBe(2));
    const edit = col().replaceAllCards([...cards(), opt('c')] as never);
    await new Promise((r) => setTimeout(r, 30));
    release();
    await Promise.all([started, edit]);
    await tab.settle();
    await expectCopies(['keep', 'b', 'c', 'theirs']);
  });
});
