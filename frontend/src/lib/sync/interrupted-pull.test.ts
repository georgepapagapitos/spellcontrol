// @vitest-environment happy-dom
/**
 * A pull that is interrupted must not change data (E1171). The real sync driver
 * and the real stores against an in-memory server that pages, fails on demand
 * and records every push. The rule for every case: nothing the person didn't
 * change is pushed, and the device ends up equal to the server.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  betweenPages,
  card,
  deck,
  expectConverged,
  ids,
  openTab,
  pushedDeletions,
  pushedUpserts,
  put,
  putCard,
  putDeck,
  remove,
  resetFake,
  server,
  synced,
} from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
// The image stamp check is not under test and would reach for the network.
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

beforeEach(resetFake);

describe('an interrupted first pull', () => {
  /** Page 1 holds the decks; the cards they claim are on page 2. */
  function seedSplit() {
    putDeck(deck('d1', [['Sol Ring', 'foil']]));
    putDeck(deck('d2', [['Arcane Signet', 'signet']]));
    putCard(card('plain', 'Sol Ring'));
    putCard(card('foil', 'Sol Ring', true));
    putCard(card('signet', 'Arcane Signet'));
    server.pageSize = 2;
  }

  it('changes nothing when a later page fails, and the retry lands whole', async () => {
    seedSplit();
    server.failAt = 2;
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();

    expect(server.pushed).toEqual([]);
    expect(tab.useDecksStore.getState().decks[0].cards[0].allocatedCopyId).toBe('foil');

    await tab.sync.refreshNow();
    await tab.settle();
    expect(server.pushed).toEqual([]);
    await expectConverged(tab);
  });

  it('changes nothing across a reload between two pages', async () => {
    seedSplit();
    server.failAt = 2;
    const first = await openTab();
    await first.sync.startSync('u1');
    await first.settle();

    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();

    expect(server.pushed).toEqual([]);
    await expectConverged(tab);
  });

  it('stays usable offline: an edit goes out alone, with its claims as they were', async () => {
    seedSplit();
    server.failAt = 2;
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();

    tab.useDecksStore.getState().updateDeck('d1', { name: 'Renamed' });
    await tab.settle();

    expect(ids(pushedUpserts())).toEqual(['deck:d1']);
    expect(pushedUpserts()[0].data!.cards[0].allocatedCopyId).toBe('foil');
    expect(pushedDeletions()).toEqual([]);

    await tab.sync.refreshNow();
    await tab.settle();
    expect(server.pushed).toHaveLength(1);
    await expectConverged(tab);
  });

  it('leaves a copy two half-arrived decks both seem to claim', async () => {
    // Another device moved the copy from d1 to d2; only d2's row has landed.
    putCard(card('ring', 'Sol Ring'));
    putDeck(deck('d1', [['Sol Ring', 'ring']]));
    putDeck(deck('d2', [['Sol Ring', null]]));
    server.pageSize = 10;
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();
    server.pushed.length = 0;

    putDeck(deck('d2', [['Sol Ring', 'ring']]));
    putDeck(deck('d1', [['Sol Ring', null]]));
    server.pageSize = 1;
    server.failAt = server.served + 2;
    await tab.sync.refreshNow();
    await tab.settle();
    expect(server.pushed).toEqual([]);

    await tab.sync.refreshNow();
    await tab.settle();
    expect(server.pushed).toEqual([]);
    await expectConverged(tab);
  });
});

describe('writes made while pages are landing', () => {
  it('does not push the old version of a row the pull just rewrote', async () => {
    const tab = await synced();
    putDeck({ ...deck('d2', []), name: 'From another device' });
    putDeck({ ...deck('d3', []), name: 'Also theirs' });

    await betweenPages(tab, () => {
      tab.useDecksStore.getState().updateDeck('d1', { name: 'Mine' });
    });

    expect(ids(pushedUpserts())).toEqual(['deck:d1']);
    await expectConverged(tab);
  });

  it('does not re-create a row the pull just deleted', async () => {
    const tab = await synced();
    remove('deck', 'd2');
    putDeck({ ...deck('d3', []), name: 'Also theirs' });

    await betweenPages(tab, () => {
      tab.useDecksStore.getState().updateDeck('d1', { name: 'Mine' });
    });

    expect(ids(pushedUpserts())).toEqual(['deck:d1']);
    expect(server.rows.get('deck:d2')!.deletedAt).not.toBeNull();
    await expectConverged(tab);
  });

  it('keeps a delete made to a row the pull just rewrote', async () => {
    const tab = await synced();
    putDeck({ ...deck('d2', []), name: 'From another device' });
    putDeck({ ...deck('d3', []), name: 'Also theirs' });

    await betweenPages(tab, () => {
      tab.useDecksStore.getState().deleteDeck('d2');
    });

    expect(ids(pushedDeletions())).toEqual(['deck:d2']);
    expect(pushedUpserts()).toEqual([]);
    await expectConverged(tab);
  });

  it('a collection edit after a failed page re-matches nothing yet', async () => {
    const tab = await synced();
    // Elsewhere the deck's copy was swapped for a newer one, on a later page.
    putDeck(deck('d1', [['Sol Ring', 'ring2']]));
    putCard(card('ring2', 'Sol Ring', true));
    remove('card', 'ring');
    server.pageSize = 1;
    server.failAt = server.served + 2;
    await tab.sync.refreshNow();
    await tab.settle();

    const cards = tab.useCollectionStore.getState().cards.filter((c) => c.copyId !== 'spare');
    await tab.useCollectionStore.getState().replaceAllCards(cards);
    await tab.settle();

    expect(pushedUpserts()).toEqual([]);
    expect(ids(pushedDeletions())).toEqual(['card:spare']);
    await tab.sync.refreshNow();
    await tab.settle();
    expect(pushedUpserts()).toEqual([]);
    await expectConverged(tab);
  });
});

describe('rows deleted partway through a fresh pull', () => {
  it('a row delivered, then deleted before the next page, does not stay', async () => {
    putDeck(deck('d1', []));
    putDeck(deck('d2', []));
    putDeck(deck('d3', []));
    server.pageSize = 1;
    server.before.set(2, () => remove('deck', 'd1'));
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();

    expect(server.pushed).toEqual([]);
    await expectConverged(tab);
  });
});

describe('the drift refetch (E291)', () => {
  it('keeps what the device had when the refetch fails, and drops the stranger once it lands', async () => {
    putCard(card('a', 'Opt'));
    putCard(card('b', 'Ponder'));
    server.pageSize = 10;
    const tab = await openTab();
    await tab.sync.startSync('u1');
    await tab.settle();
    // A row only this device has, so the counts disagree.
    await tab.estore.putMany('card', [
      { id: 'stale', data: card('stale', 'Gone'), rev: 1, syncedRev: 1, deletedAt: null },
    ]);

    const next = await openTab();
    server.failAt = server.served + 2;
    await next.sync.startSync('u1');
    await next.settle();
    expect((await next.estore.getAllLive('card')).map((r) => r.id).sort()).toEqual([
      'a',
      'b',
      'stale',
    ]);
    expect(server.pushed).toEqual([]);

    // The next boot's check sees the same disagreement and sweeps.
    const again = await openTab();
    await again.sync.startSync('u1');
    await again.settle();
    expect(server.pushed).toEqual([]);
    await expectConverged(again);
  });
});

describe('a sign-in while the last account’s page is in flight', () => {
  it('still pulls for the new account', async () => {
    putDeck(deck('mine', []));
    let release!: () => void;
    server.before.set(1, () => new Promise<void>((r) => (release = r)));
    const tab = await openTab();
    const first = tab.sync.startSync('u1');
    await vi.waitFor(() => expect(server.served).toBe(1));

    await tab.sync.stopSyncAndWipeLocal();
    await tab.sync.startSync('u2');
    await tab.settle();

    expect(tab.useDecksStore.getState().decks.map((d) => d.id)).toEqual(['mine']);
    release();
    await first;
  });
});

describe('random interruptions (fixed seed)', () => {
  function rng(seed: number) {
    return () => (seed = (Math.imul(seed, 48271) >>> 0) % 0x7fffffff || 1) / 0x7fffffff;
  }

  it.each([1, 2, 3, 4, 5, 6])('seed %i', async (seed) => {
    const random = rng(seed * 7919);
    const int = (n: number) => Math.floor(random() * n);
    const names = ['Sol Ring', 'Opt', 'Ponder', 'Arcane Signet', 'Counterspell'];
    // Two copies of each name, and one slot per name, spread over three decks.
    for (const n of names) {
      putCard(card(`${n}-a`, n));
      putCard(card(`${n}-b`, n, true));
    }
    const holds: Record<string, [string, string | null][]> = { d1: [], d2: [], d3: [] };
    for (const n of names) holds[`d${1 + int(3)}`].push([n, `${n}-${int(2) ? 'a' : 'b'}`]);
    for (const [id, slots] of Object.entries(holds)) putDeck(deck(id, slots));
    // Scramble the rev order, so a page boundary can fall anywhere.
    for (const key of [...server.rows.keys()].sort(() => random() - 0.5)) {
      const r = server.rows.get(key)!;
      put(r.kind, r.id, r.data);
    }

    const mine = new Set<string>();
    let tab = await openTab();
    let failed = 0;
    // Every seed starts half-pulled; where the page boundary falls is random.
    server.pageSize = 5 + int(4);
    server.failAt = 2;
    await tab.sync.startSync('u1');
    server.failAt = 0;
    await tab.settle();
    expect(server.pushed, 'the interrupted first pull').toEqual([]);
    for (let step = 0; step < 14; step++) {
      server.pageSize = 1 + int(4);
      if (random() < 0.7) server.failAt = server.served + 1 + int(2);
      const what = int(5);
      if (what === 0) {
        tab = await openTab();
        await tab.sync.startSync('u1');
      } else if (what === 1) {
        // Another device moves a claimed copy to that name's other copy.
        const owners = [...server.rows.values()].filter((r) => r.kind === 'deck' && r.data);
        const row = owners[int(owners.length)];
        const cards = row.data!.cards.map(
          (c: { card: { name: string }; allocatedCopyId: string | null }) => ({
            ...c,
            allocatedCopyId: c.allocatedCopyId?.endsWith('-a')
              ? `${c.card.name}-b`
              : `${c.card.name}-a`,
          })
        );
        put('deck', row.id, { ...row.data, cards });
      } else if (what === 2) {
        const held = tab.useDecksStore.getState().decks;
        if (held.length > 0) {
          const d = held[int(held.length)];
          mine.add(d.id);
          tab.useDecksStore.getState().updateDeck(d.id, { name: `Mine ${step}` });
        }
      }
      if (what !== 0) {
        if (tab.sync.getSyncState() === 'idle') await tab.sync.startSync('u1');
        else await tab.sync.refreshNow();
      }
      if (server.failAt && server.failAt <= server.served) failed++;
      server.failAt = 0;
      await tab.settle();
      for (const op of server.pushed.splice(0).flatMap((p) => [...p.upserts, ...p.deletions])) {
        expect(op.kind, `step ${step}`).toBe('deck');
        expect(mine, `step ${step} pushed ${op.id}`).toContain(op.id);
      }
    }
    expect(failed).toBeGreaterThan(0);

    server.pageSize = 3;
    await tab.sync.refreshNow();
    await tab.settle();
    expect(server.pushed).toEqual([]);
    await expectConverged(tab);
  });
});
