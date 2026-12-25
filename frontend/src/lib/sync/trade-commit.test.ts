import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnrichedCard } from '@/types/index';
import { commitTradeRows } from './trade-commit';

const calls: string[] = [];
const pushSync = vi.fn();
vi.mock('@/lib/account/auth-api', () => ({
  pushSync: (body: unknown) => {
    calls.push('write');
    return pushSync(body);
  },
}));
vi.mock('./index', () => ({
  writeThroughSettled: async () => void calls.push('earlier writes'),
  refreshNow: async () => void calls.push('pull'),
  waitForPullQuiescent: async () => {},
}));

const row = { copyId: 'trade-o-0', name: 'Sol Ring', purchasePrice: 5 } as EnrichedCard;

beforeEach(() => {
  calls.length = 0;
  pushSync.mockReset().mockResolvedValue({ applied: [], settle: 'done' });
});

describe('commitTradeRows', () => {
  it('sends the cards with the claim in one write, then pulls them', async () => {
    expect(await commitTradeRows('o', [row], ['old'])).toBe('done');
    expect(calls).toEqual(['earlier writes', 'write', 'pull']);
    expect(pushSync).toHaveBeenCalledWith({
      upserts: [
        {
          kind: 'card',
          id: 'trade-o-0',
          data: { copyId: 'trade-o-0', name: 'Sol Ring' },
          importId: '',
        },
      ],
      deletions: [{ kind: 'card', id: 'old' }],
      settleTrade: { offerId: 'o' },
    });
  });

  it('says so when the server took the rows but knows no claim', async () => {
    pushSync.mockResolvedValue({ applied: [] });
    expect(await commitTradeRows('o', [], [])).toBe('unclaimed');
  });

  it('throws when the write does not reach the server', async () => {
    pushSync.mockRejectedValue(new TypeError('offline'));
    await expect(commitTradeRows('o', [], [])).rejects.toThrow('offline');
  });
});
