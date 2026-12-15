import { colorSelectionMatches } from '@spellcontrol/binder-routing';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import type { Pool } from 'pg';
import { createTestEnv, extractSessionCookie, setSnapshotViaSyncApi } from '../test-helpers';
import { getScryfallCache } from '../scryfall-cache';
import type { ScryfallCard } from '../types';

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

let seq = 0;
/** Guarantees a unique id/username/commander-name across this whole file —
 *  the schema is shared by every test here (one createTestEnv() per file),
 *  so anything not isolated by an exact-match filter must be collision-proof. */
function uid(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

async function makeUser(username: string): Promise<string> {
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'correct horse battery', email: `${username}@example.test` });
  expect(reg.status).toBe(201);
  return extractSessionCookie(reg.headers['set-cookie'])!;
}

async function userIdFromCookie(cookie: string): Promise<string> {
  const me = await request(app).get('/api/auth/me').set('Cookie', cookie);
  return me.body.user.id as string;
}

/** Publishing requires a display name (routes/publications.ts). */
async function setDisplayName(cookie: string, name: string): Promise<void> {
  const res = await request(app)
    .patch('/api/auth/profile')
    .set('Cookie', cookie)
    .send({ displayName: name });
  expect(res.status).toBe(200);
}

function makeDeckJson(
  id: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id,
    name: `Deck ${id}`,
    format: 'commander',
    source: 'manual',
    commander: {
      id: `${id}-cmdr`,
      oracle_id: `${id}-cmdr-oracle`,
      name: 'Test Commander',
      color_identity: ['U'],
    },
    partnerCommander: null,
    cards: [],
    sideboard: [],
    color: '#4B0082',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

/** Registers a fresh user, syncs one deck, and publishes it. One user per
 *  deck throughout this file — decouples fixtures from the multi-deck
 *  setSnapshotViaSyncApi diffing behavior entirely. */
async function publishDeck(
  overrides: Record<string, unknown> = {}
): Promise<{ cookie: string; deckId: string; slug: string }> {
  const deckId = uid('disc-deck');
  const cookie = await makeUser(uid('disc-user'));
  await setDisplayName(cookie, uid('Disco Display Name'));
  await setSnapshotViaSyncApi(request(app), cookie, { decks: [makeDeckJson(deckId, overrides)] });
  const res = await request(app).post(`/api/publications/decks/${deckId}`).set('Cookie', cookie);
  expect(res.status).toBe(201);
  return { cookie, deckId, slug: res.body.publication.slug as string };
}

async function unpublish(cookie: string, deckId: string): Promise<void> {
  const res = await request(app).delete(`/api/publications/decks/${deckId}`).set('Cookie', cookie);
  expect(res.status).toBe(204);
}

/** Direct-SQL stamp for fields the publish flow itself never sets (view/copy
 *  counts start at 0; published_at is frozen at first publish) — mirrors
 *  public.test.ts's own `UPDATE deck_publications SET updated_at = …` trick
 *  for deterministic ordering. */
async function stampPublication(
  deckId: string,
  fields: Partial<{
    viewCount: number;
    copyCount: number;
    publishedAt: number;
    likeCount: number;
  }>
): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [deckId];
  if (fields.viewCount !== undefined) {
    params.push(fields.viewCount);
    sets.push(`view_count = $${params.length}`);
  }
  if (fields.copyCount !== undefined) {
    params.push(fields.copyCount);
    sets.push(`copy_count = $${params.length}`);
  }
  if (fields.publishedAt !== undefined) {
    params.push(fields.publishedAt);
    sets.push(`published_at = $${params.length}`);
  }
  if (fields.likeCount !== undefined) {
    params.push(fields.likeCount);
    sets.push(`like_count = $${params.length}`);
  }
  if (sets.length === 0) return;
  await pool.query(`UPDATE deck_publications SET ${sets.join(', ')} WHERE deck_id = $1`, params);
}

/** Deterministic bookmark ordering — mirrors stampPublication's rationale:
 *  two bookmarks made in the same test can land in the same millisecond. */
async function stampBookmarkTime(userId: string, slug: string, createdAt: number): Promise<void> {
  await pool.query(`UPDATE deck_bookmarks SET created_at = $3 WHERE user_id = $1 AND slug = $2`, [
    userId,
    slug,
    createdAt,
  ]);
}

/** Direct-SQL stamp for the owner's avatar — PATCH /api/auth/profile
 *  validates avatar.imageUrl as a genuine cards.scryfall.io URL, which is
 *  more than this listing test needs to prove the JOIN/column wiring. */
async function stampAvatar(userId: string, avatarImageUrl: string): Promise<void> {
  await pool.query(`UPDATE users SET avatar_image_url = $2 WHERE id = $1`, [
    userId,
    avatarImageUrl,
  ]);
}

function scryfallCard(id: string, oracleId: string, usd: string): ScryfallCard {
  return {
    id,
    oracle_id: oracleId,
    name: id,
    rarity: 'common',
    set: 'tst',
    set_name: 'Test Set',
    collector_number: '1',
    prices: { usd },
  };
}

interface DecksResponseBody {
  decks: Array<{
    slug: string;
    name: string;
    ownerUsername: string;
    ownerDisplayName: string | null;
    ownerAvatarUrl: string | null;
    format: string;
    commanderName: string | null;
    colorIdentity: string[];
    bracket: number | null;
    estimatedBracket: number | null;
    estimatedValueUsd: number | null;
    viewCount: number;
    copyCount: number;
    likeCount: number;
    publishedAt: number;
    cardOracleIds: string[];
    likedByViewer: boolean;
    bookmarkedByViewer: boolean;
    ogArtCrop: string | null;
  }>;
  page: number;
  hasMore: boolean;
}

function slugsOf(body: DecksResponseBody): string[] {
  return body.decks.map((d) => d.slug);
}

describe('GET /api/discover/decks', () => {
  it('excludes unpublished decks', async () => {
    const cmdr = uid('Disco Unpub Cmdr');
    const live = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const gone = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    await unpublish(gone.cookie, gone.deckId);

    const res = await request(app).get('/api/discover/decks').query({ commander: cmdr });
    expect(res.status).toBe(200);
    const slugs = slugsOf(res.body);
    expect(slugs).toContain(live.slug);
    expect(slugs).not.toContain(gone.slug);
  });

  // E482: a deck with no commander (any non-Commander format) has neither
  // commanderName nor commanderImageNormal, so DiscoverDeckTile needs the
  // deck's own cover art (ogArtCrop, deck_publications.og_art_crop — #2449)
  // to avoid a flat colorless swatch. Confirms the listing endpoint
  // actually surfaces the column, not just that extractListingFields
  // computes it (covered separately in publications/listing-fields.test.ts).
  it('surfaces ogArtCrop for a deck with no commander (E482)', async () => {
    const name = uid('Disco Pauper No-Commander Deck');
    const { slug } = await publishDeck({
      name,
      format: 'pauper',
      commander: null,
      partnerCommander: null,
      cards: [
        {
          slotId: 's1',
          card: {
            id: uid('bolt'),
            oracle_id: uid('bolt-oracle'),
            name: 'Lightning Bolt',
            image_uris: { art_crop: 'https://cards.scryfall.io/art_crop/bolt.jpg' },
          },
          allocatedCopyId: null,
        },
      ],
    });

    const res = await request(app).get('/api/discover/decks').query({ q: name });
    expect(res.status).toBe(200);
    const entry = res.body.decks.find((d: { slug: string }) => d.slug === slug);
    expect(entry).toBeTruthy();
    expect(entry.commanderName).toBeNull();
    expect(entry.ogArtCrop).toBe('https://cards.scryfall.io/art/bolt.webp');
  });

  it("exclude=mine drops the viewer's own decks and nobody else's", async () => {
    const cmdr = uid('Disco Mine Cmdr');
    const mine = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const theirs = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });

    const excluded = await request(app)
      .get('/api/discover/decks')
      .set('Cookie', mine.cookie)
      .query({ commander: cmdr, exclude: 'mine' });
    expect(excluded.status).toBe(200);
    expect(slugsOf(excluded.body)).toEqual([theirs.slug]);

    const everyone = await request(app)
      .get('/api/discover/decks')
      .set('Cookie', mine.cookie)
      .query({ commander: cmdr });
    expect(slugsOf(everyone.body).sort()).toEqual([mine.slug, theirs.slug].sort());

    // A guest has no "mine", so the flag is a no-op rather than an error.
    const guest = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, exclude: 'mine' });
    expect(slugsOf(guest.body).sort()).toEqual([mine.slug, theirs.slug].sort());
  });

  it('q searches deck name, commander and builder, case-insensitively', async () => {
    const token = uid('Zephyrquill');
    const byName = await publishDeck({ name: `The ${token} Engine` });
    const byCmdr = await publishDeck({
      commander: {
        id: uid('c'),
        oracle_id: uid('o'),
        name: `${token}, the Unbound`,
        color_identity: ['U'],
      },
    });
    const other = await publishDeck({ name: uid('Unrelated Deck') });

    const res = await request(app).get('/api/discover/decks').query({ q: token.toLowerCase() });
    expect(res.status).toBe(200);
    expect(slugsOf(res.body).sort()).toEqual([byName.slug, byCmdr.slug].sort());

    const me = await request(app).get('/api/auth/me').set('Cookie', other.cookie);
    const byOwner = await request(app)
      .get('/api/discover/decks')
      .query({ q: String(me.body.user.username).toUpperCase() });
    expect(slugsOf(byOwner.body)).toEqual([other.slug]);
  });

  it('q matches % and _ literally, not as wildcards', async () => {
    const token = uid('Wildcardless');
    await publishDeck({ name: `${token} Deck` });
    const res = await request(app)
      .get('/api/discover/decks')
      .query({ q: `${token}%Deck` });
    expect(res.status).toBe(200);
    expect(res.body.decks).toEqual([]);
    const underscore = await request(app)
      .get('/api/discover/decks')
      .query({ q: `${token}_Deck` });
    expect(underscore.body.decks).toEqual([]);
  });

  it('filters by exact commander name', async () => {
    const cmdrA = uid('Disco Cmdr Alpha');
    const cmdrB = uid('Disco Cmdr Beta');
    const a = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdrA, color_identity: ['U'] },
    });
    const b = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdrB, color_identity: ['U'] },
    });

    const res = await request(app).get('/api/discover/decks').query({ commander: cmdrA });
    expect(res.status).toBe(200);
    const slugs = slugsOf(res.body);
    expect(slugs).toContain(a.slug);
    expect(slugs).not.toContain(b.slug);
  });

  it('filters colors by identity-subset containment — a WU deck matches W,U,B but not W alone', async () => {
    const cmdr = uid('Disco Colors Cmdr');
    const wu = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['W', 'U'] },
    });

    const matches = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, colors: 'W,U,B' });
    expect(matches.status).toBe(200);
    expect(slugsOf(matches.body)).toEqual([wu.slug]);

    const excludes = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, colors: 'W' });
    expect(excludes.status).toBe(200);
    expect(slugsOf(excludes.body)).not.toContain(wu.slug);
  });

  it('colorMode any / all / within matches the engine predicate, for every deck identity', async () => {
    const identities: string[][] = [[], ['W'], ['U'], ['W', 'U'], ['W', 'U', 'B']];
    const published: Array<{ slug: string; identity: string[] }> = [];
    for (const identity of identities) {
      const d = await publishDeck({
        commander: {
          id: uid('c'),
          oracle_id: uid('o'),
          name: uid('Disco Mode Cmdr'),
          color_identity: identity,
        },
      });
      published.push({ slug: d.slug, identity });
    }
    const picks = [['W'], ['W', 'U'], ['C'], ['U', 'B'], ['W', 'U', 'B']];
    for (const mode of ['any', 'all', 'within'] as const) {
      for (const pick of picks) {
        const res = await request(app)
          .get('/api/discover/decks')
          .query({ colors: pick.join(','), colorMode: mode, pageSize: 48 });
        expect(res.status).toBe(200);
        const got = new Set(slugsOf(res.body));
        for (const { slug, identity } of published) {
          const key = identity.length === 0 ? 'C' : '';
          const want = colorSelectionMatches(key, identity, new Set(pick), mode);
          expect(got.has(slug), `${mode} [${pick}] vs deck [${identity}]`).toBe(want);
        }
      }
    }
  });

  it('an unknown colorMode falls back to within', async () => {
    const cmdr = uid('Disco Mode Fallback');
    const wu = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['W', 'U'] },
    });
    const res = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, colors: 'W,U,B', colorMode: 'bogus' });
    expect(slugsOf(res.body)).toEqual([wu.slug]);
    const narrow = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, colors: 'W', colorMode: 'bogus' });
    expect(slugsOf(narrow.body)).toEqual([]);
  });

  it('filters by exact format', async () => {
    const cmdr = uid('Disco Format Cmdr');
    const pioneer = await publishDeck({
      format: 'pioneer',
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const commander = await publishDeck({
      format: 'commander',
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });

    const res = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, format: 'pioneer' });
    expect(res.status).toBe(200);
    const slugs = slugsOf(res.body);
    expect(slugs).toContain(pioneer.slug);
    expect(slugs).not.toContain(commander.slug);
  });

  it('filters by bracket set membership, and combines with format', async () => {
    const cmdr = uid('Disco Bracket Cmdr');
    const b1 = await publishDeck({
      format: 'legacy',
      bracketOverride: 1,
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const b2 = await publishDeck({
      format: 'legacy',
      bracketOverride: 2,
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const b3OtherFormat = await publishDeck({
      format: 'vintage',
      bracketOverride: 1,
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });

    const bracketOnly = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, bracket: '1,3' });
    expect(bracketOnly.status).toBe(200);
    const bracketSlugs = slugsOf(bracketOnly.body);
    expect(bracketSlugs).toContain(b1.slug);
    expect(bracketSlugs).toContain(b3OtherFormat.slug);
    expect(bracketSlugs).not.toContain(b2.slug);

    const combined = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, format: 'legacy', bracket: '1' });
    expect(combined.status).toBe(200);
    expect(slugsOf(combined.body)).toEqual([b1.slug]);
  });

  it('carries the raw estimate alongside a stated bracket, filtering still on the stated/displayed one', async () => {
    // The bracket filter/sort stay on `bracket` (stated ?? estimate) — this
    // just proves the independent estimatedBracket column rides along in the
    // listing response (2026-09-24 ruling: a stated number can't hide the
    // estimate in a list).
    const { slug } = await publishDeck({
      bracketOverride: 2,
      // E1153: stamped with today's scheme, so the 4 reads as 4 (unstamped is legacy, 5).
      bracketEstimation: { bracket: 4, scheme: '2026-12' },
    });
    const res = await request(app).get('/api/discover/decks').query({ pageSize: 48 });
    expect(res.status).toBe(200);
    const deck = (res.body as DecksResponseBody).decks.find((d) => d.slug === slug);
    expect(deck?.bracket).toBe(2);
    expect(deck?.estimatedBracket).toBe(4);
  });

  it('sorts by newest, most-copied, and most-viewed', async () => {
    const cmdr = uid('Disco Sort Cmdr');
    const first = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const second = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const third = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    // Deterministic published_at ordering: third is newest, first is oldest.
    await stampPublication(first.deckId, { publishedAt: 1_000, viewCount: 5, copyCount: 30 });
    await stampPublication(second.deckId, { publishedAt: 2_000, viewCount: 30, copyCount: 5 });
    await stampPublication(third.deckId, { publishedAt: 3_000, viewCount: 15, copyCount: 15 });

    const newest = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, sort: 'newest' });
    expect(slugsOf(newest.body)).toEqual([third.slug, second.slug, first.slug]);

    const mostViewed = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, sort: 'most-viewed' });
    expect(slugsOf(mostViewed.body)).toEqual([second.slug, third.slug, first.slug]);

    const mostCopied = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, sort: 'most-copied' });
    expect(slugsOf(mostCopied.body)).toEqual([first.slug, third.slug, second.slug]);
  });

  it('sorts by most liked (T136)', async () => {
    const cmdr = uid('Disco Liked Cmdr');
    const decks = [];
    for (let i = 0; i < 3; i++) {
      decks.push(
        await publishDeck({
          commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['G'] },
        })
      );
    }
    await stampPublication(decks[0].deckId, { likeCount: 2, publishedAt: 3_000 });
    await stampPublication(decks[1].deckId, { likeCount: 9, publishedAt: 1_000 });
    await stampPublication(decks[2].deckId, { likeCount: 0, publishedAt: 2_000 });

    const res = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, sort: 'most-liked' });
    expect(slugsOf(res.body)).toEqual([decks[1].slug, decks[0].slug, decks[2].slug]);
  });

  it('pages a count sort full of ties without repeating or skipping a deck', async () => {
    // Most decks have 0 likes, copies and views; ORDER BY a tied column alone
    // left the order to Postgres, so OFFSET could hand a deck to two pages.
    const cmdr = uid('Disco Ties Cmdr');
    const slugs: string[] = [];
    for (let i = 0; i < 5; i++) {
      const d = await publishDeck({
        commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['R'] },
      });
      await stampPublication(d.deckId, { likeCount: 0, publishedAt: 1_000 });
      slugs.push(d.slug);
    }
    const seen: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const res = await request(app)
        .get('/api/discover/decks')
        .query({ commander: cmdr, sort: 'most-liked', pageSize: 2, page });
      seen.push(...slugsOf(res.body));
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen)).toEqual(new Set(slugs));
    // Total ties fall back to the slug, so the order is fixed, not luck.
    expect(seen).toEqual([...slugs].sort());
  });

  it('budget band includes only in-range decks and excludes a deck with zero Scryfall cache coverage — which still appears under sort=newest', async () => {
    const cmdr = uid('Disco Budget Cmdr');
    const cheapCard = uid('disc-budget-cheap-card');
    const cheapCardOracle = uid('disc-budget-cheap-card-oracle');
    const cheapCmdrId = uid('disc-budget-cheap-cmdr');
    const cheapCmdrOracle = uid('disc-budget-cheap-cmdr-oracle');
    const midCard = uid('disc-budget-mid-card');
    const midCardOracle = uid('disc-budget-mid-card-oracle');
    const midCmdrId = uid('disc-budget-mid-cmdr');
    const midCmdrOracle = uid('disc-budget-mid-cmdr-oracle');
    const uncachedCard = uid('disc-budget-uncached-card'); // never seeded
    const uncachedCardOracle = uid('disc-budget-uncached-card-oracle');
    const uncachedCmdrId = uid('disc-budget-uncached-cmdr');
    const uncachedCmdrOracle = uid('disc-budget-uncached-cmdr-oracle');

    getScryfallCache().setMany([
      scryfallCard(cheapCmdrId, cheapCmdrOracle, '5.00'),
      scryfallCard(cheapCard, cheapCardOracle, '10.00'),
      scryfallCard(midCmdrId, midCmdrOracle, '5.00'),
      scryfallCard(midCard, midCardOracle, '100.00'),
      scryfallCard(uncachedCmdrId, uncachedCmdrOracle, '5.00'),
      // uncachedCard is deliberately never cached.
    ]);

    const cheap = await publishDeck({
      commander: { id: cheapCmdrId, oracle_id: cheapCmdrOracle, name: cmdr, color_identity: ['U'] },
      cards: [
        {
          slotId: 's1',
          card: { id: cheapCard, oracle_id: cheapCardOracle },
          allocatedCopyId: null,
        },
      ],
    });
    const mid = await publishDeck({
      commander: { id: midCmdrId, oracle_id: midCmdrOracle, name: cmdr, color_identity: ['U'] },
      cards: [
        { slotId: 's1', card: { id: midCard, oracle_id: midCardOracle }, allocatedCopyId: null },
      ],
    });
    const uncached = await publishDeck({
      commander: {
        id: uncachedCmdrId,
        oracle_id: uncachedCmdrOracle,
        name: cmdr,
        color_identity: ['U'],
      },
      cards: [
        {
          slotId: 's1',
          card: { id: uncachedCard, oracle_id: uncachedCardOracle },
          allocatedCopyId: null,
        },
      ],
    });

    const under50 = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, budget: 'under50' });
    expect(under50.status).toBe(200);
    expect(slugsOf(under50.body)).toEqual([cheap.slug]);
    expect(under50.body.decks[0].estimatedValueUsd).toBe(15);

    const midBand = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, budget: '50to150' });
    expect(slugsOf(midBand.body)).toEqual([mid.slug]);
    expect(midBand.body.decks[0].estimatedValueUsd).toBe(105);

    // The folded fix: no active budget filter -> the uncached deck still shows.
    const unfiltered = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, sort: 'newest' });
    const unfilteredSlugs = slugsOf(unfiltered.body);
    expect(unfilteredSlugs).toEqual(expect.arrayContaining([cheap.slug, mid.slug, uncached.slug]));
    const uncachedEntry = unfiltered.body.decks.find(
      (d: { slug: string }) => d.slug === uncached.slug
    );
    expect(uncachedEntry?.estimatedValueUsd).toBeNull();
  });

  it('paginates with correct hasMore/page math', async () => {
    const cmdr = uid('Disco Page Cmdr');
    const one = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const two = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const three = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    await stampPublication(one.deckId, { publishedAt: 1_000 });
    await stampPublication(two.deckId, { publishedAt: 2_000 });
    await stampPublication(three.deckId, { publishedAt: 3_000 });

    const page1 = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, pageSize: 2, page: 1 });
    expect(page1.status).toBe(200);
    expect(page1.body.page).toBe(1);
    expect(page1.body.hasMore).toBe(true);
    expect(slugsOf(page1.body)).toEqual([three.slug, two.slug]);

    const page2 = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr, pageSize: 2, page: 2 });
    expect(page2.status).toBe(200);
    expect(page2.body.page).toBe(2);
    expect(page2.body.hasMore).toBe(false);
    expect(slugsOf(page2.body)).toEqual([one.slug]);
  });

  it('attributes cardOracleIds/estimatedValueUsd per deck with no cross-deck bleed when multiple decks hydrate together', async () => {
    const cmdr = uid('Disco Bleed Cmdr');
    const aCmdrId = uid('disc-bleed-a-cmdr');
    const aCmdrOracle = uid('disc-bleed-a-cmdr-oracle');
    const bCmdrId = uid('disc-bleed-b-cmdr');
    const bCmdrOracle = uid('disc-bleed-b-cmdr-oracle');

    getScryfallCache().setMany([
      scryfallCard(aCmdrId, aCmdrOracle, '7.00'),
      scryfallCard(bCmdrId, bCmdrOracle, '9.00'),
    ]);

    const a = await publishDeck({
      commander: { id: aCmdrId, oracle_id: aCmdrOracle, name: cmdr, color_identity: ['U'] },
    });
    const b = await publishDeck({
      commander: { id: bCmdrId, oracle_id: bCmdrOracle, name: cmdr, color_identity: ['U'] },
    });

    const res = await request(app).get('/api/discover/decks').query({ commander: cmdr });
    expect(res.status).toBe(200);
    const aEntry = res.body.decks.find((d: { slug: string }) => d.slug === a.slug);
    const bEntry = res.body.decks.find((d: { slug: string }) => d.slug === b.slug);
    expect(aEntry.estimatedValueUsd).toBe(7);
    expect(aEntry.cardOracleIds).toEqual([aCmdrOracle]);
    expect(bEntry.estimatedValueUsd).toBe(9);
    expect(bEntry.cardOracleIds).toEqual([bCmdrOracle]);
  });

  it("carries the deck's own commander printing, and follows a printing change on sync", async () => {
    const cmdr = uid('Disco Printing Cmdr');
    const commander = (normal: string) => ({
      id: uid('c'),
      oracle_id: 'disco-printing-oracle',
      name: cmdr,
      color_identity: ['B'],
      image_uris: { normal },
    });
    const deck = await publishDeck({
      commander: commander('https://cards.scryfall.io/normal/cn2.jpg'),
    });
    const listed = async () => {
      const res = await request(app).get('/api/discover/decks').query({ commander: cmdr });
      expect(res.status).toBe(200);
      return res.body.decks.find((d: { slug: string }) => d.slug === deck.slug)!;
    };
    expect((await listed()).commanderImageNormal).toBe('https://cards.scryfall.io/grid/cn2.webp');

    // The owner swaps to the Secret Lair printing: the tile must follow it,
    // not a by-name lookup that lands on Scryfall's default printing.
    await setSnapshotViaSyncApi(request(app), deck.cookie, {
      decks: [
        makeDeckJson(deck.deckId, {
          commander: commander('https://cards.scryfall.io/normal/sld.jpg'),
        }),
      ],
    });
    // The publication refresh is fire-and-forget after the sync response.
    await vi.waitFor(async () =>
      expect((await listed()).commanderImageNormal).toBe('https://cards.scryfall.io/grid/sld.webp')
    );
  });

  it('carries the owner display name (JOIN users) and null avatar when unset', async () => {
    const cmdr = uid('Disco Owner Fields Cmdr');
    const deck = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });

    const res = await request(app).get('/api/discover/decks').query({ commander: cmdr });
    expect(res.status).toBe(200);
    const entry = res.body.decks.find((d: { slug: string }) => d.slug === deck.slug)!;
    // publishDeck() always sets a display name (publish requires one).
    expect(entry.ownerDisplayName).toEqual(expect.stringContaining('Disco Display Name'));
    expect(entry.ownerAvatarUrl).toBeNull();
  });

  it('carries the owner avatar image once set, with no cross-user bleed between two decks', async () => {
    const cmdr = uid('Disco Owner Avatar Cmdr');
    const withAvatar = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const withoutAvatar = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const avatarUserId = await userIdFromCookie(withAvatar.cookie);
    await stampAvatar(avatarUserId, 'https://cards.scryfall.io/art_crop/front/x.jpg');

    const res = await request(app).get('/api/discover/decks').query({ commander: cmdr });
    expect(res.status).toBe(200);
    const withAvatarEntry = res.body.decks.find(
      (d: { slug: string }) => d.slug === withAvatar.slug
    )!;
    const withoutAvatarEntry = res.body.decks.find(
      (d: { slug: string }) => d.slug === withoutAvatar.slug
    )!;
    expect(withAvatarEntry.ownerAvatarUrl).toBe('https://cards.scryfall.io/art/front/x.webp');
    expect(withoutAvatarEntry.ownerAvatarUrl).toBeNull();
  });

  it('also carries owner fields on GET /api/discover/bookmarks (same LISTING_COLUMNS)', async () => {
    const saverCookie = await makeUser(uid('disc-owner-fields-saver'));
    const deck = await publishDeck();
    const ownerId = await userIdFromCookie(deck.cookie);
    await stampAvatar(ownerId, 'https://cards.scryfall.io/art_crop/front/y.jpg');
    await request(app).post(`/api/discover/decks/${deck.slug}/bookmark`).set('Cookie', saverCookie);

    const res = await request(app).get('/api/discover/bookmarks').set('Cookie', saverCookie);
    expect(res.status).toBe(200);
    expect(res.body.decks[0].ownerAvatarUrl).toBe('https://cards.scryfall.io/art/front/y.webp');
    expect(res.body.decks[0].ownerDisplayName).toEqual(
      expect.stringContaining('Disco Display Name')
    );
  });
});

describe('GET /api/discover/decks/commanders', () => {
  it('returns prefix matches case-insensitively and excludes unpublished decks', async () => {
    const prefix = uid('Disco Type Match');
    await publishDeck({
      commander: {
        id: uid('c'),
        oracle_id: uid('o'),
        name: `${prefix} Alpha`,
        color_identity: ['U'],
      },
    });
    await publishDeck({
      commander: {
        id: uid('c'),
        oracle_id: uid('o'),
        name: `${prefix} Beta`,
        color_identity: ['U'],
      },
    });
    const gone = await publishDeck({
      commander: {
        id: uid('c'),
        oracle_id: uid('o'),
        name: `${prefix} Gone`,
        color_identity: ['U'],
      },
    });
    await unpublish(gone.cookie, gone.deckId);
    await publishDeck({
      commander: {
        id: uid('c'),
        oracle_id: uid('o'),
        name: uid('Disco Type Nomatch'),
        color_identity: ['U'],
      },
    });

    const res = await request(app)
      .get('/api/discover/decks/commanders')
      .query({ q: prefix.toUpperCase() }); // opposite case from storage
    expect(res.status).toBe(200);
    const names: string[] = res.body.commanders;
    expect(names).toContain(`${prefix} Alpha`);
    expect(names).toContain(`${prefix} Beta`);
    expect(names).not.toContain(`${prefix} Gone`);
  });

  it('caps results at 10', async () => {
    const cookie = await makeUser(uid('disc-cap-user'));
    const userId = await userIdFromCookie(cookie);
    const prefix = uid('Disco Cap Commander');
    await pool.query(
      `INSERT INTO deck_publications
         (user_id, deck_id, slug, deck_name, format, commander_name, color_identity, published_at, updated_at)
       SELECT $1, 'disc-cap-deck-' || g || '-' || $2, 'disc-cap-slug-' || g || '-' || $2, 'Deck ' || g,
              'commander', $2 || ' ' || g, '[]'::jsonb, g::bigint, g::bigint
         FROM generate_series(1, 11) AS g`,
      [userId, prefix]
    );

    const res = await request(app).get('/api/discover/decks/commanders').query({ q: prefix });
    expect(res.status).toBe(200);
    expect(res.body.commanders).toHaveLength(10);
  });

  it('requires q and rejects an overlong q', async () => {
    const empty = await request(app).get('/api/discover/decks/commanders').query({ q: '' });
    expect(empty.status).toBe(400);

    const tooLong = await request(app)
      .get('/api/discover/decks/commanders')
      .query({ q: 'x'.repeat(41) });
    expect(tooLong.status).toBe(400);
  });
});

describe('POST/DELETE /api/discover/decks/:slug/like', () => {
  it('is idempotent on repeat like (like_count stays 1, still 201) and unlike returns it to 0', async () => {
    const deck = await publishDeck();
    const likerCookie = await makeUser(uid('disc-liker'));

    const first = await request(app)
      .post(`/api/discover/decks/${deck.slug}/like`)
      .set('Cookie', likerCookie);
    expect(first.status).toBe(201);
    expect(first.body.likeCount).toBe(1);

    const second = await request(app)
      .post(`/api/discover/decks/${deck.slug}/like`)
      .set('Cookie', likerCookie);
    expect(second.status).toBe(201);
    expect(second.body.likeCount).toBe(1);

    const unlike = await request(app)
      .delete(`/api/discover/decks/${deck.slug}/like`)
      .set('Cookie', likerCookie);
    expect(unlike.status).toBe(204);

    const row = await pool.query<{ like_count: number }>(
      `SELECT like_count FROM deck_publications WHERE slug = $1`,
      [deck.slug]
    );
    expect(row.rows[0].like_count).toBe(0);
  });

  it('unlike without a prior like is a clean 204 no-op', async () => {
    const deck = await publishDeck();
    const likerCookie = await makeUser(uid('disc-liker-noop'));
    const res = await request(app)
      .delete(`/api/discover/decks/${deck.slug}/like`)
      .set('Cookie', likerCookie);
    expect(res.status).toBe(204);
  });

  it('404s liking an unpublished or nonexistent slug — never probes existence', async () => {
    const likerCookie = await makeUser(uid('disc-liker-404'));

    const nonexistent = await request(app)
      .post(`/api/discover/decks/${uid('disc-nonexistent-slug')}/like`)
      .set('Cookie', likerCookie);
    expect(nonexistent.status).toBe(404);

    const deck = await publishDeck();
    await unpublish(deck.cookie, deck.deckId);
    const unpublishedRes = await request(app)
      .post(`/api/discover/decks/${deck.slug}/like`)
      .set('Cookie', likerCookie);
    expect(unpublishedRes.status).toBe(404);
  });

  it('requires auth', async () => {
    const deck = await publishDeck();
    const res = await request(app).post(`/api/discover/decks/${deck.slug}/like`);
    expect(res.status).toBe(401);
  });
});

describe('POST/DELETE /api/discover/decks/:slug/bookmark', () => {
  it('mirrors like/unlike idempotency: repeat bookmark is a 201 no-op, unbookmark is always 204', async () => {
    const deck = await publishDeck();
    const saverCookie = await makeUser(uid('disc-saver'));

    const first = await request(app)
      .post(`/api/discover/decks/${deck.slug}/bookmark`)
      .set('Cookie', saverCookie);
    expect(first.status).toBe(201);

    const second = await request(app)
      .post(`/api/discover/decks/${deck.slug}/bookmark`)
      .set('Cookie', saverCookie);
    expect(second.status).toBe(201);

    const unsave = await request(app)
      .delete(`/api/discover/decks/${deck.slug}/bookmark`)
      .set('Cookie', saverCookie);
    expect(unsave.status).toBe(204);

    const unsaveAgain = await request(app)
      .delete(`/api/discover/decks/${deck.slug}/bookmark`)
      .set('Cookie', saverCookie);
    expect(unsaveAgain.status).toBe(204);
  });

  it('404s bookmarking an unpublished or nonexistent slug', async () => {
    const saverCookie = await makeUser(uid('disc-saver-404'));
    const res = await request(app)
      .post(`/api/discover/decks/${uid('disc-nonexistent-bm-slug')}/bookmark`)
      .set('Cookie', saverCookie);
    expect(res.status).toBe(404);
  });
});

describe('GET /api/discover/bookmarks', () => {
  it('returns the exact same field set as GET /api/discover/decks — the folded shape-parity fix', async () => {
    const cmdr = uid('Disco Bookmark Shape Cmdr');
    const saverCookie = await makeUser(uid('disc-shape-saver'));
    const deck = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    await request(app).post(`/api/discover/decks/${deck.slug}/bookmark`).set('Cookie', saverCookie);

    const listingRes = await request(app).get('/api/discover/decks').query({ commander: cmdr });
    const bookmarksRes = await request(app)
      .get('/api/discover/bookmarks')
      .set('Cookie', saverCookie);

    expect(listingRes.status).toBe(200);
    expect(bookmarksRes.status).toBe(200);
    expect(listingRes.body.decks).toHaveLength(1);
    expect(bookmarksRes.body.decks).toHaveLength(1);

    const listingKeys = Object.keys(listingRes.body.decks[0]).sort();
    const bookmarkKeys = Object.keys(bookmarksRes.body.decks[0]).sort();
    expect(bookmarkKeys).toEqual(listingKeys);
    expect(bookmarksRes.body.decks[0].slug).toBe(deck.slug);
    expect(bookmarksRes.body.decks[0].bookmarkedByViewer).toBe(true);
  });

  it('orders by bookmarked-at desc, and omits (without deleting) a target that later goes private', async () => {
    const saverCookie = await makeUser(uid('disc-bm-order-saver'));
    const saverId = await userIdFromCookie(saverCookie);
    const a = await publishDeck();
    const b = await publishDeck();

    await request(app).post(`/api/discover/decks/${a.slug}/bookmark`).set('Cookie', saverCookie);
    await request(app).post(`/api/discover/decks/${b.slug}/bookmark`).set('Cookie', saverCookie);
    await stampBookmarkTime(saverId, a.slug, 1_000);
    await stampBookmarkTime(saverId, b.slug, 2_000);

    const ordered = await request(app).get('/api/discover/bookmarks').set('Cookie', saverCookie);
    expect(slugsOf(ordered.body)).toEqual([b.slug, a.slug]);

    await unpublish(b.cookie, b.deckId);

    const afterUnpublish = await request(app)
      .get('/api/discover/bookmarks')
      .set('Cookie', saverCookie);
    expect(slugsOf(afterUnpublish.body)).toEqual([a.slug]);

    // The bookmark row itself still exists — omitted from this read, not
    // deleted, so a re-publish makes it reappear with no cleanup job.
    const raw = await pool.query(`SELECT 1 FROM deck_bookmarks WHERE user_id = $1 AND slug = $2`, [
      saverId,
      b.slug,
    ]);
    expect(raw.rowCount).toBe(1);
  });

  it('requires auth', async () => {
    const res = await request(app).get('/api/discover/bookmarks');
    expect(res.status).toBe(401);
  });
});

describe('GET /api/discover/decks — likedByViewer/bookmarkedByViewer', () => {
  it('is correct for an authed caller and both false for a guest, in one request', async () => {
    const cmdr = uid('Disco Viewer State Cmdr');
    const deck = await publishDeck({
      commander: { id: uid('c'), oracle_id: uid('o'), name: cmdr, color_identity: ['U'] },
    });
    const viewerCookie = await makeUser(uid('disc-viewer-state'));
    await request(app).post(`/api/discover/decks/${deck.slug}/like`).set('Cookie', viewerCookie);
    await request(app)
      .post(`/api/discover/decks/${deck.slug}/bookmark`)
      .set('Cookie', viewerCookie);

    const authedRes = await request(app)
      .get('/api/discover/decks')
      .query({ commander: cmdr })
      .set('Cookie', viewerCookie);
    expect(authedRes.status).toBe(200);
    expect(authedRes.body.decks[0].likedByViewer).toBe(true);
    expect(authedRes.body.decks[0].bookmarkedByViewer).toBe(true);
    expect(authedRes.body.decks[0].likeCount).toBe(1);

    const guestRes = await request(app).get('/api/discover/decks').query({ commander: cmdr });
    expect(guestRes.status).toBe(200);
    expect(guestRes.body.decks[0].likedByViewer).toBe(false);
    expect(guestRes.body.decks[0].bookmarkedByViewer).toBe(false);
    // Guest still sees the true public count, same as the authed viewer.
    expect(guestRes.body.decks[0].likeCount).toBe(1);
  });
});
