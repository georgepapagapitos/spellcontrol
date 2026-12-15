/**
 * E1153: bracket numbers saved under the old scheme read in today's scheme on
 * every server surface: Discover (listing and its bracket filter), a profile's
 * deck list, a friend's deck list, the share projection, deck feedback, pod
 * Rule 0 and the commander rollup. Each surface is run twice: with
 * BRACKET_SCHEME at the legacy scheme (the map is dormant: nothing moves) and
 * flipped to December 2026 (a legacy 4 reads, and filters, as 5).
 *
 * The flip is a getter over the real package, so the code under test reads the
 * value at call time, as production does.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import type { Pool } from 'pg';
import { createTestEnv, extractSessionCookie, setSnapshotViaSyncApi } from '../test-helpers';
import { projectRule0Deck } from '../pods/rule0';
import { computeCommanderAggregates } from '../aggregates/rollup';
import { publishedBrackets, storedBracket, storedBracketSql } from '../publications/bracket-scheme';
import { extractListingFields } from '../publications/listing-fields';

const scheme = vi.hoisted(() => ({ current: '2025-10' as '2025-10' | '2026-12' }));
vi.mock('@spellcontrol/deck-metrics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@spellcontrol/deck-metrics')>();
  return {
    ...actual,
    get BRACKET_SCHEME() {
      return scheme.current;
    },
  };
});

const OLD = '2025-10' as const;
const NEW = '2026-12' as const;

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

afterEach(() => {
  scheme.current = OLD;
});

let seq = 0;
const uid = (prefix: string) => `${prefix}-${++seq}`;

async function makeUser(username: string): Promise<string> {
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'correct horse battery', email: `${username}@example.test` });
  expect(reg.status).toBe(201);
  const cookie = extractSessionCookie(reg.headers['set-cookie'])!;
  const named = await request(app)
    .patch('/api/auth/profile')
    .set('Cookie', cookie)
    .send({ displayName: `${username} name` });
  expect(named.status).toBe(200);
  return cookie;
}

function deckJson(id: string, commander: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Deck ${id}`,
    format: 'commander',
    source: 'manual',
    commander: { id: `${id}-c`, oracle_id: `${id}-o`, name: commander, color_identity: ['U'] },
    partnerCommander: null,
    cards: [],
    sideboard: [],
    color: '#4B0082',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...extra,
  };
}

async function publish(
  username: string,
  commander: string,
  extra: Record<string, unknown>
): Promise<{ cookie: string; deckId: string; slug: string }> {
  const cookie = await makeUser(username);
  const deckId = uid('bs-deck');
  await setSnapshotViaSyncApi(request(app), cookie, {
    decks: [deckJson(deckId, commander, extra)],
  });
  const res = await request(app).post(`/api/publications/decks/${deckId}`).set('Cookie', cookie);
  expect(res.status).toBe(201);
  return { cookie, deckId, slug: res.body.publication.slug as string };
}

async function discover(commander: string, bracket: string) {
  const res = await request(app).get('/api/discover/decks').query({ commander, bracket });
  expect(res.status).toBe(200);
  return res.body.decks as Array<{ slug: string; bracket: number; estimatedBracket: number }>;
}

describe('the read-side helpers', () => {
  it('leave every number alone under the legacy scheme', () => {
    for (const b of [1, 2, 3, 4, 5, null]) expect(storedBracket(b, null)).toBe(b);
    expect(storedBracketSql('dp.bracket', 'dp.bracket_scheme')).toBe('dp.bracket');
    expect(publishedBrackets({ bracket: 4, estimated_bracket: 4, bracket_scheme: null })).toEqual({
      bracket: 4,
      estimatedBracket: 4,
    });
  });

  it('read a legacy 4 as 5 once the scheme flips, and a stamped row as written', () => {
    scheme.current = NEW;
    expect(storedBracket(4, null)).toBe(5);
    expect(storedBracket(4, OLD)).toBe(5);
    expect(storedBracket(4, NEW)).toBe(4);
    expect(storedBracket(3, null)).toBe(3);
    expect(storedBracketSql('dp.bracket', 'dp.bracket_scheme')).toContain('WHEN 4 THEN 5');
  });
});

describe('Discover and the publication row', () => {
  it('stamps the row and changes nothing while the scheme is legacy', async () => {
    const cmdr = uid('BS Dormant');
    const { slug } = await publish(uid('bs-dormant'), cmdr, {
      bracketOverride: 4,
      bracketEstimation: { bracket: 4 },
    });
    const stamp = await pool.query(
      `SELECT bracket, bracket_scheme FROM deck_publications WHERE slug = $1`,
      [slug]
    );
    expect(stamp.rows[0]).toEqual({ bracket: 4, bracket_scheme: OLD });
    expect((await discover(cmdr, '4')).map((d) => d.slug)).toEqual([slug]);
    expect(await discover(cmdr, '5')).toEqual([]);
    expect((await discover(cmdr, '4'))[0]).toMatchObject({ bracket: 4, estimatedBracket: 4 });
  });

  it('reads and filters a legacy 4 as 5 once the scheme flips, stamped or not', async () => {
    const cmdr = uid('BS Legacy');
    const stamped = await publish(uid('bs-legacy-a'), cmdr, {
      bracketOverride: 4,
      bracketEstimation: { bracket: 3 },
    });
    const unstamped = await publish(uid('bs-legacy-b'), cmdr, {
      bracketEstimation: { bracket: 4 },
    });
    // A row from before the column existed.
    await pool.query(`UPDATE deck_publications SET bracket_scheme = NULL WHERE slug = $1`, [
      unstamped.slug,
    ]);

    scheme.current = NEW;
    const fives = await discover(cmdr, '5');
    expect(fives.map((d) => d.slug).sort()).toEqual([stamped.slug, unstamped.slug].sort());
    expect(fives.find((d) => d.slug === stamped.slug)).toMatchObject({
      bracket: 5,
      estimatedBracket: 3,
    });
    expect(fives.find((d) => d.slug === unstamped.slug)).toMatchObject({
      bracket: 5,
      estimatedBracket: 5,
    });
    expect(await discover(cmdr, '4')).toEqual([]);
  });

  it('under the new scheme, writes a legacy stated 4 as 5 and keeps a new-scheme 4', async () => {
    scheme.current = NEW;
    const cmdr = uid('BS Write');
    const legacy = await publish(uid('bs-write-a'), cmdr, { bracketOverride: 4 });
    const current = await publish(uid('bs-write-b'), cmdr, {
      bracketOverride: 4,
      bracketScheme: NEW,
    });
    const rows = await pool.query<{ slug: string; bracket: number; bracket_scheme: string }>(
      `SELECT slug, bracket, bracket_scheme FROM deck_publications WHERE slug = ANY($1)`,
      [[legacy.slug, current.slug]]
    );
    const bySlug = new Map(rows.rows.map((r) => [r.slug, r]));
    expect(bySlug.get(legacy.slug)).toMatchObject({ bracket: 5, bracket_scheme: NEW });
    expect(bySlug.get(current.slug)).toMatchObject({ bracket: 4, bracket_scheme: NEW });
    expect((await discover(cmdr, '4')).map((d) => d.slug)).toEqual([current.slug]);
    expect((await discover(cmdr, '5')).map((d) => d.slug)).toEqual([legacy.slug]);
  });

  it('maps the brackets on a public profile and a friend’s deck list', async () => {
    const ownerName = uid('bs-profile');
    const { cookie: ownerCookie } = await publish(ownerName, uid('BS Profile'), {
      bracketOverride: 4,
    });
    scheme.current = NEW;
    const profile = await request(app).get(`/api/public/users/${ownerName}`);
    expect(profile.status).toBe(200);
    expect(profile.body.decks[0].bracket).toBe(5);

    const friend = await makeUser(uid('bs-friend'));
    const friendId = (await request(app).get('/api/auth/me').set('Cookie', friend)).body.user.id;
    const ownerId = (await request(app).get('/api/auth/me').set('Cookie', ownerCookie)).body.user
      .id;
    // Friends directly: the row the request/accept flow ends on.
    await pool.query(
      `INSERT INTO friendships (requester_id, addressee_id, status, created_at, accepted_at)
       VALUES ($1, $2, 'accepted', $3, $3)`,
      [ownerId, friendId, Date.now()]
    );
    const decks = await request(app).get(`/api/friends/${ownerId}/decks`).set('Cookie', friend);
    expect(decks.status).toBe(200);
    expect(decks.body.decks[0].bracket).toBe(5);
  });
});

describe('the share projection', () => {
  it('carries the deck’s stamp so the viewer reads the override in today’s scheme', async () => {
    const cookie = await makeUser(uid('bs-share'));
    await setSnapshotViaSyncApi(request(app), cookie, {
      decks: [deckJson('bs-share-deck', 'Edric', { bracketOverride: 4, bracketScheme: NEW })],
    });
    const share = await request(app)
      .post('/api/shares')
      .set('Cookie', cookie)
      .send({ kind: 'deck', resourceId: 'bs-share-deck' });
    expect(share.status).toBe(201);
    const res = await request(app).get(`/api/shares/public/${share.body.share.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ bracketOverride: 4, bracketScheme: NEW });
  });
});

describe('deck feedback', () => {
  async function feedbackRow(bracketSuggestion: number, extra: Record<string, unknown> = {}) {
    const cookie = await makeUser(uid('bs-fb'));
    const deckId = uid('bs-fb-deck');
    await setSnapshotViaSyncApi(request(app), cookie, { decks: [deckJson(deckId, 'Edric')] });
    const share = await request(app)
      .post('/api/shares')
      .set('Cookie', cookie)
      .send({ kind: 'feedback', resourceId: deckId });
    const sent = await request(app)
      .post(`/api/feedback/public/${share.body.share.token}`)
      .send({
        authorName: 'Guest',
        comment: 'Fun deck.',
        bracketSuggestion,
        suggestions: [],
        ...extra,
      });
    expect(sent.status).toBe(201);
    return { cookie, deckId, id: sent.body.feedback.id as string };
  }

  const read = async (cookie: string, deckId: string) =>
    (await request(app).get(`/api/feedback/deck/${deckId}`).set('Cookie', cookie)).body.responses[0]
      .bracketSuggestion;

  it('stamps a new response and reads it as given while the scheme is legacy', async () => {
    const { cookie, deckId, id } = await feedbackRow(4);
    const row = await pool.query(`SELECT bracket_scheme FROM deck_feedback WHERE id = $1`, [id]);
    expect(row.rows[0].bracket_scheme).toBe(OLD);
    expect(await read(cookie, deckId)).toBe(4);
  });

  it('stamps the scheme the visitor’s page sent, not the server’s', async () => {
    const sentNew = await feedbackRow(4, { bracketScheme: NEW });
    const junk = await feedbackRow(4, { bracketScheme: 'bogus' });
    const rows = await pool.query<{ id: string; bracket_scheme: string }>(
      `SELECT id, bracket_scheme FROM deck_feedback WHERE id = ANY($1)`,
      [[sentNew.id, junk.id]]
    );
    const byId = new Map(rows.rows.map((row) => [row.id, row.bracket_scheme]));
    expect(byId.get(sentNew.id)).toBe(NEW);
    expect(byId.get(junk.id)).toBe(OLD);
    // A page already on the new scheme meant the new 4.
    scheme.current = NEW;
    expect(await read(sentNew.cookie, sentNew.deckId)).toBe(4);
    expect(await read(junk.cookie, junk.deckId)).toBe(5);
  });

  it('reads a legacy 4 as 5 once the scheme flips', async () => {
    const { cookie, deckId, id } = await feedbackRow(4);
    await pool.query(`UPDATE deck_feedback SET bracket_scheme = NULL WHERE id = $1`, [id]);
    scheme.current = NEW;
    expect(await read(cookie, deckId)).toBe(5);
  });
});

describe('pod Rule 0', () => {
  const deck = { name: 'Edric', bracketOverride: 4, bracketEstimation: { bracket: 3 } };

  it('reads the stated bracket as written while the scheme is legacy', () => {
    expect(projectRule0Deck(deck)).toMatchObject({ bracket: 4, estimatedBracket: 3 });
  });

  it('reads a legacy stated 4 as 5, and a stamped one as written, once it flips', () => {
    scheme.current = NEW;
    expect(projectRule0Deck(deck)).toMatchObject({ bracket: 5, bracketStated: true });
    expect(projectRule0Deck({ ...deck, bracketScheme: NEW })).toMatchObject({ bracket: 4 });
  });

  it('reads an estimate by its own stamp: a legacy 4 is 5 only once the scheme flips', () => {
    const auto = { name: 'Edric', bracketEstimation: { bracket: 4 } };
    const stamped = { name: 'Edric', bracketEstimation: { bracket: 4, scheme: NEW } };
    expect(projectRule0Deck(auto)).toMatchObject({ bracket: 4, estimatedBracket: 4 });
    scheme.current = NEW;
    expect(projectRule0Deck(auto)).toMatchObject({ bracket: 5, estimatedBracket: 5 });
    expect(projectRule0Deck(stamped)).toMatchObject({ bracket: 4, estimatedBracket: 4 });
  });
});

describe('the commander rollup', () => {
  const decks = Array.from({ length: 6 }, (_, i) => ({
    data: { commander: { oracle_id: 'cmdr-o', name: 'Edric' }, cards: [] },
    effectiveBracket: 4,
    bracketScheme: i < 3 ? null : NEW,
    publishedAt: 0,
    ownerId: `owner-${i}`,
  }));

  it('averages the stored numbers while the scheme is legacy', () => {
    const { stats } = computeCommanderAggregates(decks, 1);
    expect(stats[0]?.avgBracket).toBe(4);
  });

  it('averages legacy rows as 5 once the scheme flips', () => {
    scheme.current = NEW;
    const { stats } = computeCommanderAggregates(decks, 1);
    expect(stats[0]?.avgBracket).toBe(4.5);
  });
});

describe('extractListingFields', () => {
  it('stamps the scheme it wrote under', () => {
    expect(extractListingFields({ name: 'X', bracketOverride: 4 })).toMatchObject({
      bracket: 4,
      bracketScheme: OLD,
    });
    scheme.current = NEW;
    expect(extractListingFields({ name: 'X', bracketOverride: 4 })).toMatchObject({
      bracket: 5,
      bracketScheme: NEW,
    });
  });

  it('copies an estimate into the row in the scheme it stamps', () => {
    const legacy = { name: 'X', bracketEstimation: { bracket: 4 } };
    const fresh = { name: 'X', bracketEstimation: { bracket: 4, scheme: NEW } };
    expect(extractListingFields(legacy)).toMatchObject({ bracket: 4, estimatedBracket: 4 });
    scheme.current = NEW;
    expect(extractListingFields(legacy)).toMatchObject({
      bracket: 5,
      estimatedBracket: 5,
      bracketScheme: NEW,
    });
    expect(extractListingFields(fresh)).toMatchObject({ bracket: 4, estimatedBracket: 4 });
  });
});
