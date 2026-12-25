/**
 * A trade settled through the real sync driver (E1238): pulls that fail, a
 * session that ends, a clear or a Replace under way, and answers that never
 * arrive. Each asks the same thing: how many copies are there afterwards.
 */
// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  card,
  openTab,
  put,
  putCard,
  putDeck,
  deck,
  remove,
  resetFake,
  server,
  type Tab,
} from '@/test/fake-sync-server';
import type { TradeOffer } from './trades-client';

const spies = vi.hoisted(() => ({
  mark: vi.fn(async () => {}),
  list: vi.fn(),
  lookup: vi.fn(),
  changed: vi.fn(),
}));

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/trade/trades-client', async (original) => ({
  ...(await original<typeof import('@/lib/trade/trades-client')>()),
  markTradeSettled: spies.mark,
  notifyTradesChanged: spies.changed,
  listTrades: spies.list,
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  getCardById: spies.lookup,
}));
vi.mock('@/store/auth', async (original) => ({
  ...(await original<typeof import('@/store/auth')>()),
  useAuth: (pick: (s: { status: string }) => unknown) => pick({ status: 'authed' }),
}));

const study = { id: 'sf-study', name: 'Rhystic Study', set: 'jud', set_name: 'Judgment' };

beforeEach(async () => {
  spies.mark.mockClear();
  spies.list.mockReset();
  spies.changed.mockReset();
  spies.lookup.mockReset().mockResolvedValue(study);
  await resetFake();
});

/** One Sol Ring out, one Rhystic Study in. */
const offer = (over: Partial<TradeOffer> = {}): TradeOffer =>
  ({
    id: 't1',
    counterpartyId: 'bob',
    counterpartyUsername: 'bob',
    counterpartyDisplayName: 'Bob',
    status: 'accepted',
    settled: false,
    give: [
      {
        oracleId: 'o-sol',
        name: 'Sol Ring',
        quantity: 1,
        copies: [{ scryfallId: 'sf-Sol Ring', finish: 'nonfoil' }],
      },
    ],
    receive: [
      {
        oracleId: 'o-study',
        name: 'Rhystic Study',
        quantity: 1,
        copies: [{ scryfallId: 'sf-study', finish: 'nonfoil' }],
      },
    ],
    ...over,
  }) as TradeOffer;

/** The account: two Sol Rings and an Opt. */
function seed(): void {
  putCard(card('ring', 'Sol Ring'));
  putCard(card('ring2', 'Sol Ring'));
  putCard(card('opt', 'Opt'));
}

async function signedIn(user = 'u1'): Promise<Tab> {
  server.pageSize = 10;
  const tab = await openTab();
  await tab.sync.startSync(user);
  await tab.settle();
  server.pushed.length = 0;
  return tab;
}

const hook = () => import('@/lib/trade/use-trade-settlement');
const live = (kind: string) =>
  [...server.rows.values()].filter((r) => r.kind === kind && r.deletedAt == null);
const cardIds = () =>
  live('card')
    .map((r) => r.id)
    .sort();
const SETTLED = ['opt', 'ring2', 'trade-t1-0'];
const UNTOUCHED = ['opt', 'ring', 'ring2'];
const said = async () =>
  (await import('@/store/toasts')).useToastsStore.getState().toasts.map((t) => t.message);

/** Settles once; the server's copies show what that did. */
async function settle(over: Partial<TradeOffer> = {}): Promise<boolean> {
  return (await hook()).settleTrade(offer(over));
}

describe('a pull that fails while the write would work', () => {
  it('on the first page, on a device with nothing yet: settles nothing, then once', async () => {
    seed();
    server.failAt = 1;
    const tab = await signedIn();
    expect(tab.useCollectionStore.getState().cards).toEqual([]);

    server.failAt = server.served + 1;
    expect(await settle()).toBe(false);
    expect(server.pushed).toEqual([]);
    expect(cardIds()).toEqual(UNTOUCHED);

    server.failAt = 0;
    expect(await settle()).toBe(true);
    expect(cardIds()).toEqual(SETTLED);
  });

  it('on a stale device: the card added elsewhere is not skipped', async () => {
    putCard(card('opt', 'Opt'));
    await signedIn();
    // The only Sol Ring was added on another device since.
    putCard(card('ring', 'Sol Ring'));
    server.failAt = server.served + 1;

    expect(await settle()).toBe(false);
    expect(server.settled.size).toBe(0);
  });

  it('on a later page: settles nothing', async () => {
    seed();
    await signedIn();
    putCard(card('a', 'Ponder'));
    putCard(card('b', 'Ponder'));
    server.pageSize = 1;
    server.failAt = server.served + 2;

    expect(await settle()).toBe(false);
    expect(server.settled.size).toBe(0);
  });

  it('offline: settles nothing', async () => {
    seed();
    await signedIn();
    server.pushFails = true;
    server.before.set(server.served + 1, () => {
      throw new TypeError('offline');
    });

    expect(await settle()).toBe(false);
    expect(server.settled.size).toBe(0);
  });

  it('answering an ended session: the catch-up does not count', async () => {
    seed();
    const tab = await signedIn();
    const { catchUp } = await import('@/lib/sync/trade-commit');
    server.before.set(server.served + 1, async () => {
      (await import('@/lib/sync/wipe-epoch')).bumpWipeEpoch();
    });
    expect(await catchUp()).toBe(false);
    void tab;
  });
});

describe('binder pins', () => {
  it('move in the claimed write, so they hold even if the pull after it fails', async () => {
    seed();
    // A note keeps `ring2`, so the pinned copy is the one that leaves.
    putCard({ ...card('ring2', 'Sol Ring'), notes: 'keep' } as never);
    put('binder', 'b1', { id: 'b1', name: 'Pinned', pinnedCopyIds: ['ring'] });
    await signedIn();
    // The catch-up before the write works; every pull after it fails.
    server.beforePush = () => {
      server.failAt = server.served + 1;
    };

    expect(await settle()).toBe(true);
    expect(cardIds()).toEqual(SETTLED);
    expect(live('binder')[0].data).toMatchObject({ pinnedCopyIds: ['ring2'] });
  });
});

describe('a session or collection that changes mid-settlement', () => {
  /** Run `act` while the received card is being looked up: after planning. */
  const whileLookingUp = (act: () => Promise<unknown>) =>
    spies.lookup.mockImplementationOnce(async () => {
      await act();
      return study;
    });

  it('sends nothing into the account that signed in meanwhile', async () => {
    seed();
    const tab = await signedIn();
    whileLookingUp(async () => {
      await tab.sync.stopSyncAndWipeLocal();
      await tab.sync.startSync('u2');
      server.pushed.length = 0;
    });

    expect(await settle()).toBe(false);
    expect(server.pushed).toEqual([]);
    expect(server.settled.size).toBe(0);
  });

  it('plans again after a clear, and gives away nothing it no longer has', async () => {
    seed();
    const tab = await signedIn();
    whileLookingUp(() => tab.useCollectionStore.getState().clearCards());

    expect(await settle()).toBe(true);
    // Nothing the clear removed came back.
    expect(cardIds()).toEqual(['trade-t1-0']);
    expect(await said()).toContain('You no longer had Sol Ring. Removed what was there instead.');
  });

  it('plans again after a binder edit, and keeps it', async () => {
    seed();
    putCard({ ...card('ring2', 'Sol Ring'), notes: 'keep' } as never);
    put('binder', 'b1', { id: 'b1', name: 'Pinned', pinnedCopyIds: ['ring'] });
    const tab = await signedIn();
    whileLookingUp(async () => {
      tab.useCollectionStore.getState().updateBinder('b1', { name: 'Renamed' });
      await tab.settle();
    });

    expect(await settle()).toBe(true);
    expect(live('binder')[0].data).toMatchObject({ name: 'Renamed', pinnedCopyIds: ['ring2'] });
  });

  it('waits for a Replace under way, and loses none of its cards', async () => {
    seed();
    const tab = await signedIn();
    whileLookingUp(() =>
      tab.useCollectionStore.getState().importCards(
        {
          cards: [card('n1', 'Sol Ring'), card('n2', 'Rhystic Study')],
          scryfallHits: 2,
          scryfallMisses: 0,
          unresolvedNames: [],
          fetchErrors: [],
          detectedFormat: 'manabox',
        } as never,
        'file.csv',
        'replace'
      )
    );

    expect(await settle()).toBe(true);
    await tab.settle();
    expect(cardIds()).toEqual(['n2', 'trade-t1-0']);
  });
});

describe('what a lost answer leaves to say', () => {
  it('is said by the next sweep, while it still applies', async () => {
    putCard({ ...card('ring', 'Sol Ring'), language: 'ja' } as never);
    putDeck(deck('d1', [['Sol Ring', 'ring']]));
    await signedIn();
    server.lostAnswers = 1;

    expect(await settle()).toBe(false);
    expect(await said()).toEqual([]);
    expect(server.settled.has('t1')).toBe(true);

    spies.list.mockResolvedValue({ offers: [offer({ settled: true })] });
    const { useTradeSettlement } = await hook();
    renderHook(() => useTradeSettlement());
    await vi.waitFor(async () =>
      expect(await said()).toEqual(
        expect.arrayContaining([
          'Trade with Bob settled: 1 card in, 1 out',
          'Gave a different copy. Sol Ring: agreed English; this one is Japanese.',
          'Sol Ring left Deck d1, which now needs a copy.',
        ])
      )
    );
    expect(cardIds()).toEqual(['trade-t1-0']);
    expect(localStorage.getItem('spellcontrol-trade-notes')).toBe('{}');
    // The open list is told to stop saying "Adding…".
    expect(spies.changed).toHaveBeenCalled();
  });

  it('says nothing of a deck that has a copy again', async () => {
    putCard(card('ring', 'Sol Ring'));
    putDeck(deck('d1', [['Sol Ring', 'ring']]));
    const tab = await signedIn();
    server.lostAnswers = 1;
    await settle();
    putCard(card('new', 'Sol Ring'));
    await tab.sync.refreshNow();
    await tab.settle();

    spies.list.mockResolvedValue({ offers: [offer({ settled: true })] });
    const { useTradeSettlement } = await hook();
    renderHook(() => useTradeSettlement());
    await vi.waitFor(async () =>
      expect(await said()).toContain('Trade with Bob settled: 1 card in, 1 out')
    );
    expect((await said()).filter((m) => m.includes('needs a copy'))).toEqual([]);
  });

  it('does not plan twice on a server with no claim', async () => {
    seed();
    putCard(card('trade-t1-0', 'Rhystic Study'));
    remove('card', 'ring');
    await signedIn();

    expect(await settle()).toBe(false);
    expect(spies.mark).toHaveBeenCalledWith('t1');
    expect(server.pushed).toEqual([]);
    expect(cardIds()).toEqual(SETTLED);
  });
});

describe('a settlement the server refuses', () => {
  it('says why once, however many sweeps follow', async () => {
    seed();
    await signedIn();
    const message = 'This account has reached its 200 MB storage limit.';
    server.refusal = { status: 413, message };
    const { settlementRefusal } = await hook();

    expect(await settle()).toBe(false);
    expect(await settle()).toBe(false);

    expect((await said()).filter((m) => m.includes(message))).toEqual([
      `Couldn't add your trade with Bob to your collection. ${message}`,
    ]);
    expect(settlementRefusal(offer())).toBe(message);
    server.refusal = undefined;
    expect(await settle()).toBe(true);
    expect(settlementRefusal(offer())).toBeUndefined();
  });
});

describe('signing out', () => {
  it('drops what an unfinished trade still had to say', async () => {
    seed();
    const tab = await signedIn();
    server.lostAnswers = 1;
    await settle();
    expect(localStorage.getItem('spellcontrol-trade-notes')).toContain('Bob');

    await tab.sync.stopSyncAndWipeLocal();

    expect(localStorage.getItem('spellcontrol-trade-notes')).toBeNull();
  });

  it('while a later pass is still catching up: the note is not written back', async () => {
    seed();
    const tab = await signedIn();
    server.lostAnswers = 1;
    await settle();
    // The pass has listed the offers for this session when the sign-out lands.
    spies.list.mockImplementation(async () => {
      await tab.sync.stopSyncAndWipeLocal();
      return { offers: [offer({ settled: true })] };
    });
    // Read before the wipe, as a pass already holding it does.
    const notes = await import('@/lib/trade/trade-notes');
    const held = notes.readNote(notes.tradeKey(offer()));
    const read = vi.spyOn(notes, 'readNote').mockReturnValue(held);

    const { useTradeSettlement } = await hook();
    renderHook(() => useTradeSettlement());
    await vi.waitFor(() => expect(spies.list).toHaveBeenCalled());
    await tab.settle();
    await new Promise((r) => setTimeout(r, 50));
    read.mockRestore();

    expect(localStorage.getItem('spellcontrol-trade-notes')).toBeNull();
  });
});
