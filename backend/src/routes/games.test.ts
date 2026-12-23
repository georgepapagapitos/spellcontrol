import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import http, { type Server } from 'node:http';
import type { Pool } from 'pg';
import { createTestEnv, extractSessionCookie } from '../test-helpers';
import { isUniqueViolation } from '../games/sessions';
import { SIGNAL_EMOTES } from '../games/live-registry';
import { sweepDiscordTables } from '../games/discord-tables';

describe('isUniqueViolation (F20 join-code race guard)', () => {
  it('matches only a Postgres 23505 error', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
    expect(isUniqueViolation({ code: '23503' })).toBe(false);
    expect(isUniqueViolation(new Error('nope'))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
  });
});

let app: Server;
let pool: Pool;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const env = await createTestEnv();
  app = env.app;
  pool = env.pool;
  cleanup = env.cleanup;
});

afterAll(async () => {
  if (cleanup) await cleanup();
});

async function registerAndGetCookie(username: string): Promise<string> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'correct horse battery', email: `${username}@example.test` });
  return extractSessionCookie(res.headers['set-cookie'])!;
}

/**
 * Opens `GET /api/games/:code/events` with a raw `http.request` (supertest's
 * `.end()` callback never fires for a stream that stays open) and resolves
 * once either a non-200 status lands, or `count` `event: state` frames have
 * been parsed out of the response body — whichever comes first. Always
 * destroys the connection before resolving, so the test doesn't leak an open
 * socket (and the server's `req.on('close')` teardown gets exercised too).
 */
function openGameEvents(
  cookie: string,
  code: string,
  count: number
): Promise<{ status: number; body?: unknown; events: unknown[] }> {
  return new Promise((resolve, reject) => {
    const addr = app.address();
    if (!addr || typeof addr === 'string') {
      reject(new Error('test server has no address'));
      return;
    }
    const req = http.request(
      {
        host: '127.0.0.1',
        port: addr.port,
        path: `/api/games/${code}/events`,
        method: 'GET',
        headers: { Cookie: cookie },
      },
      (res) => {
        let raw = '';
        const events: unknown[] = [];
        res.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf-8');
          if (res.statusCode !== 200) return;
          // Frames are separated by a blank line; parse out any full
          // `event: state\ndata: <json>` frames seen so far.
          const matches = raw.matchAll(/event: state\ndata: (.+)\n\n/g);
          events.length = 0;
          for (const m of matches) events.push(JSON.parse(m[1]));
          if (events.length >= count) {
            req.destroy();
            resolve({ status: res.statusCode!, events });
          }
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            let body: unknown;
            try {
              body = JSON.parse(raw);
            } catch {
              /* leave body undefined */
            }
            resolve({ status: res.statusCode!, body, events });
          }
        });
      }
    );
    // req.destroy() above intentionally aborts the socket once we have what
    // we need; that surfaces here as an ECONNRESET-ish error, which is the
    // expected teardown path, not a test failure.
    req.on('error', () => {
      /* expected once we've resolved via req.destroy() */
    });
    req.end();
  });
}

/**
 * Same connection mechanics as `openGameEvents`, but parses ANY `event: X`
 * frame (not just `state`) and resolves once `count` total frames have
 * arrived. Used by the board-relay tests below, which need to see both the
 * initial `state` frame and any `board` frames.
 */
function openGameEventsAnyFrame(
  cookie: string,
  code: string,
  count: number
): Promise<{ status: number; frames: Array<{ type: string; data: unknown }> }> {
  return new Promise((resolve, reject) => {
    const addr = app.address();
    if (!addr || typeof addr === 'string') {
      reject(new Error('test server has no address'));
      return;
    }
    const req = http.request(
      {
        host: '127.0.0.1',
        port: addr.port,
        path: `/api/games/${code}/events`,
        method: 'GET',
        headers: { Cookie: cookie },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf-8');
          if (res.statusCode !== 200) return;
          const frames: Array<{ type: string; data: unknown }> = [];
          const re = /event: (\w+)\ndata: (.+)\n\n/g;
          for (const m of raw.matchAll(re)) {
            try {
              frames.push({ type: m[1], data: JSON.parse(m[2]) });
            } catch {
              /* partial frame — ignore */
            }
          }
          if (frames.length >= count) {
            req.destroy();
            resolve({ status: res.statusCode!, frames });
          }
        });
        res.on('end', () => {
          if (res.statusCode !== 200) resolve({ status: res.statusCode!, frames: [] });
        });
      }
    );
    req.on('error', () => {
      /* expected once we've resolved via req.destroy() */
    });
    req.end();
  });
}

/** A minimally-valid `PublicBoard` body — enough to pass `isPlausibleBoard`. */
// (battlefield entries must carry x/y in 0..1 — see the range test under /board)
const validBoard = {
  turn: 1,
  life: 40,
  commanderTax: {},
  monarch: false,
  initiative: false,
  citysBlessing: false,
  battlefield: [],
  graveyard: [],
  exile: [],
  command: [],
  handCount: 7,
  libraryCount: 92,
};

/**
 * Opens `/events` and HOLDS it open (unlike `openGameEvents`, which destroys
 * the socket once it has what it wants). Resolves with the status once
 * headers land; the caller destroys `req` when done.
 */
function holdGameEvents(
  cookie: string,
  code: string
): Promise<{ status: number; req: http.ClientRequest }> {
  return new Promise((resolve, reject) => {
    const addr = app.address();
    if (!addr || typeof addr === 'string') {
      reject(new Error('test server has no address'));
      return;
    }
    const req = http.request(
      {
        host: '127.0.0.1',
        port: addr.port,
        path: `/api/games/${code}/events`,
        method: 'GET',
        headers: { Cookie: cookie },
      },
      (res) => {
        res.on('data', () => {});
        resolve({ status: res.statusCode!, req });
      }
    );
    req.on('error', () => {
      /* expected on destroy */
    });
    req.end();
  });
}

describe('POST /api/games', () => {
  it('rejects unauthenticated requests', async () => {
    const res = await request(app).post('/api/games').send({});
    expect(res.status).toBe(401);
  });

  it('creates a session and returns a 4-char code', async () => {
    const cookie = await registerAndGetCookie('games_alice');
    const res = await request(app)
      .post('/api/games')
      .set('Cookie', cookie)
      .send({ format: 'commander', startingLife: 40 });
    expect(res.status).toBe(201);
    expect(res.body.game.code).toMatch(/^[A-Z0-9]{4}$/);
    expect(res.body.game.players).toHaveLength(1);
    expect(res.body.game.players[0].isHost).toBe(true);
  });

  it('defaults the host player name to their username when no hostName is supplied', async () => {
    const cookie = await registerAndGetCookie('games_hostname_plain');
    const res = await request(app).post('/api/games').set('Cookie', cookie).send({});
    expect(res.body.game.players[0].name).toBe('games_hostname_plain');
  });

  it('prefers the host’s display name over username when set', async () => {
    const cookie = await registerAndGetCookie('games_hostname_dn');
    await request(app)
      .patch('/api/auth/profile')
      .set('Cookie', cookie)
      .send({ displayName: 'Host H.' });
    const res = await request(app).post('/api/games').set('Cookie', cookie).send({});
    expect(res.body.game.players[0].name).toBe('Host H.');
  });

  it('an explicit hostName still wins over the display name', async () => {
    const cookie = await registerAndGetCookie('games_hostname_override');
    await request(app)
      .patch('/api/auth/profile')
      .set('Cookie', cookie)
      .send({ displayName: 'Host H.' });
    const res = await request(app)
      .post('/api/games')
      .set('Cookie', cookie)
      .send({ hostName: 'Custom Name' });
    expect(res.body.game.players[0].name).toBe('Custom Name');
  });

  it('carries a valid hostBracket and drops an out-of-range one (E370)', async () => {
    const cookie = await registerAndGetCookie('games_hostbracket_ok');
    const ok = await request(app).post('/api/games').set('Cookie', cookie).send({ hostBracket: 4 });
    expect(ok.body.game.players[0].bracket).toBe(4);

    const cookie2 = await registerAndGetCookie('games_hostbracket_bad');
    const bad = await request(app)
      .post('/api/games')
      .set('Cookie', cookie2)
      .send({ hostBracket: 9 });
    expect(bad.body.game.players[0].bracket).toBeNull();
  });
});

describe('GET /api/games/:code', () => {
  it('returns the full state with no knownVersion', async () => {
    const cookie = await registerAndGetCookie('games_get_full');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app).get(`/api/games/${code}`).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.game.code).toBe(code);
    expect(res.body.unchanged).toBeUndefined();
  });

  it('short-circuits to { unchanged: true } when knownVersion matches', async () => {
    const cookie = await registerAndGetCookie('games_get_unchanged');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const version = created.body.game.version as number;
    const res = await request(app)
      .get(`/api/games/${code}?knownVersion=${version}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ unchanged: true });
  });

  it('returns the full state when knownVersion is stale', async () => {
    const cookie = await registerAndGetCookie('games_get_stale');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app).get(`/api/games/${code}?knownVersion=999`).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.game.code).toBe(code);
  });

  // Join codes are 4 chars (~1M), so without this an authed stranger could
  // sweep the space and harvest every live session's seats, deck names and
  // commanders. The 404 must be indistinguishable from an unknown code.
  it('404s for an authed non-participant, identically to an unknown code', async () => {
    const hostCookie = await registerAndGetCookie('games_get_host');
    const strangerCookie = await registerAndGetCookie('games_get_stranger');
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;

    const stranger = await request(app).get(`/api/games/${code}`).set('Cookie', strangerCookie);
    const unknown = await request(app).get('/api/games/ZZZZ').set('Cookie', strangerCookie);
    expect(stranger.status).toBe(404);
    expect(stranger.body).toEqual(unknown.body);
    expect(stranger.body.game).toBeUndefined();
  });

  it('serves the full state once the caller holds a seat', async () => {
    const hostCookie = await registerAndGetCookie('games_get_seat_host');
    const joinerCookie = await registerAndGetCookie('games_get_seat_joiner');
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;

    const before = await request(app).get(`/api/games/${code}`).set('Cookie', joinerCookie);
    expect(before.status).toBe(404);

    await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joinerCookie)
      .send({ name: 'Joiner' });

    const after = await request(app).get(`/api/games/${code}`).set('Cookie', joinerCookie);
    expect(after.status).toBe(200);
    expect(after.body.game.code).toBe(code);
  });
});

describe('GET /api/games/:code/events (SSE)', () => {
  it('caps concurrently-open streams per account with a 429, not by evicting an older one', async () => {
    const cookie = await registerAndGetCookie('games_streamcap');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const held: http.ClientRequest[] = [];
    try {
      for (let i = 0; i < 8; i++) {
        const { status, req } = await holdGameEvents(cookie, code);
        expect(status).toBe(200);
        held.push(req);
      }
      const over = await request(app).get(`/api/games/${code}/events`).set('Cookie', cookie);
      expect(over.status).toBe(429);
      expect(over.body.error).toMatch(/too many open streams/i);
      // The eight already-open streams are untouched.
      expect(held.every((r) => !r.destroyed)).toBe(true);
    } finally {
      for (const r of held) r.destroy();
    }
    // Once they close, the account can stream again.
    await new Promise((r) => setTimeout(r, 50));
    const again = await holdGameEvents(cookie, code);
    expect(again.status).toBe(200);
    again.req.destroy();
  });

  it('streams the current state to a participant on connect', async () => {
    const hostCookie = await registerAndGetCookie('games_sse_host');
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;

    const { status, events } = await openGameEvents(hostCookie, code, 1);
    expect(status).toBe(200);
    expect((events[0] as { code: string }).code).toBe(code);
    expect((events[0] as { players: unknown[] }).players).toHaveLength(1);
  });

  // Same sweep risk as GET /:code — see the comment on that handler. A
  // non-participant must get an identical body to an unknown code, never a
  // hint the code is live.
  it('404s for an authed non-participant, identically to GET /:code and an unknown code', async () => {
    const hostCookie = await registerAndGetCookie('games_sse_host2');
    const strangerCookie = await registerAndGetCookie('games_sse_stranger');
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;

    const streamed = await openGameEvents(strangerCookie, code, 1);
    const plainGet = await request(app).get(`/api/games/${code}`).set('Cookie', strangerCookie);
    const unknownGet = await request(app).get('/api/games/ZZZZ').set('Cookie', strangerCookie);

    expect(streamed.status).toBe(404);
    expect(streamed.body).toEqual(plainGet.body);
    expect(streamed.body).toEqual(unknownGet.body);
  });

  it('rejects unauthenticated requests', async () => {
    const created = await request(app)
      .post('/api/games')
      .set('Cookie', await registerAndGetCookie('games_sse_host3'))
      .send({});
    const code = created.body.game.code as string;
    const res = await request(app).get(`/api/games/${code}/events`);
    expect(res.status).toBe(401);
  });

  it('broadcasts a mutation to a connected subscriber', async () => {
    const hostCookie = await registerAndGetCookie('games_sse_bcast_h');
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;

    // Collect the initial connect frame + the frame the PATCH below triggers.
    const streamPromise = openGameEvents(hostCookie, code, 2);
    // Give the connection a beat to register as a subscriber before mutating —
    // otherwise the PATCH could win the race and broadcast to no one yet.
    await new Promise((r) => setTimeout(r, 50));
    await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', hostCookie)
      .send({ baseVersion: created.body.game.version, actions: [{ type: 'start' }] });

    const { status, events } = await streamPromise;
    expect(status).toBe(200);
    expect((events[0] as { status: string }).status).toBe('lobby');
    expect((events[1] as { status: string }).status).toBe('active');
  });

  /**
   * F1 regression: `/events` only checked `isParticipant` at connect, so a
   * player removed via the host-only `remove-player` action kept their
   * still-open SSE stream and went on receiving every future frame.
   * `broadcastGameState` now evicts (ends + removes) any subscriber the new
   * state no longer counts as a participant, before fanning out — so the
   * kicked stream ends right on the removal broadcast, and the removal's own
   * state frame (with the seat gone) never reaches it.
   */
  it("ends a removed player's SSE stream on the remove-player PATCH, delivering no further state", async () => {
    const host = await registerAndGetCookie('games_kick_h');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joiner = await registerAndGetCookie('games_kick_j');
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({});

    const addr = app.address();
    if (!addr || typeof addr === 'string') throw new Error('test server has no address');

    const frames: unknown[] = [];
    const streamEnded = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`stream never ended; frames=${frames.length}`)),
        15000
      );
      const req = http.request(
        {
          host: '127.0.0.1',
          port: addr.port,
          path: `/api/games/${code}/events`,
          method: 'GET',
          headers: { Cookie: joiner },
        },
        (res) => {
          let raw = '';
          res.on('data', (chunk: Buffer) => {
            raw += chunk.toString('utf-8');
            const matches = raw.matchAll(/event: state\ndata: (.+)\n\n/g);
            frames.length = 0;
            for (const m of matches) frames.push(JSON.parse(m[1]));
          });
          res.on('end', () => {
            clearTimeout(timer);
            resolve();
          });
        }
      );
      req.on('error', () => {
        /* expected once the server ends the stream */
      });
      req.end();
    });

    // Give the connection a beat to register as a subscriber before kicking —
    // otherwise the PATCH could win the race and evict nobody.
    await new Promise((r) => setTimeout(r, 50));
    const kicked = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: joined.body.game.version,
        actions: [{ type: 'remove-player', seat: 1 }],
      });
    expect(kicked.status).toBe(200);

    await streamEnded;
    // Only the initial connect frame ever arrived — the removal's own state
    // broadcast (players down to 1) was never delivered to this subscriber.
    expect(frames).toHaveLength(1);
    expect((frames[0] as { players: unknown[] }).players).toHaveLength(2);
  }, 20000);
});

describe('GET /api/games/:code/poll (long-poll)', () => {
  // Same sweep risk as GET /:code and /events — see the comment on GET /:code.
  it('404s for an authed non-participant, identically to GET /:code and /events', async () => {
    const hostCookie = await registerAndGetCookie('games_poll_host1');
    const strangerCookie = await registerAndGetCookie('games_poll_stranger1');
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;

    const polled = await request(app)
      .get(`/api/games/${code}/poll?since=0`)
      .set('Cookie', strangerCookie);
    const plainGet = await request(app).get(`/api/games/${code}`).set('Cookie', strangerCookie);
    const unknownGet = await request(app).get('/api/games/ZZZZ').set('Cookie', strangerCookie);

    expect(polled.status).toBe(404);
    expect(polled.body).toEqual(plainGet.body);
    expect(polled.body).toEqual(unknownGet.body);
  });

  it('rejects unauthenticated requests', async () => {
    const created = await request(app)
      .post('/api/games')
      .set('Cookie', await registerAndGetCookie('games_poll_host2'))
      .send({});
    const code = created.body.game.code as string;
    const res = await request(app).get(`/api/games/${code}/poll?since=0`);
    expect(res.status).toBe(401);
  });

  it('responds immediately with the full state when `since` is already stale', async () => {
    const cookie = await registerAndGetCookie('games_poll_stale');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app).get(`/api/games/${code}/poll?since=-1`).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.game.code).toBe(code);
  });

  it('also responds immediately when `since` is missing or invalid', async () => {
    const cookie = await registerAndGetCookie('games_poll_missing_since');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app).get(`/api/games/${code}/poll`).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.game.code).toBe(code);
  });

  it('a held request is released by a mutation broadcasting for that code', async () => {
    const cookie = await registerAndGetCookie('games_poll_release');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const version = created.body.game.version as number;

    const pollPromise = request(app)
      .get(`/api/games/${code}/poll?since=${version}`)
      .set('Cookie', cookie);
    // Give the request a beat to register as a subscriber before mutating —
    // otherwise the PATCH could win the race and broadcast to no one yet.
    await new Promise((r) => setTimeout(r, 50));
    await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({ baseVersion: version, actions: [{ type: 'start' }] });

    const res = await pollPromise;
    expect(res.status).toBe(200);
    expect(res.body.game.status).toBe('active');
    expect(res.body.game.version).toBeGreaterThan(version);
  });

  it('the timeout path answers { unchanged: true } when nothing happens', async () => {
    const cookie = await registerAndGetCookie('games_poll_timeout');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const version = created.body.game.version as number;

    const res = await request(app)
      .get(`/api/games/${code}/poll?since=${version}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    // The timeout branch now carries the same boards/requests snapshots
    // every other /poll response does (F4) — empty here since nothing was
    // published.
    expect(res.body).toEqual({ unchanged: true, boards: [], requests: [] });
  });

  it('catchUp=1 responds immediately with the current boards snapshot even when `since` is not stale', async () => {
    const host = await registerAndGetCookie('games_poll_catchup_h');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joiner = await registerAndGetCookie('games_poll_catchup_j');
    await request(app).post(`/api/games/${code}/join`).set('Cookie', joiner).send({});
    await request(app).post(`/api/games/${code}/board`).set('Cookie', joiner).send(validBoard);

    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const since = current.body.game.version as number;

    // `since` exactly matches — without catchUp this would hold, not answer
    // immediately (see the "since is already stale" test above for contrast).
    const res = await request(app)
      .get(`/api/games/${code}/poll?since=${since}&catchUp=1`)
      .set('Cookie', host);
    expect(res.status).toBe(200);
    expect(res.body.game.code).toBe(code);
    const entry = (res.body.boards as Array<{ seat: number }>).find((b) => b.seat === 1);
    expect(entry).toBeTruthy();
  });

  /**
   * F4 regression: a held poll settles on the FIRST thing that resolves it
   * and the subscriber is torn down — anything else broadcast in the same
   * turnaround window was silently dropped (a board only self-healed on the
   * client's *next* poll; a consent request had no re-delivery path at all).
   * Every branch now carries the full `boards`/`requests` snapshots, not
   * just the single item that resolved it.
   */
  it('a board-resolved held poll response carries the full boards + requests snapshots', async () => {
    const host = await registerAndGetCookie('games_poll_boardres_h');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joiner1 = await registerAndGetCookie('games_poll_boardres_j1');
    const joiner2 = await registerAndGetCookie('games_poll_boardres_j2');
    await request(app).post(`/api/games/${code}/join`).set('Cookie', joiner1).send({});
    await request(app).post(`/api/games/${code}/join`).set('Cookie', joiner2).send({});

    // Establish presence (F3) for host + joiner1 first, via the same GET a
    // real client's poll-loop fallback issues, so each is a required
    // approver and the request raised below stays 'pending' instead of
    // auto-resolving the moment nobody's left to ask.
    await request(app).get(`/api/games/${code}`).set('Cookie', joiner1);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const version = current.body.game.version as number;

    // A pending request unrelated to the board publish below — proves the
    // `requests` array on the board-resolved response is the FULL current
    // snapshot, not just the thing that resolved this particular poll.
    await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', joiner2)
      .send(rewindRequestBody);

    // supertest/superagent only actually dispatches a request once it's
    // awaited (`.then()` triggers `.end()` internally) — a bare
    // `request(app).get(...)` assigned to a variable sends nothing yet. Using
    // `.end()` with a callback here forces the poll to go out over the wire
    // immediately, so it's genuinely held (and registered as a subscriber)
    // before the board publish below, rather than firing lazily afterward
    // and missing the live broadcast.
    const pollPromise = new Promise<{ status: number; body: Record<string, unknown> }>(
      (resolve, reject) => {
        request(app)
          .get(`/api/games/${code}/poll?since=${version}`)
          .set('Cookie', host)
          .end((err, res) => (err ? reject(err) : resolve(res)));
      }
    );
    // Give the poll a beat to register as a subscriber before publishing —
    // otherwise the publish could win the race and resolve nobody.
    await new Promise((r) => setTimeout(r, 50));
    await request(app).post(`/api/games/${code}/board`).set('Cookie', joiner1).send(validBoard);

    const res = await pollPromise;
    expect(res.status).toBe(200);
    expect((res.body.board as { seat: number }).seat).toBe(1);
    const boardsSeats = (res.body.boards as Array<{ seat: number }>).map((b) => b.seat);
    expect(boardsSeats).toEqual([1]);
    const resolvedRequests = res.body.requests as Array<{ status: string }>;
    expect(resolvedRequests).toHaveLength(1);
    expect(resolvedRequests[0].status).toBe('pending');
  });
});

describe('POST /api/games/:code/board (board relay)', () => {
  it('rejects a battlefield position outside 0..1 (tampered client), accepts the edges', async () => {
    const cookie = await registerAndGetCookie('games_board_range');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const card = (x: number, y: number) => ({
      card: { id: 'c1' },
      tapped: false,
      counters: {},
      stickers: [],
      x,
      y,
      faceDown: true,
    });
    for (const [x, y] of [
      [1.5, 0.2],
      [0.2, -0.1],
      [Number.NaN, 0.5],
    ]) {
      const bad = await request(app)
        .post(`/api/games/${code}/board`)
        .set('Cookie', cookie)
        .send({ ...validBoard, battlefield: [card(x, y)] });
      expect(bad.status).toBe(400);
      expect(bad.body.error).toBe('Invalid board payload.');
    }
    const edges = await request(app)
      .post(`/api/games/${code}/board`)
      .set('Cookie', cookie)
      .send({ ...validBoard, battlefield: [card(0, 0), card(1, 1)] });
    expect(edges.status).toBe(200);
  });

  it('rejects unauthenticated requests', async () => {
    const created = await request(app)
      .post('/api/games')
      .set('Cookie', await registerAndGetCookie('games_board_auth'))
      .send({});
    const code = created.body.game.code as string;
    const res = await request(app).post(`/api/games/${code}/board`).send(validBoard);
    expect(res.status).toBe(401);
  });

  it('404s for an unknown code', async () => {
    const cookie = await registerAndGetCookie('games_board_unknown');
    const res = await request(app)
      .post('/api/games/ZZZZ/board')
      .set('Cookie', cookie)
      .send(validBoard);
    expect(res.status).toBe(404);
  });

  // Stealth 404: a non-participant on a REAL code must get the byte-identical
  // response an unknown code gives, or this route becomes an oracle for
  // enumerating live 4-char join codes — the sweep every read route here
  // deliberately closes.
  it('gives a non-participant the same 404 an unknown code gives', async () => {
    const host = await registerAndGetCookie('games_board_np_h');
    const stranger = await registerAndGetCookie('games_board_np_s');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const real = await request(app)
      .post(`/api/games/${code}/board`)
      .set('Cookie', stranger)
      .send(validBoard);
    const unknown = await request(app)
      .post('/api/games/ZZZZ/board')
      .set('Cookie', stranger)
      .send(validBoard);
    expect(real.status).toBe(404);
    expect(real.status).toBe(unknown.status);
    expect(real.body).toEqual(unknown.body);
  });

  it('rejects a malformed payload with 400', async () => {
    const host = await registerAndGetCookie('games_board_malformed');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .post(`/api/games/${code}/board`)
      .set('Cookie', host)
      .send({ turn: 'not a number' });
    expect(res.status).toBe(400);
  });

  it('rejects an oversized payload with 413', async () => {
    const host = await registerAndGetCookie('games_board_oversized');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const huge = {
      ...validBoard,
      battlefield: Array.from({ length: 5000 }, (_, i) => ({
        card: { id: `slot_${i}`, name: 'x'.repeat(200) },
        tapped: false,
        counters: {},
        stickers: [],
        x: 0.1,
        y: 0.1,
        faceDown: false,
      })),
    };
    const res = await request(app).post(`/api/games/${code}/board`).set('Cookie', host).send(huge);
    expect(res.status).toBe(413);
  });

  it('a connected subscriber receives a published board as a `board` frame', async () => {
    const host = await registerAndGetCookie('games_board_sse_h');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joiner = await registerAndGetCookie('games_board_sse_j');
    await request(app).post(`/api/games/${code}/join`).set('Cookie', joiner).send({});

    // Host's own stream: initial `state` frame + the `board` frame the
    // joiner's publish below triggers.
    const streamPromise = openGameEventsAnyFrame(host, code, 2);
    // Give the connection a beat to register as a subscriber before
    // publishing — otherwise the publish could win the race and broadcast
    // to no one yet.
    await new Promise((r) => setTimeout(r, 50));
    const posted = await request(app)
      .post(`/api/games/${code}/board`)
      .set('Cookie', joiner)
      .send(validBoard);
    expect(posted.status).toBe(200);

    const { status, frames } = await streamPromise;
    expect(status).toBe(200);
    const boardFrame = frames.find((f) => f.type === 'board');
    expect(boardFrame).toBeTruthy();
    expect((boardFrame!.data as { seat: number }).seat).toBe(1);
  });

  it('ignores a spoofed seat in the body — always stores/broadcasts under the caller’s real seat', async () => {
    const host = await registerAndGetCookie('games_board_spoof_h');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joiner = await registerAndGetCookie('games_board_spoof_j');
    await request(app).post(`/api/games/${code}/join`).set('Cookie', joiner).send({});

    const streamPromise = openGameEventsAnyFrame(host, code, 2);
    await new Promise((r) => setTimeout(r, 50));
    // Joiner is seat 1; body claims to be seat 0 (the host's seat).
    await request(app)
      .post(`/api/games/${code}/board`)
      .set('Cookie', joiner)
      .send({ ...validBoard, seat: 0 });

    const { frames } = await streamPromise;
    const boardFrame = frames.find((f) => f.type === 'board');
    expect(boardFrame).toBeTruthy();
    expect((boardFrame!.data as { seat: number }).seat).toBe(1);
  });

  it('a late subscriber catches up on a board published before it connected', async () => {
    const host = await registerAndGetCookie('games_board_late_h');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joiner = await registerAndGetCookie('games_board_late_j');
    await request(app).post(`/api/games/${code}/join`).set('Cookie', joiner).send({});

    // Published BEFORE the host subscribes.
    await request(app).post(`/api/games/${code}/board`).set('Cookie', joiner).send(validBoard);

    // Connect after the fact — initial `state` frame + the catch-up `board` frame.
    const { frames } = await openGameEventsAnyFrame(host, code, 2);
    const boardFrame = frames.find((f) => f.type === 'board');
    expect(boardFrame).toBeTruthy();
    expect((boardFrame!.data as { seat: number }).seat).toBe(1);
  });
});

/** Minimal valid rewind-request creation body. */
const rewindRequestBody = { kind: 'rewind', payload: { steps: 2, summary: 'undo two draws' } };

/**
 * Seats up a host + N joiners, returns their cookies and the code. By
 * default each joiner also issues one `GET /:code` right after joining —
 * mirroring a real client, which opens its live transport (SSE/poll)
 * immediately after join — so it registers presence (see `touchPresence`/
 * `isSeatPresent` in the route) and reads as a normal connected-and-present
 * seat to `requiredApprovers`. Pass `presence: false` for a joiner that must
 * stay presence-less on purpose (F3's "seat that never showed up" case).
 */
async function setupTable(
  hostName: string,
  joinerNames: string[],
  opts: { presence?: boolean } = {}
): Promise<{ code: string; host: string; joiners: string[] }> {
  const presence = opts.presence ?? true;
  const host = await registerAndGetCookie(hostName);
  const created = await request(app).post('/api/games').set('Cookie', host).send({});
  const code = created.body.game.code as string;
  const joiners: string[] = [];
  for (const name of joinerNames) {
    const cookie = await registerAndGetCookie(name);
    await request(app).post(`/api/games/${code}/join`).set('Cookie', cookie).send({});
    if (presence) await request(app).get(`/api/games/${code}`).set('Cookie', cookie);
    joiners.push(cookie);
  }
  return { code, host, joiners };
}

describe('POST /api/games/:code/request (rewind consent channel)', () => {
  it('rejects unauthenticated requests', async () => {
    const { code } = await setupTable('games_req_auth', []);
    const res = await request(app).post(`/api/games/${code}/request`).send(rewindRequestBody);
    expect(res.status).toBe(401);
  });

  it('404s for a non-participant, byte-identical to an unknown code', async () => {
    const { code } = await setupTable('games_req_np_h', []);
    const stranger = await registerAndGetCookie('games_req_np_s');
    const real = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', stranger)
      .send(rewindRequestBody);
    const unknown = await request(app)
      .post('/api/games/ZZZZ/request')
      .set('Cookie', stranger)
      .send(rewindRequestBody);
    expect(real.status).toBe(404);
    expect(real.body).toEqual(unknown.body);
  });

  it('rejects an unsupported kind', async () => {
    const { code, host } = await setupTable('games_req_kind', ['games_req_kind_j']);
    const res = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send({ kind: 'mulligan', payload: { steps: 1, summary: 'x' } });
    expect(res.status).toBe(400);
  });

  it('rejects a malformed payload', async () => {
    const { code, host } = await setupTable('games_req_bad', ['games_req_bad_j']);
    const res = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send({ kind: 'rewind', payload: { steps: -1, summary: '' } });
    expect(res.status).toBe(400);
  });

  it('creates a pending request with a server-generated id, and a second raise from the same seat is rejected', async () => {
    const { code, host } = await setupTable('games_req_dup_h', ['games_req_dup_j']);
    const first = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    expect(first.status).toBe(201);
    expect(first.body.request.id).toBeTruthy();
    expect(first.body.request.status).toBe('pending');
    expect(first.body.request.requesterSeat).toBe(0);

    const second = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    expect(second.status).toBe(409);
  });

  it('resolves approved immediately when no other seat is connected', async () => {
    const { code, host } = await setupTable('games_req_solo', []);
    const res = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    expect(res.status).toBe(201);
    expect(res.body.request.status).toBe('approved');
  });
});

describe('POST /api/games/:code/request/:id/respond (resolution policy)', () => {
  it('one decline resolves the request denied immediately, without waiting on other seats', async () => {
    const { code, host, joiners } = await setupTable('games_resp_deny_h', [
      'games_resp_deny_j1',
      'games_resp_deny_j2',
    ]);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;

    const declined = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[0])
      .send({ approve: false });
    expect(declined.status).toBe(200);
    expect(declined.body.request.status).toBe('denied');

    // Second seat never got to weigh in — the request is already gone (a
    // resolved request is removed, not kept around in a "denied" state), so
    // this reads as an ordinary not-found rather than a conflict.
    const secondResponse = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[1])
      .send({ approve: true });
    expect(secondResponse.status).toBe(404);
  });

  it('unanimous approval from every connected non-requester seat resolves approved', async () => {
    const { code, host, joiners } = await setupTable('games_resp_appr_h', [
      'games_resp_appr_j1',
      'games_resp_appr_j2',
    ]);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;

    const first = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[0])
      .send({ approve: true });
    expect(first.status).toBe(200);
    expect(first.body.request.status).toBe('pending');

    const second = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[1])
      .send({ approve: true });
    expect(second.status).toBe(200);
    expect(second.body.request.status).toBe('approved');
  });

  it('a disconnected seat does not block approval — unanimity is over connected seats only', async () => {
    const { code, host, joiners } = await setupTable('games_resp_disc_h', [
      'games_resp_disc_j1',
      'games_resp_disc_j2',
    ]);
    // Seat 2 (joiners[1]) leaves mid-game-lobby, so it's dropped entirely —
    // use a mid-game disconnect instead so the seat (and its `connected`
    // flag) stays on the roster but flips false.
    const joinedState = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({ baseVersion: joinedState.body.game.version, actions: [{ type: 'start' }] });
    await request(app).post(`/api/games/${code}/leave`).set('Cookie', joiners[1]).send({});

    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;

    // Only the still-connected joiner needs to approve.
    const res = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[0])
      .send({ approve: true });
    expect(res.status).toBe(200);
    expect(res.body.request.status).toBe('approved');
  });

  it('the requester cannot approve their own request', async () => {
    const { code, host } = await setupTable('games_resp_self_h', ['games_resp_self_j']);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;
    const res = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', host)
      .send({ approve: true });
    expect(res.status).toBe(403);
  });

  it('a seat cannot respond on another seat’s behalf — the acting seat is always the caller’s own', async () => {
    const { code, host, joiners } = await setupTable('games_resp_spoof_h', [
      'games_resp_spoof_j1',
      'games_resp_spoof_j2',
    ]);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;

    // joiners[0] is seat 1; there is no seat field in the body to spoof
    // seat 2 with — the route has none, so this can only ever record as
    // seat 1's own response, and unanimity still needs seat 2's approval.
    await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[0])
      .send({ approve: true, seat: 2 });

    const still = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    expect(still.status).toBe(200);
    const finalRespond = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[1])
      .send({ approve: true });
    expect(finalRespond.status).toBe(200);
    expect(finalRespond.body.request.status).toBe('approved');
  });

  it('a non-participant gets the same 404 an unknown code gives', async () => {
    const { code, host } = await setupTable('games_resp_np_h', ['games_resp_np_j']);
    const stranger = await registerAndGetCookie('games_resp_np_s');
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;

    const real = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', stranger)
      .send({ approve: true });
    const unknown = await request(app)
      .post(`/api/games/ZZZZ/request/${id}/respond`)
      .set('Cookie', stranger)
      .send({ approve: true });
    expect(real.status).toBe(404);
    expect(real.body).toEqual(unknown.body);
  });

  it('rejects a non-boolean approve field', async () => {
    const { code, host, joiners } = await setupTable('games_resp_badbody_h', [
      'games_resp_badbody_j',
    ]);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;
    const res = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[0])
      .send({ approve: 'yes' });
    expect(res.status).toBe(400);
  });

  it('a response after the request has already expired is a plain not-found, not a self-approve or a stale write', async () => {
    const { code, host, joiners } = await setupTable('games_resp_expire_h', [
      'games_resp_expire_j',
    ]);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    expect(created.body.request.status).toBe('pending');
    const id = created.body.request.id as string;

    // REQUEST_TTL_MS collapses to 200ms under test (see the route file) — the
    // expiry timer has already resolved and removed this request by now.
    await new Promise((r) => setTimeout(r, 400));

    const res = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[0])
      .send({ approve: true });
    expect(res.status).toBe(404);
  });

  it('expires after its TTL and broadcasts the resolution as not-approved (not a wedged table)', async () => {
    const { code, host } = await setupTable('games_expire_sse_h', ['games_expire_sse_j']);
    // Connect first so the expiry broadcast has a subscriber to land on.
    // Initial `state` frame + the create's own `request` (pending) frame +
    // the expiry's `request` (expired) frame.
    const streamPromise = openGameEventsAnyFrame(host, code, 3);
    await new Promise((r) => setTimeout(r, 50));
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    expect(created.body.request.status).toBe('pending');

    const { frames } = await streamPromise;
    const requestFrames = frames.filter((f) => f.type === 'request');
    expect(requestFrames.some((f) => (f.data as { status: string }).status === 'expired')).toBe(
      true
    );
  }, 10000);
});

/**
 * F3 regression: `requiredApprovers` used to key entirely off `p.connected`,
 * which only flips on an explicit leave/join — a locked phone or a dropped
 * network never clears it, so a genuinely-gone seat still blocked every
 * request for its full TTL and it always resolved denied. Presence is now
 * derived from the transports the server actually sees (a live subscriber,
 * or `lastSeen` within `PRESENCE_TTL_MS`), and a `userId: null` guest seat
 * (which has no device to ever respond) is never a required approver at all,
 * even though `makePlayer` defaults it to `connected: true`.
 */
describe('required-approver presence (F3)', () => {
  it('resolves approved immediately when the only other seat has never shown presence', async () => {
    // presence: false — the joiner joins but never issues the follow-up GET
    // (or any SSE/poll) setupTable normally simulates, so it has no
    // lastSeen entry and no live subscriber.
    const { code, host } = await setupTable(
      'games_presence_absent_h',
      ['games_presence_absent_j'],
      { presence: false }
    );
    const res = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    expect(res.status).toBe(201);
    expect(res.body.request.status).toBe('approved');
  });

  it('still requires (and accepts) approval from a seat with recent presence', async () => {
    // setupTable's default `presence: true` already issued a GET for this
    // joiner right after it joined (a plain GET is the client's 2.5s
    // poll-loop fallback, and is on its own enough to count as presence).
    const { code, host, joiners } = await setupTable('games_presence_present_h', [
      'games_presence_present_j',
    ]);

    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    expect(created.status).toBe(201);
    expect(created.body.request.status).toBe('pending');

    const approved = await request(app)
      .post(`/api/games/${code}/request/${created.body.request.id}/respond`)
      .set('Cookie', joiners[0])
      .send({ approve: true });
    expect(approved.status).toBe(200);
    expect(approved.body.request.status).toBe('approved');
  });

  it('a guest seat (userId: null) is never a required approver, even though it defaults connected:true', async () => {
    const { code, host } = await setupTable('games_presence_guest_h', []);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const added = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [
          {
            type: 'add-player',
            player: {
              id: 'guest_local',
              userId: null,
              seat: 1,
              name: 'Guest',
              deckId: null,
              deckName: null,
              commander: null,
              partner: null,
              colorIdentity: [],
              panelColorKey: null,
              life: 40,
              poison: 0,
              commanderDamage: {},
              eliminated: false,
              isHost: false,
              connected: true,
            },
          },
        ],
      });
    expect(added.status).toBe(200);
    const guest = added.body.game.players.find((p: { seat: number }) => p.seat === 1);
    expect(guest.connected).toBe(true);
    expect(guest.userId).toBeNull();

    const res = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    expect(res.status).toBe(201);
    expect(res.body.request.status).toBe('approved');
  });
});

describe('POST /api/games/:code/request/:id/cancel', () => {
  it('lets the requester withdraw their own pending request', async () => {
    const { code, host } = await setupTable('games_cancel_h', ['games_cancel_j']);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;
    const res = await request(app)
      .post(`/api/games/${code}/request/${id}/cancel`)
      .set('Cookie', host)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.request.status).toBe('cancelled');
  });

  it('rejects a non-requester trying to cancel', async () => {
    const { code, host, joiners } = await setupTable('games_cancel_np_h', ['games_cancel_np_j']);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;
    const res = await request(app)
      .post(`/api/games/${code}/request/${id}/cancel`)
      .set('Cookie', joiners[0])
      .send({});
    expect(res.status).toBe(403);
  });
});

/** Minimal valid hold-request creation body — T101 "Hold — anyone respond?". */
const holdRequestBody = { kind: 'hold', payload: { summary: 'responding to the wipe' } };

describe('POST /api/games/:code/request — hold channel (T101)', () => {
  it('raises a hold, and it appears in the requests snapshot for other seats', async () => {
    const { code, host, joiners } = await setupTable('games_hold_raise_h', ['games_hold_raise_j']);
    const res = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(holdRequestBody);
    expect(res.status).toBe(201);
    expect(res.body.request.kind).toBe('hold');
    expect(res.body.request.status).toBe('pending');
    expect(res.body.request.payload.summary).toBe('responding to the wipe');

    const current = await request(app).get(`/api/games/${code}`).set('Cookie', joiners[0]);
    const poll = await request(app)
      .get(`/api/games/${code}/poll?since=${current.body.game.version}&catchUp=1`)
      .set('Cookie', joiners[0]);
    const requests = poll.body.requests as Array<{ id: string; kind: string }>;
    expect(requests.some((r) => r.id === res.body.request.id && r.kind === 'hold')).toBe(true);
  });

  it('an empty summary defaults to a stock announcement rather than 400ing', async () => {
    const { code, host } = await setupTable('games_hold_default_h', []);
    const res = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send({ kind: 'hold', payload: {} });
    expect(res.status).toBe(201);
    expect(res.body.request.payload.summary).toBe('wants to respond');
  });

  it('stays pending even when nobody else is at the table — no vacuous auto-approve like rewind', async () => {
    const { code, host } = await setupTable('games_hold_solo_h', []);
    const res = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(holdRequestBody);
    expect(res.status).toBe(201);
    expect(res.body.request.status).toBe('pending');
  });

  it('/respond on a hold is rejected — holds have no approval machinery', async () => {
    const { code, host, joiners } = await setupTable('games_hold_respond_h', [
      'games_hold_respond_j',
    ]);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(holdRequestBody);
    const id = created.body.request.id as string;
    const res = await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[0])
      .send({ approve: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Holds are not approved or declined.');
  });

  it('the requester can cancel their own hold, resolving it (reads as released on the wire as "cancelled")', async () => {
    const { code, host } = await setupTable('games_hold_cancel_h', ['games_hold_cancel_j']);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(holdRequestBody);
    const id = created.body.request.id as string;
    const res = await request(app)
      .post(`/api/games/${code}/request/${id}/cancel`)
      .set('Cookie', host)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.request.status).toBe('cancelled');
  });

  it('expires after its own TTL and broadcasts the resolution, independent of REQUEST_TTL_MS', async () => {
    const { code, host } = await setupTable('games_hold_expire_sse_h', ['games_hold_expire_sse_j']);
    const streamPromise = openGameEventsAnyFrame(host, code, 3);
    await new Promise((r) => setTimeout(r, 50));
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(holdRequestBody);
    expect(created.body.request.status).toBe('pending');

    const { frames } = await streamPromise;
    const requestFrames = frames.filter((f) => f.type === 'request');
    expect(requestFrames.some((f) => (f.data as { status: string }).status === 'expired')).toBe(
      true
    );
  }, 10000);

  it('a second hold from the same seat while one is pending is rejected, same as rewind', async () => {
    const { code, host } = await setupTable('games_hold_dup_h', ['games_hold_dup_j']);
    const first = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(holdRequestBody);
    expect(first.status).toBe(201);
    const second = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(holdRequestBody);
    expect(second.status).toBe(409);
  });
});

describe('cross-seat requests fan out over SSE (catch-up + live)', () => {
  it('a late subscriber catches up on a pending request', async () => {
    const { code, host } = await setupTable('games_req_sse_late_h', ['games_req_sse_late_j']);
    await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);

    const { frames } = await openGameEventsAnyFrame(host, code, 2);
    const requestFrame = frames.find((f) => f.type === 'request');
    expect(requestFrame).toBeTruthy();
    expect((requestFrame!.data as { status: string }).status).toBe('pending');
  });

  it('a connected subscriber sees the resolve frame when the request is approved', async () => {
    const { code, host, joiners } = await setupTable('games_req_sse_live_h', [
      'games_req_sse_live_j',
    ]);
    const created = await request(app)
      .post(`/api/games/${code}/request`)
      .set('Cookie', host)
      .send(rewindRequestBody);
    const id = created.body.request.id as string;

    // Initial state frame + the pending request's own create broadcast +
    // the resolve broadcast the respond below triggers.
    const streamPromise = openGameEventsAnyFrame(host, code, 3);
    await new Promise((r) => setTimeout(r, 50));
    await request(app)
      .post(`/api/games/${code}/request/${id}/respond`)
      .set('Cookie', joiners[0])
      .send({ approve: true });

    const { frames } = await streamPromise;
    const resolved = frames.filter((f) => f.type === 'request');
    expect(resolved.some((f) => (f.data as { status: string }).status === 'approved')).toBe(true);
  });
});

describe('sweepStale broadcasts deletion (E-gap: an orphaned stream must not stay "healthy" forever)', () => {
  it('ends an open SSE stream for a session swept as 24h+ stale, and keeps serving', async () => {
    const host = await registerAndGetCookie('games_sweep_h');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;

    // Backdate the session so the next sweep (triggered inline by ANY
    // POST /api/games — see the route) treats it as stale.
    await pool.query('UPDATE game_sessions SET updated_at = $1 WHERE code = $2', [
      Date.now() - 25 * 60 * 60 * 1000,
      code,
    ]);

    const addr = app.address();
    if (!addr || typeof addr === 'string') throw new Error('test server has no address');

    const trace: string[] = [];
    const streamEnded = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`stream never ended; trace=${trace.join(' -> ') || 'nothing'}`)),
        15000
      );
      const req = http.request(
        {
          host: '127.0.0.1',
          port: addr.port,
          path: `/api/games/${code}/events`,
          method: 'GET',
          headers: { Cookie: host },
        },
        (res) => {
          trace.push(`status=${res.statusCode}`);
          res.on('data', () => {});
          res.on('end', () => {
            clearTimeout(timer);
            resolve();
          });
        }
      );
      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      req.end();
    });

    // Give the stream a beat to register as a subscriber before the sweep —
    // otherwise the sweep could win the race and broadcast to no one yet.
    await new Promise((r) => setTimeout(r, 50));
    // Any create triggers sweepStale() inline (see the route).
    await request(app)
      .post('/api/games')
      .set('Cookie', await registerAndGetCookie('games_sweep_trigger'))
      .send({});

    await streamEnded;

    // Still up and serving, and the swept code is genuinely gone.
    const after = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    expect(after.status).toBe(404);
  }, 20000);
});

describe('POST /api/games/:code/join + PATCH /:code', () => {
  it('joins a game and applies a life action', async () => {
    const hostCookie = await registerAndGetCookie('games_host');
    const joinerCookie = await registerAndGetCookie('games_join');
    const created = await request(app)
      .post('/api/games')
      .set('Cookie', hostCookie)
      .send({ format: 'commander' });
    const code = created.body.game.code as string;

    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joinerCookie)
      .send({ name: 'Bob' });
    expect(joined.status).toBe(200);
    expect(joined.body.game.players).toHaveLength(2);

    const started = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', hostCookie)
      .send({ baseVersion: joined.body.game.version, actions: [{ type: 'start' }] });
    expect(started.status).toBe(200);
    expect(started.body.game.status).toBe('active');

    // Non-host participant can adjust their own seat's life.
    const lifed = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joinerCookie)
      .send({
        baseVersion: started.body.game.version,
        actions: [{ type: 'life', seat: 1, delta: -5, actorSeat: 1 }],
      });
    expect(lifed.status).toBe(200);
    expect(lifed.body.game.players[1].life).toBe(35);
  });

  it('seats up to 10 and rejects an 11th join with 409', async () => {
    const hostCookie = await registerAndGetCookie('games_seatcap_host');
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;

    let last;
    for (let i = 0; i < 9; i++) {
      const joinerCookie = await registerAndGetCookie(`games_seatcap_joiner_${i}`);
      last = await request(app)
        .post(`/api/games/${code}/join`)
        .set('Cookie', joinerCookie)
        .send({});
      expect(last.status).toBe(200);
    }
    expect(last!.body.game.players).toHaveLength(10);

    const eleventh = await registerAndGetCookie('games_seatcap_joiner_10');
    const res = await request(app).post(`/api/games/${code}/join`).set('Cookie', eleventh).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Game is full.');
  });

  it('defaults a joiner’s name to their display name (falls back to username) when no name is sent', async () => {
    const hostCookie = await registerAndGetCookie('games_joinname_host');
    const joinerCookie = await registerAndGetCookie('games_joinname_joiner');
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joinerCookie)
      .send({});
    const p = joined.body.game.players.find((pl: { isHost: boolean }) => !pl.isHost);
    expect(p.name).toBe('games_joinname_joiner');
  });

  it('prefers the joiner’s display name over username when set', async () => {
    const hostCookie = await registerAndGetCookie('games_joinname_dn_host');
    const joinerCookie = await registerAndGetCookie('games_joinname_dn_joiner');
    await request(app)
      .patch('/api/auth/profile')
      .set('Cookie', joinerCookie)
      .send({ displayName: 'Joiner J.' });
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joinerCookie)
      .send({});
    const p = joined.body.game.players.find((pl: { isHost: boolean }) => !pl.isHost);
    expect(p.name).toBe('Joiner J.');
  });

  it('returns 409 on stale baseVersion', async () => {
    const cookie = await registerAndGetCookie('games_conflict');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({ baseVersion: 99, actions: [{ type: 'start' }] });
    expect(res.status).toBe(409);
    expect(res.body.current).toBeDefined();
  });

  it('non-host non-participant is blocked from mutating', async () => {
    const host = await registerAndGetCookie('games_h2');
    const stranger = await registerAndGetCookie('games_s2');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', stranger)
      .send({
        baseVersion: created.body.game.version,
        actions: [{ type: 'life', seat: 0, delta: -1, actorSeat: 0 }],
      });
    expect(res.status).toBe(403);
  });

  it('non-host cannot start / reset / change settings', async () => {
    const host = await registerAndGetCookie('games_h3');
    const joiner = await registerAndGetCookie('games_j3');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({});
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({ baseVersion: joined.body.game.version, actions: [{ type: 'start' }] });
    expect(res.status).toBe(403);
  });
});

describe('set-ready', () => {
  it('readies your own seat and coerces a non-boolean flag to false', async () => {
    const { code, joiners } = await setupTable('games_ready_ok', ['games_ready_ok_j']);
    const joiner = joiners[0]; // seat 1
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', joiner);
    const ok = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'set-ready', actorSeat: 1, ready: true }],
      });
    expect(ok.status).toBe(200);
    expect(ok.body.game.players[1].ready).toBe(true);

    const coerced = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: ok.body.game.version,
        actions: [{ type: 'set-ready', actorSeat: 1, ready: 'no' }],
      });
    expect(coerced.status).toBe(200);
    expect(coerced.body.game.players[1].ready).toBe(false);
  });

  it('nobody readies another seat — not a peer, not the host', async () => {
    const { code, host, joiners } = await setupTable('games_ready_403', ['games_ready_403_j']);
    for (const [cookie, actorSeat] of [
      [joiners[0], 0],
      [host, 1],
    ] as const) {
      const current = await request(app).get(`/api/games/${code}`).set('Cookie', cookie);
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', cookie)
        .send({
          baseVersion: current.body.game.version,
          actions: [{ type: 'set-ready', actorSeat, ready: true }],
        });
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('Can only ready your own seat.');
    }
  });
});

describe('reseat is host-only', () => {
  it('a seated non-host cannot reshuffle the table', async () => {
    const { code, joiners } = await setupTable('games_reseat_403', ['games_reseat_403_j']);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', joiners[0]);
    const order = current.body.game.players.map((p: { id: string }) => p.id).reverse();
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiners[0])
      .send({ baseVersion: current.body.game.version, actions: [{ type: 'reseat', order }] });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Host only.');
  });

  it('the host reseats the table and every seat number follows the new order', async () => {
    const { code, host } = await setupTable('games_reseat_ok', ['games_reseat_ok_j']);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const order = current.body.game.players.map((p: { id: string }) => p.id).reverse();
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({ baseVersion: current.body.game.version, actions: [{ type: 'reseat', order }] });
    expect(res.status).toBe(200);
    expect(res.body.game.players.map((p: { id: string }) => p.id)).toEqual(order);
    expect(res.body.game.players.map((p: { seat: number }) => p.seat)).toEqual([0, 1]);
  });
});

/**
 * T99: per-device online surface — each player adjusts only their own seat's
 * life/poison/commander-damage, including the host (who otherwise keeps an
 * admin monopoly on start/reset/settings/add-player/remove-player). One
 * carve-out: a host-added guest seat (`userId: null`) has no device of its
 * own, so anyone seated may adjust it.
 */
describe('actionIsAllowed: own-seat-only life/poison/cmd-dmg (T99)', () => {
  it('own-seat life, set-life, poison, and cmd-dmg all succeed for a non-host participant', async () => {
    const { code, joiners } = await setupTable('games_ownseat_ok', ['games_ownseat_ok_j']);
    const joiner = joiners[0]; // seat 1
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', joiner);
    let baseVersion = current.body.game.version as number;
    for (const action of [
      { type: 'life', seat: 1, delta: -1, actorSeat: 1 },
      { type: 'set-life', seat: 1, value: 30, actorSeat: 1 },
      { type: 'poison', seat: 1, delta: 1, actorSeat: 1 },
      { type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: 1, actorSeat: 1 },
    ]) {
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({ baseVersion, actions: [action] });
      expect(res.status).toBe(200);
      baseVersion = res.body.game.version;
    }
  });

  it('a non-host is blocked (403) from adjusting another participant’s seat', async () => {
    const { code, joiners } = await setupTable('games_ownseat_nh403', ['games_ownseat_nh403_j']);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', joiners[0]);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiners[0])
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'life', seat: 0, delta: -1, actorSeat: 1 }],
      });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Can only adjust your own seat.');
  });

  it('the host is also blocked (403) from adjusting another participant’s seat', async () => {
    const { code, host } = await setupTable('games_ownseat_host403', ['games_ownseat_host403_j']);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'life', seat: 1, delta: -1, actorSeat: 0 }],
      });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Can only adjust your own seat.');
  });

  it('a dungeon venture on another participant’s seat is blocked (403)', async () => {
    const { code, joiners } = await setupTable('games_ownseat_dng403', ['games_ownseat_dng403_j']);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', joiners[0]);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiners[0])
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'dungeon', seat: 0, actorSeat: 1, op: 'enter', dungeon: 'tomb' }],
      });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Can only adjust your own seat.');
  });

  it('a guest seat (userId: null) can have its life adjusted by any seated participant, host or not', async () => {
    const { code, host, joiners } = await setupTable('games_ownseat_guest', [
      'games_ownseat_guest_j',
    ]);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const added = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [
          {
            type: 'add-player',
            player: {
              id: 'guest_local',
              userId: null,
              seat: 2,
              name: 'Guest',
              deckId: null,
              deckName: null,
              commander: null,
              partner: null,
              colorIdentity: [],
              panelColorKey: null,
              life: 40,
              poison: 0,
              commanderDamage: {},
              eliminated: false,
              isHost: false,
              connected: true,
            },
          },
        ],
      });
    expect(added.status).toBe(200);

    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiners[0])
      .send({
        baseVersion: added.body.game.version,
        actions: [{ type: 'life', seat: 2, delta: -3, actorSeat: 1 }],
      });
    expect(res.status).toBe(200);
    const guest = res.body.game.players.find((p: { seat: number }) => p.seat === 2);
    expect(guest.life).toBe(37);
  });

  it('cmd-dmg: naming another attacker via fromSeat is fine as long as seat (the receiver) is the caller’s own', async () => {
    const { code, joiners } = await setupTable('games_ownseat_cmddmg', ['games_ownseat_cmddmg_j']);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', joiners[0]);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiners[0])
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'cmd-dmg', seat: 1, fromSeat: 0, delta: 2, actorSeat: 1 }],
      });
    expect(res.status).toBe(200);
  });
});

describe('phase action (T101 advisory clock)', () => {
  it('accepts a valid phase from the host', async () => {
    const { code, host } = await setupTable('games_phase_host', []);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'phase', phase: 'combat', actorSeat: 0 }],
      });
    expect(res.status).toBe(200);
    expect(res.body.game.phase).toBe('combat');
  });

  it('any participant — not just the host — may set the phase', async () => {
    const { code, joiners } = await setupTable('games_phase_participant', [
      'games_phase_participant_j',
    ]);
    const joiner = joiners[0]; // seat 1
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', joiner);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'phase', phase: 'main1', actorSeat: 1 }],
      });
    expect(res.status).toBe(200);
    expect(res.body.game.phase).toBe('main1');
  });

  it('rejects a value outside the exported GamePhase list', async () => {
    const { code, host } = await setupTable('games_phase_bad', []);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'phase', phase: 'upkeep', actorSeat: 0 }],
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid phase.');
  });
});

describe('turnOrder settings (T-boardsettings)', () => {
  it('accepts clockwise and counterclockwise', async () => {
    const { code, host } = await setupTable('games_turnorder_ok', []);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'settings', patch: { turnOrder: 'counterclockwise' } }],
      });
    expect(res.status).toBe(200);
    expect(res.body.game.turnOrder).toBe('counterclockwise');
  });

  it('rejects a value outside clockwise/counterclockwise', async () => {
    const { code, host } = await setupTable('games_turnorder_bad', []);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'settings', patch: { turnOrder: 'sideways' } }],
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid turn order.');
  });
});

describe('clock action (board-timer pause/resume)', () => {
  it('the host can pause, pushing one clock event', async () => {
    const { code, host } = await setupTable('games_clock_host', []);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [
          { type: 'start' },
          { type: 'clock-start' },
          { type: 'clock', paused: true, actorSeat: null },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.game.events.at(-1)).toMatchObject({
      kind: 'clock',
      paused: true,
      actorSeat: null,
    });
  });

  it('any participant, not just the host, may pause or resume it', async () => {
    const { code, host, joiners } = await setupTable('games_clock_participant', [
      'games_clock_participant_j',
    ]);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const started = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'start' }, { type: 'clock-start' }],
      });
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiners[0])
      .send({
        baseVersion: started.body.game.version,
        actions: [{ type: 'clock', paused: true, actorSeat: 1 }],
      });
    expect(res.status).toBe(200);
    expect(res.body.game.events.at(-1)).toMatchObject({ kind: 'clock', paused: true });
  });

  it('coerces a non-boolean paused value to false rather than storing it verbatim', async () => {
    const { code, host } = await setupTable('games_clock_coerce', []);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    // Start, then pause for real, so the coercion below is observable as a
    // state transition (resume) rather than a same-value no-op.
    const paused = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [
          { type: 'start' },
          { type: 'clock-start' },
          { type: 'clock', paused: true, actorSeat: null },
        ],
      });
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: paused.body.game.version,
        // A truthy-looking string is not `=== true`, so it coerces to
        // `false` — the reducer must never store a non-boolean verbatim.
        actions: [{ type: 'clock', paused: 'yes', actorSeat: null }],
      });
    expect(res.status).toBe(200);
    expect(res.body.game.events.at(-1)).toMatchObject({ kind: 'clock', paused: false });
  });

  it('is a no-op while the game is still in the lobby — same authority rule as the reducer', async () => {
    const { code, host } = await setupTable('games_clock_lobby', []);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: current.body.game.version,
        actions: [{ type: 'clock', paused: true, actorSeat: null }],
      });
    expect(res.status).toBe(200);
    expect(res.body.game.version).toBe(current.body.game.version);
  });
});

describe('miscellaneous', () => {
  it('GET unknown code returns 404', async () => {
    const cookie = await registerAndGetCookie('games_misc1');
    const res = await request(app).get('/api/games/ZZZZ').set('Cookie', cookie);
    expect(res.status).toBe(404);
  });

  it('PATCH unknown code returns 404', async () => {
    const cookie = await registerAndGetCookie('games_misc2');
    const res = await request(app)
      .patch('/api/games/ZZZZ')
      .set('Cookie', cookie)
      .send({ baseVersion: 0, actions: [{ type: 'start' }] });
    expect(res.status).toBe(404);
  });

  it('PATCH rejects empty / oversized action lists', async () => {
    const cookie = await registerAndGetCookie('games_misc3');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const empty = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({ baseVersion: created.body.game.version, actions: [] });
    expect(empty.status).toBe(400);
    const huge = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({
        baseVersion: created.body.game.version,
        actions: Array.from({ length: 51 }, () => ({
          type: 'note',
          actorSeat: null,
          message: 'x',
        })),
      });
    expect(huge.status).toBe(400);
  });

  it('PATCH rejects missing baseVersion', async () => {
    const cookie = await registerAndGetCookie('games_misc4');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({ actions: [{ type: 'start' }] });
    expect(res.status).toBe(400);
  });

  it('PATCH sanitizes panelColorKey on update-player', async () => {
    const host = await registerAndGetCookie('games_pck_h');
    const joiner = await registerAndGetCookie('games_pck_j');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({});

    // Valid override flows through; lowercase is normalized to uppercase.
    const valid = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: joined.body.game.version,
        actions: [{ type: 'update-player', seat: 1, patch: { panelColorKey: 'r' } }],
      });
    expect(valid.status).toBe(200);
    const seat1 = valid.body.game.players.find((p: { seat: number }) => p.seat === 1);
    expect(seat1.panelColorKey).toBe('R');

    // Garbage value gets coerced to null instead of landing in a CSS class.
    const garbage = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: valid.body.game.version,
        actions: [
          { type: 'update-player', seat: 1, patch: { panelColorKey: '"><script>x</script>' } },
        ],
      });
    expect(garbage.status).toBe(200);
    const seat1After = garbage.body.game.players.find((p: { seat: number }) => p.seat === 1);
    expect(seat1After.panelColorKey).toBeNull();

    // Explicit null is preserved (it means "reset to auto").
    const cleared = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: garbage.body.game.version,
        actions: [{ type: 'update-player', seat: 1, patch: { panelColorKey: null } }],
      });
    expect(cleared.status).toBe(200);
  });

  it('PATCH sanitizes colorIdentity on update-player', async () => {
    const host = await registerAndGetCookie('games_ci_h');
    const joiner = await registerAndGetCookie('games_ci_j');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({});
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: joined.body.game.version,
        actions: [
          {
            type: 'update-player',
            seat: 1,
            patch: { colorIdentity: ['w', 'X', 'u', 'u'] },
          },
        ],
      });
    expect(res.status).toBe(200);
    const seat1 = res.body.game.players.find((p: { seat: number }) => p.seat === 1);
    expect(seat1.colorIdentity).toEqual(['W', 'U']);
  });

  it('PATCH sanitizes bracket on update-player (E370: trusts the number, not a guess)', async () => {
    const host = await registerAndGetCookie('games_br_h');
    const joiner = await registerAndGetCookie('games_br_j');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({});

    // A client-computed bracket flows through as-is.
    const valid = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: joined.body.game.version,
        actions: [{ type: 'update-player', seat: 1, patch: { bracket: 3 } }],
      });
    const seat1 = valid.body.game.players.find((p: { seat: number }) => p.seat === 1);
    expect(seat1.bracket).toBe(3);

    // Out of 1-5 falls back to null rather than landing verbatim.
    const garbage = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: valid.body.game.version,
        actions: [{ type: 'update-player', seat: 1, patch: { bracket: 99 } }],
      });
    const seat1After = garbage.body.game.players.find((p: { seat: number }) => p.seat === 1);
    expect(seat1After.bracket).toBeNull();
  });

  it('PATCH sanitizes deckFacts on update-player (three small counts, nothing else lands)', async () => {
    const host = await registerAndGetCookie('games_df_h');
    const joiner = await registerAndGetCookie('games_df_j');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({});

    const valid = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: joined.body.game.version,
        actions: [
          {
            type: 'update-player',
            seat: 1,
            patch: { deckFacts: { gameChangers: 3, combos: 1, winTurn: 6, cards: ['Sol Ring'] } },
          },
        ],
      });
    const seat1 = valid.body.game.players.find((p: { seat: number }) => p.seat === 1);
    expect(seat1.deckFacts).toEqual({ gameChangers: 3, combos: 1, winTurn: 6 });

    // A bad win turn drops alone; a bad count drops the whole object.
    const badTurn = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: valid.body.game.version,
        actions: [
          {
            type: 'update-player',
            seat: 1,
            patch: { deckFacts: { gameChangers: 2, combos: 0, winTurn: 'soon' } },
          },
        ],
      });
    expect(badTurn.body.game.players.find((p: { seat: number }) => p.seat === 1).deckFacts).toEqual(
      { gameChangers: 2, combos: 0, winTurn: null }
    );

    const badCount = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: badTurn.body.game.version,
        actions: [
          {
            type: 'update-player',
            seat: 1,
            patch: { deckFacts: { gameChangers: -1, combos: 1e9, winTurn: 4 } },
          },
        ],
      });
    expect(
      badCount.body.game.players.find((p: { seat: number }) => p.seat === 1).deckFacts
    ).toBeNull();
  });

  it('PATCH whitelists update-player patch (F1: no forged userId/isHost/life)', async () => {
    const host = await registerAndGetCookie('games_wl_h');
    const joiner = await registerAndGetCookie('games_wl_j');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({});
    const before = joined.body.game.players.find((p: { seat: number }) => p.seat === 1);

    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: joined.body.game.version,
        actions: [
          {
            type: 'update-player',
            seat: 1,
            patch: {
              userId: before.userId === 'victim' ? 'other' : 'victim',
              isHost: true,
              life: 999,
              eliminated: true,
              name: 'ok',
            },
          },
        ],
      });
    expect(res.status).toBe(200);
    const after = res.body.game.players.find((p: { seat: number }) => p.seat === 1);
    // Whitelisted field applied; smuggled fields ignored.
    expect(after.name).toBe('ok');
    expect(after.userId).toBe(before.userId);
    expect(after.isHost).toBe(false);
    expect(after.life).toBe(before.life);
    expect(after.eliminated).toBe(false);
  });

  it('PATCH caps update-player name at 40 chars (F32)', async () => {
    const host = await registerAndGetCookie('games_cap_h');
    const joiner = await registerAndGetCookie('games_cap_j');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({});
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: joined.body.game.version,
        actions: [{ type: 'update-player', seat: 1, patch: { name: 'x'.repeat(80) } }],
      });
    expect(res.status).toBe(200);
    const after = res.body.game.players.find((p: { seat: number }) => p.seat === 1);
    expect(after.name).toHaveLength(40);
  });

  it('PATCH rejects a non-finite numeric field with 400 (F2)', async () => {
    const cookie = await registerAndGetCookie('games_num');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({ baseVersion: created.body.game.version, actions: [{ type: 'start' }] });
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({
        baseVersion: created.body.game.version + 1,
        actions: [{ type: 'life', seat: 0, delta: 'oops', actorSeat: 0 }],
      });
    expect(res.status).toBe(400);
  });

  it('PATCH surfaces reducer errors as 400', async () => {
    const cookie = await registerAndGetCookie('games_misc5');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({
        baseVersion: created.body.game.version,
        actions: [{ type: 'life', seat: 99, delta: -1, actorSeat: 0 }],
      });
    expect(res.status).toBe(400);
  });

  it('join rejects after the game has started', async () => {
    const host = await registerAndGetCookie('games_misc_h');
    const stranger = await registerAndGetCookie('games_misc_s');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({ baseVersion: created.body.game.version, actions: [{ type: 'start' }] });
    const res = await request(app).post(`/api/games/${code}/join`).set('Cookie', stranger).send({});
    expect(res.status).toBe(409);
  });

  it('re-join updates an existing seat in place', async () => {
    const host = await registerAndGetCookie('games_rj_h');
    const joiner = await registerAndGetCookie('games_rj_j');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const first = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({ name: 'A', deckName: 'D1' });
    expect(first.body.game.players).toHaveLength(2);
    const second = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({ name: 'B', deckName: 'D2' });
    expect(second.status).toBe(200);
    expect(second.body.game.players).toHaveLength(2);
    const p = second.body.game.players.find((pl: { name: string }) => pl.name === 'B');
    expect(p).toBeTruthy();
    expect(p.deckName).toBe('D2');
  });
});

/**
 * F2 regression: `note` (open to any participant) carried an unbounded
 * `message`, and `add-player` (host-only) stored its `player` object
 * verbatim — no name cap, no color-identity scrub, no protection against a
 * forged `isHost`/`connected`/`commanderDamage` — unlike the create/join
 * paths, which normalize all of that. Both land in `game_sessions.state` and
 * get re-broadcast on every subsequent push.
 */
describe('PATCH validates note / add-player payloads and bounds batch size (F2)', () => {
  it('rejects a note whose message is not a string', async () => {
    const cookie = await registerAndGetCookie('games_note_bad');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({
        baseVersion: created.body.game.version,
        actions: [{ type: 'note', actorSeat: null, message: 12345 }],
      });
    expect(res.status).toBe(400);
  });

  it('caps an oversized note message rather than storing it verbatim', async () => {
    const cookie = await registerAndGetCookie('games_note_cap');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({
        baseVersion: created.body.game.version,
        actions: [{ type: 'note', actorSeat: null, message: 'x'.repeat(10_000) }],
      });
    expect(res.status).toBe(200);
    const noteEvent = res.body.game.events.at(-1);
    expect(noteEvent.kind).toBe('note');
    expect(noteEvent.message).toHaveLength(500);
  });

  it('passes a legitimate short note through unchanged', async () => {
    const cookie = await registerAndGetCookie('games_note_ok');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({
        baseVersion: created.body.game.version,
        actions: [{ type: 'note', actorSeat: null, message: '🪙 Coin flip → Heads' }],
      });
    expect(res.status).toBe(200);
    expect(res.body.game.events.at(-1).message).toBe('🪙 Coin flip → Heads');
  });

  it('caps an add-player name and strips forged isHost/panelColorKey/colorIdentity', async () => {
    const host = await registerAndGetCookie('games_addp_h');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: created.body.game.version,
        actions: [
          {
            type: 'add-player',
            player: {
              id: 'guest_1',
              userId: null,
              seat: 1,
              name: 'x'.repeat(80),
              deckId: null,
              deckName: null,
              commander: null,
              partner: null,
              colorIdentity: ['w', 'X'],
              panelColorKey: 'z',
              life: 40,
              poison: 0,
              commanderDamage: { '0': 21 },
              eliminated: false,
              isHost: true,
              connected: false,
            },
          },
        ],
      });
    expect(res.status).toBe(200);
    const added = res.body.game.players.find((p: { seat: number }) => p.seat === 1);
    expect(added.name).toHaveLength(40);
    expect(added.isHost).toBe(false);
    expect(added.connected).toBe(true);
    expect(added.commanderDamage).toEqual({});
    expect(added.userId).toBeNull();
    expect(added.colorIdentity).toEqual(['W']);
    expect(added.panelColorKey).toBeNull();
  });

  it('rejects add-player with a non-numeric seat or life', async () => {
    const host = await registerAndGetCookie('games_addp_bad');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: created.body.game.version,
        actions: [
          {
            type: 'add-player',
            player: { id: 'g', userId: null, seat: 'one', life: 40, name: 'x' },
          },
        ],
      });
    expect(res.status).toBe(400);
  });

  it('rejects a starting life or added seat below one', async () => {
    const host = await registerAndGetCookie('games_life_neg');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const send = (action: object) =>
      request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: created.body.game.version, actions: [action] });
    for (const startingLife of [-20, 0]) {
      expect((await send({ type: 'settings', patch: { startingLife } })).status).toBe(400);
    }
    const player = { id: 'g', userId: null, seat: 1, name: 'x', life: -5 };
    expect((await send({ type: 'add-player', player })).status).toBe(400);
  });

  it('rejects commander damage from a seat that is not at the table', async () => {
    const host = await registerAndGetCookie('games_from_seat');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({
        baseVersion: created.body.game.version,
        actions: [{ type: 'cmd-dmg', seat: 0, fromSeat: 7, delta: 3, actorSeat: 0 }],
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid fromSeat.');
  });

  it('rejects a PATCH action batch over 32KB with 413', async () => {
    const cookie = await registerAndGetCookie('games_patch_big');
    const created = await request(app).post('/api/games').set('Cookie', cookie).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({
        baseVersion: created.body.game.version,
        actions: [{ type: 'note', actorSeat: null, message: 'x'.repeat(40_000) }],
      });
    expect(res.status).toBe(413);
  });
});

describe('POST /api/games/:code/leave', () => {
  it('host leave deletes the session', async () => {
    const host = await registerAndGetCookie('games_leave_h');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const res = await request(app).post(`/api/games/${code}/leave`).set('Cookie', host).send({});
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);
    const after = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    expect(after.status).toBe(404);
  });

  it('lobby joiner leave removes their seat', async () => {
    const host = await registerAndGetCookie('games_leave_h2');
    const joiner = await registerAndGetCookie('games_leave_j');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    await request(app).post(`/api/games/${code}/join`).set('Cookie', joiner).send({});
    const res = await request(app).post(`/api/games/${code}/leave`).set('Cookie', joiner).send({});
    expect(res.status).toBe(200);
    expect(res.body.game.players).toHaveLength(1);
  });

  it('mid-game joiner leave marks them disconnected (seat preserved)', async () => {
    const host = await registerAndGetCookie('games_leave_h3');
    const joiner = await registerAndGetCookie('games_leave_j3');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const joined = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', joiner)
      .send({});
    await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({ baseVersion: joined.body.game.version, actions: [{ type: 'start' }] });
    const res = await request(app).post(`/api/games/${code}/leave`).set('Cookie', joiner).send({});
    expect(res.status).toBe(200);
    expect(res.body.game.players).toHaveLength(2);
    const me = res.body.game.players.find((p: { isHost: boolean }) => !p.isHost);
    expect(me.connected).toBe(false);
  });

  it('leave on unknown code returns 404', async () => {
    const cookie = await registerAndGetCookie('games_leave_nf');
    const res = await request(app).post('/api/games/ZZZZ/leave').set('Cookie', cookie);
    expect(res.status).toBe(404);
  });

  // E430: the host hands the table on instead of ending it for everyone.
  describe('host handover', () => {
    async function table(prefix: string, joinerCount: number, start: boolean) {
      const host = await registerAndGetCookie(`${prefix}_h`);
      const created = await request(app).post('/api/games').set('Cookie', host).send({});
      const code = created.body.game.code as string;
      const joiners: string[] = [];
      let game = created.body.game;
      for (let i = 0; i < joinerCount; i++) {
        const cookie = await registerAndGetCookie(`${prefix}_j${i}`);
        game = (await request(app).post(`/api/games/${code}/join`).set('Cookie', cookie).send({}))
          .body.game;
        joiners.push(cookie);
      }
      if (start) {
        game = (
          await request(app)
            .patch(`/api/games/${code}`)
            .set('Cookie', host)
            .send({ baseVersion: game.version, actions: [{ type: 'start' }] })
        ).body.game;
      }
      return { code, host, joiners, game };
    }
    const hostColumn = async (code: string) =>
      (await pool.query('SELECT host_user_id FROM game_sessions WHERE code = $1', [code])).rows[0]
        ?.host_user_id as string | undefined;

    it('in the lobby: the next seat hosts, the old host is gone, and the column moves', async () => {
      const { code, host, joiners, game } = await table('games_ho_lobby', 2, false);
      const heir = game.players.find((p: { seat: number }) => p.seat === 1);
      const res = await request(app).post(`/api/games/${code}/leave`).set('Cookie', host).send({});
      expect(res.status).toBe(200);
      expect(res.body.deleted).toBeUndefined();
      expect(res.body.game.hostUserId).toBe(heir.userId);
      expect(res.body.game.players.map((p: { seat: number }) => p.seat)).toEqual([1, 2]);
      expect(res.body.game.players.find((p: { seat: number }) => p.seat === 1).isHost).toBe(true);
      expect(res.body.game.events.at(-2).message).toBe(`${heir.name} is the host now`);
      expect(await hostColumn(code)).toBe(heir.userId);

      // The new host holds every host-only power; the old one is not seated.
      const started = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiners[0])
        .send({ baseVersion: res.body.game.version, actions: [{ type: 'start' }] });
      expect(started.status).toBe(200);
      expect((await request(app).get(`/api/games/${code}`).set('Cookie', host)).status).toBe(404);
    });

    it('mid-game: the old host keeps a seat, marked away, with no host powers', async () => {
      const { code, host, joiners, game } = await table('games_ho_mid', 1, true);
      const res = await request(app).post(`/api/games/${code}/leave`).set('Cookie', host).send({});
      expect(res.status).toBe(200);
      const old = res.body.game.players.find((p: { seat: number }) => p.seat === 0);
      expect(old).toMatchObject({ connected: false, isHost: false });
      expect(res.body.game.hostUserId).toBe(game.players[1].userId);

      const reset = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: res.body.game.version, actions: [{ type: 'reset', id: 'next' }] });
      expect(reset.status).toBe(403);
      const rematch = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiners[0])
        .send({ baseVersion: res.body.game.version, actions: [{ type: 'reset', id: 'next' }] });
      expect(rematch.status).toBe(200);
    });

    it('with nobody left to take it (a guest seat cannot host), the table ends', async () => {
      const { code, host, game } = await table('games_ho_guest', 0, false);
      await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: game.version,
          actions: [
            { type: 'add-player', player: { id: 'guest', userId: null, seat: 1, name: 'Guest' } },
          ],
        });
      const res = await request(app).post(`/api/games/${code}/leave`).set('Cookie', host).send({});
      expect(res.body.deleted).toBe(true);
      expect(await hostColumn(code)).toBeUndefined();
    });

    it('the last one out ends the table', async () => {
      const { code, host, joiners } = await table('games_ho_last', 1, true);
      await request(app).post(`/api/games/${code}/leave`).set('Cookie', host).send({});
      const res = await request(app)
        .post(`/api/games/${code}/leave`)
        .set('Cookie', joiners[0])
        .send({});
      expect(res.body.deleted).toBe(true);
      expect(await hostColumn(code)).toBeUndefined();
    });

    it('transfer-host by PATCH is host only, and moves the column too', async () => {
      const { code, host, joiners, game } = await table('games_ho_patch', 1, false);
      const denied = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiners[0])
        .send({ baseVersion: game.version, actions: [{ type: 'transfer-host', seat: 1 }] });
      expect(denied.status).toBe(403);
      const moved = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: game.version, actions: [{ type: 'transfer-host', seat: 1 }] });
      expect(moved.status).toBe(200);
      expect(await hostColumn(code)).toBe(game.players[1].userId);
    });
  });

  // fix: this used to hand the caller the full `GameState` (200, `game:
  // current`) for ANY authenticated non-participant, regardless of
  // visibility — the one route in this file that skipped the stealth-404
  // model, so a code sweep via /leave could read a private game's whole
  // state. Now it answers exactly like GET /:code does for a non-participant.
  it('gives a signed-in non-participant the same 404 GET /:code gives, not the game state', async () => {
    const host = await registerAndGetCookie('games_leave_h4');
    const stranger = await registerAndGetCookie('games_leave_s4');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const res = await request(app)
      .post(`/api/games/${code}/leave`)
      .set('Cookie', stranger)
      .send({});
    expect(res.status).toBe(404);
    expect(res.body.game).toBeUndefined();
    expect(res.body).toEqual({ error: 'Game not found.' });
  });

  /**
   * Regression cover for the write-after-end process kill. `broadcastGameDeleted`
   * → `onDeleted` → `res.end()` does not clear that stream's 25s heartbeat (only
   * `req.on('close')` does), so a tick landing between the `end()` and socket
   * teardown writes to an ended response and emits ERR_STREAM_WRITE_AFTER_END —
   * fatal, since nothing installs an `uncaughtException` handler. Guarded in the
   * route by a no-op 'error' listener plus a `writableEnded` check.
   *
   * The ~1ms race isn't reproducible against a 25s timer without plumbing the
   * interval for tests, so this covers the deletion path end-to-end: the server
   * must end an open stream on host leave and still be serving afterwards.
   * Generous timeout because it waits on a real socket while the rest of this
   * file's suite contends for the same test Postgres.
   */
  it('ends an open SSE stream on host leave, and keeps serving', async () => {
    const host = await registerAndGetCookie('games_sse_teardown');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;

    const addr = app.address();
    if (!addr || typeof addr === 'string') throw new Error('test server has no address');

    const trace: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`stream never ended; trace=${trace.join(' -> ') || 'nothing'}`)),
        15000
      );
      const req = http.request(
        {
          host: '127.0.0.1',
          port: addr.port,
          path: `/api/games/${code}/events`,
          method: 'GET',
          headers: { Cookie: host },
        },
        (res) => {
          trace.push(`status=${res.statusCode}`);
          let triggered = false;
          res.on('data', (chunk: Buffer) => {
            if (triggered || !chunk.toString('utf-8').includes('event: state')) return;
            triggered = true;
            trace.push('frame');
            // Host leave = end + delete -> broadcastGameDeleted -> res.end().
            request(app)
              .post(`/api/games/${code}/leave`)
              .set('Cookie', host)
              .send({})
              .then((r) => trace.push(`leave=${r.status}`))
              .catch((e: Error) => trace.push(`leave-threw=${e.message}`));
          });
          res.on('end', () => {
            clearTimeout(timer);
            resolve();
          });
        }
      );
      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      req.end();
    });

    // Still up and serving: ending that stream did not take the process with it.
    const after = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    expect(after.status).toBe(404);
  }, 20000);
});

describe('POST /api/games/:code/signal (ephemeral table signals)', () => {
  it('rejects unauthenticated requests', async () => {
    const { code } = await setupTable('games_sig_auth', []);
    const res = await request(app)
      .post(`/api/games/${code}/signal`)
      .send({ kind: 'reaction', emote: SIGNAL_EMOTES[0] });
    expect(res.status).toBe(401);
  });

  it('404s for an unknown code', async () => {
    const cookie = await registerAndGetCookie('games_sig_unknown');
    const res = await request(app)
      .post('/api/games/ZZZZ/signal')
      .set('Cookie', cookie)
      .send({ kind: 'reaction', emote: SIGNAL_EMOTES[0] });
    expect(res.status).toBe(404);
  });

  // Stealth 404, byte-identical to an unknown code — same reason every other
  // route in this file closes the join-code enumeration hole.
  it('gives a non-participant the same 404 an unknown code gives', async () => {
    const { code } = await setupTable('games_sig_np_h', []);
    const stranger = await registerAndGetCookie('games_sig_np_s');
    const real = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', stranger)
      .send({ kind: 'reaction', emote: SIGNAL_EMOTES[0] });
    const unknown = await request(app)
      .post('/api/games/ZZZZ/signal')
      .set('Cookie', stranger)
      .send({ kind: 'reaction', emote: SIGNAL_EMOTES[0] });
    expect(real.status).toBe(404);
    expect(real.body).toEqual(unknown.body);
  });

  it('rejects an unsupported kind', async () => {
    const { code, host } = await setupTable('games_sig_kind', []);
    const res = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'taunt' });
    expect(res.status).toBe(400);
  });

  it('rejects a reaction with an emote outside the fixed set', async () => {
    const { code, host } = await setupTable('games_sig_emote', []);
    const res = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'reaction', emote: '💀' });
    expect(res.status).toBe(400);
  });

  it('rejects a roll with a die outside the fixed set', async () => {
    const { code, host } = await setupTable('games_sig_die', []);
    const res = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'roll', die: 'd100' });
    expect(res.status).toBe(400);
  });

  it('echoes a chat signal with the server-stamped seat and trims the message', async () => {
    const { code, joiners } = await setupTable('games_sig_chat_h', ['games_sig_chat_j']);
    const res = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', joiners[0])
      .send({ kind: 'chat', text: '  hold, I respond  ', seat: 0 });
    expect(res.status).toBe(200);
    expect(res.body.signal.kind).toBe('chat');
    expect(res.body.signal.text).toBe('hold, I respond');
    // Same server-derived-seat contract every other signal kind has: the
    // body's claimed seat 0 (the host's) is never read.
    expect(res.body.signal.seat).toBe(1);
  });

  it('rejects a chat message that is empty or whitespace-only', async () => {
    const { code, host } = await setupTable('games_sig_chat_empty', []);
    for (const text of ['', '   ', '\n\t']) {
      const res = await request(app)
        .post(`/api/games/${code}/signal`)
        .set('Cookie', host)
        .send({ kind: 'chat', text });
      expect(res.status).toBe(400);
    }
  });

  it('rejects a chat message past the length cap, accepting one exactly at it', async () => {
    const { code, host } = await setupTable('games_sig_chat_len', []);
    const atCap = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'chat', text: 'x'.repeat(240) });
    expect(atCap.status).toBe(200);
    const overCap = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'chat', text: 'x'.repeat(241) });
    expect(overCap.status).toBe(400);
  });

  it('rejects a chat message whose text is not a string', async () => {
    const { code, host } = await setupTable('games_sig_chat_type', []);
    for (const text of [42, null, { a: 1 }, ['hi']]) {
      const res = await request(app)
        .post(`/api/games/${code}/signal`)
        .set('Cookie', host)
        .send({ kind: 'chat', text });
      expect(res.status).toBe(400);
    }
  });

  it('two chat signals from one seat get distinct ts, so neither is deduped away as the other', async () => {
    const { code, host } = await setupTable('games_sig_chat_ts', []);
    const first = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'chat', text: 'one' });
    const second = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'chat', text: 'two' });
    // Clients identify a signal by (seat, ts) — a shared ts inside one
    // millisecond would make the second message look like a duplicate of the
    // first and get dropped. See `nextSignalTs`.
    expect(second.body.signal.ts).toBeGreaterThan(first.body.signal.ts);
  });

  it('echoes a point signal at a seated target, with and without a card', async () => {
    const { code, joiners } = await setupTable('games_sig_point_h', ['games_sig_point_j']);
    const atCard = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', joiners[0])
      .send({ kind: 'point', targetSeat: 0, cardId: 'slot_abc#1' });
    expect(atCard.status).toBe(200);
    expect(atCard.body.signal.kind).toBe('point');
    expect(atCard.body.signal.targetSeat).toBe(0);
    expect(atCard.body.signal.cardId).toBe('slot_abc#1');
    expect(atCard.body.signal.seat).toBe(1);

    const atSeat = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', joiners[0])
      .send({ kind: 'point', targetSeat: 0 });
    expect(atSeat.status).toBe(200);
    expect(atSeat.body.signal.cardId).toBeUndefined();
  });

  it('a point at your own seat is allowed — "this one of mine" is a real thing to indicate', async () => {
    const { code, host } = await setupTable('games_sig_point_self', []);
    const res = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'point', targetSeat: 0 });
    expect(res.status).toBe(200);
    expect(res.body.signal.targetSeat).toBe(0);
  });

  it('rejects a point at a seat nobody is sitting in, or a non-integer seat', async () => {
    const { code, host } = await setupTable('games_sig_point_bad', []);
    for (const targetSeat of [3, -1, 1.5, '0', null, undefined]) {
      const res = await request(app)
        .post(`/api/games/${code}/signal`)
        .set('Cookie', host)
        .send({ kind: 'point', targetSeat });
      expect(res.status).toBe(400);
    }
  });

  it('rejects a point whose cardId is over-long or not a string', async () => {
    const { code, host } = await setupTable('games_sig_point_card', []);
    for (const cardId of ['x'.repeat(129), 42, { a: 1 }]) {
      const res = await request(app)
        .post(`/api/games/${code}/signal`)
        .set('Cookie', host)
        .send({ kind: 'point', targetSeat: 0, cardId });
      expect(res.status).toBe(400);
    }
  });

  it('echoes a ping at a seated target with its card', async () => {
    const { code, joiners } = await setupTable('games_sig_ping_h', ['games_sig_ping_j']);
    const res = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', joiners[0])
      .send({ kind: 'ping', targetSeat: 0, cardId: 'slot_abc#1' });
    expect(res.status).toBe(200);
    expect(res.body.signal.kind).toBe('ping');
    expect(res.body.signal.targetSeat).toBe(0);
    expect(res.body.signal.cardId).toBe('slot_abc#1');
    expect(res.body.signal.seat).toBe(1);
  });

  // Unlike a point, which can be at a seat as a whole, a ping IS the card
  // lighting up — one with no card has nothing to draw.
  it('rejects a ping with no card, an over-long card, or an unseated target', async () => {
    const { code, host } = await setupTable('games_sig_ping_bad', []);
    const bodies = [
      { kind: 'ping', targetSeat: 0 },
      { kind: 'ping', targetSeat: 0, cardId: '' },
      { kind: 'ping', targetSeat: 0, cardId: 'x'.repeat(129) },
      { kind: 'ping', targetSeat: 0, cardId: 42 },
      { kind: 'ping', targetSeat: 3, cardId: 'a' },
    ];
    for (const body of bodies) {
      const res = await request(app)
        .post(`/api/games/${code}/signal`)
        .set('Cookie', host)
        .send(body);
      expect(res.status).toBe(400);
    }
  });

  it('echoes an arrow between two seated ends, with or without cards, and a clear carries nothing else', async () => {
    const { code, host, joiners } = await setupTable('games_sig_arrow_h', ['games_sig_arrow_j']);
    const cards = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', joiners[0])
      .send({ kind: 'arrow', op: 'add', fromSeat: 1, fromCardId: 'c1', toSeat: 0, toCardId: 'c2' });
    expect(cards.status).toBe(200);
    expect(cards.body.signal).toMatchObject({
      kind: 'arrow',
      op: 'add',
      seat: 1,
      fromSeat: 1,
      fromCardId: 'c1',
      toSeat: 0,
      toCardId: 'c2',
    });
    const seats = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'arrow', op: 'add', fromSeat: 0, toSeat: 1, extra: 'nope' });
    expect(seats.status).toBe(200);
    expect(seats.body.signal.fromCardId).toBeUndefined();
    expect(seats.body.signal.toCardId).toBeUndefined();
    expect(seats.body.signal.extra).toBeUndefined();
    const clear = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', host)
      .send({ kind: 'arrow', op: 'clear', fromSeat: 5 });
    expect(clear.status).toBe(200);
    expect(clear.body.signal).toEqual({
      kind: 'arrow',
      seat: 0,
      ts: expect.any(Number),
      op: 'clear',
    });
  });

  it('rejects an arrow at an empty seat, an over-long card id, or an unknown op', async () => {
    const { code, host } = await setupTable('games_sig_arrow_bad', []);
    const post = (body: object) =>
      request(app).post(`/api/games/${code}/signal`).set('Cookie', host).send(body);
    expect((await post({ kind: 'arrow', op: 'add', fromSeat: 0, toSeat: 3 })).status).toBe(400);
    expect((await post({ kind: 'arrow', op: 'add', fromSeat: '0', toSeat: 0 })).status).toBe(400);
    expect(
      (await post({ kind: 'arrow', op: 'add', fromSeat: 0, toSeat: 0, toCardId: 'x'.repeat(129) }))
        .status
    ).toBe(400);
    expect((await post({ kind: 'arrow', op: 'erase' })).status).toBe(400);
    expect((await post({ kind: 'arrow' })).status).toBe(400);
  });

  it('echoes a reaction signal with the server-stamped seat, ignoring a spoofed seat in the body', async () => {
    const { code, joiners } = await setupTable('games_sig_echo_h', ['games_sig_echo_j']);
    const res = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', joiners[0])
      .send({ kind: 'reaction', emote: SIGNAL_EMOTES[2], seat: 0 });
    expect(res.status).toBe(200);
    expect(res.body.signal.kind).toBe('reaction');
    expect(res.body.signal.emote).toBe(SIGNAL_EMOTES[2]);
    // Joiner is seat 1; the body's claimed seat 0 (the host's) is ignored —
    // there is no seat field this route reads from the body at all.
    expect(res.body.signal.seat).toBe(1);
    expect(typeof res.body.signal.ts).toBe('number');
  });

  it('a d6 roll is always 1-6, a d20 roll is always 1-20, a coin is always 0 or 1', async () => {
    const { code, host } = await setupTable('games_sig_roll_range', []);
    for (let i = 0; i < 30; i++) {
      const res = await request(app)
        .post(`/api/games/${code}/signal`)
        .set('Cookie', host)
        .send({ kind: 'roll', die: 'd6' });
      expect(res.body.signal.value).toBeGreaterThanOrEqual(1);
      expect(res.body.signal.value).toBeLessThanOrEqual(6);
    }
    for (let i = 0; i < 30; i++) {
      const res = await request(app)
        .post(`/api/games/${code}/signal`)
        .set('Cookie', host)
        .send({ kind: 'roll', die: 'd20' });
      expect(res.body.signal.value).toBeGreaterThanOrEqual(1);
      expect(res.body.signal.value).toBeLessThanOrEqual(20);
    }
    for (let i = 0; i < 30; i++) {
      const res = await request(app)
        .post(`/api/games/${code}/signal`)
        .set('Cookie', host)
        .send({ kind: 'roll', die: 'coin' });
      expect([0, 1]).toContain(res.body.signal.value);
    }
  });

  it("a 'first' roll returns a seat that actually exists in the game", async () => {
    const { code, host } = await setupTable('games_sig_first_h', [
      'games_sig_first_j1',
      'games_sig_first_j2',
    ]);
    for (let i = 0; i < 15; i++) {
      const res = await request(app)
        .post(`/api/games/${code}/signal`)
        .set('Cookie', host)
        .send({ kind: 'roll', die: 'first' });
      expect(res.status).toBe(200);
      expect([0, 1, 2]).toContain(res.body.signal.value);
    }
  });

  it('a connected SSE subscriber receives a broadcast signal frame', async () => {
    const { code, host, joiners } = await setupTable('games_sig_sse_h', ['games_sig_sse_j']);
    // Host's own stream: initial `state` frame + the `signal` frame the
    // joiner's send below triggers.
    const streamPromise = openGameEventsAnyFrame(host, code, 2);
    await new Promise((r) => setTimeout(r, 50));
    const posted = await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', joiners[0])
      .send({ kind: 'reaction', emote: SIGNAL_EMOTES[4] });
    expect(posted.status).toBe(200);

    const { frames } = await streamPromise;
    const signalFrame = frames.find((f) => f.type === 'signal');
    expect(signalFrame).toBeTruthy();
    expect((signalFrame!.data as { seat: number; emote: string }).seat).toBe(1);
    expect((signalFrame!.data as { seat: number; emote: string }).emote).toBe(SIGNAL_EMOTES[4]);
  });

  it('a held long-poll resolves early on a signal, carrying the boards/requests snapshots', async () => {
    const { code, host, joiners } = await setupTable('games_sig_poll_h', ['games_sig_poll_j']);
    const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    const version = current.body.game.version as number;

    const pollPromise = new Promise<{ status: number; body: Record<string, unknown> }>(
      (resolve, reject) => {
        request(app)
          .get(`/api/games/${code}/poll?since=${version}`)
          .set('Cookie', host)
          .end((err, res) => (err ? reject(err) : resolve(res)));
      }
    );
    // Give the poll a beat to register as a subscriber before sending —
    // otherwise the signal could win the race and resolve nobody.
    await new Promise((r) => setTimeout(r, 50));
    await request(app)
      .post(`/api/games/${code}/signal`)
      .set('Cookie', joiners[0])
      .send({ kind: 'roll', die: 'd6' });

    const res = await pollPromise;
    expect(res.status).toBe(200);
    const signal = res.body.signal as { kind: string; seat: number; die: string };
    expect(signal.kind).toBe('roll');
    expect(signal.seat).toBe(1);
    expect(signal.die).toBe('d6');
    // Every branch of /poll carries the full snapshots, not just the item
    // that resolved it (F4 convention) — empty here since nothing else was
    // published, but the keys must be present.
    expect(res.body.boards).toEqual([]);
    expect(res.body.requests).toEqual([]);
  });
});

describe('watching a table without a seat', () => {
  /** Host a game and open it to watchers, returning its code. */
  async function openTable(tag: string, allow = true) {
    const hostCookie = await registerAndGetCookie(tag);
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    const code = created.body.game.code as string;
    if (allow) {
      await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', hostCookie)
        .send({
          baseVersion: created.body.game.version,
          actions: [{ type: 'settings', patch: { visibility: 'public' } }],
        });
    }
    return { hostCookie, code };
  }

  it('is off by default: a stranger still gets the unknown-code 404', async () => {
    const { code } = await openTable('watch_closed_host', false);
    const strangerCookie = await registerAndGetCookie('watch_closed_stranger');
    const stranger = await request(app).get(`/api/games/${code}`).set('Cookie', strangerCookie);
    const unknown = await request(app).get('/api/games/ZZZY').set('Cookie', strangerCookie);
    expect(stranger.status).toBe(404);
    expect(stranger.body).toEqual(unknown.body);
  });

  it('serves the state to a seatless stranger once the host opens it', async () => {
    const { code } = await openTable('watch_open_host');
    const watcherCookie = await registerAndGetCookie('watch_open_watcher');
    const res = await request(app).get(`/api/games/${code}`).set('Cookie', watcherCookie);
    expect(res.status).toBe(200);
    expect(res.body.game.code).toBe(code);
    // Watching is watching: no seat was taken by reading.
    expect(res.body.game.players.length).toBe(1);
  });

  it('lets a watcher poll, so the board stays live', async () => {
    const { code } = await openTable('watch_poll_host');
    const watcherCookie = await registerAndGetCookie('watch_poll_watcher');
    const res = await request(app)
      .get(`/api/games/${code}/poll?since=-1&catchUp=1`)
      .set('Cookie', watcherCookie);
    expect(res.status).toBe(200);
  });

  it('refuses a watcher every mutation, including on an open table', async () => {
    const { code } = await openTable('watch_mutate_host');
    const watcherCookie = await registerAndGetCookie('watch_mutate_watcher');
    const state = await request(app).get(`/api/games/${code}`).set('Cookie', watcherCookie);
    const res = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', watcherCookie)
      .send({
        baseVersion: state.body.game.version,
        actions: [{ type: 'life', seat: 0, delta: -40 }],
      });
    expect(res.status).toBe(403);
  });
});

describe('the table voice link', () => {
  async function hostGame(tag: string) {
    const hostCookie = await registerAndGetCookie(tag);
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    return {
      hostCookie,
      code: created.body.game.code as string,
      version: created.body.game.version as number,
    };
  }

  function setVoice(cookie: string, code: string, version: number, voiceUrl: unknown) {
    return request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({ baseVersion: version, actions: [{ type: 'settings', patch: { voiceUrl } }] });
  }

  it('takes a Discord invite', async () => {
    const { hostCookie, code, version } = await hostGame('voice_ok');
    const res = await setVoice(hostCookie, code, version, 'https://discord.gg/example');
    expect(res.status).toBe(200);
    expect(res.body.game.voiceUrl).toBe('https://discord.gg/example');
  });

  // Discord or nothing. The link is rendered for every other seat to click,
  // so anything looser is one player handing the pod a link of their choosing.
  it('refuses anything but a discord.gg invite', async () => {
    const { hostCookie, code, version } = await hostGame('voice_scheme');
    for (const bad of [
      'javascript:alert(1)',
      'http://discord.gg/x1',
      'data:text/html,<b>x</b>',
      'https://meet.google.com/abc',
      'https://discord.gg.evil.com/abc',
      'https://discord.gg/abc?x=https://evil.com',
      'come to discord',
      `https://discord.gg/${'x'.repeat(100)}`,
      42,
    ]) {
      const res = await setVoice(hostCookie, code, version, bad);
      expect(res.status, String(bad)).toBe(400);
    }
  });

  it('clears back to nothing', async () => {
    const { hostCookie, code, version } = await hostGame('voice_clear');
    const set = await setVoice(hostCookie, code, version, 'https://discord.gg/abc');
    const cleared = await setVoice(hostCookie, code, set.body.game.version, null);
    expect(cleared.status).toBe(200);
    expect(cleared.body.game.voiceUrl).toBe(null);
  });
});

describe('Discord tables', () => {
  const GUILD = 'guild-1';
  const CATEGORY = 'cat-1';
  let channels: Array<{
    id: string;
    name: string;
    type: number;
    parent_id: string | null;
    position?: number;
  }>;
  let deleted: string[];
  let failing: boolean;
  // A running counter: ids from the list length repeat after a delete.
  let nextChannel = 1;
  const realFetch = globalThis.fetch;

  // A stand-in for the four Discord REST calls discord.ts makes; anything that
  // isn't discord.com goes to the real fetch.
  function installFakeDiscord() {
    channels = [{ id: 'other', name: 'Table ZZZZ', type: 2, parent_id: 'elsewhere' }];
    deleted = [];
    failing = false;
    process.env.DISCORD_BOT_TOKEN = 'bot-token';
    process.env.DISCORD_GUILD_ID = GUILD;
    process.env.DISCORD_TABLES_CATEGORY_ID = CATEGORY;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith('https://discord.com/api/v10')) return realFetch(input, init);
      if (failing) return new Response('down', { status: 500 });
      const path = url.slice('https://discord.com/api/v10'.length);
      const method = init?.method ?? 'GET';
      if (method === 'GET' && path === `/guilds/${GUILD}/channels`) {
        return Response.json(channels);
      }
      if (method === 'POST' && path === `/guilds/${GUILD}/channels`) {
        const body = JSON.parse(String(init!.body));
        // Discord adds a new channel at the bottom of its category.
        const ch = { id: `ch-${nextChannel++}`, position: channels.length, ...body };
        channels.push(ch);
        return Response.json(ch);
      }
      if (method === 'PATCH' && path === `/guilds/${GUILD}/channels`) {
        for (const { id, position } of JSON.parse(String(init!.body))) {
          const ch = channels.find((c) => c.id === id);
          if (ch) ch.position = position;
        }
        return new Response(null, { status: 204 });
      }
      const invite = path.match(/^\/channels\/(.+)\/invites$/);
      if (method === 'POST' && invite) return Response.json({ code: `inv-${invite[1]}` });
      const del = path.match(/^\/channels\/(.+)$/);
      if (method === 'DELETE' && del) {
        deleted.push(del[1]);
        channels = channels.filter((c) => c.id !== del[1]);
        return new Response(null, { status: 204 });
      }
      return new Response('unexpected', { status: 404 });
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.DISCORD_BOT_TOKEN;
    delete process.env.DISCORD_GUILD_ID;
    delete process.env.DISCORD_TABLES_CATEGORY_ID;
  });

  async function hostGame(tag: string) {
    const hostCookie = await registerAndGetCookie(tag);
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send({});
    return { hostCookie, code: created.body.game.code as string };
  }

  const open = (cookie: string, code: string) =>
    request(app).post(`/api/games/${code}/discord`).set('Cookie', cookie).send({});

  it('reports whether it is set up', async () => {
    const cookie = await registerAndGetCookie('dc_status');
    const off = await request(app).get('/api/games/discord').set('Cookie', cookie);
    expect(off.body).toEqual({ enabled: false });
    installFakeDiscord();
    const on = await request(app).get('/api/games/discord').set('Cookie', cookie);
    expect(on.body).toEqual({ enabled: true });
  });

  it('answers 503 when not set up', async () => {
    const { hostCookie, code } = await hostGame('dc_off');
    expect((await open(hostCookie, code)).status).toBe(503);
  });

  /** The channel a game's session row says it owns, or undefined. */
  async function channelOf(code: string) {
    const { rows } = await pool.query(
      'SELECT discord_channel_id FROM game_sessions WHERE code = $1',
      [code]
    );
    const id = rows[0]?.discord_channel_id as string | null | undefined;
    return channels.find((c) => c.id === id);
  }

  it('opens "Table 1", reuses it on a second press, and never names it by the code', async () => {
    installFakeDiscord();
    const { hostCookie, code } = await hostGame('dc_open');
    const first = await open(hostCookie, code);
    expect(first.status).toBe(200);
    expect(first.body.url).toMatch(/^https:\/\/discord\.gg\/inv-/);
    const again = await open(hostCookie, code);
    expect(again.body.url).toBe(first.body.url);
    const mine = await channelOf(code);
    expect(mine).toMatchObject({ name: 'Table 1', type: 2, parent_id: CATEGORY });
    // Every member can see every channel: the name must never give away the
    // join code (which would open a private table to the whole server).
    expect(mine!.name).not.toContain(code);
    expect(channels.filter((c) => c.parent_id === CATEGORY)).toHaveLength(1);
  });

  // Discord would list a refilled Table 2 under Table 3; the sidebar has to
  // read in number order.
  it('lists a refilled number in order, not at the bottom', async () => {
    installFakeDiscord();
    const games = [];
    for (const tag of ['dc_ord_a', 'dc_ord_b', 'dc_ord_c']) {
      const g = await hostGame(tag);
      await open(g.hostCookie, g.code);
      games.push(g);
    }
    const [, b] = games;
    await request(app).post(`/api/games/${b.code}/leave`).set('Cookie', b.hostCookie).send({});
    await vi.waitFor(() => expect(channels.some((c) => c.name === 'Table 2')).toBe(false));
    const d = await hostGame('dc_ord_d');
    await open(d.hostCookie, d.code);
    const listed = channels
      .filter((c) => c.parent_id === CATEGORY)
      .sort((x, y) => (x.position ?? 0) - (y.position ?? 0))
      .map((c) => c.name);
    expect(listed).toEqual(['Table 1', 'Table 2', 'Table 3']);
  });

  it('numbers tables from the lowest free number', async () => {
    installFakeDiscord();
    const a = await hostGame('dc_num_a');
    const b = await hostGame('dc_num_b');
    await open(a.hostCookie, a.code);
    await open(b.hostCookie, b.code);
    expect((await channelOf(a.code))?.name).toBe('Table 1');
    expect((await channelOf(b.code))?.name).toBe('Table 2');
    await request(app).post(`/api/games/${a.code}/leave`).set('Cookie', a.hostCookie).send({});
    await vi.waitFor(() => expect(channels.some((c) => c.name === 'Table 1')).toBe(false));
    const c = await hostGame('dc_num_c');
    await open(c.hostCookie, c.code);
    expect((await channelOf(c.code))?.name).toBe('Table 1');
  });

  // Two hosts pressing at once must not both take Table 1.
  it('gives two tables opened at the same moment different numbers', async () => {
    installFakeDiscord();
    const a = await hostGame('dc_race_a');
    const b = await hostGame('dc_race_b');
    await Promise.all([open(a.hostCookie, a.code), open(b.hostCookie, b.code)]);
    const names = [(await channelOf(a.code))?.name, (await channelOf(b.code))?.name].sort();
    expect(names).toEqual(['Table 1', 'Table 2']);
  });

  it('is the host’s to open, and a stranger gets the unknown-code 404', async () => {
    installFakeDiscord();
    const { code } = await hostGame('dc_host');
    const guest = await registerAndGetCookie('dc_guest');
    expect((await open(guest, code)).status).toBe(404);
    await request(app).post(`/api/games/${code}/join`).set('Cookie', guest).send({});
    expect((await open(guest, code)).status).toBe(403);
    expect(channels.some((c) => c.parent_id === CATEGORY)).toBe(false);
  });

  it('answers 502 rather than throwing when Discord is down', async () => {
    installFakeDiscord();
    failing = true;
    const { hostCookie, code } = await hostGame('dc_down');
    expect((await open(hostCookie, code)).status).toBe(502);
  });

  it('removes the channel when the table ends', async () => {
    installFakeDiscord();
    const { hostCookie, code } = await hostGame('dc_close');
    await open(hostCookie, code);
    const id = (await channelOf(code))!.id;
    await request(app).post(`/api/games/${code}/leave`).set('Cookie', hostCookie).send({});
    await vi.waitFor(() => expect(deleted).toContain(id));
  });

  // A table everyone walked away from without pressing Leave: nobody has had
  // it open for over 15 minutes, though it changed only minutes ago.
  it('closes the table of a game nobody has had open for 15 minutes', async () => {
    installFakeDiscord();
    const left = await hostGame('dc_left');
    const here = await hostGame('dc_here');
    const unknown = await hostGame('dc_unknown');
    for (const g of [left, here, unknown]) await open(g.hostCookie, g.code);
    const names = {
      left: (await channelOf(left.code))!.name,
      here: (await channelOf(here.code))!.name,
      unknown: (await channelOf(unknown.code))!.name,
    };
    const now = Date.now();
    const seen: Record<string, number | null> = {
      [left.code]: now - 20 * 60 * 1000,
      [here.code]: now - 60 * 1000,
      // After a restart nobody has been seen: the 3-hour rule decides, and
      // this game changed just now.
      [unknown.code]: null,
    };
    await sweepDiscordTables(now, (code) => seen[code] ?? null);
    const after = channels.map((c) => c.name);
    expect(after).not.toContain(names.left);
    expect(after).toContain(names.here);
    expect(after).toContain(names.unknown);
  });

  it('sweeps channels no game owns, idle ones, and the old code- and tag-named ones; nothing else', async () => {
    installFakeDiscord();
    const live = await hostGame('dc_sweep_live');
    const idle = await hostGame('dc_sweep_idle');
    await open(live.hostCookie, live.code);
    await open(idle.hostCookie, idle.code);
    const liveName = (await channelOf(live.code))!.name;
    const idleName = (await channelOf(idle.code))!.name;
    await pool.query('UPDATE game_sessions SET updated_at = $1 WHERE code = $2', [
      Date.now() - 4 * 60 * 60 * 1000,
      idle.code,
    ]);
    channels.push({ id: 'ownerless', name: 'Table 7', type: 2, parent_id: CATEGORY });
    // From before numbering: named by the join code, then by a tag.
    channels.push({ id: 'coded', name: 'Table QQQQ', type: 2, parent_id: CATEGORY });
    channels.push({ id: 'tagged', name: 'Table 48213', type: 2, parent_id: CATEGORY });
    channels.push({ id: 'lounge', name: 'Lounge', type: 2, parent_id: CATEGORY });

    const removed = await sweepDiscordTables();
    const names = channels.map((c) => c.name);
    expect(names).toContain(liveName);
    expect(names).not.toContain(idleName);
    for (const gone of ['Table 7', 'Table QQQQ', 'Table 48213']) {
      expect(names, gone).not.toContain(gone);
    }
    expect(names).toContain('Lounge');
    expect(names).toContain('Table ZZZZ');
    expect(removed).toBe(4);
  });
});

describe('table name and visibility', () => {
  async function hostGame(tag: string, body: Record<string, unknown> = {}) {
    const hostCookie = await registerAndGetCookie(tag);
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send(body);
    return {
      hostCookie,
      code: created.body.game.code as string,
      version: created.body.game.version as number,
      game: created.body.game as Record<string, unknown>,
    };
  }

  function patchSettings(cookie: string, code: string, version: number, patch: unknown) {
    return request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', cookie)
      .send({ baseVersion: version, actions: [{ type: 'settings', patch }] });
  }

  it('creates unnamed and private by default', async () => {
    const { game } = await hostGame('name_default');
    expect(game.name).toBe('');
    expect(game.visibility).toBe('private');
  });

  it('takes a name and visibility at creation', async () => {
    const { game } = await hostGame('name_create', {
      name: 'Bracket 3 chill',
      visibility: 'public',
    });
    expect(game.name).toBe('Bracket 3 chill');
    expect(game.visibility).toBe('public');
  });

  it('trims and caps a name given at creation', async () => {
    const { game } = await hostGame('name_create_cap', { name: `  ${'x'.repeat(80)}  ` });
    expect(game.name).toBe('x'.repeat(60));
  });

  it('renames and re-visibilities the table through settings', async () => {
    const { hostCookie, code, version } = await hostGame('name_settings');
    const res = await patchSettings(hostCookie, code, version, {
      name: '  Table Two  ',
      visibility: 'public',
    });
    expect(res.status).toBe(200);
    expect(res.body.game.name).toBe('Table Two');
    expect(res.body.game.visibility).toBe('public');
  });

  it('caps a settings-patch name at 60 characters', async () => {
    const { hostCookie, code, version } = await hostGame('name_settings_cap');
    const res = await patchSettings(hostCookie, code, version, { name: 'y'.repeat(80) });
    expect(res.status).toBe(200);
    expect(res.body.game.name).toBe('y'.repeat(60));
  });

  it('refuses a non-string name', async () => {
    const { hostCookie, code, version } = await hostGame('name_settings_bad');
    const res = await patchSettings(hostCookie, code, version, { name: 42 });
    expect(res.status).toBe(400);
  });

  it('refuses a visibility that is not public, friends, or private', async () => {
    const { hostCookie, code, version } = await hostGame('visibility_bad');
    const res = await patchSettings(hostCookie, code, version, { visibility: 'unlisted' });
    expect(res.status).toBe(400);
  });

  it('accepts a friends visibility, at creation and through settings', async () => {
    const created = await hostGame('visibility_friends_create', { visibility: 'friends' });
    expect(created.game.visibility).toBe('friends');
    const res = await patchSettings(created.hostCookie, created.code, created.version, {
      visibility: 'friends',
    });
    expect(res.status).toBe(200);
    expect(res.body.game.visibility).toBe('friends');
  });
});

describe('GET /api/games (room browser, E367)', () => {
  async function hostGame(tag: string, body: Record<string, unknown> = {}) {
    const hostCookie = await registerAndGetCookie(tag);
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send(body);
    return {
      hostCookie,
      code: created.body.game.code as string,
      version: created.body.game.version as number,
      game: created.body.game as Record<string, unknown>,
    };
  }

  interface Row {
    code: string;
    name: string;
    format: string;
    status: string;
    seated: number;
    max: number;
    joinable: boolean;
    visibility: 'public' | 'friends';
    bracket: { min: number; max: number } | null;
  }

  async function listGames(cookie: string): Promise<Row[]> {
    const res = await request(app).get('/api/games').set('Cookie', cookie);
    expect(res.status).toBe(200);
    return res.body.games as Row[];
  }

  it('rejects unauthenticated requests', async () => {
    const res = await request(app).get('/api/games');
    expect(res.status).toBe(401);
  });

  it('never lists a private game (default visibility)', async () => {
    await hostGame('browser_private_host', { name: 'Secret table' });
    const viewer = await registerAndGetCookie('browser_private_viewer');
    const rows = await listGames(viewer);
    expect(rows.find((g) => g.name === 'Secret table')).toBeUndefined();
  });

  it('lists a public game with the room-browser shape', async () => {
    const { code } = await hostGame('browser_public_host', {
      name: 'Bracket 3 chill',
      visibility: 'public',
      format: 'commander',
    });
    const viewer = await registerAndGetCookie('browser_public_viewer');
    const rows = await listGames(viewer);
    const row = rows.find((g) => g.code === code);
    expect(row).toMatchObject({
      code,
      name: 'Bracket 3 chill',
      format: 'commander',
      status: 'lobby',
      seated: 1,
      max: 10,
      joinable: true,
      visibility: 'public',
      // No deck seated yet at hostGame time (no hostBracket in the body), so
      // no seat has a known bracket — never a guess.
      bracket: null,
    });
    // Allowlist — nothing beyond these nine fields, in particular no
    // hostUserId/players/deck data from the underlying GameState.
    expect(Object.keys(row!).sort()).toEqual(
      [
        'bracket',
        'code',
        'format',
        'joinable',
        'max',
        'name',
        'seated',
        'status',
        'visibility',
      ].sort()
    );
  });

  it('falls back to a format-derived name when the host left it blank', async () => {
    const { code } = await hostGame('browser_unnamed_host', {
      visibility: 'public',
      format: 'pauper',
    });
    const viewer = await registerAndGetCookie('browser_unnamed_viewer');
    const rows = await listGames(viewer);
    expect(rows.find((g) => g.code === code)?.name).toBe('Pauper table');
  });

  it('excludes a finished game', async () => {
    const { hostCookie, code, version } = await hostGame('browser_finished_host', {
      name: 'Wrapped up',
      visibility: 'public',
    });
    const ended = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', hostCookie)
      .send({ baseVersion: version, actions: [{ type: 'end', winnerSeat: null }] });
    expect(ended.body.game.status).toBe('finished');
    const viewer = await registerAndGetCookie('browser_finished_viewer');
    const rows = await listGames(viewer);
    expect(rows.find((g) => g.code === code)).toBeUndefined();
  });

  it('excludes a public game that has gone stale', async () => {
    const { code } = await hostGame('browser_stale_host', {
      name: 'Gone quiet',
      visibility: 'public',
    });
    await pool.query('UPDATE game_sessions SET updated_at = $1 WHERE code = $2', [
      Date.now() - 2 * 60 * 60 * 1000,
      code,
    ]);
    const viewer = await registerAndGetCookie('browser_stale_viewer');
    const rows = await listGames(viewer);
    expect(rows.find((g) => g.code === code)).toBeUndefined();
  });

  it('marks a full lobby joinable: false but still lists it', async () => {
    const { code } = await hostGame('browser_full_host', {
      name: 'Packed table',
      visibility: 'public',
    });
    for (let i = 0; i < 9; i++) {
      const joinerCookie = await registerAndGetCookie(`browser_full_joiner_${i}`);
      const joinRes = await request(app)
        .post(`/api/games/${code}/join`)
        .set('Cookie', joinerCookie)
        .send({});
      expect(joinRes.status).toBe(200);
    }
    const viewer = await registerAndGetCookie('browser_full_viewer');
    const rows = await listGames(viewer);
    const row = rows.find((g) => g.code === code);
    expect(row).toMatchObject({ seated: 10, max: 10, joinable: false, status: 'lobby' });
  });

  it('lists an active public game as spectatable (not joinable)', async () => {
    const { hostCookie, code, version } = await hostGame('browser_active_host', {
      name: 'Underway',
      visibility: 'public',
    });
    const started = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', hostCookie)
      .send({ baseVersion: version, actions: [{ type: 'start' }] });
    expect(started.body.game.status).toBe('active');
    const viewer = await registerAndGetCookie('browser_active_viewer');
    const rows = await listGames(viewer);
    const row = rows.find((g) => g.code === code);
    expect(row).toMatchObject({ status: 'active', joinable: false });
  });
});

/**
 * Board T139 (config surfaces), Lane E — games get a Friends visibility, the
 * middle rung between `'public'` (anyone with the code) and `'private'`
 * (seats only). Visibility is monotone — Public ⊇ Friends ⊇ Private — and
 * the join code is a separate, orthogonal grant that exists at every rung
 * equally: a host who picks `'friends'` can still hand the code to a
 * stranger to seat them, exactly like `'private'` always could. `'friends'`
 * only ADDS what a friend gets without the code (discovery in the room
 * browser, spectating via GET /:code without ever having joined) — it never
 * subtracts what holding the code already grants. Every denial that DOES
 * happen (reading without the code, without being a friend) mirrors the
 * private/unknown-code stealth 404 (see `resolveGameAccess`'s doc).
 */
describe('friends visibility (games)', () => {
  async function hostGame(tag: string, body: Record<string, unknown> = {}) {
    const hostCookie = await registerAndGetCookie(tag);
    const created = await request(app).post('/api/games').set('Cookie', hostCookie).send(body);
    return {
      hostCookie,
      code: created.body.game.code as string,
      version: created.body.game.version as number,
    };
  }

  /** Mutual friend request, same auto-accept path `friends.test.ts` uses. */
  async function befriend(
    cookieA: string,
    usernameA: string,
    cookieB: string,
    usernameB: string
  ): Promise<void> {
    await request(app)
      .post('/api/friends/requests')
      .set('Cookie', cookieA)
      .send({ username: usernameB });
    const res = await request(app)
      .post('/api/friends/requests')
      .set('Cookie', cookieB)
      .send({ username: usernameA });
    expect(res.status).toBe(201);
  }

  it('lets a friend of the host view and join a friends-only game', async () => {
    const hostUsername = 'fv_view_host';
    const { hostCookie, code } = await hostGame(hostUsername, { visibility: 'friends' });
    const friendUsername = 'fv_view_friend';
    const friendCookie = await registerAndGetCookie(friendUsername);
    await befriend(hostCookie, hostUsername, friendCookie, friendUsername);

    const view = await request(app).get(`/api/games/${code}`).set('Cookie', friendCookie);
    expect(view.status).toBe(200);

    const join = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', friendCookie)
      .send({});
    expect(join.status).toBe(200);
    expect(join.body.game.players.length).toBe(2);
  });

  it('gives a non-friend the identical private/unknown-code 404 for READING without the code', async () => {
    const hostUsername = 'fv_deny_host';
    const { code } = await hostGame(hostUsername, { visibility: 'friends' });
    const strangerCookie = await registerAndGetCookie('fv_deny_stranger');

    const view = await request(app).get(`/api/games/${code}`).set('Cookie', strangerCookie);
    const unknown = await request(app).get('/api/games/ZZZW').set('Cookie', strangerCookie);
    expect(view.status).toBe(404);
    expect(view.body).toEqual(unknown.body);
  });

  // Monotone visibility: 'friends' only ADDS readers on top of 'private', it
  // never subtracts what holding the code already grants. A stranger with
  // the code joins a Friends lobby exactly as they always could a Private
  // one — the host who picked Friends can still hand the code out.
  it('still lets a non-friend holding the code join a Friends lobby, same as Private', async () => {
    const hostUsername = 'fv_join_stranger_host';
    const { code } = await hostGame(hostUsername, { visibility: 'friends' });
    const strangerCookie = await registerAndGetCookie('fv_join_stranger');

    const join = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', strangerCookie)
      .send({});
    expect(join.status).toBe(200);
    expect(join.body.game.players.length).toBe(2);
  });

  it('revokes access the moment the pair unfriends', async () => {
    const hostUsername = 'fv_revoke_host';
    const { hostCookie, code } = await hostGame(hostUsername, { visibility: 'friends' });
    const friendUsername = 'fv_revoke_friend';
    const friendCookie = await registerAndGetCookie(friendUsername);
    await befriend(hostCookie, hostUsername, friendCookie, friendUsername);

    const before = await request(app).get(`/api/games/${code}`).set('Cookie', friendCookie);
    expect(before.status).toBe(200);

    const hostRow = await pool.query<{ id: string }>('SELECT id FROM users WHERE username = $1', [
      hostUsername,
    ]);
    const unfriend = await request(app)
      .delete(`/api/friends/${hostRow.rows[0].id}`)
      .set('Cookie', friendCookie);
    expect(unfriend.status).toBe(204);

    const after = await request(app).get(`/api/games/${code}`).set('Cookie', friendCookie);
    expect(after.status).toBe(404);
  });

  it('lists a friends-only game to the host’s friend, marked friends, but not to a stranger', async () => {
    const hostUsername = 'fv_browse_host';
    const { hostCookie, code } = await hostGame(hostUsername, {
      visibility: 'friends',
      name: 'Friends game',
    });
    const friendUsername = 'fv_browse_friend';
    const friendCookie = await registerAndGetCookie(friendUsername);
    await befriend(hostCookie, hostUsername, friendCookie, friendUsername);
    const strangerCookie = await registerAndGetCookie('fv_browse_stranger');

    const friendRows = await request(app).get('/api/games').set('Cookie', friendCookie);
    const friendRow = (friendRows.body.games as Array<{ code: string; visibility: string }>).find(
      (g) => g.code === code
    );
    expect(friendRow).toMatchObject({ visibility: 'friends' });

    const strangerRows = await request(app).get('/api/games').set('Cookie', strangerCookie);
    expect(
      (strangerRows.body.games as Array<{ code: string }>).find((g) => g.code === code)
    ).toBeUndefined();
  });

  it('still keeps a private game off the browser and unaffected by friendship', async () => {
    // Friends visibility must not accidentally loosen private: a host's own
    // friend gets nothing extra from a private table.
    const hostUsername = 'fv_private_host';
    const { hostCookie, code } = await hostGame(hostUsername, { visibility: 'private' });
    const friendUsername = 'fv_private_friend';
    const friendCookie = await registerAndGetCookie(friendUsername);
    await befriend(hostCookie, hostUsername, friendCookie, friendUsername);

    // Private still lets anyone holding the code join (pre-existing, code is
    // the invite) — the friendship changes nothing about that either way.
    const join = await request(app)
      .post(`/api/games/${code}/join`)
      .set('Cookie', friendCookie)
      .send({});
    expect(join.status).toBe(200);

    const rows = await request(app).get('/api/games').set('Cookie', friendCookie);
    expect(
      (rows.body.games as Array<{ code: string }>).find((g) => g.code === code)
    ).toBeUndefined();
  });
});

// ─── Horde (board E387): the games routes guard the horde table ───────────────

describe('Horde: games routes guard the trust boundary', () => {
  const hordeSettings = {
    survivors: 2,
    life: 5,
    librarySize: 40,
    setupTurns: 0,
    reveal: { kind: 'until-nontoken' },
    bossTicks: [0.5, 1],
    safeZone: 'off',
  };

  function hordeSetupAction(overrides: Record<string, unknown> = {}) {
    return {
      type: 'horde-setup',
      hordeId: 'test-horde-1',
      level: 'casual',
      seed: 42,
      deckRev: 'rev-1',
      settings: hordeSettings,
      ...overrides,
    };
  }

  async function setupHordeTable(hostName: string, joinerNames: string[]) {
    const host = await registerAndGetCookie(hostName);
    const created = await request(app)
      .post('/api/games')
      .set('Cookie', host)
      .send({ format: 'horde' });
    const code = created.body.game.code as string;
    const joiners: string[] = [];
    for (const name of joinerNames) {
      const cookie = await registerAndGetCookie(name);
      await request(app).post(`/api/games/${code}/join`).set('Cookie', cookie).send({});
      joiners.push(cookie);
    }
    return { code, host, joiners };
  }

  /** host + joiner, horde-setup applied, game started — ready for horde-step/-done. */
  async function activeHordeTable(hostName: string, joinName: string) {
    const { code, host, joiners } = await setupHordeTable(hostName, [joinName]);
    const joiner = joiners[0];
    const afterSetup = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({ baseVersion: 1, actions: [hordeSetupAction()] });
    expect(afterSetup.status).toBe(200);
    const started = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({ baseVersion: afterSetup.body.game.version, actions: [{ type: 'start' }] });
    expect(started.status).toBe(200);
    return { code, host, joiner, version: started.body.game.version as number };
  }

  describe('permissions', () => {
    it('horde-done is own-seat only, with the same guest carve-out set-ready has', async () => {
      const { code, host, joiner, version } = await activeHordeTable(
        'horde_done_host',
        'horde_done_join'
      );
      const wrongSeat = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: version,
          actions: [{ type: 'horde-done', actorSeat: 1, done: true }],
        });
      expect(wrongSeat.status).toBe(403);
      expect(wrongSeat.body.error).toBe('Can only end your own turn.');

      const ownSeat = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({
          baseVersion: version,
          actions: [{ type: 'horde-done', actorSeat: 1, done: true }],
        });
      expect(ownSeat.status).toBe(200);

      const added = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: ownSeat.body.game.version,
          actions: [
            {
              type: 'add-player',
              player: {
                id: 'guest_horde_done',
                userId: null,
                seat: 2,
                name: 'Guest',
                deckId: null,
                deckName: null,
                commander: null,
                partner: null,
                colorIdentity: [],
                panelColorKey: null,
                life: 5,
                poison: 0,
                commanderDamage: {},
                eliminated: false,
                isHost: false,
                connected: true,
              },
            },
          ],
        });
      expect(added.status).toBe(200);
      const guestDone = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({
          baseVersion: added.body.game.version,
          actions: [{ type: 'horde-done', actorSeat: 2, done: true }],
        });
      expect(guestDone.status).toBe(200);
    });

    it('horde-setup is host only', async () => {
      const { code, host, joiners } = await setupHordeTable('horde_setup_host', [
        'horde_setup_join',
      ]);
      const nonHost = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiners[0])
        .send({ baseVersion: 1, actions: [hordeSetupAction()] });
      expect(nonHost.status).toBe(403);
      expect(nonHost.body.error).toBe('Host only.');

      const hosted = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: 1, actions: [hordeSetupAction()] });
      expect(hosted.status).toBe(200);
      expect(hosted.body.game.horde.hordeId).toBe('test-horde-1');
    });

    it('horde-step and horde-undo require actorSeat to be the caller’s own seat, no guest carve-out', async () => {
      const { code, host, joiner, version } = await activeHordeTable(
        'horde_step_host',
        'horde_step_join'
      );
      const wrongActor = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({
          baseVersion: version,
          actions: [{ type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 }],
        });
      expect(wrongActor.status).toBe(403);
      expect(wrongActor.body.error).toBe('Can only act as your own seat.');

      const ownActor = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({
          baseVersion: version,
          actions: [{ type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 1 }],
        });
      expect(ownActor.status).toBe(200);
      expect(ownActor.body.game.horde.phase).toBe('reveal');

      const wrongUndo = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: ownActor.body.game.version,
          actions: [{ type: 'horde-undo', at: 1, actorSeat: 1 }],
        });
      expect(wrongUndo.status).toBe(403);
      expect(wrongUndo.body.error).toBe('Can only act as your own seat.');

      const ownUndo = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({
          baseVersion: ownActor.body.game.version,
          actions: [{ type: 'horde-undo', at: 1, actorSeat: 1 }],
        });
      expect(ownUndo.status).toBe(200);
      expect(ownUndo.body.game.horde.phase).toBe('survivors');
    });

    it('a non-participant still gets the stealth 404 on a horde game, unchanged', async () => {
      const { code } = await setupHordeTable('horde_stealth_host', []);
      const stranger = await registerAndGetCookie('horde_stealth_stranger');
      const real = await request(app).get(`/api/games/${code}`).set('Cookie', stranger);
      const unknown = await request(app).get('/api/games/ZZZZ').set('Cookie', stranger);
      expect(real.status).toBe(404);
      expect(real.body).toEqual(unknown.body);
    });
  });

  // E445, reproduced against a live backend: the host pressed Done, the
  // joiner left mid-game, and the table sat at team turn 1 with nobody left
  // to wait on. The leave itself has to end the team turn.
  it('a survivor leaving mid-game ends a team turn everyone left had finished', async () => {
    const { code, host, joiner, version } = await activeHordeTable(
      'horde_leave_host',
      'horde_leave_join'
    );
    const done = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', host)
      .send({ baseVersion: version, actions: [{ type: 'horde-done', actorSeat: 0, done: true }] });
    expect(done.body.game.horde.phase).toBe('survivors');

    const left = await request(app).post(`/api/games/${code}/leave`).set('Cookie', joiner);
    expect(left.status).toBe(200);

    const after = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    expect(after.body.game.horde.phase).toBe('reveal');
    expect(after.body.game.horde.hordeTurn).toBe(1);
    expect(after.body.game.horde.steps).toMatchObject([{ k: 'reveal', seat: 0 }]);
  });

  describe('sanitizing horde-setup', () => {
    const badSettings = (patch: Record<string, unknown>) => ({ ...hordeSettings, ...patch });
    const cases: Array<[string, Record<string, unknown>]> = [
      ['hordeId with an uppercase/invalid char', { hordeId: 'Test_ID!' }],
      ['unknown level', { level: 'nightmare' }],
      ['seed out of range', { seed: -1 }],
      ['empty deckRev', { deckRev: '' }],
      ['settings.survivors out of range', { settings: badSettings({ survivors: 5 }) }],
      ['settings.life out of range', { settings: badSettings({ life: 0 }) }],
      ['settings.librarySize out of range', { settings: badSettings({ librarySize: 301 }) }],
      ['settings.setupTurns out of range', { settings: badSettings({ setupTurns: -1 }) }],
      ['settings.safeZone unknown', { settings: badSettings({ safeZone: 'partial' }) }],
      ['settings.bossTicks entry out of (0,1]', { settings: badSettings({ bossTicks: [1.5] }) }],
      ['settings.reveal unknown kind', { settings: badSettings({ reveal: { kind: 'unknown' } }) }],
      [
        'settings.reveal waves.perTurn out of range',
        { settings: badSettings({ reveal: { kind: 'waves', perTurn: 0 } }) },
      ],
      [
        'settings.reveal waves-pattern entry out of range',
        { settings: badSettings({ reveal: { kind: 'waves-pattern', pattern: [0] } }) },
      ],
      [
        'settings.reveal fixed.count out of range',
        { settings: badSettings({ reveal: { kind: 'fixed', count: 0 } }) },
      ],
    ];

    it.each(cases)('rejects %s with 400', async (_label, patch) => {
      const host = await registerAndGetCookie(
        `horde_bad_${Math.random().toString(36).slice(2, 8)}`
      );
      const created = await request(app)
        .post('/api/games')
        .set('Cookie', host)
        .send({ format: 'horde' });
      const code = created.body.game.code as string;
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: 0, actions: [hordeSetupAction(patch)] });
      expect(res.status).toBe(400);
    });
  });

  describe('sanitizing horde-step / horde-undo / end.coopOutcome', () => {
    it.each([
      ['negative at', { type: 'horde-step', step: { k: 'reveal' }, at: -1, actorSeat: 0 }],
      ['unknown step kind', { type: 'horde-step', step: { k: 'bogus' }, at: 0, actorSeat: 0 }],
      [
        'take.dealt out of range',
        { type: 'horde-step', step: { k: 'take', dealt: 1000 }, at: 0, actorSeat: 0 },
      ],
      [
        'damage.n out of range',
        { type: 'horde-step', step: { k: 'damage', n: -1 }, at: 0, actorSeat: 0 },
      ],
      [
        'move.cardId empty',
        {
          type: 'horde-step',
          step: { k: 'move', cardId: '', to: 'graveyard' },
          at: 0,
          actorSeat: 0,
        },
      ],
      [
        'move.to unknown zone',
        { type: 'horde-step', step: { k: 'move', cardId: 'c1', to: 'hand' }, at: 0, actorSeat: 0 },
      ],
      ['horde-undo negative at', { type: 'horde-undo', at: -1, actorSeat: 0 }],
    ])('rejects %s with 400', async (_label, action) => {
      const { code, host, version } = await activeHordeTable(
        `horde_stepbad_${Math.random().toString(36).slice(2, 8)}`,
        `horde_stepbad_join_${Math.random().toString(36).slice(2, 8)}`
      );
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: version, actions: [action] });
      expect(res.status).toBe(400);
    });

    it('keeps a damage id in the log, and drops one that is not a plain token', async () => {
      const { code, host, version } = await activeHordeTable(
        'horde_damage_id_host',
        'horde_damage_id_join'
      );
      const damage = (id: unknown, at: number) => ({
        type: 'horde-step',
        step: { k: 'damage', n: 1, id },
        at,
        actorSeat: 0,
      });
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: version,
          actions: [damage('dmg_1-a', 0), damage('x'.repeat(65), 1), damage({ a: 1 }, 2)],
        });
      expect(res.status).toBe(200);
      const ids = res.body.game.horde.steps.map((e: { id?: string }) => e.id);
      expect(ids).toEqual(['dmg_1-a', undefined, undefined]);
    });

    it('rejects a non-won/lost coopOutcome, and a well-formed one on a non-horde table', async () => {
      const { code, host, version } = await activeHordeTable(
        'horde_coop_bad_host',
        'horde_coop_bad_join'
      );
      const badValue = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: version,
          actions: [{ type: 'end', winnerSeat: null, coopOutcome: 'draw' }],
        });
      expect(badValue.status).toBe(400);

      const commanderHost = await registerAndGetCookie('horde_coop_wrongformat_host');
      const commanderGame = await request(app)
        .post('/api/games')
        .set('Cookie', commanderHost)
        .send({ format: 'commander' });
      const wrongFormat = await request(app)
        .patch(`/api/games/${commanderGame.body.game.code}`)
        .set('Cookie', commanderHost)
        .send({
          baseVersion: commanderGame.body.game.version,
          actions: [{ type: 'end', winnerSeat: null, coopOutcome: 'won' }],
        });
      expect(wrongFormat.status).toBe(400);
      expect(wrongFormat.body.error).toBe('coopOutcome is only valid for a horde table.');
    });
  });

  it('a well-formed setup and every horde-step kind are accepted end to end through PATCH', async () => {
    const { code, host, joiner, version } = await activeHordeTable(
      'horde_e2e_host',
      'horde_e2e_join'
    );
    let v = version;
    let at = 0;
    for (const step of [
      { k: 'reveal' },
      { k: 'confirm' },
      { k: 'damage', n: 3 },
      { k: 'move', cardId: 'card-123', to: 'graveyard' },
      { k: 'take', dealt: 1 },
    ]) {
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({
          baseVersion: v,
          actions: [{ type: 'horde-step', step, at, actorSeat: 1 }],
        });
      expect(res.status).toBe(200);
      v = res.body.game.version;
      at += 1;
    }
    const final = await request(app).get(`/api/games/${code}`).set('Cookie', host);
    expect(final.body.game.horde.steps).toHaveLength(5);
    expect(final.body.game.players[0].life).toBe(4);
  });

  it('a stale `at` on horde-step is a no-op 200, not an error', async () => {
    const { code, joiner, version } = await activeHordeTable(
      'horde_stale_host',
      'horde_stale_join'
    );
    const first = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: version,
        actions: [{ type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 1 }],
      });
    expect(first.status).toBe(200);
    expect(first.body.game.horde.steps).toHaveLength(1);

    const stale = await request(app)
      .patch(`/api/games/${code}`)
      .set('Cookie', joiner)
      .send({
        baseVersion: first.body.game.version,
        actions: [{ type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 1 }],
      });
    expect(stale.status).toBe(200);
    expect(stale.body.game.horde.steps).toHaveLength(1);
    expect(stale.body.game.horde.phase).toBe('reveal');
  });

  // E1037: a horde turn with nothing to attack with passes on the confirm. The
  // sanitizer keeps `pass`, and the reducer logs confirm + take 0 at once.
  describe('a passing confirm (nothing to attack)', () => {
    async function revealed(name: string) {
      const t = await activeHordeTable(`${name}_host`, `${name}_join`);
      const r = await request(app)
        .patch(`/api/games/${t.code}`)
        .set('Cookie', t.host)
        .send({
          baseVersion: t.version,
          actions: [{ type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 }],
        });
      expect(r.status).toBe(200);
      return { ...t, version: r.body.game.version as number, steps: r.body.game.horde.steps };
    }

    it('passes the turn with no combat stop, once, however many seats confirm', async () => {
      const { code, host, joiner, version, steps } = await revealed('horde_pass');
      const confirm = (actorSeat: number) => ({
        type: 'horde-step',
        step: { k: 'confirm', pass: true },
        at: 1,
        actorSeat,
      });
      const first = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({ baseVersion: version, actions: [confirm(1)] });
      expect(first.status).toBe(200);
      const horde = first.body.game.horde;
      expect(horde.phase).toBe('survivors');
      expect(horde.survivorTurn).toBe(2);
      // Append-only: the reveal already logged is untouched.
      expect(horde.steps[0]).toEqual(steps[0]);
      expect(
        horde.steps.slice(1).map((e: Record<string, unknown>) => [e.k, e.pass, e.dealt])
      ).toEqual([
        ['confirm', true, undefined],
        ['take', undefined, 0],
      ]);
      expect(first.body.game.players.map((p: { life: number }) => p.life)).toEqual([5, 5]);

      // The host confirmed the same reveal at the same moment: a version
      // conflict, and the retry against the new log is a stale no-op.
      const racing = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: version, actions: [confirm(0)] });
      expect(racing.status).toBe(409);
      const retried = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: first.body.game.version, actions: [confirm(0)] });
      expect(retried.status).toBe(200);
      expect(retried.body.game.horde.steps).toHaveLength(3);

      // One undo takes the pair back, to the reveal.
      const undone = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: retried.body.game.version,
          actions: [{ type: 'horde-undo', at: 3, actorSeat: 0 }],
        });
      expect(undone.status).toBe(200);
      expect(undone.body.game.horde.phase).toBe('reveal');
      expect(undone.body.game.horde.steps).toEqual(steps);
    });

    it.each([['yes'], [1], [false], [null]])(
      'a pass of %j is a plain confirm that stops on combat, as before',
      async (pass) => {
        const { code, host, version } = await revealed(
          `horde_passbad_${Math.random().toString(36).slice(2, 8)}`
        );
        const res = await request(app)
          .patch(`/api/games/${code}`)
          .set('Cookie', host)
          .send({
            baseVersion: version,
            actions: [{ type: 'horde-step', step: { k: 'confirm', pass }, at: 1, actorSeat: 0 }],
          });
        expect(res.status).toBe(200);
        expect(res.body.game.horde.phase).toBe('combat');
        expect(res.body.game.horde.steps[1]).not.toHaveProperty('pass');
      }
    );

    it('a pass that loses the race to a plain confirm, or arrives in combat, adds nothing', async () => {
      const { code, host, joiner, version } = await revealed('horde_passrace');
      // The host's plain confirm (an old client, or a reveal with attackers
      // on its replay) lands first: combat.
      const plain = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: version,
          actions: [{ type: 'horde-step', step: { k: 'confirm' }, at: 1, actorSeat: 0 }],
        });
      expect(plain.status).toBe(200);
      expect(plain.body.game.horde.phase).toBe('combat');

      const pass = (at: number) => ({
        type: 'horde-step',
        step: { k: 'confirm', pass: true },
        at,
        actorSeat: 1,
      });
      const racing = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({ baseVersion: version, actions: [pass(1)] });
      expect(racing.status).toBe(409);

      // Retried against the new log, at its stale `at` or at the live one:
      // either way the table stays in combat with no take logged.
      for (const at of [1, 2]) {
        const res = await request(app)
          .patch(`/api/games/${code}`)
          .set('Cookie', joiner)
          .send({ baseVersion: plain.body.game.version, actions: [pass(at)] });
        expect(res.status).toBe(200);
        expect(res.body.game.horde.phase).toBe('combat');
        expect(res.body.game.horde.steps.map((e: { k: string }) => e.k)).toEqual([
          'reveal',
          'confirm',
        ]);
        expect(res.body.game.players.map((p: { life: number }) => p.life)).toEqual([5, 5]);
      }
    });
  });

  describe('seat cap (HORDE_MAX_SEATS = 4)', () => {
    it('POST /:code/join refuses a 5th survivor with 409', async () => {
      const { code, joiners } = await setupHordeTable('horde_joincap_host', [
        'horde_joincap_j1',
        'horde_joincap_j2',
        'horde_joincap_j3',
      ]);
      expect(joiners).toHaveLength(3);
      const fifth = await registerAndGetCookie('horde_joincap_j4');
      const res = await request(app).post(`/api/games/${code}/join`).set('Cookie', fifth).send({});
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('This Horde table is full.');
    });

    it('PATCH add-player refuses a 5th seat at a full horde table with 400', async () => {
      const host = await registerAndGetCookie('horde_addcap_host');
      const created = await request(app)
        .post('/api/games')
        .set('Cookie', host)
        .send({ format: 'horde' });
      const code = created.body.game.code as string;
      let v = created.body.game.version as number;
      const guestPlayer = (seat: number) => ({
        id: `guest_addcap_${seat}`,
        userId: null,
        seat,
        name: 'Guest',
        deckId: null,
        deckName: null,
        commander: null,
        partner: null,
        colorIdentity: [],
        panelColorKey: null,
        life: 20,
        poison: 0,
        commanderDamage: {},
        eliminated: false,
        isHost: false,
        connected: true,
      });
      for (const seat of [1, 2, 3]) {
        const res = await request(app)
          .patch(`/api/games/${code}`)
          .set('Cookie', host)
          .send({ baseVersion: v, actions: [{ type: 'add-player', player: guestPlayer(seat) }] });
        expect(res.status).toBe(200);
        v = res.body.game.version;
      }
      const overCap = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: v, actions: [{ type: 'add-player', player: guestPlayer(4) }] });
      expect(overCap.status).toBe(400);
      expect(overCap.body.error).toBe('This Horde table is full.');
    });

    it('PATCH settings switching to horde with more than 4 seated is a 400', async () => {
      const host = await registerAndGetCookie('horde_fmtcap_host');
      const created = await request(app).post('/api/games').set('Cookie', host).send({});
      const code = created.body.game.code as string;
      for (let i = 0; i < 4; i++) {
        const joinerCookie = await registerAndGetCookie(`horde_fmtcap_j${i}`);
        await request(app).post(`/api/games/${code}/join`).set('Cookie', joinerCookie).send({});
      }
      const current = await request(app).get(`/api/games/${code}`).set('Cookie', host);
      expect(current.body.game.players).toHaveLength(5);
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: current.body.game.version,
          actions: [{ type: 'settings', patch: { format: 'horde' } }],
        });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('A Horde table seats at most 4.');
    });
  });

  it('the room browser row caps max/joinable at 4 for a horde table', async () => {
    const host = await registerAndGetCookie('horde_browser_host');
    await request(app)
      .post('/api/games')
      .set('Cookie', host)
      .send({ format: 'horde', visibility: 'public', name: 'Horde table' });
    const viewer = await registerAndGetCookie('horde_browser_viewer');
    const rows = await request(app).get('/api/games').set('Cookie', viewer);
    const row = (
      rows.body.games as Array<{ name: string; max: number; joinable: boolean; seated: number }>
    ).find((g) => g.name === 'Horde table');
    expect(row).toBeDefined();
    expect(row!.max).toBe(4);
    expect(row!.joinable).toBe(true);
  });

  describe('game_results write hook for a finished horde game', () => {
    async function waitForResult(sessionId: string, tries = 40): Promise<boolean> {
      for (let i = 0; i < tries; i++) {
        const r = await pool.query(`SELECT 1 FROM game_results WHERE session_id = $1`, [sessionId]);
        if ((r.rowCount ?? 0) > 0) return true;
        await new Promise((res) => setTimeout(res, 25));
      }
      return false;
    }

    it('a shared-life "take" to 0 auto-finishes the game and writes one row with coop_outcome lost', async () => {
      const { code, host, joiner, version } = await activeHordeTable(
        'horde_result_lost_host',
        'horde_result_lost_join'
      );
      const sessionId = (await request(app).get(`/api/games/${code}`).set('Cookie', host)).body.game
        .id as string;

      const reveal = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({
          baseVersion: version,
          actions: [{ type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 1 }],
        });
      const confirm = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({
          baseVersion: reveal.body.game.version,
          actions: [{ type: 'horde-step', step: { k: 'confirm' }, at: 1, actorSeat: 1 }],
        });
      const take = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', joiner)
        .send({
          baseVersion: confirm.body.game.version,
          actions: [{ type: 'horde-step', step: { k: 'take', dealt: 5 }, at: 2, actorSeat: 1 }],
        });
      expect(take.status).toBe(200);
      expect(take.body.game.status).toBe('finished');
      expect(take.body.game.coopOutcome).toBe('lost');
      expect(take.body.game.winnerSeat).toBeNull();

      expect(await waitForResult(sessionId)).toBe(true);
      const row = await pool.query(
        `SELECT winner_seat, coop_outcome, horde_id FROM game_results WHERE session_id = $1`,
        [sessionId]
      );
      expect(row.rowCount).toBe(1);
      expect(row.rows[0].winner_seat).toBeNull();
      expect(row.rows[0].coop_outcome).toBe('lost');
      expect(row.rows[0].horde_id).toBe('test-horde-1');

      // A second finishing PATCH (the reducer's own `end` no-op on an
      // already-finished game) must not insert a second row.
      const again = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: take.body.game.version,
          actions: [{ type: 'end', winnerSeat: null }],
        });
      expect(again.status).toBe(200);
      const count = await pool.query(
        `SELECT COUNT(*) AS n FROM game_results WHERE session_id = $1`,
        [sessionId]
      );
      expect(Number(count.rows[0].n)).toBe(1);
    });

    it('a rematch (reset with a new id) records its own result instead of losing it', async () => {
      // Found playing two real seats: Rematch kept the table's id, so the
      // second fight's result hit ON CONFLICT (session_id) and vanished.
      const { code, host, version } = await activeHordeTable(
        'horde_rematch_host',
        'horde_rematch_join'
      );
      const firstId = (await request(app).get(`/api/games/${code}`).set('Cookie', host)).body.game
        .id as string;
      const lost = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: version,
          actions: [{ type: 'set-life', seat: 0, value: 0, actorSeat: 0 }],
        });
      expect(lost.body.game.status).toBe('finished');
      expect(await waitForResult(firstId)).toBe(true);

      const rematchId = 'rematch_7c0f5e2a-2b1d-4f5e-9a41-3d2e8c1b0a99';
      const reset = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: lost.body.game.version, actions: [{ type: 'reset', id: rematchId }] });
      expect(reset.status).toBe(200);
      expect(reset.body.game.id).toBe(rematchId);
      const again = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: reset.body.game.version,
          actions: [hordeSetupAction(), { type: 'start' }],
        });
      expect(again.status).toBe(200);
      const lostAgain = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: again.body.game.version,
          actions: [{ type: 'set-life', seat: 0, value: 0, actorSeat: 0 }],
        });
      expect(lostAgain.body.game.status).toBe('finished');
      expect(await waitForResult(rematchId)).toBe(true);
      const rows = await pool.query(
        `SELECT session_id FROM game_results WHERE session_id = ANY($1::text[])`,
        [[firstId, rematchId]]
      );
      expect(rows.rowCount).toBe(2);
    });

    it('a reset id that is not a plain token is refused', async () => {
      const { code, host, version } = await activeHordeTable(
        'horde_resetid_host',
        'horde_resetid_join'
      );
      const bad = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: version, actions: [{ type: 'reset', id: 'no spaces/allowed' }] });
      expect(bad.status).toBe(400);
      expect(bad.body.error).toBe('Invalid game id.');
    });

    it('end with coopOutcome "won" writes one row with a null winner_seat', async () => {
      const { code, host, version } = await activeHordeTable(
        'horde_result_won_host',
        'horde_result_won_join'
      );
      const sessionId = (await request(app).get(`/api/games/${code}`).set('Cookie', host)).body.game
        .id as string;
      const ended = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({
          baseVersion: version,
          actions: [{ type: 'end', winnerSeat: null, coopOutcome: 'won' }],
        });
      expect(ended.status).toBe(200);
      expect(ended.body.game.coopOutcome).toBe('won');

      expect(await waitForResult(sessionId)).toBe(true);
      const row = await pool.query(
        `SELECT winner_seat, coop_outcome, horde_id FROM game_results WHERE session_id = $1`,
        [sessionId]
      );
      expect(row.rowCount).toBe(1);
      expect(row.rows[0].winner_seat).toBeNull();
      expect(row.rows[0].coop_outcome).toBe('won');
      expect(row.rows[0].horde_id).toBe('test-horde-1');
    });
  });
});

// E451: any seated player takes the table once the host has been away 2 minutes.
describe('host takeover (E451)', () => {
  async function table(prefix: string, joiners: number) {
    const host = await registerAndGetCookie(`${prefix}_h`);
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    const guests: string[] = [];
    for (let i = 0; i < joiners; i++) {
      const c = await registerAndGetCookie(`${prefix}_j${i}`);
      await request(app).post(`/api/games/${code}/join`).set('Cookie', c).send({});
      guests.push(c);
    }
    return { code, host, guests };
  }
  const hostColumn = async (code: string) =>
    (await pool.query('SELECT host_user_id FROM game_sessions WHERE code = $1', [code])).rows[0]
      ?.host_user_id as string;
  const away = (ms: number) => vi.setSystemTime(Date.now() + ms);

  afterEach(() => vi.useRealTimers());

  it('rejects before 2 minutes and accepts after', async () => {
    const { code, host, guests } = await table('games_tk_a', 2);
    vi.useFakeTimers({ toFake: ['Date'] });
    await request(app).get(`/api/games/${code}`).set('Cookie', host); // host seen now
    away(119_000);
    const early = await request(app).get(`/api/games/${code}/host-claim`).set('Cookie', guests[0]);
    expect(early.body.claimable).toBe(false);
    expect(
      (await request(app).post(`/api/games/${code}/claim-host`).set('Cookie', guests[0])).status
    ).toBe(403);
    away(2_000);
    const late = await request(app).get(`/api/games/${code}/host-claim`).set('Cookie', guests[0]);
    expect(late.body.claimable).toBe(true);
    const res = await request(app).post(`/api/games/${code}/claim-host`).set('Cookie', guests[1]);
    expect(res.status).toBe(200);
    const mine = res.body.game.players.find((p: { isHost: boolean }) => p.isHost);
    expect(mine.name).toBeTruthy();
    expect(res.body.game.hostUserId).not.toBeNull();
    expect(await hostColumn(code)).toBe(res.body.game.hostUserId);
    expect(res.body.game.players.filter((p: { isHost: boolean }) => p.isHost)).toHaveLength(1);
  });

  it('rejects a spectator and an unknown code', async () => {
    const { code } = await table('games_tk_s', 1);
    const stranger = await registerAndGetCookie('games_tk_s_x');
    vi.useFakeTimers({ toFake: ['Date'] });
    away(10 * 60_000);
    expect(
      (await request(app).post(`/api/games/${code}/claim-host`).set('Cookie', stranger)).status
    ).toBe(404);
    expect(
      (await request(app).get(`/api/games/${code}/host-claim`).set('Cookie', stranger)).status
    ).toBe(404);
    expect(
      (await request(app).post('/api/games/ZZZZ/claim-host').set('Cookie', stranger)).status
    ).toBe(404);
  });

  it('a host who is back (seen again) cannot be displaced', async () => {
    const { code, host, guests } = await table('games_tk_b', 1);
    vi.useFakeTimers({ toFake: ['Date'] });
    away(5 * 60_000);
    await request(app).get(`/api/games/${code}`).set('Cookie', host);
    expect(
      (await request(app).post(`/api/games/${code}/claim-host`).set('Cookie', guests[0])).status
    ).toBe(403);
  });

  it('concurrent claims resolve to exactly one host', async () => {
    const { code, guests } = await table('games_tk_c', 2);
    vi.useFakeTimers({ toFake: ['Date'] });
    away(3 * 60_000);
    const results = await Promise.all(
      guests.map((c) => request(app).post(`/api/games/${code}/claim-host`).set('Cookie', c))
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect([403, 409]).toContain(statuses[1]);
    const state = (await pool.query('SELECT state FROM game_sessions WHERE code = $1', [code]))
      .rows[0].state;
    expect(state.players.filter((p: { isHost: boolean }) => p.isHost)).toHaveLength(1);
    expect(await hostColumn(code)).toBe(state.hostUserId);
  });
});

describe('dungeon tracking and Two-Headed Giant over the wire', () => {
  async function host(tag: string, body: object = {}) {
    const cookie = await registerAndGetCookie(tag);
    const created = await request(app).post('/api/games').set('Cookie', cookie).send(body);
    return {
      cookie,
      code: created.body.game.code as string,
      version: created.body.game.version as number,
    };
  }

  const patch = (cookie: string, code: string, baseVersion: number, actions: object[]) =>
    request(app).patch(`/api/games/${code}`).set('Cookie', cookie).send({ baseVersion, actions });

  it('creates a Two-Headed Giant table', async () => {
    const cookie = await registerAndGetCookie('hg_create');
    const made = await request(app)
      .post('/api/games')
      .set('Cookie', cookie)
      .send({ format: '2hg', startingLife: 30 });
    expect(made.status).toBe(201);
    expect(made.body.game.format).toBe('2hg');
  });

  it('applies a venture server-side and rejects a room the dungeon does not have', async () => {
    const { cookie, code, version } = await host('dng_venture');
    const entered = await patch(cookie, code, version, [
      { type: 'dungeon', seat: 0, actorSeat: 0, op: 'enter', dungeon: 'undercity' },
    ]);
    expect(entered.status).toBe(200);
    expect(entered.body.game.players[0].dungeon).toEqual({
      id: 'undercity',
      room: 'Secret Entrance',
    });
    const moved = await patch(cookie, code, entered.body.game.version, [
      { type: 'dungeon', seat: 0, actorSeat: 0, op: 'room', room: 'Arena' },
    ]);
    expect(moved.body.game.players[0].dungeon.room).toBe('Arena');
    const bad = await patch(cookie, code, moved.body.game.version, [
      { type: 'dungeon', seat: 0, actorSeat: 0, op: 'room', room: 'Cave Entrance' },
    ]);
    expect(bad.status).toBe(400);
  });
});

describe('PATCH /api/games/:code online undo (E1182)', () => {
  it('accepts an undo of your own seat after someone else acted, and keeps their change', async () => {
    const host = await registerAndGetCookie('games_undo_host');
    const guest = await registerAndGetCookie('games_undo_guest');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    let game = (await request(app).post(`/api/games/${code}/join`).set('Cookie', guest).send({}))
      .body.game;
    const patch = async (cookie: string, actions: unknown[]) => {
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', cookie)
        .send({ baseVersion: game.version, actions });
      if (res.body.game) game = res.body.game;
      return res;
    };
    await patch(host, [{ type: 'start' }]);
    const anchor = game.events.at(-1).id;
    await patch(host, [{ type: 'life', seat: 0, delta: -3, actorSeat: 0 }]);
    await patch(guest, [{ type: 'life', seat: 1, delta: -5, actorSeat: 1 }]);

    // Restoring every seat is refused outright: that was the old Undo.
    const everySeat = await patch(host, [
      { type: 'set-life', seat: 0, value: 40, actorSeat: 0 },
      { type: 'set-life', seat: 1, value: 40, actorSeat: 1 },
    ]);
    expect(everySeat.status).toBe(403);

    // What `popUndo` sends: the amount the action moved, on the acted seat.
    const res = await patch(host, [
      { type: 'life', seat: 0, delta: 3, actorSeat: 0, undoOf: anchor, ts: 123 },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.game.players.map((p: { life: number }) => p.life)).toEqual([40, 35]);
    const lives = res.body.game.events.filter((e: { kind: string }) => e.kind === 'life');
    expect(lives.map((e: { undone?: true }) => !!e.undone)).toEqual([true, false, false]);
    expect(lives.at(-1)).toMatchObject({ undo: true, ts: 123 });
  });

  it('applies an action once, however often it is sent', async () => {
    const host = await registerAndGetCookie('games_resend_host');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    let game = created.body.game;
    const patch = async (actions: unknown[]) => {
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: game.version, actions });
      if (res.body.game) game = res.body.game;
      return res;
    };
    await patch([{ type: 'start' }]);
    const undo = { type: 'life', seat: 0, delta: 5, actorSeat: 0, clientId: 'u1:life:0' };
    expect((await patch([undo])).body.game.players[0].life).toBe(45);
    const version = game.version;
    const again = await patch([undo]);
    expect(again.status).toBe(200);
    expect(again.body.game.players[0].life).toBe(45);
    expect(again.body.game.version).toBe(version);
  });
});

describe('PATCH /api/games/:code amounts and 2HG (E1183)', () => {
  it('takes only bounded integers', async () => {
    const host = await registerAndGetCookie('games_amounts_host');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const { code, version } = created.body.game;
    const send = (action: unknown) =>
      request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: version, actions: [action] });
    for (const bad of [0.5, 1e21, -1_000_001, '3']) {
      for (const action of [
        { type: 'life', seat: 0, delta: bad, actorSeat: 0 },
        { type: 'set-life', seat: 0, value: bad, actorSeat: 0 },
        { type: 'poison', seat: 0, delta: bad, actorSeat: 0 },
        { type: 'cmd-dmg', seat: 0, fromSeat: 0, delta: bad, actorSeat: 0 },
        { type: 'counter', seat: 0, name: 'Energy', delta: bad, actorSeat: 0 },
      ]) {
        expect((await send(action)).status, JSON.stringify(action)).toBe(400);
      }
    }
    // The keypad's four digits are well inside the bound.
    expect((await send({ type: 'set-life', seat: 0, value: 9999, actorSeat: 0 })).status).toBe(200);
  });

  it('bounds a starting life change, and ends a game on the server’s clock', async () => {
    const host = await registerAndGetCookie('games_endedat_host');
    const created = await request(app).post('/api/games').set('Cookie', host).send({});
    const code = created.body.game.code as string;
    let game = created.body.game;
    const patch = async (action: unknown) => {
      const res = await request(app)
        .patch(`/api/games/${code}`)
        .set('Cookie', host)
        .send({ baseVersion: game.version, actions: [action] });
      if (res.body.game) game = res.body.game;
      return res;
    };
    const settings = (startingLife: number) => ({ type: 'settings', patch: { startingLife } });
    expect((await patch(settings(1e21))).status).toBe(400);
    expect((await patch(settings(30))).status).toBe(200);
    await patch({ type: 'start' });
    const before = Date.now();
    await patch({ type: 'end', winnerSeat: 0, ts: 4_000_000_000_000 });
    expect(game.status).toBe('finished');
    expect(game.endedAt).toBeGreaterThanOrEqual(before);
    expect(game.endedAt).toBeLessThanOrEqual(Date.now());

    // Only the PATCH that ends the game sets it.
    const endedAt = game.endedAt;
    await new Promise((done) => setTimeout(done, 5));
    const later = await patch({ type: 'note', actorSeat: 0, message: 'gg' });
    expect(later.status).toBe(200);
    expect(game.version).toBeGreaterThan(0);
    expect(game.endedAt).toBe(endedAt);
  });
});
