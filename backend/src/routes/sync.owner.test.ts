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

async function makeUser(username: string): Promise<{ cookie: string; id: string }> {
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'correct horse battery', email: `${username}@example.test` });
  expect(reg.status).toBe(201);
  const r = await pool.query<{ id: string }>(`SELECT id FROM users WHERE username = $1`, [
    username,
  ]);
  return { cookie: extractSessionCookie(reg.headers['set-cookie'])!, id: r.rows[0].id };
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

const upsert = { upserts: [{ kind: 'binder', id: 'b-1', data: { id: 'b-1', name: 'A binder' } }] };

describe('owner check on /api/sync', () => {
  it('the header name is the one the client sends (frontend lib/sync/owner-header.ts)', () => {
    expect(OWNER_HEADER).toBe('x-spellcontrol-owner');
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

describe('owner check on POST /api/game-results', () => {
  it('a game posted under another account is refused before it is read', async () => {
    const a = await makeUser('own_game_a');
    const b = await makeUser('own_game_b');
    const res = await request(app)
      .post('/api/game-results')
      .set('Cookie', b.cookie)
      .set(OWNER_HEADER, a.id)
      .send({ game: { id: 'game_stale_tab' } });
    expect(res.status).toBe(412);
    expect(res.body.code).toBe(OWNER_MISMATCH_CODE);
    const stored = await pool.query(`SELECT 1 FROM game_results WHERE session_id = $1`, [
      'game_stale_tab',
    ]);
    expect(stored.rowCount).toBe(0);
  });

  it('a matching or absent owner reaches the handler (validation answers, not the guard)', async () => {
    const a = await makeUser('own_game_ok');
    const withOwner = await request(app)
      .post('/api/game-results')
      .set('Cookie', a.cookie)
      .set(OWNER_HEADER, a.id)
      .send({});
    const without = await request(app).post('/api/game-results').set('Cookie', a.cookie).send({});
    expect(withOwner.status).toBe(without.status);
    expect(withOwner.status).not.toBe(412);
    expect(withOwner.body.code).toBeUndefined();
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
