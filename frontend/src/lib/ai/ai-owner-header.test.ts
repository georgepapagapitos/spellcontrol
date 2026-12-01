// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAiOptIn } from './ai-review';
import { setSettledOwner } from '@/lib/sync/settled-owner';
import { _resetDeviceSessionForTests, isForeignSession } from '@/lib/sync/device-session';
import { _resetOwnerGuardForTests, installOwnerGuard } from '@/lib/sync/owner-header';

// A stale tab's AI consent or deck would land on whoever holds the cookie now
// (E1126): the request names the account the tab settled on (the guard that
// `main.tsx` installs), and a refusal as owner_mismatch makes the tab foreign
// instead of surfacing as a failure.
beforeEach(() => {
  _resetDeviceSessionForTests(() => {});
  _resetOwnerGuardForTests();
});

afterEach(() => {
  setSettledOwner(null);
  vi.unstubAllGlobals();
});

describe('AI posts name the account they act for', () => {
  it('sends the settled owner, and none for a guest', async () => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ optIn: true }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    installOwnerGuard();
    await setAiOptIn(true);
    setSettledOwner('user-a');
    await setAiOptIn(true);
    const sent = fetchMock.mock.calls.map((c) =>
      new Headers(c[1]?.headers).get('X-SpellControl-Owner')
    );
    expect(sent).toEqual([null, 'user-a']);
  });

  it('a 412 owner_mismatch makes the tab foreign', async () => {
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
    installOwnerGuard();
    await expect(setAiOptIn(true)).rejects.toMatchObject({ status: 412 });
    expect(isForeignSession()).toBe(true);
  });
});
