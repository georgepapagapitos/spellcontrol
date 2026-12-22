/**
 * A pull page is bounded by bytes as well as rows (E1171): deck rows are
 * hundreds of KB, so a row limit alone put a whole account in one response.
 * Cutting a page must not skip or repeat a row.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { Pool } from 'pg';
import { createTestEnv, extractSessionCookie } from '../test-helpers';

let app: Server;
let pool: Pool;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const env = await createTestEnv();
  app = env.app;
  pool = env.pool;
  cleanup = env.cleanup;
  // About three of the decks below.
  vi.stubEnv('SYNC_PAGE_CAP_BYTES', '10000');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (cleanup) await cleanup();
});

interface Page {
  rows: Array<{ kind: string; id: string; data: unknown; rev: number; deletedAt: number | null }>;
  cursor: number;
  hasMore: boolean;
  counts?: Record<string, number>;
}

async function register(username: string): Promise<string> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'correct horse battery', email: `${username}@example.test` });
  return extractSessionCookie(res.headers['set-cookie'])!;
}

async function pull(cookie: string, since = 0, query = '', capped = true): Promise<Page> {
  const res = await request(app)
    .get(`/api/sync?since=${since}${capped ? '&capped=1' : ''}${query}`)
    .set('Cookie', cookie)
    .expect(200);
  return res.body as Page;
}

async function drain(cookie: string, since = 0, query = ''): Promise<Page[]> {
  const pages: Page[] = [];
  for (;;) {
    const page = await pull(cookie, since, query);
    pages.push(page);
    if (!page.hasMore) return pages;
    expect(page.cursor).toBeGreaterThan(since);
    since = page.cursor;
  }
}

/** Random, so Postgres can't compress it: stored size is close to `bytes`. */
const blob = (bytes: number) => ({ blob: randomBytes(bytes).toString('base64').slice(0, bytes) });

async function push(cookie: string, body: object): Promise<void> {
  await request(app).post('/api/sync').set('Cookie', cookie).send(body).expect(200);
}

const deck = (id: string, bytes = 3000) => ({ kind: 'deck', id, data: blob(bytes) });
const keys = (pages: Page[]) => pages.flatMap((p) => p.rows.map((r) => `${r.kind}:${r.id}`));

describe('GET /api/sync byte cap', () => {
  it('splits a pull into pages that add up to the whole set, counts on the last', async () => {
    const cookie = await register('pages');
    const ids = Array.from({ length: 10 }, (_, i) => `d${i}`);
    for (const id of ids) await push(cookie, { upserts: [deck(id)] });
    await push(cookie, { upserts: [{ kind: 'binder', id: 'b1', data: { name: 'b' } }] });
    await push(cookie, { deletions: [{ kind: 'deck', id: 'd4' }] });

    const pages = await drain(cookie);

    expect(pages.length).toBeGreaterThan(2);
    const revs = pages.flatMap((p) => p.rows.map((r) => r.rev));
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
    expect(keys(pages).sort()).toEqual([...ids.map((id) => `deck:${id}`), 'binder:b1'].sort());
    const tombstone = pages.flatMap((p) => p.rows).find((r) => r.id === 'd4')!;
    expect(tombstone.deletedAt).not.toBeNull();
    expect(tombstone.data).toBeNull();
    for (const page of pages) {
      expect(page.cursor).toBe(page.rows.at(-1)!.rev);
      expect(page.counts === undefined).toBe(page.hasMore);
      for (const r of page.rows) if (!r.deletedAt) expect(r.data).not.toBeNull();
    }
    expect(pages.at(-1)!.counts).toMatchObject({ deck: 9, binder: 1 });

    // fresh=1 skips tombstones on the first page only: a later page must carry
    // the delete of a row an earlier one delivered (E1171). d4's is the newest.
    const fresh = await drain(cookie, 0, '&fresh=1');
    expect(fresh[0].rows.filter((r) => r.deletedAt != null)).toEqual([]);
    expect(keys(fresh.slice(1))).toContain('deck:d4');
    expect(keys([await pull(cookie, 0, '&fresh=1', false)])).not.toContain('deck:d4');
  });

  it('returns a row bigger than the cap on its own, and moves past it', async () => {
    const cookie = await register('oversize');
    for (const [id, bytes] of [
      ['big1', 40_000],
      ['big2', 40_000],
      ['small', 100],
    ] as const) {
      await push(cookie, { upserts: [deck(id, bytes)] });
    }

    const pages = await drain(cookie);

    expect(pages.map((p) => p.rows.map((r) => r.id))).toEqual([['big1'], ['big2'], ['small']]);
  });

  it('never splits rows that share a rev', async () => {
    const cookie = await register('shared');
    for (const id of ['a', 'b', 'c', 'd']) await push(cookie, { upserts: [deck(id, 12_000)] });
    await pool.query(
      `UPDATE user_decks SET rev = (SELECT rev FROM user_decks d WHERE d.user_id = user_decks.user_id AND d.id = 'b')
        WHERE id IN ('b', 'c') AND user_id = (SELECT id FROM users WHERE username = 'shared')`
    );

    const pages = await drain(cookie);

    expect(pages.map((p) => p.rows.map((r) => r.id).sort())).toEqual([['a'], ['b', 'c'], ['d']]);
  });

  it('delivers a row rewritten between pages again, and skips none', async () => {
    const cookie = await register('between');
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const id of ids) await push(cookie, { upserts: [deck(id)] });

    const first = await pull(cookie);
    expect(first.hasMore).toBe(true);
    const seen = first.rows[0].id;
    await push(cookie, { upserts: [deck(seen), deck('g')] });
    const rest = await drain(cookie, first.cursor);

    expect(keys([first, ...rest]).sort()).toEqual(
      [...ids, 'g', seen].map((id) => `deck:${id}`).sort()
    );
  });

  it('still honors the row limit under the cap', async () => {
    const cookie = await register('rowlimit');
    for (const id of ['a', 'b', 'c']) await push(cookie, { upserts: [deck(id, 100)] });

    const pages = await drain(cookie, 0, '&limit=2');

    expect(pages.map((p) => p.rows.length)).toEqual([2, 1]);
  });

  it('ends a page at whichever of the row limit and the cap comes first', async () => {
    const cookie = await register('both');
    const small = ['s1', 's2', 's3'];
    const big = ['b1', 'b2', 'b3', 'b4', 'b5'];
    for (const id of small) await push(cookie, { upserts: [deck(id, 100)] });
    for (const id of big) await push(cookie, { upserts: [deck(id, 6000)] });

    const pages = await drain(cookie, 0, '&limit=2');

    // Two small rows stop at the limit; two big ones pass the cap before it would.
    expect(pages.map((p) => p.rows.map((r) => r.id))).toEqual([
      ['s1', 's2'],
      ['s3', 'b1'],
      ['b2', 'b3'],
      ['b4', 'b5'],
    ]);
    const wide = await drain(cookie, 0, '&limit=50');
    expect(wide.map((p) => p.rows.length)).toEqual([5, 2, 1]);
  });

  it('carries tombstones through capped pages without counting their bytes', async () => {
    const cookie = await register('tombs');
    for (const id of ['a', 'b', 'c', 'd', 'e']) await push(cookie, { upserts: [deck(id, 6000)] });
    await push(cookie, { deletions: ['a', 'b', 'c'].map((id) => ({ kind: 'deck', id })) });

    const pages = await drain(cookie);
    const rows = pages.flatMap((p) => p.rows);

    expect(keys(pages).sort()).toEqual(['a', 'b', 'c', 'd', 'e'].map((id) => `deck:${id}`));
    expect(
      rows
        .filter((r) => r.deletedAt != null)
        .map((r) => r.id)
        .sort()
    ).toEqual(['a', 'b', 'c']);
    for (const r of rows) expect(r.data === null).toBe(r.deletedAt != null);
    // d and e fill the first page; three tombstones then fit in one.
    expect(pages.map((p) => p.rows.length)).toEqual([2, 3]);
  });

  it('never sends a row without the data it was cut for', async () => {
    const cookie = await register('stripped');
    for (let i = 0; i < 9; i++) await push(cookie, { upserts: [deck(`d${i}`, 4000)] });

    const pages = await drain(cookie);

    expect(pages.length).toBeGreaterThan(2);
    for (const page of pages) {
      expect(page.rows.length).toBeGreaterThan(0);
      for (const r of page.rows) expect(r.data).toMatchObject({ blob: expect.any(String) });
    }
    expect(new Set(keys(pages)).size).toBe(9);
  });

  it('gives a client that sends no flag the pages it always got', async () => {
    const cookie = await register('oldclient');
    for (let i = 0; i < 9; i++) await push(cookie, { upserts: [deck(`d${i}`, 4000)] });

    const one = await pull(cookie, 0, '', false);
    expect(one.rows).toHaveLength(9);
    expect(one.hasMore).toBe(false);
    expect(one.counts).toMatchObject({ deck: 9 });
    for (const r of one.rows) expect(r.data).not.toBeNull();
    const byRows = await pull(cookie, 0, '&limit=4', false);
    expect([byRows.rows.length, byRows.hasMore]).toEqual([4, true]);
  });

  it('resumes a dropped capped pull from its cursor to the uncapped result', async () => {
    const cookie = await register('dropped');
    for (let i = 0; i < 8; i++) await push(cookie, { upserts: [deck(`d${i}`, 4000)] });
    await push(cookie, { deletions: [{ kind: 'deck', id: 'd2' }] });

    const first = await pull(cookie);
    const lost = await pull(cookie, first.cursor); // the client never got this one
    const rest = await drain(cookie, first.cursor);

    expect(rest[0]).toEqual(lost);
    const uncapped = await pull(cookie, 0, '', false);
    expect([first, ...rest].flatMap((p) => p.rows)).toEqual(uncapped.rows);
    expect(rest.at(-1)!.counts).toEqual(uncapped.counts);
  });
});
