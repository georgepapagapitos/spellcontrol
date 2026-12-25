/**
 * Settling a trade exactly once: POST /api/sync with `settleTrade` writes the
 * caller's card changes and marks their side in one transaction.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import { createTestEnv, extractSessionCookie } from '../test-helpers';

vi.mock('../notify', () => ({ notifyUser: vi.fn(() => Promise.resolve()) }));

let app: Server;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const env = await createTestEnv();
  app = env.app;
  cleanup = env.cleanup;
});

afterAll(async () => {
  if (cleanup) await cleanup();
});

interface User {
  id: string;
  cookie: string;
}

async function friends(tag: string): Promise<[User, User]> {
  const make = async (username: string) => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ username, password: 'correct horse battery', email: `${username}@example.test` });
    expect(reg.status).toBe(201);
    return {
      id: reg.body.user.id as string,
      cookie: extractSessionCookie(reg.headers['set-cookie'])!,
    };
  };
  const a = await make(`${tag}-a`);
  const b = await make(`${tag}-b`);
  await request(app)
    .post('/api/friends/requests')
    .set('Cookie', a.cookie)
    .send({ username: `${tag}-b` });
  await request(app)
    .post('/api/friends/requests')
    .set('Cookie', b.cookie)
    .send({ username: `${tag}-a` });
  others.set(a.id, b.id);
  others.set(b.id, a.id);
  return [a, b];
}

/** The other party of each test user's offers, as their client names it. */
const others = new Map<string, string>();
const claim = (user: User, offerId: string) => ({ offerId, counterpartyId: others.get(user.id) });

const SOL = {
  oracleId: 'o-sol',
  name: 'Sol Ring',
  quantity: 1,
  copies: [{ scryfallId: 'sf-sol', finish: 'nonfoil' }],
};

/** An offer from `a` of one Sol Ring, accepted by `b` when asked. */
async function offer(a: User, b: User, accept = true): Promise<string> {
  const made = await request(app)
    .post('/api/trades')
    .set('Cookie', a.cookie)
    .send({ recipientId: b.id, give: [SOL], receive: [] });
  expect(made.status).toBe(201);
  const id = made.body.offer.id as string;
  if (accept) {
    const res = await request(app)
      .patch(`/api/trades/${id}`)
      .set('Cookie', b.cookie)
      .send({ action: 'accept', resolved: [] });
    expect(res.status).toBe(200);
  }
  return id;
}

const card = (id: string, extra: Record<string, unknown> = {}) => ({
  kind: 'card',
  id,
  data: { copyId: id, scryfallId: 'sf-sol', finish: 'nonfoil', name: 'Sol Ring', ...extra },
  importId: '',
});

const push = (user: User, body: Record<string, unknown>) =>
  request(app).post('/api/sync').set('Cookie', user.cookie).send(body);

const settle = (user: User, offerId: string, added: string[], removed: string[]) =>
  push(user, {
    upserts: added.map((id) => card(id)),
    deletions: removed.map((id) => ({ kind: 'card', id })),
    settleTrade: claim(user, offerId),
  });

async function seed(user: User, ids: string[]) {
  const res = await push(user, { upserts: ids.map((id) => card(id)), deletions: [] });
  expect(res.status).toBe(200);
}

async function liveCards(user: User): Promise<string[]> {
  const res = await request(app).get('/api/sync?since=0').set('Cookie', user.cookie);
  return (res.body.rows as Array<{ kind: string; id: string; deletedAt: number | null }>)
    .filter((r) => r.kind === 'card' && r.deletedAt === null)
    .map((r) => r.id)
    .sort();
}

async function isSettled(user: User, offerId: string): Promise<boolean> {
  const res = await request(app).get('/api/trades').set('Cookie', user.cookie);
  return (res.body.offers as Array<{ id: string; settled: boolean }>).find((o) => o.id === offerId)!
    .settled;
}

describe('POST /api/sync with settleTrade', () => {
  it('writes the cards and the mark together, once', async () => {
    const [a, b] = await friends('once');
    await seed(a, ['c1', 'c2', 'c3']);
    const id = await offer(a, b);

    const first = await settle(a, id, ['trade-x'], ['c1']);
    expect(first.body.settle).toBe('done');
    expect(await isSettled(a, id)).toBe(true);
    // The other side is its own.
    expect(await isSettled(b, id)).toBe(false);

    // A retry, planned from the old state, would take the next copy.
    const again = await settle(a, id, ['trade-y'], ['c2']);
    expect(again.body).toEqual({ applied: [], conflicts: [], settle: 'already' });
    expect(await liveCards(a)).toEqual(['c2', 'c3', 'trade-x']);
  });

  it('lets one of two devices settling at the same moment through', async () => {
    const [a, b] = await friends('race');
    await seed(a, ['c1', 'c2']);
    const id = await offer(a, b);

    const results = await Promise.all([
      settle(a, id, ['from-phone'], ['c1']),
      settle(a, id, ['from-laptop'], ['c2']),
    ]);

    expect(results.map((r) => r.body.settle).sort()).toEqual(['already', 'done']);
    expect(await liveCards(a)).toHaveLength(2);
  });

  it('refuses a plan whose copy another offer just took, and writes nothing', async () => {
    const [a, b] = await friends('stale');
    await seed(a, ['c1', 'c2']);
    const [first, second] = [await offer(a, b), await offer(a, b)];

    const results = await Promise.all([
      settle(a, first, [], ['c1']),
      settle(a, second, [], ['c1']),
    ]);

    expect(results.map((r) => r.body.settle).sort()).toEqual(['done', 'stale']);
    const lost = results[0].body.settle === 'stale' ? first : second;
    expect(await isSettled(a, lost)).toBe(false);
    expect((await settle(a, lost, [], ['c2'])).body.settle).toBe('done');
    expect(await liveCards(a)).toEqual([]);
  });

  it('leaves the side unsettled when the write fails after the claim', async () => {
    const [a, b] = await friends('rollback');
    await seed(a, ['c1']);
    const id = await offer(a, b);

    // Postgres refuses \u0000 in jsonb, so the transaction dies mid-write.
    const failed = await push(a, {
      upserts: [card('bad', { notes: '\u0000' })],
      deletions: [{ kind: 'card', id: 'c1' }],
      settleTrade: claim(a, id),
    });

    expect(failed.status).toBe(500);
    expect(await isSettled(a, id)).toBe(false);
    expect(await liveCards(a)).toEqual(['c1']);
  });

  it('rejects a malformed claim instead of writing the cards without it', async () => {
    const [a, b] = await friends('shape');
    await seed(a, ['c1']);
    const id = await offer(a, b);
    const good = claim(a, id);

    for (const settleTrade of [
      null,
      id,
      {},
      { offerId: id },
      { ...good, offerId: 7 },
      { ...good, offerId: '' },
      { ...good, offerId: `${id}\u0000` },
      { ...good, counterpartyId: 'x\u0000' },
    ]) {
      const res = await push(a, {
        upserts: [card('gift')],
        deletions: [{ kind: 'card', id: 'c1' }],
        settleTrade,
      });
      expect(res.status, JSON.stringify(settleTrade)).toBe(400);
    }
    expect(await liveCards(a)).toEqual(['c1']);
    expect(await isSettled(a, id)).toBe(false);
  });

  it("claims nothing for the other party's plan", async () => {
    const [a, b] = await friends('shared');
    await seed(b, ['theirs']);
    const id = await offer(a, b);

    // A's plan, arriving with B's session: it names B as the other party.
    const res = await push(b, {
      upserts: [card('for-a')],
      deletions: [],
      settleTrade: claim(a, id),
    });

    expect(res.status).toBe(404);
    expect(await liveCards(b)).toEqual(['theirs']);
    expect(await isSettled(b, id)).toBe(false);
  });

  it('writes the re-filed binder with the cards, and never revives a deleted one', async () => {
    const [a, b] = await friends('pins');
    await seed(a, ['c1', 'c2']);
    const binder = (pin: string) => ({ kind: 'binder', id: 'b1', data: { id: 'b1', pin } });
    await push(a, { upserts: [binder('c1')], deletions: [] });
    const id = await offer(a, b);
    const body = {
      upserts: [binder('c2')],
      deletions: [{ kind: 'card', id: 'c1' }],
      settleTrade: claim(a, id),
    };

    await push(a, { upserts: [], deletions: [{ kind: 'binder', id: 'b1' }] });
    expect((await push(a, body)).body.settle).toBe('stale');
    expect(await isSettled(a, id)).toBe(false);

    await push(a, { upserts: [binder('c1')], deletions: [] });
    expect((await push(a, body)).body.settle).toBe('done');
    const rows = (await request(app).get('/api/sync?since=0').set('Cookie', a.cookie)).body.rows;
    expect(rows.find((r: { kind: string }) => r.kind === 'binder').data.pin).toBe('c2');
  });

  it('writes nothing for a stranger, or for an offer not accepted', async () => {
    const [a, b] = await friends('refuse');
    const [c] = await friends('stranger');
    await seed(c, ['mine']);
    await seed(a, ['c1']);
    const open = await offer(a, b, false);
    const accepted = await offer(a, b);

    expect((await settle(c, accepted, ['gift'], ['mine'])).status).toBe(404);
    expect((await settle(a, open, ['gift'], ['c1'])).status).toBe(404);
    expect(await liveCards(c)).toEqual(['mine']);
    expect(await liveCards(a)).toEqual(['c1']);
  });

  it('settles each side exactly once under random failures and interleavings', async () => {
    let state = 7;
    const rand = (n: number) => {
      state = (state * 48271) % 2147483647;
      return state % n;
    };
    const [a, b] = await friends('random');
    let next = 0;
    const owned = Array.from({ length: 60 }, () => `r${next++}`);
    await seed(a, owned);
    const offers: string[] = [];
    for (let i = 0; i < 20; i++) offers.push(await offer(a, b));

    const settled = new Set<string>();
    let gave = 0;
    for (let round = 0; settled.size < offers.length && round < 80; round++) {
      // Several devices, each planning from the same view, some of them broken.
      const view = await liveCards(a);
      const mine = view.filter((id) => !id.startsWith('got-'));
      const attempts = Array.from({ length: 2 + rand(4) }, (_, device) => {
        const id = offers[rand(offers.length)];
        const copy = mine[rand(Math.min(mine.length, 4))];
        const broken = rand(4) === 0;
        return push(a, {
          upserts: [card(`got-${id}`, broken ? { notes: '\u0000' } : { device })],
          deletions: [{ kind: 'card', id: copy }],
          settleTrade: claim(a, id),
        }).then((res) => ({ id, res }));
      });
      for (const { id, res } of await Promise.all(attempts)) {
        if (res.body.settle !== 'done') continue;
        expect(settled.has(id), `offer ${id} settled twice`).toBe(false);
        settled.add(id);
        gave += 1;
      }
      const after = await liveCards(a);
      expect(after.filter((id) => id.startsWith('got-'))).toEqual(
        [...settled].map((id) => `got-${id}`).sort()
      );
      expect(after.filter((id) => !id.startsWith('got-'))).toHaveLength(owned.length - gave);
      for (const id of offers) expect(await isSettled(a, id)).toBe(settled.has(id));
    }
    expect(settled.size).toBe(offers.length);
  }, 60_000);
});
