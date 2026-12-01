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
      sent.push({
        url,
        headers: new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined)),
      });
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

  it('never overrides a caller who set one', async () => {
    setSettledOwner('user-a');
    await fetch('/api/y', { headers: { 'X-SpellControl-Owner': 'someone-else' } });
    expect(sent[0].headers.get('X-SpellControl-Owner')).toBe('someone-else');
  });
});

describe('which requests are ours', () => {
  const owner = (i: number) => sent[i].headers.get('X-SpellControl-Owner');

  it('a string, a URL or a Request, relative or absolute on the page origin', async () => {
    setSettledOwner('user-a');
    const origin = location.origin;
    await fetch('/api/a');
    await fetch(`${origin}/api/b`);
    await fetch(new URL('/api/c', origin));
    await fetch(new Request(`${origin}/api/d`, { method: 'POST', headers: { 'X-Keep': '1' } }));
    expect(sent.map((_, i) => owner(i))).toEqual(['user-a', 'user-a', 'user-a', 'user-a']);
    expect(sent[3].headers.get('X-Keep')).toBe('1');
  });

  it('a request carrying the owner still goes foreign on a 412 in every shape', async () => {
    setSettledOwner('user-a');
    for (const input of [
      '/api/a',
      `${location.origin}/api/b`,
      new URL('/api/c', location.origin),
      new Request(`${location.origin}/api/d`),
    ]) {
      _resetDeviceSessionForTests(reload);
      answer = mismatch;
      await fetch(input);
      expect(isForeignSession(), String(input instanceof Request ? input.url : input)).toBe(true);
    }
  });

  it('the configured API_BASE_URL is ours, and nothing else on another origin is', async () => {
    _resetOwnerGuardForTests();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: RequestInit) => {
        sent.push({
          url,
          headers: new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined)),
        });
        return answer();
      })
    );
    installOwnerGuard('https://api.example.test');
    setSettledOwner('user-a');
    await fetch('https://api.example.test/api/a');
    await fetch('https://elsewhere.test/api/b');
    await fetch('//elsewhere.test/api/c');
    await fetch('https://api.example.test.evil.test/api/d');
    expect([0, 1, 2, 3].map(owner)).toEqual(['user-a', null, null, null]);
  });

  it('another origin, and the page origin outside /api, never get it', async () => {
    setSettledOwner('user-a');
    await fetch('https://example.test/api/x');
    await fetch(new URL('https://example.test/api/y'));
    await fetch(new Request('https://example.test/api/z'));
    await fetch('//example.test/api/w');
    await fetch('/assets/app.js');
    await fetch(`${location.origin}/apiary`);
    expect(sent.map((_, i) => owner(i))).toEqual([null, null, null, null, null, null]);
  });

  it('a 412 from another origin is not ours to act on', async () => {
    setSettledOwner('user-a');
    answer = mismatch;
    await fetch('https://example.test/api/x');
    expect(isForeignSession()).toBe(false);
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
