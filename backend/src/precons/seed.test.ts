import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import type { Pool } from 'pg';
import { createTestEnv, extractSessionCookie } from '../test-helpers';
import type { DeckSections } from '../deck-import';
import type { ProductSummary } from '../products';
import type { ScryfallCard } from '../types';
import { loadTrendingDecks } from '../aggregates/trending-decks';
import { lookupPublicDeckLandingMeta } from '../routes/public';
import { projectDeck } from '../shares/projections';
import { verifyLineage } from '../shares/lineage';
import { OFFICIAL_USER_ID, OFFICIAL_USERNAME } from './official-account';
import { syncPrecons, type PreconSource } from './seed';
import { preconDeckId, releaseDateMs } from './precon-deck';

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

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-09-28T12:00:00Z');

function card(name: string, identity: string[] = ['G']): ScryfallCard {
  return {
    id: `${name}-id`,
    oracle_id: `${name}-oracle`,
    name,
    color_identity: identity,
    type_line: 'Legendary Creature',
    prices: { usd: '1.00' },
    image_uris: { normal: `https://cards.scryfall.io/normal/${name}.jpg` },
  } as unknown as ScryfallCard;
}

function sections(
  commander: string,
  partner?: string,
  fetchErrorNames: string[] = []
): DeckSections {
  const cards = Array.from({ length: 98 }, (_, i) => card(`${commander} filler ${i}`));
  // The resolver lists a partner among the cards as well (deck-import.ts).
  if (partner) cards.unshift(card(partner));
  return {
    commander: card(commander),
    partner: partner ? card(partner) : null,
    companion: null,
    cards,
    sideboard: [],
    considering: [],
    unresolvedNames: [],
    fetchErrorNames,
  };
}

const PRODUCTS: ProductSummary[] = [
  {
    fileName: 'Heavenly_CMD',
    code: 'CMD',
    name: 'Heavenly Inferno',
    type: 'Commander Deck',
    releaseDate: '2011-06-17',
  },
  {
    fileName: 'Partners_C16',
    code: 'C16',
    name: 'Breed Lethality',
    type: 'Commander Deck',
    releaseDate: '2016-11-11',
  },
];

function fakeSource(
  products: ProductSummary[],
  resolved: Record<string, DeckSections | null>
): PreconSource & { resolves: string[] } {
  const resolves: string[] = [];
  return {
    resolves,
    list: async () => products,
    resolve: async (fileName) => {
      resolves.push(fileName);
      return resolved[fileName] ?? null;
    },
    setNames: async () => SET_NAMES,
  };
}

const SET_NAMES = new Map([
  ['CMD', 'Commander 2011'],
  ['C16', 'Commander 2016'],
]);

const RESOLVED = {
  Heavenly_CMD: sections('Kaalia of the Vast'),
  Partners_C16: sections('Ishai, Ojutai Dragonspeaker', 'Reyhan, Last of the Abzan'),
};

async function publicationFor(fileName: string) {
  const { rows } = await pool.query<{ slug: string; published_at: string; card_count: number }>(
    `SELECT slug, published_at, card_count FROM deck_publications WHERE user_id = $1 AND deck_id = $2`,
    [OFFICIAL_USER_ID, preconDeckId(fileName)]
  );
  return rows[0];
}

async function register(username: string): Promise<string> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'correct horse battery', email: `${username}@example.test` });
  expect(res.status).toBe(201);
  return extractSessionCookie(res.headers['set-cookie'])!;
}

describe('syncPrecons', () => {
  it('publishes every precon under the house account, dated by release', async () => {
    const source = fakeSource(PRODUCTS, RESOLVED);
    const result = await syncPrecons(source, { now: NOW });
    expect(result).toEqual({ published: 2, refreshed: 0, skipped: 0, named: 0 });

    const user = await pool.query<{
      username: string;
      is_official: boolean;
      password_hash: string | null;
    }>(`SELECT username, is_official, password_hash FROM users WHERE id = $1`, [OFFICIAL_USER_ID]);
    expect(user.rows[0]).toEqual({
      username: OFFICIAL_USERNAME,
      is_official: true,
      password_hash: null,
    });

    const kaalia = await publicationFor('Heavenly_CMD');
    expect(Number(kaalia.published_at)).toBe(releaseDateMs('2011-06-17'));
    expect(kaalia.card_count).toBe(99);

    // The partner sits in the command zone and comes out of the 99.
    const partners = await pool.query<{
      data: { partnerCommander: { name: string }; cards: unknown[] };
    }>(`SELECT data FROM user_decks WHERE user_id = $1 AND id = $2`, [
      OFFICIAL_USER_ID,
      preconDeckId('Partners_C16'),
    ]);
    expect(partners.rows[0].data.partnerCommander.name).toBe('Reyhan, Last of the Abzan');
    expect(partners.rows[0].data.cards).toHaveLength(98);
    expect((await publicationFor('Partners_C16')).card_count).toBe(100);
  });

  it('does nothing on a rerun while the stored copies are fresh', async () => {
    const source = fakeSource(PRODUCTS, RESOLVED);
    const result = await syncPrecons(source, { now: NOW + DAY });
    expect(result).toEqual({ published: 0, refreshed: 0, skipped: 0, named: 0 });
    expect(source.resolves).toEqual([]);
  });

  it('refreshes stale copies, oldest first and bounded, keeping slug and date', async () => {
    const before = await publicationFor('Heavenly_CMD');
    const source = fakeSource(PRODUCTS, RESOLVED);
    const result = await syncPrecons(source, { now: NOW + 8 * DAY, refreshLimit: 1 });
    expect(result).toEqual({ published: 0, refreshed: 1, skipped: 0, named: 0 });
    expect(source.resolves).toHaveLength(1);

    const after = await publicationFor('Heavenly_CMD');
    expect(after.slug).toBe(before.slug);
    expect(after.published_at).toBe(before.published_at);
  });

  it('skips a precon whose resolve could not reach Scryfall, and one with no commander', async () => {
    const products: ProductSummary[] = [
      ...PRODUCTS,
      {
        fileName: 'Outage_X',
        code: 'X',
        name: 'Outage',
        type: 'Commander Deck',
        releaseDate: '2024-01-01',
      },
      {
        fileName: 'NoCmdr_Y',
        code: 'Y',
        name: 'No Commander',
        type: 'Commander Deck',
        releaseDate: '2024-01-01',
      },
    ];
    const noCommander = { ...sections('Nobody'), commander: null };
    const source = fakeSource(products, {
      ...RESOLVED,
      Outage_X: sections('Somebody', undefined, ['Somebody filler 3']),
      NoCmdr_Y: noCommander,
    });
    const result = await syncPrecons(source, { now: NOW + 8 * DAY, refreshLimit: 0 });
    expect(result).toEqual({ published: 0, refreshed: 0, skipped: 2, named: 0 });
    expect(await publicationFor('Outage_X')).toBeUndefined();
    expect(await publicationFor('NoCmdr_Y')).toBeUndefined();
  });
});

describe('the product a precon is credited to', () => {
  async function storedSourceProduct(fileName: string) {
    const { rows } = await pool.query<{ data: { sourceProduct?: Record<string, string> } }>(
      `SELECT data FROM user_decks WHERE user_id = $1 AND id = $2`,
      [OFFICIAL_USER_ID, preconDeckId(fileName)]
    );
    return rows[0].data.sourceProduct;
  }

  it('is stamped with its set name when stored', async () => {
    expect(await storedSourceProduct('Heavenly_CMD')).toEqual({
      code: 'CMD',
      fileName: 'Heavenly_CMD',
      name: 'Heavenly Inferno',
      releaseDate: '2011-06-17',
      setName: 'Commander 2011',
    });
  });

  it('names a stored precon that lacks it in place, without a re-resolve', async () => {
    await pool.query(
      `UPDATE user_decks SET data = data - 'sourceProduct' WHERE user_id = $1 AND id = $2`,
      [OFFICIAL_USER_ID, preconDeckId('Partners_C16')]
    );
    const source = fakeSource(PRODUCTS, RESOLVED);
    const result = await syncPrecons(source, { now: NOW + 8 * DAY, refreshLimit: 0 });
    expect(result).toEqual({ published: 0, refreshed: 0, skipped: 0, named: 1 });
    expect(source.resolves).toEqual([]);
    expect((await storedSourceProduct('Partners_C16'))?.setName).toBe('Commander 2016');

    // Named once: the next run has nothing to do.
    const again = await syncPrecons(fakeSource(PRODUCTS, RESOLVED), {
      now: NOW + 8 * DAY,
      refreshLimit: 0,
    });
    expect(again.named).toBe(0);
  });

  it('Discover credits the product on the precons shelf and on nobody else', async () => {
    const precons = await request(app).get('/api/discover/decks?source=precons');
    const kaalia = precons.body.decks.find((d: { name: string }) => d.name === 'Heavenly Inferno');
    expect(kaalia.officialSource).toEqual({ setName: 'Commander 2011', year: 2011 });

    const community = await request(app).get('/api/discover/decks');
    for (const d of community.body.decks) expect(d.officialSource).toBeNull();
  });

  it('the crawler page and link preview credit the product, not the account', async () => {
    const { slug } = await publicationFor('Heavenly_CMD');
    const meta = await lookupPublicDeckLandingMeta(slug);
    expect(meta?.title).toBe('Heavenly Inferno · Official Commander precon');
    expect(meta?.description).toMatch(
      /^Official precon · Commander 2011\. 99 cards, led by Kaalia/
    );
    expect(meta?.body).toContain('>Official precon · Commander 2011</a>');
    expect(meta?.body).not.toContain('/u/spellcontrol');

    // A partner precon counts both commanders: 98 cards plus two in the
    // command zone is the printed 100.
    const partners = await lookupPublicDeckLandingMeta((await publicationFor('Partners_C16')).slug);
    expect(partners?.description).toMatch(/^Official precon · Commander 2016\. 100 cards, led by/);
  });
});

describe("a copy's lineage", () => {
  const owner = { username: 'copier', displayName: null };
  const copy = (forkedFrom: Record<string, unknown>) =>
    projectDeck(owner, { id: 'c1', name: 'My copy', forkedFrom })!;

  it('is official when the origin is published by the house account', async () => {
    const { slug } = await publicationFor('Heavenly_CMD');
    // Even a copy made before the flag existed: the server checks the origin.
    const verified = await verifyLineage(
      copy({ slug, ownerUsername: OFFICIAL_USERNAME, deckName: 'Heavenly Inferno' })
    );
    expect(verified.forkedFrom?.official).toBe(true);
  });

  // The blob is the copier's own synced data: a stored flag or a typed-in
  // handle must not make a deck read "Copied from the X precon".
  it('ignores a forged official flag and handle', async () => {
    const forged = copy({
      slug: 'not-a-precon-slug',
      ownerUsername: OFFICIAL_USERNAME,
      deckName: 'Heavenly Inferno',
      official: true,
    });
    expect(forged.forkedFrom).not.toHaveProperty('official');
    expect((await verifyLineage(forged)).forkedFrom).not.toHaveProperty('official');
  });
});

describe('the house account stays out of community surfaces', () => {
  it('Discover lists precons only on their own shelf', async () => {
    const community = await request(app).get('/api/discover/decks');
    expect(community.status).toBe(200);
    expect(
      community.body.decks.some(
        (d: { ownerUsername: string }) => d.ownerUsername === OFFICIAL_USERNAME
      )
    ).toBe(false);

    const precons = await request(app).get('/api/discover/decks?source=precons');
    expect(precons.status).toBe(200);
    const names = precons.body.decks.map((d: { name: string }) => d.name);
    // Newest release first.
    expect(names).toEqual(['Breed Lethality', 'Heavenly Inferno']);
  });

  it('the commander typeahead follows the shelf', async () => {
    const community = await request(app).get('/api/discover/decks/commanders?q=Kaa');
    expect(community.body.commanders).toEqual([]);
    const precons = await request(app).get('/api/discover/decks/commanders?q=Kaa&source=precons');
    expect(precons.body.commanders).toEqual(['Kaalia of the Vast']);
  });

  it('a precon never trends, however many players like it', async () => {
    const { slug } = await publicationFor('Heavenly_CMD');
    for (const name of ['liker-a', 'liker-b', 'liker-c']) {
      const cookie = await register(name);
      const like = await request(app)
        .post(`/api/discover/decks/${slug}/like`)
        .set('Cookie', cookie);
      expect(like.status).toBe(201);
    }
    const trending = await loadTrendingDecks(Date.now());
    expect(trending.map((d) => d.slug)).not.toContain(slug);
  });

  it('user search and friend requests skip it', async () => {
    const cookie = await register('seeker');
    const search = await request(app).get('/api/users/search?q=spellc').set('Cookie', cookie);
    expect(search.status).toBe(200);
    expect(search.body.users).toEqual([]);

    const friend = await request(app)
      .post('/api/friends/requests')
      .set('Cookie', cookie)
      .send({ username: OFFICIAL_USERNAME });
    expect(friend.status).toBe(404);
  });

  it('its profile and deck pages say it is official', async () => {
    const profile = await request(app).get(`/api/public/users/${OFFICIAL_USERNAME}`);
    expect(profile.status).toBe(200);
    expect(profile.body.isOfficial).toBe(true);
    expect(profile.body.displayName).toBe('SpellControl');
    expect(profile.body.decks.map((d: { name: string }) => d.name)).toEqual([
      'Breed Lethality',
      'Heavenly Inferno',
    ]);
    expect(profile.body.collection.canView).toBe(false);

    const { slug } = await publicationFor('Heavenly_CMD');
    const page = await request(app).get(`/api/public/decks/${slug}`);
    expect(page.status).toBe(200);
    expect(page.body.official).toBe(true);
  });
});

describe('an upcoming precon', () => {
  it('is dated today, never in the future', async () => {
    const upcoming: ProductSummary = {
      fileName: 'Upcoming_ZZZ',
      code: 'ZZZ',
      name: 'Not Out Yet',
      type: 'Commander Deck',
      releaseDate: '2027-03-01',
    };
    const source = fakeSource([...PRODUCTS, upcoming], {
      ...RESOLVED,
      Upcoming_ZZZ: sections('Future Commander'),
    });
    await syncPrecons(source, { now: NOW + 2 * DAY, refreshLimit: 0 });
    expect(Number((await publicationFor('Upcoming_ZZZ')).published_at)).toBe(NOW + 2 * DAY);
  });
});

describe('a precon stored while the set list is down', () => {
  it('still stores a precon when the set list is unreachable', async () => {
    const upcoming: ProductSummary = {
      fileName: 'NoSets_QQQ',
      code: 'QQQ',
      name: 'No Sets',
      type: 'Commander Deck',
      releaseDate: '2024-01-01',
    };
    const source = {
      ...fakeSource([...PRODUCTS, upcoming], { ...RESOLVED, NoSets_QQQ: sections('Setless') }),
      setNames: async () => {
        throw new Error('scryfall down');
      },
    };
    const result = await syncPrecons(source, { now: NOW + 8 * DAY, refreshLimit: 0 });
    expect(result.published).toBe(1);
    const { rows } = await pool.query<{ data: { sourceProduct: object } }>(
      `SELECT data FROM user_decks WHERE user_id = $1 AND id = $2`,
      [OFFICIAL_USER_ID, preconDeckId('NoSets_QQQ')]
    );
    expect(rows[0].data.sourceProduct).not.toHaveProperty('setName');

    // Until a later run names it, the shelf credits it by its year alone.
    const precons = await request(app).get('/api/discover/decks?source=precons');
    const unnamed = precons.body.decks.find((d: { name: string }) => d.name === 'No Sets');
    expect(unnamed.officialSource).toEqual({ setName: null, year: 2024 });
  });

  // A stale refresh rewrites the whole stored deck. Without the set list it
  // must keep the name the deck already has, or a day-long Scryfall outage
  // would blank the credit on every precon it refreshed.
  it('keeps the set name of a precon it refreshes', async () => {
    const source = {
      ...fakeSource(PRODUCTS, RESOLVED),
      setNames: async () => {
        throw new Error('scryfall down');
      },
    };
    const result = await syncPrecons(source, { now: NOW + 60 * DAY, refreshLimit: 10 });
    expect(source.resolves).toContain('Heavenly_CMD');
    expect(result.refreshed).toBeGreaterThan(0);
    const { rows } = await pool.query<{ data: { sourceProduct: { setName?: string } } }>(
      `SELECT data FROM user_decks WHERE user_id = $1 AND id = $2`,
      [OFFICIAL_USER_ID, preconDeckId('Heavenly_CMD')]
    );
    expect(rows[0].data.sourceProduct.setName).toBe('Commander 2011');
  });
});
