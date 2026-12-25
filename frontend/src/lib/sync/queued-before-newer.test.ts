// @vitest-environment happy-dom
/**
 * A sign-in upload that was cut off leaves the signed-out queue on the device.
 * A change made after signing in was sent at once, the older queued version
 * followed it, and after a reload the edit was undone or the card was back.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card, openTab, put, resetFake, server, type Tab } from '@/test/fake-sync-server';
import { pending } from '@/test/pending';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

type Copy = ReturnType<typeof card> & { notes?: string };

let tab: Tab;
let undo: (() => void) | undefined;

async function open(): Promise<void> {
  tab = await openTab();
  const { toast } = await import('@/store/toasts');
  vi.spyOn(toast, 'show').mockImplementation(((t: { onAction?: () => void }) => {
    if (t.onAction) undo = t.onAction;
    return '';
  }) as never);
}
async function signIn(user = 'u1'): Promise<void> {
  tab.sync._setAutoPushEnabledForTests(true);
  await tab.sync.startSync(user);
  await tab.settle();
}

beforeEach(async () => {
  await resetFake();
  server.pageSize = 10_000;
});
afterEach(() => vi.restoreAllMocks());

const col = () => tab.useCollectionStore.getState();
const cards = () => col().cards as unknown as Copy[];
const opt = (id: string) => card(id, 'Opt') as Copy;
const queue = () => import('@/lib/sync/mutation-queue');
const seen = (list: Copy[]) => list.map((c) => `${c.copyId}=${c.notes ?? ''}`).sort();
const onServer = () =>
  seen(
    [...server.rows.values()]
      .filter((r) => r.kind === 'card' && r.deletedAt == null)
      .map((r) => r.data as unknown as Copy)
  );

async function change(next: (list: Copy[]) => Copy[]) {
  await col().replaceAllCards(next(cards()) as never);
  await tab.settle();
}
const add = (id: string) => change((l) => [...l, opt(id)]);
const drop = (id: string) => change((l) => l.filter((c) => c.copyId !== id));
async function write(id: string, notes: string) {
  await col().updateCard(id, { notes });
  await tab.settle();
}

const refuse = () => {
  throw Object.assign(new Error('503'), { status: 503 });
};
/** Signed out with `ids`, then a sign-in whose upload is never answered. */
async function cutOff(ids = ['a', 'b', 'c'], then?: () => Promise<void>) {
  await open();
  await tab.sync.hydrateLocal();
  tab.sync._setAutoPushEnabledForTests(false);
  await col().importCards(
    {
      cards: ids.map(opt),
      scryfallHits: ids.length,
      scryfallMisses: 0,
      detectedFormat: 'plain',
      unresolvedNames: [],
      fetchErrors: [],
    } as never,
    'f.csv',
    'replace'
  );
  await tab.settle();
  await then?.();
  server.beforePush = refuse;
  await signIn();
  server.beforePush = undefined;
  expect(onServer()).toEqual([]);
}
const cutOffAfter = (then: () => Promise<void>) => cutOff(['a', 'b', 'c'], then);
/** Everything left is sent, the page is loaded again, and all three agree. */
async function expectAfterReload(want: string[]) {
  const sorted = [...want].sort();
  window.dispatchEvent(new Event('online'));
  await tab.settle();
  await open();
  await signIn();
  expect(onServer(), 'on the server').toEqual(sorted);
  expect(seen(cards()), 'on screen').toEqual(sorted);
  expect(await (await queue()).size()).toBe(0);
}

describe('a change made after a cut-off sign-in upload', () => {
  beforeEach(async (context) => {
    if (!context.task.name.startsWith('a card under an import')) await cutOff();
  });

  it('nothing is taken from the queue by a save once it is empty', async () => {
    window.dispatchEvent(new Event('online'));
    await tab.settle();
    const dropped = vi.spyOn(await queue(), 'dropRows');
    await write('a', 'later');
    await add('d');
    expect(dropped).not.toHaveBeenCalled();
  });

  it('an edit is not undone by the queued version', async () => {
    await write('a', 'signed');
    await expectAfterReload(['a=signed', 'b=', 'c=']);
  });

  it('a removed card does not come back', async () => {
    await drop('a');
    await expectAfterReload(['b=', 'c=']);
  });

  it('a refused removal leaves the queued copy to go out', async () => {
    server.refusal = { status: 400, message: 'no' };
    await drop('a');
    expect(seen(cards())).toEqual(['a=', 'b=', 'c=']);
    server.refusal = undefined;
    // No reload: the queue is all that still knows these were never sent.
    window.dispatchEvent(new Event('online'));
    await tab.settle();
    expect(onServer()).toEqual(['a=', 'b=', 'c=']);
  });

  /** A removal made while the queued batch is out and unanswered. */
  async function removedBehindTheQueue(answer: 'never' | 'refused') {
    let release = () => {};
    const gate = Promise.race([new Promise<void>((r) => (release = r)), pending()]);
    let sends = 0;
    server.beforePush = async () => {
      if (++sends === 1) return gate;
      if (answer === 'refused') throw Object.assign(new Error('no'), { status: 400 });
    };
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(sends).toBe(1));
    void col().replaceAllCards(cards().filter((c) => c.copyId !== 'a') as never);
    const q = await queue();
    await vi.waitFor(async () =>
      expect((await q.peekBatch(100)).map((b) => b.m.op)).toContain('delete')
    );
    return () => release();
  }

  it('a removal waiting behind the queue survives the tab closing', async () => {
    await removedBehindTheQueue('never');
    server.beforePush = undefined;
    await open();
    await signIn();
    expect(onServer()).toEqual(['b=', 'c=']);
    expect(seen(cards())).toEqual(['b=', 'c=']);
  });

  it('a removal that waited and was refused is not sent from the queue', async () => {
    const release = await removedBehindTheQueue('refused');
    release();
    await tab.settle();
    server.beforePush = undefined;
    await expectAfterReload(['a=', 'b=', 'c=']);
  });

  it('the Undo of a removal is kept', async () => {
    const removed = cards().find((c) => c.copyId === 'a')!;
    await drop('a');
    await change((l) => [...l, { ...removed, notes: 'back' }]);
    await expectAfterReload(['a=back', 'b=', 'c=']);
  });

  it('an edit that fails to send is the version sent later', async () => {
    server.pushFails = true;
    await write('a', 'offline');
    server.pushFails = false;
    await expectAfterReload(['a=offline', 'b=', 'c=']);
  });

  it('a refused removal is put back, and the card still uploads', async () => {
    server.refusal = { status: 400, message: 'no' };
    await drop('a');
    server.refusal = undefined;
    expect(cards().map((c) => c.copyId)).toContain('a');
    await expectAfterReload(['a=', 'b=', 'c=']);
  });

  it('a card under an import deleted and restored signed out is not deleted again', async () => {
    await cutOffAfter(async () => {
      const id = col().importHistory[0].id;
      await col().deleteImports([id]);
      await tab.settle();
      undo!();
      await tab.settle();
    });
    await write('a', 'signed');
    await expectAfterReload(['a=signed', 'b=', 'c=']);
  });

  it('a clear leaves nothing to send', async () => {
    await col().clearCards();
    await tab.settle();
    await expectAfterReload([]);
  });

  it('an edit made while the queued rows are being sent is sent after them', async () => {
    let release = () => {};
    let held = false;
    server.beforePush = () => {
      server.beforePush = undefined;
      held = true;
      return new Promise<void>((r) => (release = r));
    };
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(held).toBe(true));
    const edit = col().updateCard('a', { notes: 'during' });
    await new Promise((r) => setTimeout(r, 30));
    release();
    await edit;
    await tab.settle();
    await expectAfterReload(['a=during', 'b=', 'c=']);
  });

  it('a clear made while they are being sent wins', async () => {
    let release = () => {};
    let held = false;
    server.beforePush = () => {
      server.beforePush = undefined;
      held = true;
      return new Promise<void>((r) => (release = r));
    };
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(held).toBe(true));
    const cleared = col().clearCards();
    await new Promise((r) => setTimeout(r, 30));
    release();
    await cleared;
    await tab.settle();
    await expectAfterReload([]);
  });

  it('a queue the server keeps refusing does not hold back later changes', async () => {
    // Refused as long as a request carries two queued rows or more.
    const real = (await import('@/test/fake-sync-server')).authApi.pushSync;
    const authApi = await import('@/lib/account/auth-api');
    vi.spyOn(authApi, 'pushSync').mockImplementation((async (body: Parameters<typeof real>[0]) => {
      if (body.upserts.length > 1) throw Object.assign(new Error('full'), { status: 413 });
      return real(body);
    }) as never);
    await write('a', 'mine');
    await add('d');
    expect(onServer()).toEqual(['a=mine', 'd=']);
  });

  it('nothing of it reaches another account', async () => {
    await open();
    await signIn('u2');
    expect(onServer()).toEqual([]);
    expect(await (await queue()).size()).toBe(0);
  });

  it('nothing of it is left after signing out', async () => {
    await tab.sync.stopSyncAndWipeLocal();
    expect(await (await queue()).size()).toBe(0);
    expect(onServer()).toEqual([]);
  });
});

describe('deck changes after a cut-off sign-in upload', () => {
  it('a rename is kept, with no conflict', async () => {
    await open();
    await tab.sync.hydrateLocal();
    tab.sync._setAutoPushEnabledForTests(false);
    tab.useDecksStore.getState().createDeck({ name: 'Old', source: 'manual', commander: null });
    await tab.settle();
    server.beforePush = refuse;
    await signIn();
    server.beforePush = undefined;
    const id = tab.useDecksStore.getState().decks[0].id;
    // Not awaited: a deck mutator's promise also waits on any pull.
    tab.useDecksStore.getState().renameDeck(id, 'New');
    await tab.settle();
    window.dispatchEvent(new Event('online'));
    await tab.settle();
    expect((server.rows.get(`deck:${id}`)!.data as { name: string }).name).toBe('New');
    expect(server.conflicted).toEqual([]);
  });
});

describe('random changes while the queue is stuck', () => {
  it.each(Array.from({ length: 16 }, (_, i) => i + 1))(
    'run %i',
    async (seed) => {
      let state = seed * 7919;
      const roll = (n: number) => (state = (state * 48271) % 2147483647) % n;
      await cutOff(['a', 'b', 'c', 'd', 'e']);
      const model = new Map<string, string>(['a', 'b', 'c', 'd', 'e'].map((id) => [id, '']));
      const real = (await import('@/test/fake-sync-server')).authApi.pushSync;
      const authApi = await import('@/lib/account/auth-api');
      let stuck = true;
      vi.spyOn(authApi, 'pushSync').mockImplementation((async (
        body: Parameters<typeof real>[0]
      ) => {
        if (stuck && body.upserts.length > 1)
          throw Object.assign(new Error('full'), { status: 413 });
        return real(body);
      }) as never);
      const trace: string[] = [];
      for (let i = 0; i < 8; i++) {
        const offline = roll(4) === 0;
        server.pushFails = offline;
        const ids = [...model.keys()];
        const move = ids.length === 0 ? 0 : roll(3);
        const id = move === 0 ? `n${seed}-${i}` : ids[roll(ids.length)];
        trace.push(`${['add', 'write', 'drop'][move]} ${id}${offline ? ' offline' : ''}`);
        if (move === 0) {
          await add(id);
          model.set(id, '');
        } else if (move === 1) {
          await write(id, `t${i}`);
          model.set(id, `t${i}`);
        } else {
          await drop(id);
          model.delete(id); // kept for later while offline
        }
        server.pushFails = false;
      }
      stuck = false;
      const want = [...model].map(([id, text]) => `${id}=${text}`).sort();
      window.dispatchEvent(new Event('online'));
      await tab.settle();
      await open();
      await signIn();
      expect(onServer(), trace.join(', ')).toEqual(want);
      expect(seen(cards()), trace.join(', ')).toEqual(want);
    },
    30_000
  );
});

describe('a removal while a copy of the printing is unaccounted for', () => {
  it('is still refused when the count moved, and says so', async () => {
    put('card', 'one', opt('one'), '');
    put('card', 'two', opt('two'), '');
    await open();
    await signIn();
    server.pushFails = true;
    await add('unsent');
    server.pushFails = false;
    // Another device removes the other copy first.
    server.rows.set('card:two', {
      ...server.rows.get('card:two')!,
      deletedAt: 1,
      rev: ++server.rev,
    });
    const { toast } = await import('@/store/toasts');
    await col().replaceAllCards(
      cards().filter((c) => c.copyId !== 'one' && c.copyId !== 'two') as never
    );
    await tab.settle();
    expect(vi.mocked(toast.show).mock.calls.map(([t]) => t.message)).toContain(
      'A card quantity changed on another device. Kept the server version.'
    );
  });
});
