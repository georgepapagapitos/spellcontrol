// @vitest-environment happy-dom
/**
 * The pull after an edit hands the tab its own row back. It rebuilt all six
 * stores from IndexedDB for it, so every screen redrew (E1209).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  betweenPages,
  card,
  deck,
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

type C = { copyId: string; condition?: string };
const cards = (tab: Tab) => tab.useCollectionStore.getState().cards as unknown as C[];

/** Everything a screen reads; a rebuild replaces all of it. */
const lists = (tab: Tab) => {
  const c = tab.useCollectionStore.getState();
  return [c.cards, c.binders, c.lists, c.importHistory, tab.useDecksStore.getState().decks];
};
async function edit(tab: Tab, copyId: string, condition: string) {
  await tab.useCollectionStore
    .getState()
    .replaceAllCards(
      cards(tab).map((c) => (c.copyId === copyId ? { ...c, condition } : c)) as never
    );
  await tab.settle();
}
/** A pull, and what it did to the lists and the whole-store reads. */
async function pull(tab: Tab) {
  const before = lists(tab);
  const reads = vi.spyOn(tab.estore, 'getAllLive');
  await tab.sync.refreshNow();
  await tab.settle();
  const rebuilt = lists(tab).some((list, i) => list !== before[i]);
  const read = reads.mock.calls.map(([kind]) => kind);
  reads.mockRestore();
  return { rebuilt, read };
}

beforeEach(resetFake);

describe('the pull that brings this tab its own edit back', () => {
  it('reads and rebuilds nothing, over 13,000 cards', async () => {
    for (let i = 0; i < 13_000 - 2; i++) put('card', `bulk${i}`, card(`bulk${i}`, `Card ${i}`));
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    expect(await pull(tab)).toEqual({ rebuilt: false, read: [] });
    expect(cards(tab).find((c) => c.copyId === 'ring')!.condition).toBe('lp');
    // The row is this tab's to edit again, on top of what it just read.
    await edit(tab, 'ring', 'damaged');
    expect((server.rows.get('card:ring')!.data as unknown as C).condition).toBe('damaged');
  }, 300_000);

  it('rebuilds for a row the stores do not show', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    put('card', 'spare', { ...card('spare', 'Opt'), condition: 'hp' });
    expect((await pull(tab)).rebuilt).toBe(true);
    expect(cards(tab).find((c) => c.copyId === 'spare')!.condition).toBe('hp');
  });

  it('rebuilds once another tab has spoken: it may have written rows this pull lacks', async () => {
    const channels: EventTarget[] = [];
    vi.stubGlobal(
      'BroadcastChannel',
      class extends EventTarget {
        constructor() {
          super();
          channels.push(this);
        }
        postMessage() {}
        close() {}
      }
    );
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    const data = { type: 'sync-applied', userId: 'u1', cursor: 0, sourceId: 'x' };
    for (const c of channels) c.dispatchEvent(new MessageEvent('message', { data }));
    expect((await pull(tab)).rebuilt).toBe(true);
    // Heard out: the next echo is quiet again.
    await edit(tab, 'ring', 'hp');
    expect((await pull(tab)).rebuilt).toBe(false);
  });

  it('rebuilds after an edit made while the pull ran', async () => {
    const tab = await synced();
    await edit(tab, 'ring', 'lp');
    for (let i = 0; i < 3; i++) putDeck(deck(`z${i}`, []));
    const before = lists(tab)[0];
    await betweenPages(tab, () => void edit(tab, 'spare', 'mp'));
    expect(cards(tab)).not.toBe(before);
    expect(cards(tab).find((c) => c.copyId === 'spare')!.condition).toBe('mp');
  });
});
