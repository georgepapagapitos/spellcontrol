// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAiOptIn } from './ai-review';
import { setSettledOwner } from '@/lib/sync/settled-owner';
import { _resetDeviceSessionForTests, isForeignSession } from '@/lib/sync/device-session';

// A stale tab's AI consent or deck would land on whoever holds the cookie now
// (E1126): the call names the account the tab settled on, and a refusal as
// owner_mismatch makes the tab foreign instead of surfacing as a failure.
afterEach(() => {
  setSettledOwner(null);
  vi.unstubAllGlobals();
});

describe('AI posts name the account they act for', () => {
  it('sends the settled owner, and none for a guest', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ optIn: true }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    await setAiOptIn(true);
    setSettledOwner('user-a');
    await setAiOptIn(true);
    const sent = fetchMock.mock.calls.map(
      (c) => (c[1].headers as Record<string, string>)['X-SpellControl-Owner']
    );
    expect(sent).toEqual([undefined, 'user-a']);
  });

  it('a 412 owner_mismatch makes the tab foreign', async () => {
    _resetDeviceSessionForTests(() => {});
    setSettledOwner('user-a');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'Other account.', code: 'owner_mismatch' }), {
            status: 412,
          })
      )
    );
    await expect(setAiOptIn(true)).rejects.toMatchObject({ status: 412 });
    expect(isForeignSession()).toBe(true);
  });
});
