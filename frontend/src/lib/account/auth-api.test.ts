import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  register,
  login,
  logout,
  LOGOUT_TIMEOUT_MS,
  deleteAccount,
  fetchMe,
  pullSync,
  pushSync,
  sessionIsLive,
  SESSION_CHECK_TIMEOUT_MS,
} from './auth-api';

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('register', () => {
  it('posts username + password and returns the user', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ user: { id: 'u1', username: 'alice' } }, { status: 201 }));
    const u = await register('alice', 'correct horse battery', 'alice@example.test');
    expect(u).toEqual({ id: 'u1', username: 'alice' });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/auth/register',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' })
    );
  });

  it('throws with the server-provided error message on failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ error: 'taken' }, { status: 409 })
    );
    await expect(register('alice', 'pw1234567890', 'alice@example.test')).rejects.toThrow(/taken/);
  });
});

describe('login', () => {
  it('returns the user on success', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ user: { id: 'u2', username: 'bob' } })
    );
    const u = await login('bob', 'correct horse battery');
    expect(u.username).toBe('bob');
  });
});

describe('sessionIsLive (E1125)', () => {
  it('is false only on a 401', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ error: 'Not authenticated.' }, { status: 401 })
    );
    await expect(sessionIsLive()).resolves.toBe(false);
  });

  it('is true while the session lives', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ user: { id: 'u1' } }));
    await expect(sessionIsLive()).resolves.toBe(true);
  });

  it('throws on a 5xx, which says nothing about the session', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>502</html>', { status: 502 })
    );
    await expect(sessionIsLive()).rejects.toMatchObject({ status: 502 });
  });

  it('gives up after a bounded wait instead of hanging the re-check for good', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        (_url, init) =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError'))
            );
          })
      );
      const settled = expect(sessionIsLive()).rejects.toThrow(/took too long/);
      await vi.advanceTimersByTimeAsync(SESSION_CHECK_TIMEOUT_MS);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('logout', () => {
  it('POSTs to /api/auth/logout', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ok: true }));
    await logout();
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' })
    );
  });

  it('counts an empty 204 as signed out, not as a body it could not parse', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    await expect(logout()).resolves.toBeUndefined();
  });

  it('counts a 401 as signed out: the session was already gone', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ error: 'Not authenticated.' }, { status: 401 })
    );
    await expect(logout()).resolves.toBeUndefined();
  });

  it('throws on any other non-2xx, so the caller keeps the person signed in', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>502</html>', { status: 502 })
    );
    await expect(logout()).rejects.toMatchObject({ status: 502 });
  });

  it('throws when the request never reaches the server', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(logout()).rejects.toThrow('Failed to fetch');
  });

  it('gives up after a bounded wait instead of hanging the button', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        (_url, init) =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError'))
            );
          })
      );
      const pending = logout();
      const settled = expect(pending).rejects.toThrow(/took too long/);
      await vi.advanceTimersByTimeAsync(LOGOUT_TIMEOUT_MS);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('deleteAccount', () => {
  it('DELETEs /api/auth/me', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ok: true }));
    await deleteAccount();
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/auth/me',
      expect.objectContaining({ method: 'DELETE', credentials: 'same-origin' })
    );
  });

  it('throws with the server error message on failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ error: 'Not authenticated.' }, { status: 401 })
    );
    await expect(deleteAccount()).rejects.toThrow(/not authenticated/i);
  });
});

describe('fetchMe', () => {
  it('returns null on 401', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status: 401, headers: { 'Content-Type': 'application/json' } })
    );
    expect(await fetchMe()).toBeNull();
  });

  it('returns the user + autoLinkedAt on 200', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ user: { id: 'u3', username: 'cory' }, autoLinkedAt: null })
    );
    expect(await fetchMe()).toEqual({
      user: { id: 'u3', username: 'cory' },
      autoLinkedAt: null,
      inboxSeenAt: null,
      emailVerified: true,
      hasEmail: true,
    });
  });

  it('surfaces a non-null autoLinkedAt for the banner', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ user: { id: 'u3', username: 'cory' }, autoLinkedAt: 1700000000000 })
    );
    expect(await fetchMe()).toEqual({
      user: { id: 'u3', username: 'cory' },
      autoLinkedAt: 1700000000000,
      inboxSeenAt: null,
      emailVerified: true,
      hasEmail: true,
    });
  });

  it('tolerates older /me responses without autoLinkedAt by defaulting it to null', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ user: { id: 'u3', username: 'cory' } })
    );
    expect(await fetchMe()).toEqual({
      user: { id: 'u3', username: 'cory' },
      autoLinkedAt: null,
      inboxSeenAt: null,
      emailVerified: true,
      hasEmail: true,
    });
  });

  it('reports an unverified account so the recovery banner can show', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ user: { id: 'u3', username: 'cory' }, emailVerified: false })
    );
    expect((await fetchMe())?.emailVerified).toBe(false);
  });

  it('reports whether an address is on file, defaulting to yes on an older /me', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    spy.mockResolvedValueOnce(
      jsonResponse({ user: { id: 'u3', username: 'cory' }, emailVerified: false, hasEmail: false })
    );
    expect((await fetchMe())?.hasEmail).toBe(false);
    spy.mockResolvedValueOnce(jsonResponse({ user: { id: 'u3', username: 'cory' } }));
    expect((await fetchMe())?.hasEmail).toBe(true);
  });

  it('treats an older /me with no emailVerified as verified', async () => {
    // A banner nobody can act on is worse than a missing one.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ user: { id: 'u3', username: 'cory' } })
    );
    expect((await fetchMe())?.emailVerified).toBe(true);
  });

  it('threads inboxSeenAt from /me', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ user: { id: 'u3', username: 'cory' }, inboxSeenAt: 1700000000000 })
    );
    expect(await fetchMe()).toEqual({
      user: { id: 'u3', username: 'cory' },
      autoLinkedAt: null,
      inboxSeenAt: 1700000000000,
      emailVerified: true,
      hasEmail: true,
    });
  });
});

describe('pullSync', () => {
  it('GETs /api/sync?since=<cursor> and returns the delta page', async () => {
    const page = {
      rows: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1' }, rev: 3, deletedAt: null }],
      cursor: 3,
      hasMore: false,
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(page));
    const r = await pullSync(0);
    expect(r.cursor).toBe(3);
    expect(r.rows[0].id).toBe('b-1');
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/sync?since=0&capped=1',
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' })
    );
  });

  it('forwards the optional limit param', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ rows: [], cursor: 0, hasMore: false }));
    await pullSync(42, 100);
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/sync?since=42&capped=1&limit=100',
      expect.objectContaining({ method: 'GET' })
    );
  });
});

describe('pushSync', () => {
  it('POSTs the delta batch and returns applied revs + cursor', async () => {
    const applied = [{ kind: 'binder', id: 'b-1', rev: 5, deletedAt: null }];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ applied, cursor: 5 }));
    const r = await pushSync({
      upserts: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1' } }],
      deletions: [],
    });
    expect(r.cursor).toBe(5);
    expect(r.applied).toEqual(applied);
    expect(fetchSpy).toHaveBeenCalledWith('/api/sync', expect.objectContaining({ method: 'POST' }));
  });
});
