// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetDeviceSessionForTests, isForeignSession } from './device-session';
import { setSettledOwner } from './settled-owner';
import {
  _resetOwnerGuardForTests,
  installOwnerGuard,
  isOwnerMismatchResponse,
  OwnerMismatchError,
  ownerHeaders,
} from './owner-header';

// The one place every /api request gets its owner (E1126).
let sent: Array<{ url: unknown; headers: Headers }>;
let answer: () => Response;
let reload: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  sent = [];
  answer = () => new Response('{}', { status: 200 });
  reload = vi.fn<() => void>();
  _resetDeviceSessionForTests(reload);
  _resetOwnerGuardForTests();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      sent.push({ url, headers: new Headers(init?.headers) });
      return answer();
    })
  );
  installOwnerGuard();
});

afterEach(() => {
  setSettledOwner(null);
  vi.unstubAllGlobals();
});

const mismatch = () =>
  new Response(JSON.stringify({ error: 'x', code: 'owner_mismatch' }), { status: 412 });

describe('the owner on every /api request', () => {
  it('names the settled account on reads and writes alike', async () => {
    setSettledOwner('user-a');
    await fetch('/api/friends');
    await fetch('/api/pods', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(sent.map((s) => s.headers.get('X-SpellControl-Owner'))).toEqual(['user-a', 'user-a']);
    // The caller's own headers survive.
    expect(sent[1].headers.get('Content-Type')).toBe('application/json');
  });

  it('names no one when no account is settled (a guest, or a sign-in still settling)', async () => {
    await fetch('/api/sync');
    expect(sent[0].headers.has('X-SpellControl-Owner')).toBe(false);
    expect(ownerHeaders()).toEqual({});
  });

  it('never sends it to another origin, and never overrides a caller who set one', async () => {
    setSettledOwner('user-a');
    await fetch('https://example.test/api/x');
    await fetch('/api/y', { headers: { 'X-SpellControl-Owner': 'someone-else' } });
    expect(sent[0].headers.has('X-SpellControl-Owner')).toBe(false);
    expect(sent[1].headers.get('X-SpellControl-Owner')).toBe('someone-else');
  });
});

describe('a refusal as owner_mismatch', () => {
  it('makes the tab foreign, and still hands the response to the caller', async () => {
    setSettledOwner('user-a');
    answer = mismatch;
    const res = await fetch('/api/pods', { method: 'POST' });
    expect(res.status).toBe(412);
    expect(await res.json()).toMatchObject({ code: 'owner_mismatch' });
    expect(isForeignSession()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('is only the 412 that carries the code', async () => {
    setSettledOwner('user-a');
    for (const res of [
      new Response('{}', { status: 412 }),
      new Response(JSON.stringify({ code: 'owner_mismatch' }), { status: 409 }),
      new Response('not json', { status: 412 }),
    ]) {
      answer = () => res;
      await fetch('/api/x');
    }
    expect(isForeignSession()).toBe(false);
  });

  it('is told apart from a refusal of the payload by its class, not a status', async () => {
    expect(await isOwnerMismatchResponse(mismatch())).toBe(true);
    expect(await isOwnerMismatchResponse(new Response('{}', { status: 401 }))).toBe(false);
    expect(new OwnerMismatchError().code).toBe('owner_mismatch');
    expect((new OwnerMismatchError() as { status?: number }).status).toBeUndefined();
  });
});
