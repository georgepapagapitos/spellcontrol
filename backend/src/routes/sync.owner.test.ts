/**
 * The owner check on routes that take device-held account data (E1126).
 *
 * A tab that still holds account A's rows can fire a request after another tab
 * signed in as B. The cookie says B, so a cookie-only server accepts A's rows
 * into B's account. The client names the account it is acting for in
 * `X-SpellControl-Owner`; a mismatch is 412 `owner_mismatch`, nothing is
 * written, and no rev is allocated. A request with no header is accepted as it
 * always was (tabs on an older bundle, and a guest's queue promoted at sign-in).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { Pool } from 'pg';
import { createTestEnv, extractSessionCookie } from '../test-helpers';
import { OWNER_HEADER, OWNER_MISMATCH_CODE } from '../owner-guard';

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

async function makeUser(
  username: string
): Promise<{ cookie: string; id: string; username: string }> {
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'correct horse battery', email: `${username}@example.test` });
  expect(reg.status).toBe(201);
  const r = await pool.query<{ id: string }>(`SELECT id FROM users WHERE username = $1`, [
    username,
  ]);
  return {
    cookie: extractSessionCookie(reg.headers['set-cookie'])!,
    id: r.rows[0].id,
    username,
  };
}

async function revSeq(): Promise<string> {
  const r = await pool.query<{ last_value: string; is_called: boolean }>(
    `SELECT last_value, is_called FROM user_data_rev_seq`
  );
  return `${r.rows[0].last_value}:${r.rows[0].is_called}`;
}

const rowCount = async (userId: string) =>
  Number(
    (await pool.query(`SELECT count(*) FROM user_binders WHERE user_id = $1`, [userId])).rows[0]
      .count
  );

const count = async (sql: string, args: unknown[]) =>
  Number((await pool.query(sql, args)).rows[0].count);

const upsert = { upserts: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1', name: 'A binder' } }] };

describe('owner check on /api/sync', () => {
  it('the header name is the one the client sends (read from the client source)', () => {
    const client = readFileSync(
      join(__dirname, '../../../frontend/src/lib/sync/owner-header.ts'),
      'utf8'
    );
    const sent = /export const OWNER_HEADER = '([^']+)'/.exec(client)?.[1];
    expect(sent).toBeDefined();
    expect(sent!.toLowerCase()).toBe(OWNER_HEADER);
  });

  it('POST naming another account is 412 owner_mismatch, writes nothing and allocates no rev', async () => {
    const a = await makeUser('own_post_a');
    const b = await makeUser('own_post_b');
    const before = await revSeq();
    const res = await request(app)
      .post('/api/sync')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id)
      .send(upsert);
    expect(res.status).toBe(412);
    expect(res.body.code).toBe(OWNER_MISMATCH_CODE);
    expect(await rowCount(b.id)).toBe(0);
    expect(await rowCount(a.id)).toBe(0);
    expect(await revSeq()).toBe(before);
  });

  it('GET naming another account is 412 and returns no rows, even B has some', async () => {
    const a = await makeUser('own_get_a');
    const b = await makeUser('own_get_b');
    await request(app).post('/api/sync').set('Cookie', b.cookie).send(upsert).expect(200);
    const res = await request(app)
      .get('/api/sync?since=0')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id);
    expect(res.status).toBe(412);
    expect(res.body.code).toBe(OWNER_MISMATCH_CODE);
    expect(res.body.rows).toBeUndefined();
    expect(res.body.cursor).toBeUndefined();
  });

  it('clear-collection naming another account is 412 and tombstones nothing', async () => {
    const a = await makeUser('own_clear_a');
    const b = await makeUser('own_clear_b');
    await request(app)
      .post('/api/sync')
      .set('Cookie', b.cookie)
      .send({ upserts: [{ kind: 'list', id: 'l-1', data: { id: 'l-1' } }] })
      .expect(200);
    const before = await revSeq();
    const res = await request(app)
      .post('/api/sync/clear-collection')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id);
    expect(res.status).toBe(412);
    expect(res.body.code).toBe(OWNER_MISMATCH_CODE);
    expect(await revSeq()).toBe(before);
    const live = await pool.query(
      `SELECT count(*) FROM user_lists WHERE user_id = $1 AND deleted_at IS NULL`,
      [b.id]
    );
    expect(Number(live.rows[0].count)).toBe(1);
  });

  it('a matching owner is accepted on POST and GET', async () => {
    const a = await makeUser('own_match_a');
    const post = await request(app)
      .post('/api/sync')
      .set('Cookie', a.cookie)
      .set(OWNER_HEADER, a.id)
      .send(upsert);
    expect(post.status).toBe(200);
    const get = await request(app)
      .get('/api/sync?since=0')
      .set('Cookie', a.cookie)
      .set(OWNER_HEADER, a.id);
    expect(get.status).toBe(200);
    expect(get.body.rows).toHaveLength(1);
  });

  it('no header is accepted exactly as before (old bundles, guest promotion)', async () => {
    const a = await makeUser('own_none_a');
    const post = await request(app).post('/api/sync').set('Cookie', a.cookie).send(upsert);
    expect(post.status).toBe(200);
    const get = await request(app).get('/api/sync?since=0').set('Cookie', a.cookie);
    expect(get.status).toBe(200);
    expect(get.body.rows).toHaveLength(1);
    // An empty header is "none" too, not a mismatch.
    const empty = await request(app)
      .get('/api/sync?since=0')
      .set('Cookie', a.cookie)
      .set(OWNER_HEADER, '');
    expect(empty.status).toBe(200);
  });

  it('a mismatch is not a 401 or a 413: the code is the only thing that says owner_mismatch', async () => {
    const a = await makeUser('own_code_a');
    const b = await makeUser('own_code_b');
    const res = await request(app).get('/api/sync').set('Cookie', b.cookie).set(OWNER_HEADER, a.id);
    expect([401, 413]).not.toContain(res.status);
    // No cookie still answers 401 first, whatever the header says.
    const anon = await request(app).get('/api/sync').set(OWNER_HEADER, a.id);
    expect(anon.status).toBe(401);
    expect(anon.body.code).toBeUndefined();
  });
});

/** A finished local game, valid as the client posts it (see game-results.local.test.ts). */
function localGame(id: string) {
  const endedAt = 20_000;
  return {
    id,
    code: '',
    mode: 'local',
    status: 'finished',
    hostUserId: null,
    format: 'commander',
    startingLife: 40,
    commanderDamageEnabled: true,
    poisonEnabled: false,
    layout: 'pod',
    tapOrientation: 'horizontal',
    activeSeat: null,
    startingSeat: 0,
    designations: { monarch: null, initiative: null },
    players: [0, 1].map((i) => ({
      id: `local_${i}`,
      userId: null,
      seat: i,
      name: `P${i}`,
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
      isHost: i === 0,
      connected: true,
    })),
    events: [
      { id: 'e1', ts: 1000, kind: 'start', actorSeat: null, targetSeat: null },
      { id: 'e2', ts: endedAt, kind: 'end', actorSeat: null, targetSeat: 0 },
    ],
    winnerSeat: 0,
    createdAt: 1000,
    updatedAt: endedAt,
    startedAt: 1000,
    endedAt,
    version: 3,
  };
}

describe('owner check on POST /api/game-results', () => {
  it('a valid game posted under another account is refused and recorded nowhere', async () => {
    const a = await makeUser('own_game_a');
    const b = await makeUser('own_game_b');
    const game = localGame('game_stale_tab');
    const res = await request(app)
      .post('/api/game-results')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id)
      .send({ game });
    expect(res.status).toBe(412);
    expect(res.body.code).toBe(OWNER_MISMATCH_CODE);
    const rows = () => count(`SELECT count(*) FROM game_results WHERE session_id = $1`, [game.id]);
    expect(await rows()).toBe(0);
    // The same body with no header is recorded, so the zero above is the guard's doing.
    const bare = await request(app)
      .post('/api/game-results')
      .set('Cookie', b.cookie)
      .send({ game });
    expect(bare.status).toBe(201);
    expect(await rows()).toBe(1);
  });

  it('a matching owner is recorded', async () => {
    const a = await makeUser('own_game_ok');
    const res = await request(app)
      .post('/api/game-results')
      .set('Cookie', a.cookie)
      .set(OWNER_HEADER, a.id)
      .send({ game: localGame('game_named_owner') });
    expect(res.status).toBe(201);
  });
});

describe('owner check on the AI posts that carry a device-held deck or consent', () => {
  it('opt-in, deck-review and deck-refine naming another account are refused; the opt-in is not flipped', async () => {
    // The AI routes answer 404 unless a key is set and the feature is public.
    const prior = { key: process.env.ANTHROPIC_API_KEY, pub: process.env.AI_PUBLIC };
    process.env.ANTHROPIC_API_KEY = 'test-key';
    process.env.AI_PUBLIC = '1';
    try {
      const a = await makeUser('own_ai_a');
      const b = await makeUser('own_ai_b');
      for (const path of ['/api/ai/opt-in', '/api/ai/deck-review', '/api/ai/deck-refine']) {
        const res = await request(app)
          .post(path)
          .set('Cookie', b.cookie)
          .set(OWNER_HEADER, a.id)
          .send({ enabled: true });
        expect([path, res.status, res.body]).toEqual([
          path,
          412,
          expect.objectContaining({ code: OWNER_MISMATCH_CODE }),
        ]);
      }
      const row = await pool.query(`SELECT ai_opt_in FROM users WHERE id = $1`, [b.id]);
      expect(row.rows[0].ai_opt_in).toBe(false);
      const ok = await request(app)
        .post('/api/ai/opt-in')
        .set('Cookie', b.cookie)
        .set(OWNER_HEADER, b.id)
        .send({ enabled: true });
      expect(ok.status).toBe(200);
    } finally {
      if (prior.key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prior.key;
      if (prior.pub === undefined) delete process.env.AI_PUBLIC;
      else process.env.AI_PUBLIC = prior.pub;
    }
  });
});

// ── The writes a stale tab would make as the wrong account ───────────────────
// A tab showing account A, with account B's cookie. Each case refuses before
// the handler, so nothing of B's changes; a request naming B (or naming no one)
// still goes through, which is what keeps old bundles and sign-in flows working.

const HASH = 'a'.repeat(64);
const VOTE = {
  deckId: 'deck-1',
  deckHash: HASH,
  estimatorVersion: 1,
  estimatedBracket: 2,
  signals: { softScore: 30, hardFloors: [], breakdown: { gameChangerCount: 0 } },
  statedBracket: 3,
  vote: 'disagree',
  note: 'We play it at 3.',
};
const SOL_RING = {
  oracleId: 'oracle-sol-ring',
  name: 'Sol Ring',
  quantity: 1,
  copies: [{ scryfallId: 'scry-sol-ring-c21', finish: 'nonfoil', condition: 'NM' }],
};
const RHYSTIC = { oracleId: 'oracle-rhystic', name: 'Rhystic Study', quantity: 1, copies: [] };

async function befriend(
  a: { cookie: string; username: string },
  b: { cookie: string; username: string }
): Promise<void> {
  await request(app)
    .post('/api/friends/requests')
    .set('Cookie', a.cookie)
    .send({ username: b.username });
  const auto = await request(app)
    .post('/api/friends/requests')
    .set('Cookie', b.cookie)
    .send({ username: a.username });
  expect(auto.body.friendStatus).toBe('friends');
}

async function userRow(id: string) {
  const r = await pool.query(
    `SELECT username, display_name, notify_email, collection_visibility FROM users WHERE id = $1`,
    [id]
  );
  return r.rows[0] as
    | {
        username: string;
        display_name: string | null;
        notify_email: boolean;
        collection_visibility: string;
      }
    | undefined;
}

describe('owner check on the other writes for the account', () => {
  it('a bracket vote for another account is refused and stores nothing', async () => {
    const a = await makeUser('own_vote_a');
    const b = await makeUser('own_vote_b');
    const res = await request(app)
      .put('/api/bracket-votes')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id)
      .send(VOTE);
    expect(res.status).toBe(412);
    expect(res.body.code).toBe(OWNER_MISMATCH_CODE);
    expect(await count(`SELECT count(*) FROM bracket_votes WHERE user_id = $1`, [b.id])).toBe(0);
    // Naming the right account, or no one, records the vote.
    const named = await request(app)
      .put('/api/bracket-votes')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, b.id)
      .send(VOTE);
    expect(named.status).toBe(200);
    const bare = await request(app).put('/api/bracket-votes').set('Cookie', b.cookie).send(VOTE);
    expect(bare.status).toBe(200);
  });

  it('a trade offer and a counter composed for another account are refused', async () => {
    const a = await makeUser('own_trade_a');
    const b = await makeUser('own_trade_b');
    await befriend(b, a);
    const offer = { recipientId: a.id, give: [SOL_RING], receive: [RHYSTIC] };
    const refused = await request(app)
      .post('/api/trades')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id)
      .send(offer);
    expect(refused.status).toBe(412);
    expect(refused.body.code).toBe(OWNER_MISMATCH_CODE);
    const trades = () => count(`SELECT count(*) FROM trade_offers WHERE proposer_id = $1`, [b.id]);
    expect(await trades()).toBe(0);
    const made = await request(app)
      .post('/api/trades')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, b.id)
      .send(offer);
    expect(made.status).toBe(201);
    expect(await trades()).toBe(1);

    // A counter from a tab showing someone else leaves the original standing.
    const counter = await request(app)
      .post(`/api/trades/${made.body.offer.id}/counter`)
      .set('Cookie', a.cookie)
      .set(OWNER_HEADER, b.id)
      .send({ give: [RHYSTIC], receive: [SOL_RING] });
    expect(counter.status).toBe(412);
    const status = await pool.query(`SELECT status FROM trade_offers WHERE id = $1`, [
      made.body.offer.id,
    ]);
    expect(status.rows[0].status).toBe('proposed');
  });

  it('a collection share link is not minted for another account', async () => {
    const a = await makeUser('own_share_a');
    const b = await makeUser('own_share_b');
    const res = await request(app)
      .post('/api/shares')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id)
      .send({ kind: 'collection', audience: 'link' });
    expect(res.status).toBe(412);
    const shares = () => count(`SELECT count(*) FROM shares WHERE user_id = $1`, [b.id]);
    expect(await shares()).toBe(0);
    const own = await request(app)
      .post('/api/shares')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, b.id)
      .send({ kind: 'collection', audience: 'link' });
    expect(own.status).toBe(201);
    expect(await shares()).toBe(1);
  });

  it('account settings for another account change nothing', async () => {
    const a = await makeUser('own_set_a');
    const b = await makeUser('own_set_b');
    const before = await userRow(b.id);
    const attempts: Array<[string, string, object]> = [
      ['patch', '/api/auth/me/collection-visibility', { visibility: 'private' }],
      ['patch', '/api/auth/me/notify-email', { enabled: false }],
      ['patch', '/api/auth/profile', { displayName: 'Mallory' }],
      ['patch', '/api/auth/me/username', { username: 'own_set_renamed' }],
      ['post', '/api/auth/me/password', { currentPassword: 'x', newPassword: 'y'.repeat(12) }],
      ['delete', '/api/auth/me', {}],
    ];
    for (const [method, path, body] of attempts) {
      const res = await (request(app) as unknown as Record<string, (p: string) => request.Test>)
        [method](path)
        .set('Cookie', b.cookie)
        .set(OWNER_HEADER, a.id)
        .send(body);
      expect([path, res.status, res.body.code]).toEqual([path, 412, OWNER_MISMATCH_CODE]);
    }
    expect(await userRow(b.id)).toEqual(before);
    // Still signed in as B, and the account still exists.
    const me = await request(app).get('/api/auth/me').set('Cookie', b.cookie);
    expect(me.status).toBe(200);
  });

  it('a legitimate username change still works with the owner named, and mints the new cookie', async () => {
    const a = await makeUser('own_rename_a');
    const res = await request(app)
      .patch('/api/auth/me/username')
      .set('Cookie', a.cookie)
      .set(OWNER_HEADER, a.id)
      .send({ username: 'own_rename_new' });
    expect(res.status).toBe(200);
    expect(res.body.user.username).toBe('own_rename_new');
    // The session id is the same account's, so the next request naming it passes.
    const cookie = extractSessionCookie(res.headers['set-cookie']) ?? a.cookie;
    const next = await request(app)
      .patch('/api/auth/me/notify-email')
      .set('Cookie', cookie)
      .set(OWNER_HEADER, a.id)
      .send({ enabled: false });
    expect(next.status).toBe(200);
  });

  it('account settings with the owner named, or no header, are accepted', async () => {
    const a = await makeUser('own_ok_a');
    const named = await request(app)
      .patch('/api/auth/me/collection-visibility')
      .set('Cookie', a.cookie)
      .set(OWNER_HEADER, a.id)
      .send({ visibility: 'friends' });
    expect(named.status).toBe(200);
    const bare = await request(app)
      .patch('/api/auth/me/collection-visibility')
      .set('Cookie', a.cookie)
      .send({ visibility: 'private' });
    expect(bare.status).toBe(200);
    expect((await userRow(a.id))?.collection_visibility).toBe('private');
  });

  it('DELETE /api/auth/me deletes the account when the owner matches', async () => {
    const a = await makeUser('own_del_a');
    const res = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', a.cookie)
      .set(OWNER_HEADER, a.id);
    expect(res.status).toBe(200);
    expect(await userRow(a.id)).toBeUndefined();
  });

  it('the other account writes (friends, pods, follows, publish, discover, game nights, games, results, inbox) are refused', async () => {
    const a = await makeUser('own_misc_a');
    const b = await makeUser('own_misc_b');
    const attempts: Array<[string, string]> = [
      ['post', '/api/friends/requests'],
      ['post', '/api/pods'],
      ['post', `/api/follows/${a.username}`],
      ['post', '/api/publications/decks/d-1'],
      ['post', '/api/discover/decks/some-deck/like'],
      ['post', '/api/game-nights'],
      ['post', '/api/games'],
      ['put', '/api/game-results/g-1/hidden'],
      ['post', '/api/users/me/inbox-seen'],
    ];
    for (const [method, path] of attempts) {
      const res = await (request(app) as unknown as Record<string, (p: string) => request.Test>)
        [method](path)
        .set('Cookie', b.cookie)
        .set(OWNER_HEADER, a.id)
        .send({});
      expect([path, res.status, res.body.code]).toEqual([path, 412, OWNER_MISMATCH_CODE]);
    }
  });
});

// ── Guest promotion, and the writes that serve guests too ────────────────────

describe('owner check on the guest merge at sign-in (daily results)', () => {
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const results = { results: [{ date: yesterday, solved: true, guesses: 3 }] };
  const saved = (id: string) =>
    count(`SELECT count(*) FROM daily_results WHERE user_id = $1`, [id]);

  it('a guest who has not settled sends no header and the merge succeeds; naming the account does too', async () => {
    const a = await makeUser('own_daily_a');
    const bare = await request(app)
      .post('/api/daily/results')
      .set('Cookie', a.cookie)
      .send(results);
    expect(bare.status).toBe(200);
    expect(bare.body).toEqual({ saved: 1 });
    const b = await makeUser('own_daily_b');
    const named = await request(app)
      .post('/api/daily/results')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, b.id)
      .send(results);
    expect(named.status).toBe(200);
    expect(await saved(b.id)).toBe(1);
  });

  it("a stale tab's results are refused and saved nowhere", async () => {
    const a = await makeUser('own_daily_stale_a');
    const b = await makeUser('own_daily_stale_b');
    const res = await request(app)
      .post('/api/daily/results')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id)
      .send(results);
    expect(res.status).toBe(412);
    expect(await saved(b.id)).toBe(0);
  });
});

describe('owner check on writes that serve guests too (optionalOwner)', () => {
  async function night(host: { cookie: string }) {
    const res = await request(app)
      .post('/api/game-nights')
      .set('Cookie', host.cookie)
      .send({ title: 'Owner night', startsAt: Date.now() + 7 * 86_400_000 });
    expect(res.status).toBe(201);
    return { id: res.body.night.id as string, token: res.body.night.token as string };
  }
  const rsvps = (nightId: string) =>
    count(`SELECT count(*) FROM game_night_rsvps WHERE night_id = $1`, [nightId]);

  it('a guest with a stale header RSVPs as a guest', async () => {
    const host = await makeUser('own_night_host');
    const stale = await makeUser('own_night_stale');
    const { id, token } = await night(host);
    const before = await rsvps(id);
    const res = await request(app)
      .post(`/api/game-nights/public/${token}/rsvp`)
      .set(OWNER_HEADER, stale.id)
      .send({ status: 'going', displayName: 'Guesty' });
    expect(res.status).toBeLessThan(300);
    expect(await rsvps(id)).toBe(before + 1);
  });

  it('a signed-in mismatch is refused with nothing written; a match or no header RSVPs', async () => {
    const host = await makeUser('own_night_host2');
    const a = await makeUser('own_night_a');
    const b = await makeUser('own_night_b');
    const { id, token } = await night(host);
    const before = await rsvps(id);
    const refused = await request(app)
      .post(`/api/game-nights/public/${token}/rsvp`)
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id)
      .send({ status: 'going' });
    expect(refused.status).toBe(412);
    expect(refused.body.code).toBe(OWNER_MISMATCH_CODE);
    expect(await rsvps(id)).toBe(before);
    for (const path of ['votes', 'options']) {
      const res = await request(app)
        .post(`/api/game-nights/public/${token}/${path}`)
        .set('Cookie', b.cookie)
        .set(OWNER_HEADER, a.id)
        .send({});
      expect([path, res.status, res.body.code]).toEqual([path, 412, OWNER_MISMATCH_CODE]);
    }
    const named = await request(app)
      .post(`/api/game-nights/public/${token}/rsvp`)
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, b.id)
      .send({ status: 'going' });
    expect(named.status).toBeLessThan(300);
    const bare = await request(app)
      .post(`/api/game-nights/public/${token}/rsvp`)
      .set('Cookie', a.cookie)
      .send({ status: 'going' });
    expect(bare.status).toBeLessThan(300);
    expect(await rsvps(id)).toBe(before + 2);
  });

  it('reports, daily play and public feedback: a guest passes, a signed-in mismatch is refused', async () => {
    const a = await makeUser('own_opt_a');
    const b = await makeUser('own_opt_b');
    const paths: Array<[string, object]> = [
      ['/api/reports', { kind: 'bogus', targetId: 'x', reason: 'x' }],
      ['/api/daily/play', {}],
      ['/api/feedback/public/no-such-token', { text: 'hi' }],
    ];
    for (const [path, body] of paths) {
      const guest = await request(app).post(path).set(OWNER_HEADER, a.id).send(body);
      expect([path, guest.status === 412]).toEqual([path, false]);
      const refused = await request(app)
        .post(path)
        .set('Cookie', b.cookie)
        .set(OWNER_HEADER, a.id)
        .send(body);
      expect([path, refused.status, refused.body.code]).toEqual([path, 412, OWNER_MISMATCH_CODE]);
      const matched = await request(app)
        .post(path)
        .set('Cookie', b.cookie)
        .set(OWNER_HEADER, b.id)
        .send(body);
      expect([path, matched.status === 412]).toEqual([path, false]);
      const bare = await request(app).post(path).set('Cookie', b.cookie).send(body);
      expect([path, bare.status === 412]).toEqual([path, false]);
    }
  });
});
