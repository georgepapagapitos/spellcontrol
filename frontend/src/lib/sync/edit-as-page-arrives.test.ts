// @vitest-environment happy-dom
/**
 * An edit made just as the pull page carrying that same row arrives is the
 * person's and is saved. A write the app made itself on such a row is not
 * (E1171, E1186).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  card,
  deck,
  ids,
  pushedUpserts,
  put,
  putDeck,
  resetFake,
  server,
  synced,
  type Tab,
} from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const tick = () => new Promise((r) => setTimeout(r, 0));
type C = { copyId: string; condition?: string };

beforeEach(resetFake);

describe('an edit made just as the page carrying that row arrives', () => {
  // A large collection keeps the save's IndexedDB read open while the page lands.
  for (const size of [9, 4000])
    for (const otherDevice of [true, false])
      for (const ticks of [0, 1])
        it(`${size} cards, ${otherDevice ? 'other device' : 'own echo'}, +${ticks}`, async () => {
          for (let i = 0; i < size - 9; i++) put('card', `bulk${i}`, card(`bulk${i}`, 'Opt'));
          server.pageSize = 100000;
          const tab = await synced();
          const col = () => tab.useCollectionStore.getState();
          const edit = (condition: string) =>
            col().replaceAllCards(
              col().cards.map((c) => (c.copyId === 'spare' ? ({ ...c, condition } as never) : c))
            );
          if (otherDevice) put('card', 'spare', { ...card('spare', 'Opt'), condition: 'lp' });
          else {
            await edit('lp');
            await tab.settle();
          }
          // The pulled card is on the first page, more rows follow it.
          for (let i = 0; i < 3; i++) putDeck(deck(`z${i}`, []));
          server.pageSize = 1;
          let saved: Promise<unknown> | undefined;
          server.before.set(server.served + 1, async () => {
            saved = edit('damaged');
            for (let i = 0; i < ticks; i++) await tick();
          });
          await tab.sync.refreshNow();
          await saved;
          await tab.settle();
          await tab.sync.refreshNow();
          await tab.settle();
          expect({
            server: (server.rows.get('card:spare')!.data as unknown as C).condition,
            store: (col().cards as unknown as C[]).find((c) => c.copyId === 'spare')!.condition,
          }).toEqual({ server: 'damaged', store: 'damaged' });
        }, 120_000);
});

describe('a derived write on a row a page has just written', () => {
  // The state a save can find: the pull has recorded the row, and the save's
  // IndexedDB read was taken before the pull's write landed.
  async function recorded(tab: Tab) {
    const { unhydratedIds } = await import('./partial-pull');
    const d2 = tab.useDecksStore.getState().decks.find((d) => d.id === 'd2');
    unhydratedIds.set('deck:d2', d2);
  }
  async function analyse(tab: Tab) {
    const { setApplyingAnalysis } = await import('./applying-analysis');
    setApplyingAnalysis(true);
    void tab.useDecksStore.getState().updateDeck('d2', { edhrecNumDecks: 7 } as never, true);
    setApplyingAnalysis(false);
  }
  /** The person renames d3; the save is this call, so a failure is caught here. */
  async function rename(tab: Tab) {
    const { setApplyingServer } = await import('./applying-server');
    setApplyingServer(true);
    tab.useDecksStore.setState({
      decks: tab.useDecksStore
        .getState()
        .decks.map((d) => (d.id === 'd3' ? { ...d, name: 'Mine' } : d)),
    });
    setApplyingServer(false);
    await tab.sync.persistDecksState(tab.useDecksStore.getState().decks);
    await tab.settle();
  }

  it('is dropped, and the edit beside it is saved', async () => {
    const tab = await synced();
    await recorded(tab);
    await analyse(tab);
    await rename(tab);
    expect(ids(pushedUpserts())).toEqual(['deck:d3']);
  });

  it('is still derived after a save that failed', async () => {
    const tab = await synced();
    await analyse(tab);
    const failing = vi.spyOn(tab.estore, 'rewriteMany').mockRejectedValueOnce(new Error('quota'));
    await expect(rename(tab)).rejects.toThrow('quota');
    failing.mockRestore();
    await recorded(tab);
    await tab.sync.persistDecksState(tab.useDecksStore.getState().decks);
    await tab.settle();
    expect(ids(pushedUpserts())).toEqual(['deck:d3']);
  });
});

describe('a derived save whose IndexedDB read predates the page write', () => {
  const cube = (name: string) => ({
    id: 'c1',
    name,
    size: 360,
    cube: { cards: [] },
    isPhysical: true,
    savedAt: 1,
    picks: [
      { slotId: 's0', card: { name: 'Opt' }, allocatedCopyId: 'spare', printingFinishKey: null },
    ],
  });
  const nameOf = (row: unknown) => (row as { name: string }).name;

  it('does not push the old cube over another device’s rename', async () => {
    put('cube', 'c1', cube('Mine'));
    const tab = await synced();
    const { remapCubeAllocations } = await import('@/lib/cube/remap-cube-allocations');
    put('cube', 'c1', cube('Other device'));
    for (let i = 0; i < 3; i++) putDeck(deck(`z${i}`, []));
    server.pageSize = 1;

    // The save's read is real, and its result arrives only once the pull is writing.
    const { getLive, putMany } = tab.estore;
    let armed = false;
    let pullWriting = () => {};
    let readDone = () => {};
    const atPullWrite = new Promise<void>((r) => (pullWriting = r));
    const didRead = new Promise<void>((r) => (readDone = r));
    let held = false;
    vi.spyOn(tab.estore, 'getLive').mockImplementation(async (kind, ids) => {
      const rows = await getLive(kind, ids);
      if (armed && !held && kind === 'cube') {
        held = true;
        readDone();
        await atPullWrite;
      }
      return rows;
    });
    let pulled = false;
    vi.spyOn(tab.estore, 'putMany').mockImplementation(async (kind, rows, keep) => {
      if (armed && !pulled && kind === 'cube' && rows[0].rev > 0) {
        pulled = true;
        pullWriting();
        for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 2));
      }
      return putMany(kind, rows, keep);
    });
    server.before.set(server.served + 1, async () => {
      armed = true;
      remapCubeAllocations([]); // the app's own rewrite: no copy left to claim
      await didRead;
    });

    await tab.sync.refreshNow();
    await tab.settle();
    await tab.sync.refreshNow();
    await tab.settle();

    expect(pulled).toBe(true);
    expect(nameOf(server.rows.get('cube:c1')!.data)).toBe('Other device');
  }, 60_000);
});
