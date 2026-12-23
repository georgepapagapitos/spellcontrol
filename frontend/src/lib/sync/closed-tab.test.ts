// @vitest-environment happy-dom
/**
 * A tab that closes or reloads with a change on the wire: the next one sends it
 * again, a delete included, unless another device has written the row since,
 * and nothing is left holding the cursor back (E1205).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { card, deck, openTab, put, resetFake, server, type Tab } from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const KINDS = ['card', 'import', 'deck', 'binder', 'list', 'cube'] as const;
type Kind = (typeof KINDS)[number];
type Row = Record<string, unknown>;

const row = (kind: Kind, id: string, name: string): Row => ({
  ...(kind === 'card' ? card(id, 'Opt') : kind === 'deck' ? deck(id, []) : { id }),
  name,
});

async function open() {
  const tab = await openTab();
  await tab.sync.startSync('u1');
  await tab.settle();
  return tab;
}

async function names(tab: Tab, kind: Kind) {
  const { useCubeStore } = await import('@/store/cube');
  const c = tab.useCollectionStore.getState();
  const rows = {
    card: c.cards,
    import: c.importHistory,
    deck: tab.useDecksStore.getState().decks,
    binder: c.binders,
    list: c.lists,
    cube: useCubeStore.getState().saved,
  }[kind] as unknown as Row[];
  return rows.map((r) => r.name).sort();
}

/** Makes the change, closes the tab while its request is out, opens another. */
async function closeDuring(
  kind: Kind,
  dies: 'unsent' | 'unanswered',
  change: (rows: Row[]) => Row[],
  meanwhile?: () => void
) {
  put(kind, 'x', row(kind, 'x', 'Original'));
  put(kind, 'y', row(kind, 'y', 'Other'));
  const first = await open();
  const persist = {
    card: (r: Row[]) => first.sync.persistCardsState(r as never),
    import: first.sync.persistImportsState,
    deck: first.sync.persistDecksState,
    binder: first.sync.persistBindersState,
    list: first.sync.persistListsState,
    cube: first.sync.persistCubesState,
  }[kind] as (r: Row[]) => Promise<void>;
  server.dies = dies;
  const rows = [row(kind, 'x', 'Original'), row(kind, 'y', 'Other')];
  void persist(change(rows));
  await first.settleIdb();
  first.kill();
  server.dies = null;
  meanwhile?.();
  return open();
}

const onServer = (kind: Kind) => server.rows.get(`${kind}:x`)!;
const drop = (rows: Row[]) => rows.slice(1);
const rename = (rows: Row[]) => [{ ...rows[0], name: 'Renamed' }, rows[1]];
/** A later session, after another device has written the row again. */
async function laterSeesChange(kind: Kind) {
  put(kind, 'x', row(kind, 'x', 'ChangedLater'));
  const later = await open();
  expect(await names(later, kind)).toContain('ChangedLater');
}

beforeEach(resetFake);

describe.each(KINDS)('%s', (kind) => {
  it.each(['unsent', 'unanswered'] as const)(
    'finishes a delete whose request was %s, without refetching the account',
    async (dies) => {
      server.asked.length = 0;
      const next = await closeDuring(kind, dies, drop);
      expect(onServer(kind).deletedAt).not.toBeNull();
      expect(await names(next, kind)).toEqual(['Other']);
      expect(await next.estore.getById(kind, 'x')).not.toMatchObject({ rev: 0 });
      expect(next.sync.getPendingCount()).toBe(0);
      await open();
      expect(server.asked.filter((since) => since === 0)).toHaveLength(1); // the first sign-in
      await laterSeesChange(kind);
    }
  );

  it('brings the row back when another device wrote it after the delete was made', async () => {
    const next = await closeDuring(kind, 'unsent', drop, () =>
      put(kind, 'x', row(kind, 'x', 'ChangedElsewhere'))
    );
    expect(onServer(kind).deletedAt).toBeNull();
    expect(await names(next, kind)).toEqual(['ChangedElsewhere', 'Other']);
    await laterSeesChange(kind);
  });

  it.each(['unsent', 'unanswered'] as const)(
    'sends an edit whose request was %s, and holds nothing back',
    async (dies) => {
      const next = await closeDuring(kind, dies, rename);
      expect((onServer(kind).data as unknown as Row).name).toBe('Renamed');
      expect(await names(next, kind)).toEqual(['Other', 'Renamed']);
      await laterSeesChange(kind);
    }
  );
});

describe('a delete still owed', () => {
  it('waits for a pull: offline at start, it is sent once one succeeds', async () => {
    const next = await closeDuring('binder', 'unsent', drop, () => {
      server.failAt = server.served + 1;
    });
    expect(onServer('binder').deletedAt).toBeNull();
    expect(await names(next, 'binder')).toEqual(['Other']);
    await next.sync.refreshNow();
    await next.settle();
    expect(onServer('binder').deletedAt).not.toBeNull();
  });

  it('is retried by a later pull when the push fails', async () => {
    const next = await closeDuring('binder', 'unsent', drop, () => {
      server.pushFails = true;
    });
    expect(onServer('binder').deletedAt).toBeNull();
    server.pushFails = false;
    await next.sync.refreshNow();
    await next.settle();
    expect(onServer('binder').deletedAt).not.toBeNull();
  });
});

describe('around a tab that stays open', () => {
  it('sends an edit another tab closed on, once a pull holds a row behind it', async () => {
    put('binder', 'x', row('binder', 'x', 'Original'));
    const stays = await open();
    const goes = await open();
    server.dies = 'unsent';
    void goes.sync.persistBindersState([row('binder', 'x', 'Theirs to send')] as never);
    await goes.settleIdb();
    goes.kill();
    server.dies = null;
    put('binder', 'x', row('binder', 'x', 'ChangedElsewhere'));
    await stays.sync.refreshNow();
    await stays.settle();
    expect((onServer('binder').data as unknown as Row).name).toBe('Theirs to send');
    expect((await stays.estore.getById('binder', 'x'))!.held).toBeUndefined();
  });

  it('takes an edit another tab landed and closed on as saved, without resending it', async () => {
    put('deck', 'x', row('deck', 'x', 'Original'));
    const stays = await open();
    const goes = await open();
    server.dies = 'unanswered';
    void goes.sync.persistDecksState([row('deck', 'x', 'Landed')] as never);
    await goes.settleIdb();
    goes.kill();
    server.dies = null;
    server.pushed.length = 0;
    await stays.sync.refreshNow();
    await stays.settle();
    expect(server.pushed).toEqual([]);
    const stored = await stays.estore.getById('deck', 'x');
    expect(stored).toMatchObject({ rev: server.rev, data: { name: 'Landed' } });
    expect(stored!.held).toBeUndefined();
  });

  it('follows a collection clear that stopped a pull with another', async () => {
    put('card', 'x', row('card', 'x', 'Original'));
    const tab = await open();
    put('binder', 'b', row('binder', 'b', 'New'));
    server.after.set(server.served + 1, () => tab.sync.clearCollectionRemote());
    await tab.sync.refreshNow();
    await tab.settle();
    expect(await names(tab, 'binder')).toEqual(['New']);
    expect(await tab.estore.getAllLive('card')).toEqual([]);
  });

  it('writes nothing of a page that was about to land when the collection was cleared', async () => {
    put('card', 'x', row('card', 'x', 'Original'));
    const tab = await open();
    put('card', 'x', row('card', 'x', 'Newer'));
    const write = tab.estore.rewritePulled;
    vi.spyOn(tab.estore, 'rewritePulled').mockImplementationOnce(async (...args) => {
      await tab.sync.clearCollectionRemote();
      await write(...args);
    });
    await tab.sync.refreshNow();
    await tab.settle();
    expect(await tab.estore.getAllLive('card')).toEqual([]);
  });

  it('asks again for what a collection clear kept the page from writing', async () => {
    put('card', 'x', row('card', 'x', 'Original'));
    put('binder', 'b', row('binder', 'b', 'Original'));
    const tab = await open();
    put('card', 'x', row('card', 'x', 'Newer'));
    put('binder', 'b', row('binder', 'b', 'Renamed'));
    const write = tab.estore.rewritePulled;
    vi.spyOn(tab.estore, 'rewritePulled').mockImplementationOnce(async (...args) => {
      await tab.sync.clearCollectionRemote();
      await write(...args);
    });
    await tab.sync.refreshNow();
    await tab.settle();
    expect(await tab.estore.getAllLive('card')).toEqual([]);
    expect(await names(tab, 'binder')).toEqual(['Renamed']);
  });

  it('sweeps nothing when a collection clear stops the drift refetch', async () => {
    put('binder', 'a', row('binder', 'a', 'A'));
    put('binder', 'b', row('binder', 'b', 'B'));
    const first = await open();
    await first.estore.deleteMany('binder', ['a']); // drift: a count that disagrees
    first.kill();
    const tab = await openTab();
    let cleared = false;
    for (let n = 1; n <= 8; n++) {
      server.after.set(server.served + n, async () => {
        if (cleared || server.asked.at(-1) !== 0) return;
        cleared = true;
        await tab.sync.clearCollectionRemote();
        server.failAt = server.served + 1; // and the pull after it is lost
      });
    }
    await tab.sync.startSync('u1');
    await tab.settle();
    expect(cleared).toBe(true);
    expect((await tab.estore.getAllLive('binder')).map((r) => r.id)).toContain('b');
  });

  it('sends nothing owed by the last account to the next one', async () => {
    put('binder', 'x', row('binder', 'x', 'Original'));
    const first = await open();
    server.dies = 'unsent';
    void first.sync.persistBindersState([] as never);
    await first.settleIdb();
    first.kill();
    server.dies = null;
    server.pushed.length = 0;
    const next = await openTab();
    await next.sync.startSync('u2');
    await next.settle();
    expect(server.pushed.flatMap((p) => p.deletions)).toEqual([]);
  });
});
