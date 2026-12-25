// @vitest-environment happy-dom
/**
 * The pull after an edit hands the tab its own row back. It rebuilt all six
 * stores from IndexedDB for it, so every screen redrew (E1209). It may skip
 * that only when the rebuild would change nothing, and must still do what a
 * rebuild did besides reading: order, device prices and copy claims.
 */
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authApi,
  card,
  deck,
  openTab,
  put,
  putCard,
  putDeck,
  remove,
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

type C = { copyId: string; name: string; condition?: string; purchasePrice?: number };
type D = ReturnType<typeof deck>;
const cards = (tab: Tab) => tab.useCollectionStore.getState().cards as unknown as C[];
const decks = (tab: Tab) => tab.useDecksStore.getState().decks as unknown as D[];
const theDeck = (tab: Tab, id: string) => decks(tab).find((d) => d.id === id)!;
const onServer = (key: string) => server.rows.get(key)!.data as unknown as D;
const onDevice = async (tab: Tab, id: string) => (await tab.estore.getById('deck', id))!.data as D;
const claims = (d: D) => d.cards.map((c) => c.allocatedCopyId);

/** Everything a screen reads; a rebuild replaces all of it. */
const lists = (tab: Tab) => {
  const c = tab.useCollectionStore.getState();
  return [c.cards, c.binders, c.lists, c.importHistory, tab.useDecksStore.getState().decks];
};
const setCards = (tab: Tab, next: C[]) =>
  tab.useCollectionStore.getState().replaceAllCards(next as never);
async function edit(tab: Tab, copyId: string, condition: string) {
  await setCards(
    tab,
    cards(tab).map((c) => (c.copyId === copyId ? { ...c, condition } : c))
  );
  await tab.settle();
}
async function rename(tab: Tab, id: string, name: string) {
  tab.useDecksStore.getState().renameDeck(id, name);
  await tab.settle();
}
/** A pull, and whether it read a whole store back. */
async function pull(tab: Tab) {
  const reads = vi.spyOn(tab.estore, 'getAllLive');
  const before = lists(tab);
  await tab.sync.refreshNow();
  await tab.settle();
  // A save's own diff reads a kind too; a rebuild reads all six.
  const rebuilt = new Set(reads.mock.calls.map(([kind]) => kind)).size === 6;
  reads.mockRestore();
  return { rebuilt, replaced: lists(tab).some((list, i) => list !== before[i]) };
}
const skipped = { rebuilt: false, replaced: false };

beforeEach(resetFake);

describe('the pull that brings this tab its own edit back', () => {
  it('reads and rebuilds nothing, over 13,000 cards', async () => {
    for (let i = 0; i < 13_000 - 2; i++) put('card', `bulk${i}`, card(`bulk${i}`, `Card ${i}`));
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    // The first one after a sign-in may sort the lists, as a rebuild does.
    await pull(tab);
    await edit(tab, 'ring', 'hp');
    expect(await pull(tab)).toEqual(skipped);
    expect(cards(tab).find((c) => c.copyId === 'ring')!.condition).toBe('hp');
    // The row is this tab's to edit again, on top of what it just read.
    await edit(tab, 'ring', 'damaged');
    expect((server.rows.get('card:ring')!.data as unknown as C).condition).toBe('damaged');
  }, 300_000);

  it('stays skippable: nothing is left marked as still to be read', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    expect(await pull(tab)).toEqual(skipped);
    await rename(tab, 'd3', 'Three');
    expect(await pull(tab)).toEqual(skipped);
  });

  it('rebuilds for a row the stores do not show', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    put('card', 'spare', { ...card('spare', 'Opt'), condition: 'hp' });
    expect((await pull(tab)).rebuilt).toBe(true);
    expect(cards(tab).find((c) => c.copyId === 'spare')!.condition).toBe('hp');
  });

  it('rebuilds when a row was deleted and another added elsewhere', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    remove('card', 'spare');
    putCard(card('new', 'Duress'));
    expect((await pull(tab)).rebuilt).toBe(true);
    expect(cards(tab).map((c) => c.copyId)).toEqual(['new', 'ring']);
  });

  it('rebuilds for a server row carrying a price the store does not show', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    put('card', 'spare', { ...card('spare', 'Opt'), purchasePrice: 7 });
    expect((await pull(tab)).rebuilt).toBe(true);
    expect(cards(tab).find((c) => c.copyId === 'spare')!.purchasePrice).toBe(7);
  });

  it('rebuilds after an edit made while the pull ran', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    const reads = vi.spyOn(tab.estore, 'getAllLive');
    server.before.set(server.served + 1, async () => {
      await edit(tab, 'spare', 'mp');
      reads.mockClear();
    });
    await tab.sync.refreshNow();
    await tab.settle();
    expect(reads.mock.calls.map(([kind]) => kind)).toContain('cube');
  });

  it('rebuilds past the row cap', async () => {
    for (let i = 0; i < 600; i++) put('card', `bulk${i}`, card(`bulk${i}`, `Card ${i}`));
    const tab = await synced();
    await pull(tab);
    await setCards(
      tab,
      cards(tab).map((c) => ({ ...c, condition: 'lp' }))
    );
    await tab.settle();
    server.pageSize = 1000;
    expect((await pull(tab)).rebuilt).toBe(true);
  });

  it('rebuilds while another tab’s pull is marked unfinished', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    (await import('./partial-pull')).markPullPartial();
    expect((await pull(tab)).rebuilt).toBe(true);
  });

  it('rebuilds when a binder correction becomes owed during the pull', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    const { oweBinderRemap } = await import('./partial-pull');
    server.before.set(server.served + 1, () => oweBinderRemap());
    expect((await pull(tab)).rebuilt).toBe(true);
  });

  it('compares a row a push answer wrote while the rebuild was held back', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    const { unhydratedIds } = await import('./partial-pull');
    server.before.set(server.served + 1, async () => {
      const stored = (await tab.estore.getById('card', 'spare'))!;
      const data = { ...(stored.data as object), condition: 'hp' };
      await tab.estore.putMany('card', [{ ...stored, data }]);
      unhydratedIds.set('card:spare', undefined);
    });
    expect((await pull(tab)).rebuilt).toBe(true);
  });

  // Every kind reads the same list of such rows: a deck's was once used up by
  // the cards' read, and a refused edit stayed on screen.
  it('compares a refused deck the answer put back while the pull ran', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    const { unhydratedIds } = await import('./partial-pull');
    server.before.set(server.served + 1, async () => {
      const stored = (await tab.estore.getById('deck', 'd1'))!;
      const data = { ...(stored.data as D), name: 'Other device' };
      await tab.estore.putMany('deck', [{ ...stored, data }]);
      unhydratedIds.set('deck:d1', undefined);
    });
    expect((await pull(tab)).rebuilt).toBe(true);
    expect(theDeck(tab, 'd1').name).toBe('Other device');
  });

  it('rebuilds after a save that failed, so the store shows the device again', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    await pull(tab);
    const write = tab.estore.rewriteMany;
    const spy = vi.spyOn(tab.estore, 'rewriteMany').mockImplementation((kind, ids, build) => {
      if (kind !== 'card' || ids.length === 0) return write(kind, ids, build);
      spy.mockRestore();
      return Promise.reject(new Error('disk'));
    });
    await edit(tab, 'spare', 'mp').catch(() => {});
    await rename(tab, 'd3', 'Three');
    expect((await pull(tab)).rebuilt).toBe(true);
    expect(cards(tab).find((c) => c.copyId === 'spare')!.condition).toBeUndefined();
  });

  it('records a delivered deck as read, so the next edit claims its new rev', async () => {
    const tab = await synced();
    await rename(tab, 'd1', 'One');
    // Another device makes the same rename: new rev, same content.
    put('deck', 'd1', structuredClone(onServer('deck:d1')));
    const rev = server.rev;
    expect((await pull(tab)).rebuilt).toBe(false);
    // Another tab's unsent edit of the deck, which this tab has not read.
    const stored = (await tab.estore.getById('deck', 'd1'))!;
    const data = { ...(stored.data as D), color: '#fff' };
    await tab.estore.putMany('deck', [{ ...stored, data, rev: 0, syncedRev: rev }]);
    server.pushed.length = 0;
    await rename(tab, 'd1', 'Uno');
    expect(server.pushed[0].upserts[0].clientRev).toBe(rev);
  });
});

/** What a build from before the writer records does: write rows and nothing else. */
async function oldBuildWrite(store: string, change: (s: Store) => Promise<unknown>) {
  const db = await openDB('spellcontrol-sync');
  const tx = db.transaction(store, 'readwrite');
  await change(tx.objectStore(store) as unknown as Store);
  await tx.done;
  db.close();
}
interface Store {
  get(id: string): Promise<{ data: object; rev: number }>;
  put(row: object): Promise<unknown>;
  delete(id: string): Promise<void>;
}
const oldDeck = (id: string, over: object, rev = 0) =>
  oldBuildWrite('decks', async (s) => {
    const row = await s.get(id);
    await s.put({ ...row, data: { ...row.data, ...over }, rev });
  });

describe('a tab of an older build beside this one', () => {
  it('rebuilds for its unsent edit', async () => {
    const tab = await synced();
    await rename(tab, 'd3', 'Three');
    await oldDeck('d1', { color: '#fff' });
    expect((await pull(tab)).rebuilt).toBe(true);
    expect(theDeck(tab, 'd1').color).toBe('#fff');
  });

  it('rebuilds for its edit stamped with a rev this pull is not handed', async () => {
    const tab = await synced();
    await rename(tab, 'd3', 'Three');
    await oldDeck('d1', { color: '#fff' }, server.rev + 100);
    expect((await pull(tab)).rebuilt).toBe(true);
  });

  it('rebuilds for its delete', async () => {
    // The server has it too, with no tombstone left for this pull to be handed.
    const tab = await synced();
    await rename(tab, 'd3', 'Three');
    await oldBuildWrite('decks', (s) => s.delete('d2'));
    server.rows.delete('deck:d2');
    expect((await pull(tab)).rebuilt).toBe(true);
    expect(decks(tab).map((d) => d.id)).toEqual(['d1', 'd3']);
  });
});

/**
 * The review's two losses: tab B writes the device and tells no one. Tab A is
 * opened last (a driver's lazy store imports resolve to the newest modules).
 */
describe('an edit another tab has not sent yet', () => {
  /** Holds every push until `release`, as a slow network does. */
  function holdPushes() {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const send = authApi.pushSync;
    const spy = vi.spyOn(authApi, 'pushSync').mockImplementation(async (body) => {
      await gate;
      return send(body);
    });
    /** Later pushes go straight through; the held one still waits. */
    return { restore: () => spy.mockRestore(), release: () => release() };
  }

  const addCard = (b: Tab) =>
    b.sync.persistDecksState(
      decks(b).map((d) => (d.id === 'd1' ? { ...d, cards: [...d.cards, extra] } : d))
    );
  const extra = slot('d1', 9, 'Duress', null);
  const names = (d: D) => d.cards.map((c) => c.card.name);

  async function twoTabs() {
    const b = await synced();
    const a = await openTab();
    await a.sync.startSync('u1');
    await a.settle();
    await rename(a, 'd3', 'Three');
    return { a, b };
  }

  async function bothSurvive(a: Tab) {
    await rename(a, 'd1', 'One');
    for (const d of [onServer('deck:d1'), await onDevice(a, 'd1')]) {
      expect(d.name).toBe('One');
      expect(names(d)).toContain('Duress');
    }
  }

  it('survives the writer being closed mid-push', async () => {
    const { a, b } = await twoTabs();
    const push = vi.spyOn(authApi, 'pushSync').mockImplementationOnce(() => pending());
    // Never answered: the tab is gone with its push.
    void addCard(b);
    await vi.waitFor(async () => expect(names(await onDevice(a, 'd1'))).toContain('Duress'));
    push.mockRestore();
    await pull(a);
    await bothSurvive(a);
  });

  it('survives its push landing after this tab’s next edit', async () => {
    const { a, b } = await twoTabs();
    const push = holdPushes();
    const sent = addCard(b);
    await vi.waitFor(async () => expect(names(await onDevice(a, 'd1'))).toContain('Duress'));
    push.restore();
    await pull(a);
    await rename(a, 'd1', 'One');
    push.release();
    await sent;
    await a.settle();
    await pull(a);
    expect(onServer('deck:d1').name).toBe('One');
    expect(names(onServer('deck:d1'))).toContain('Duress');
  });

  it('is seen when another tab puts an old server row back over the device', async () => {
    const { a, b } = await twoTabs();
    // Its pull was behind: the row it writes is older than this tab's cursor.
    const stored = (await b.estore.getById('deck', 'd1'))!;
    const data = { ...(stored.data as D), color: '#fff' };
    await b.estore.putMany('deck', [{ ...stored, data }]);
    expect((await pull(a)).rebuilt).toBe(true);
    expect(theDeck(a, 'd1').color).toBe('#fff');
  });

  it('survives when the writer is an older build', async () => {
    const { a } = await twoTabs();
    const d1 = await onDevice(a, 'd1');
    await oldDeck('d1', { cards: [...d1.cards, extra] });
    await pull(a);
    await bothSurvive(a);
  });
});

/** A rebuild re-matches copy claims; so does the pull that skips it. */
describe('a deck slot waiting for a copy', () => {
  async function waiting(slots: [string, string | null][] = [['Sol Ring', null]]) {
    const tab = await synced();
    putDeck(deck('d2', slots));
    await pull(tab);
    expect(claims(theDeck(tab, 'd2'))).toEqual(slots.map(() => null));
    server.pushed.length = 0;
    return tab;
  }
  async function bound(tab: Tab, copyId: string) {
    const got = await pull(tab);
    expect(got.rebuilt).toBe(false);
    expect(claims(theDeck(tab, 'd2'))).toEqual([copyId]);
    expect(claims(onServer('deck:d2'))).toEqual([copyId]);
  }

  it('takes the copy of a deleted deck', async () => {
    const tab = await waiting();
    tab.useDecksStore.getState().deleteDeck('d1');
    await tab.settle();
    await bound(tab, 'ring');
  });

  it('takes a copy removed from the deck that held it', async () => {
    const tab = await waiting();
    tab.useDecksStore.getState().removeCard('d1', 'd1-s0');
    await tab.settle();
    await bound(tab, 'ring');
  });

  it('takes a free copy when it is added', async () => {
    const tab = await waiting([]);
    tab.useDecksStore.getState().addCard('d2', { id: 'sf-Opt', name: 'Opt' } as never);
    await tab.settle();
    await bound(tab, 'spare');
  });
});

describe('what a rebuild did besides reading', () => {
  it('lists rows in IndexedDB’s order, as claims go by it', async () => {
    const tab = await synced();
    tab.useDecksStore.getState().createDeck({ name: 'New', source: 'manual', commander: null });
    await tab.settle();
    await setCards(tab, [...cards(tab), card('aaa', 'Duress')]);
    await tab.settle();
    const got = await pull(tab);
    expect(got.rebuilt).toBe(false);
    for (const [kind, ids] of [
      ['deck', decks(tab).map((d) => d.id)],
      ['card', cards(tab).map((c) => c.copyId)],
    ] as const) {
      expect(ids).toEqual((await tab.estore.getAllLive(kind)).map((r) => r.id));
    }
  });

  it('prices a card the pull did not deliver', async () => {
    const tab = await synced();
    const { setPrices } = await import('@/lib/collection/card-prices');
    await edit(tab, 'ring', 'lp');
    setPrices({ 'sf-Opt': { usd: 3, pricedAt: 5 } });
    expect((await pull(tab)).rebuilt).toBe(false);
    expect(cards(tab).find((c) => c.copyId === 'spare')!.purchasePrice).toBe(3);
  });
});

describe('the writer records', () => {
  it('still tell of another tab’s write after it cleared the stores', async () => {
    const a = await synced();
    const { othersWrote } = await import('./writer-marks');
    const before = (await a.estore.readWriterMarks()).card;
    const b = await openTab();
    await b.estore.wipeKinds(['card']);
    expect(othersWrote(before, (await a.estore.readWriterMarks()).card)).toBe(true);
    // A store with no record (an older build cleared it): the next clear makes one.
    await oldBuildWrite('cubes', (s) => s.delete('\u0000writer'));
    expect((await a.estore.readWriterMarks()).cube).toBeUndefined();
    await b.estore.wipeKinds(['cube']);
    expect(othersWrote(undefined, (await a.estore.readWriterMarks()).cube)).toBe(true);
    // One record, however many writes.
    for (let i = 0; i < 5; i++) await b.estore.putMany('card', [row('x')]);
    const db = await openDB('spellcontrol-sync');
    expect((await db.getAllKeys('cards')).filter((k) => String(k).startsWith('\u0000'))).toEqual([
      '\u0000device-session',
      '\u0000writer',
    ]);
    db.close();
  });
  const row = (id: string) => ({ id, data: card(id, 'Opt'), rev: 0, deletedAt: null });
});
