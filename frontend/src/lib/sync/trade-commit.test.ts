import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BinderDef, EnrichedCard } from '@/types/index';
import { catchUp, commitTradeRows, type TradeWrite } from './trade-commit';

const calls: string[] = [];
const pushSync = vi.fn();
let stale = false;
let foreign = false;
vi.mock('@/lib/account/auth-api', () => ({
  pushSync: (body: unknown) => {
    calls.push('write');
    return pushSync(body);
  },
}));
vi.mock('./index', () => ({
  inWriteChain: async (run: () => Promise<unknown>) => {
    calls.push('in line');
    return run();
  },
  pullToEnd: async () => {
    calls.push('pull');
    return false;
  },
}));
vi.mock('./held-rows', () => ({
  takeSaveTurn: async (kind: string) => {
    calls.push(`saves: ${kind}`);
    return () => {};
  },
}));
vi.mock('./entity-store', () => ({ confirmDeviceSession: async () => !foreign }));
const dropped = vi.fn(async (_keys: ReadonlySet<string>) => {});
vi.mock('./mutation-queue', () => ({
  dropRows: (keys: ReadonlySet<string>) => dropped(keys),
}));
vi.mock('./wipe-epoch', () => ({ isStale: () => stale }));

const write: TradeWrite = {
  offerId: 'o',
  counterpartyId: 'bob',
  added: [{ copyId: 'trade-o-0', name: 'Sol Ring', purchasePrice: 5 } as EnrichedCard],
  removedIds: ['old'],
  binders: [{ id: 'b1' } as BinderDef],
};
const still = () => true;

beforeEach(() => {
  calls.length = 0;
  stale = false;
  foreign = false;
  pushSync.mockReset().mockResolvedValue({ applied: [], settle: 'done' });
});

describe('catchUp', () => {
  it("waits for this device's saves, then answers what the pull did", async () => {
    expect(await catchUp()).toBe(false);
    expect(calls).toEqual(['saves: card', 'saves: binder', 'in line', 'pull']);
  });
});

describe('commitTradeRows', () => {
  it('sends the cards and the re-filed binders with the claim, in line', async () => {
    expect(await commitTradeRows(write, 0, still)).toBe('done');
    expect(calls).toEqual(['in line', 'write']);
    expect(pushSync).toHaveBeenCalledWith({
      upserts: [
        {
          kind: 'card',
          id: 'trade-o-0',
          data: { copyId: 'trade-o-0', name: 'Sol Ring' },
          importId: '',
        },
        { kind: 'binder', id: 'b1', data: { id: 'b1' } },
      ],
      deletions: [{ kind: 'card', id: 'old' }],
      settleTrade: { offerId: 'o', counterpartyId: 'bob' },
    });
    // What was still queued for these rows is older and must not follow.
    expect(dropped).toHaveBeenCalledWith(new Set(['card:trade-o-0', 'binder:b1', 'card:old']));
  });

  it('sends nothing once the session is over, or another tab took the device', async () => {
    stale = true;
    expect(await commitTradeRows(write, 0, still)).toBe('abandoned');
    stale = false;
    foreign = true;
    expect(await commitTradeRows(write, 0, still)).toBe('abandoned');
    expect(pushSync).not.toHaveBeenCalled();
  });

  it('sends nothing when the collection moved since the plan', async () => {
    expect(await commitTradeRows(write, 0, () => false)).toBe('changed');
    expect(pushSync).not.toHaveBeenCalled();
  });

  it('says so when the server took the rows but knows no claim', async () => {
    pushSync.mockResolvedValue({ applied: [] });
    expect(await commitTradeRows(write, 0, still)).toBe('unclaimed');
  });

  it('throws when the write does not reach the server', async () => {
    pushSync.mockRejectedValue(new TypeError('offline'));
    await expect(commitTradeRows(write, 0, still)).rejects.toThrow('offline');
  });
});
