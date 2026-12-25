import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import { createTestEnv, extractSessionCookie, setSnapshotViaSyncApi } from '../test-helpers';
import { unpublishDeleted } from '../publications/unpublish';
import { MAX_RESTORE_IDS } from './publications';
import { resourceLandingLookup, resourcePageCache } from '../publications/resource-pages';
import { loadDynamicEntries } from '../sitemap';
import type { PoolClient } from 'pg';
import { getPool } from '../db';
import { lookupPublicUserLandingMeta } from './public';

// The set list is stored in the card cache: give this file its own, so a list
// an earlier run stored can't hide the outage case below.
vi.hoisted(() => {
  process.env.DB_PATH = ':memory:';
});

// Who can see a binder or a list (E401): Public / Friends / Private, for every
// kind of viewer. Public is a /b/:slug or /l/:slug page; Friends is a
// friends-audience share; Private is neither. Existing link shares keep working
// until the owner picks a rung.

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

async function makeUser(username: string): Promise<string> {
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'correct horse battery', email: `${username}@example.test` });
  expect(reg.status).toBe(201);
  return extractSessionCookie(reg.headers['set-cookie'])!;
}

async function befriend(a: string, aName: string, b: string, bName: string) {
  await request(app).post('/api/friends/requests').set('Cookie', a).send({ username: bName });
  const r = await request(app)
    .post('/api/friends/requests')
    .set('Cookie', b)
    .send({ username: aName });
  expect(r.body.friendStatus).toBe('friends');
}

const card = (name: string, typeLine: string) => ({
  copyId: `copy-${name}`,
  name,
  scryfallId: `${name}-id`,
  setCode: 'cmr',
  setName: 'Commander Legends',
  collectorNumber: '1',
  rarity: 'uncommon',
  finish: 'nonfoil',
  foil: false,
  purchasePrice: 1,
  cmc: 1,
  typeLine,
  importId: 'import-1',
  sourceFormat: 'manabox',
  sourceCategory: 'x',
});

async function seed(
  cookie: string,
  names = { list: 'Wantlist', binder: 'Artifacts <b>' },
  sortField = 'color'
) {
  await setSnapshotViaSyncApi(request(app), cookie, {
    collection: {
      fileName: 'export.csv',
      cards: [card('Sol Ring', 'Artifact'), card('Llanowar Elves', 'Creature — Elf')],
      scryfallHits: 2,
      scryfallMisses: 0,
      uploadedAt: 1700000000000,
      lists: [
        {
          id: 'l-1',
          name: names.list,
          entries: [
            {
              id: 'e1',
              name: 'Mana Crypt',
              scryfallId: 'mc',
              setCode: 'eld',
              collectorNumber: '1',
              finish: 'nonfoil',
              quantity: 2,
            },
          ],
          order: 0,
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
        },
      ],
    },
    binders: [
      {
        id: 'b-1',
        name: names.binder,
        position: 0,
        filterGroups: [
          { filter: { typeChips: { chips: [{ value: 'artifact', negate: false }], joiners: [] } } },
        ],
        sorts: [{ field: sortField, dir: 'asc' }],
        pocketSize: 9,
        doubleSided: false,
        fixedCapacity: null,
        color: '#c2a14a',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      },
    ],
  });
}

describe('a binder page does not wait on Scryfall', () => {
  it('asks for the set list only when the binder sorts by release date', async () => {
    const outside = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('Scryfall is unreachable'));
    const owner = await makeUser('rv-own-offline');
    await seed(owner);
    const pub = await request(app).post('/api/publications/binders/b-1').set('Cookie', owner);
    expect(
      (await request(app).get(`/api/public/binders/${pub.body.publication.slug}`)).status
    ).toBe(200);
    const link = await request(app)
      .post('/api/shares')
      .set('Cookie', owner)
      .send({ kind: 'binder', resourceId: 'b-1' });
    expect((await request(app).get(`/api/shares/public/${link.body.share.token}`)).status).toBe(
      200
    );
    expect(outside).not.toHaveBeenCalled();
    outside.mockRestore();
  });
});

describe('a release-date binder while the set list is unavailable', () => {
  it('is served undated and not kept, then dated once Scryfall answers', async () => {
    const outside = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('Scryfall is unreachable'));
    const owner = await makeUser('rv-own-undated');
    await seed(owner, undefined, 'setReleaseDate');
    const pub = await request(app).post('/api/publications/binders/b-1').set('Cookie', owner);
    const slug = pub.body.publication.slug as string;
    const page = await request(app).get(`/api/public/binders/${slug}`);
    expect(page.status).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect((await resourceLandingLookup('binder')(slug))?.noStore).toBe(true);
    expect(resourcePageCache.get(slug)).toBeNull();

    // A link share takes a binder off its public page, so it has its own owner.
    const sharer = await makeUser('rv-own-undated-link');
    await seed(sharer, undefined, 'setReleaseDate');
    const link = await request(app)
      .post('/api/shares')
      .set('Cookie', sharer)
      .send({ kind: 'binder', resourceId: 'b-1' });
    const shared = await request(app).get(`/api/shares/public/${link.body.share.token}`);
    expect(shared.status).toBe(200);
    expect(shared.headers['cache-control']).toBe('no-store');

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    outside.mockResolvedValue(
      new Response(JSON.stringify({ data: [{ code: 'cmr', released_at: '2020-11-20' }] }))
    );
    const res = await request(app).get(`/api/public/binders/${slug}`);
    expect(res.headers['cache-control']).toBeUndefined();
    expect(resourcePageCache.get(slug)).not.toBeNull();
    vi.useRealTimers();
    outside.mockRestore();
  });
});

const KINDS = [
  { kind: 'binder', segment: 'binders', id: 'b-1', name: 'Artifacts <b>', card: 'Sol Ring' },
  { kind: 'list', segment: 'lists', id: 'l-1', name: 'Wantlist', card: 'Mana Crypt' },
] as const;

for (const k of KINDS) {
  describe(`${k.kind} visibility`, () => {
    const names = {
      owner: `rv-own-${k.kind}`,
      friend: `rv-fri-${k.kind}`,
      stranger: `rv-str-${k.kind}`,
    };
    let owner: string;
    let friend: string;
    let stranger: string;

    beforeAll(async () => {
      owner = await makeUser(names.owner);
      friend = await makeUser(names.friend);
      stranger = await makeUser(names.stranger);
      await befriend(owner, names.owner, friend, names.friend);
      await seed(owner);
    });

    const publish = () =>
      request(app).post(`/api/publications/${k.segment}/${k.id}`).set('Cookie', owner);
    const unpublish = () =>
      request(app).delete(`/api/publications/${k.segment}/${k.id}`).set('Cookie', owner);
    const mint = (audience: 'link' | 'friends') =>
      request(app)
        .post('/api/shares')
        .set('Cookie', owner)
        .send({ kind: k.kind, resourceId: k.id, audience });
    const read = (path: string, cookie?: string) => {
      const r = request(app).get(path);
      return cookie ? r.set('Cookie', cookie) : r;
    };
    const slugOf = async () =>
      (await read(`/api/publications/${k.segment}/${k.id}`, owner)).body.publication.slug as string;

    it('private (never shared): any slug answers 404 for every viewer', async () => {
      for (const cookie of [undefined, owner, friend, stranger]) {
        expect((await read(`/api/public/${k.segment}/anything-12345678`, cookie)).status).toBe(404);
      }
      const status = await read(`/api/publications/${k.segment}/${k.id}`, owner);
      expect(status.body.publication).toBeNull();
    });

    it('a signed-out caller cannot publish; a foreign or missing id is 404', async () => {
      expect((await request(app).post(`/api/publications/${k.segment}/${k.id}`)).status).toBe(401);
      const foreign = await request(app)
        .post(`/api/publications/${k.segment}/${k.id}`)
        .set('Cookie', stranger);
      expect(foreign.status).toBe(404);
      const missing = await request(app)
        .post(`/api/publications/${k.segment}/nope`)
        .set('Cookie', owner);
      expect(missing.status).toBe(404);
    });

    it('a legacy link share keeps working until a rung is picked', async () => {
      const token = (await mint('link')).body.share.token as string;
      for (const cookie of [undefined, owner, friend, stranger]) {
        expect((await read(`/api/shares/public/${token}`, cookie)).status).toBe(200);
      }
    });

    it('public: every viewer reads the slug page; publishing retires the link share', async () => {
      const token = (await mint('link')).body.share.token as string;
      const pub = await publish();
      expect(pub.status).toBe(201);
      const slug = pub.body.publication.slug as string;
      expect(slug).toMatch(/^[a-z0-9-]+-[0-9a-f]{8}$/);
      for (const cookie of [undefined, owner, friend, stranger]) {
        const res = await read(`/api/public/${k.segment}/${slug}`, cookie);
        expect(res.status).toBe(200);
        expect(res.body.kind).toBe(k.kind);
        expect(res.body.data.name).toBe(k.name);
      }
      expect((await read(`/api/shares/public/${token}`)).status).toBe(404);
      const other = k.kind === 'binder' ? 'lists' : 'binders';
      expect((await read(`/api/public/${other}/${slug}`)).status).toBe(404);
      expect((await publish()).body.publication.slug).toBe(slug);
    });

    it('public: listed on the profile and in the sitemap, with an indexable escaped landing', async () => {
      const profile = await read(`/api/public/users/${names.owner}`);
      const rows = profile.body[k.segment] as Array<{ slug: string; name: string }>;
      expect(rows).toHaveLength(1);
      expect(rows[0].name).toBe(k.name);
      const prefix = k.kind === 'binder' ? '/b/' : '/l/';
      expect((await loadDynamicEntries()).map((e) => e.path)).toContain(`${prefix}${rows[0].slug}`);

      const meta = await resourceLandingLookup(k.kind)(rows[0].slug);
      expect(meta?.indexable).toBe(true);
      expect(meta?.url).toBe(`https://spellcontrol.com${prefix}${rows[0].slug}`);
      expect(meta?.body).toContain(k.card);
      expect(meta?.body).not.toContain('<b>');
      expect(await resourceLandingLookup(k.kind)('nope-00000000')).toBeNull();
    });

    it('friends: friend and owner read it, a stranger gets 403, signed-out 401; the page is gone', async () => {
      const slug = await slugOf();
      const res = await mint('friends');
      expect(res.status).toBe(201);
      const token = res.body.share.token as string;
      expect((await read(`/api/shares/public/${token}`, owner)).status).toBe(200);
      expect((await read(`/api/shares/public/${token}`, friend)).status).toBe(200);
      expect((await read(`/api/shares/public/${token}`, stranger)).status).toBe(403);
      expect((await read(`/api/shares/public/${token}`)).status).toBe(401);
      for (const cookie of [undefined, owner, friend, stranger]) {
        expect((await read(`/api/public/${k.segment}/${slug}`, cookie)).status).toBe(404);
      }
      const profile = await read(`/api/public/users/${names.owner}`);
      expect(profile.body[k.segment]).toEqual([]);
      expect(await resourceLandingLookup(k.kind)(slug)).toBeNull();
    });

    it('private again: unpublish is retry-safe and the page 404s', async () => {
      const slug = (await publish()).body.publication.slug as string;
      expect((await unpublish()).status).toBe(204);
      expect((await unpublish()).status).toBe(404);
      expect((await read(`/api/public/${k.segment}/${slug}`)).status).toBe(404);
      const status = await read(`/api/publications/${k.segment}/${k.id}`, owner);
      expect(status.body.publication.unpublishedAt).not.toBeNull();
    });

    it('a deleted resource cannot be published', async () => {
      await setSnapshotViaSyncApi(request(app), owner, {
        collection: {
          fileName: 'x.csv',
          cards: [],
          scryfallHits: 0,
          scryfallMisses: 0,
          uploadedAt: 1,
          lists: [],
        },
        binders: [],
      });
      expect((await publish()).status).toBe(404);
    });
  });
}

// The profile shelf (/u/:name) reads the live binder and list rows, the same as
// the /b and /l pages, so a rename through sync shows on both, and a deleted
// resource leaves the shelf and the sitemap instead of linking to a 404.
describe('profile shelf follows the live binder and list', () => {
  const ownerName = 'rv-shelf-own';
  const strangerName = 'rv-shelf-str';
  let owner: string;
  let stranger: string;
  const profile = () => request(app).get(`/api/public/users/${ownerName}`);
  const shelfNames = async () => {
    const body = (await profile()).body as Record<string, Array<{ name: string }>>;
    return { binders: body.binders.map((r) => r.name), lists: body.lists.map((r) => r.name) };
  };

  beforeAll(async () => {
    owner = await makeUser(ownerName);
    stranger = await makeUser(strangerName);
    await seed(owner);
    // Same resource ids on another account: the join must never read them.
    await seed(stranger, { list: 'Stranger list', binder: 'Stranger binder' });
    for (const segment of ['binders', 'lists']) {
      const id = segment === 'binders' ? 'b-1' : 'l-1';
      const pub = await request(app)
        .post(`/api/publications/${segment}/${id}`)
        .set('Cookie', owner);
      expect(pub.status).toBe(201);
    }
  });

  it('a rename through sync shows on the profile and on the page', async () => {
    // Warm the 60 s profile and page caches first, as a real visitor would.
    expect(await shelfNames()).toEqual({ binders: ['Artifacts <b>'], lists: ['Wantlist'] });
    const slugs = (await profile()).body as Record<string, Array<{ slug: string }>>;
    const binderSlug = slugs.binders[0].slug;
    const listSlug = slugs.lists[0].slug;
    await request(app).get(`/api/public/binders/${binderSlug}`);
    await request(app).get(`/api/public/lists/${listSlug}`);

    await seed(owner, { list: 'Trade bait', binder: 'Rocks' });

    await expect.poll(shelfNames).toEqual({ binders: ['Rocks'], lists: ['Trade bait'] });
    await expect
      .poll(
        async () => (await request(app).get(`/api/public/binders/${binderSlug}`)).body.data?.name
      )
      .toBe('Rocks');
    await expect
      .poll(async () => (await request(app).get(`/api/public/lists/${listSlug}`)).body.data?.name)
      .toBe('Trade bait');
  });

  it('an unpublished resource stays off the shelf after a rename', async () => {
    const del = await request(app).delete('/api/publications/lists/l-1').set('Cookie', owner);
    expect(del.status).toBe(204);
    await seed(owner, { list: 'Renamed while private', binder: 'Rocks' });
    await expect.poll(shelfNames).toEqual({ binders: ['Rocks'], lists: [] });
  });

  it('a deleted binder leaves the shelf and the sitemap', async () => {
    const slug = ((await profile()).body.binders as Array<{ slug: string }>)[0].slug;
    await setSnapshotViaSyncApi(request(app), owner, {
      collection: {
        fileName: 'x.csv',
        cards: [],
        scryfallHits: 0,
        scryfallMisses: 0,
        uploadedAt: 1,
        lists: [],
      },
      binders: [],
    });
    await expect.poll(shelfNames).toEqual({ binders: [], lists: [] });
    const paths = (await loadDynamicEntries()).map((e) => e.path);
    expect(paths).not.toContain(`/b/${slug}`);
    expect(paths).not.toContain(`/u/${ownerName}`);
    expect((await request(app).get(`/api/public/binders/${slug}`)).status).toBe(404);
  });
});

// Deleting a published binder or list unpublishes it, in the sync transaction,
// so a stale device re-sending the same id brings it back private, not public.
describe('a deleted binder or list stops being public', () => {
  async function publishedOwner(name: string) {
    const cookie = await makeUser(name);
    await seed(cookie);
    const slugs: Record<'binder' | 'list', string> = { binder: '', list: '' };
    for (const k of KINDS) {
      const pub = await request(app)
        .post(`/api/publications/${k.segment}/${k.id}`)
        .set('Cookie', cookie);
      expect(pub.status).toBe(201);
      slugs[k.kind] = pub.body.publication.slug as string;
    }
    return { cookie, slugs };
  }
  const emptyCollection = {
    collection: {
      fileName: 'x.csv',
      cards: [],
      scryfallHits: 0,
      scryfallMisses: 0,
      uploadedAt: 1,
      lists: [],
    },
    binders: [],
  };
  const shelf = async (name: string) => {
    const body = (await request(app).get(`/api/public/users/${name}`)).body as Record<
      string,
      unknown[]
    >;
    return { binders: body.binders, lists: body.lists };
  };
  const expectPrivate = async (name: string, slugs: Record<'binder' | 'list', string>) => {
    await expect.poll(() => shelf(name)).toEqual({ binders: [], lists: [] });
    expect((await request(app).get(`/api/public/binders/${slugs.binder}`)).status).toBe(404);
    expect((await request(app).get(`/api/public/lists/${slugs.list}`)).status).toBe(404);
    const paths = (await loadDynamicEntries()).map((e) => e.path);
    expect(paths).not.toContain(`/b/${slugs.binder}`);
    expect(paths).not.toContain(`/l/${slugs.list}`);
    expect(paths).not.toContain(`/u/${name}`);
    expect(await lookupPublicUserLandingMeta(name)).toBeNull();
  };

  it('a stale device re-sending a deleted binder and list brings them back private', async () => {
    const name = 'rv-resurrect';
    const { cookie, slugs } = await publishedOwner(name);
    await setSnapshotViaSyncApi(request(app), cookie, emptyCollection);
    // The same ids come back from a device that never saw the delete.
    await seed(cookie, { list: 'Wantlist', binder: 'Artifacts <b>' });
    await expectPrivate(name, slugs);
    for (const k of KINDS) {
      const status = await request(app)
        .get(`/api/publications/${k.segment}/${k.id}`)
        .set('Cookie', cookie);
      expect(status.body.publication.unpublishedAt).not.toBeNull();
      expect(status.body.publication.slug).toBe(slugs[k.kind]);
    }
  });

  it('clear-collection unpublishes every list it deletes', async () => {
    const name = 'rv-clear';
    const { cookie, slugs } = await publishedOwner(name);
    // Take the binder down first so the list is the only publication.
    expect(
      (await request(app).delete('/api/publications/binders/b-1').set('Cookie', cookie)).status
    ).toBe(204);
    // Warm the list page and the profile so the test also covers their caches.
    expect((await request(app).get(`/api/public/lists/${slugs.list}`)).status).toBe(200);
    expect((await shelf(name)).lists).toHaveLength(1);
    const clear = await request(app).post('/api/sync/clear-collection').set('Cookie', cookie);
    expect(clear.status).toBe(200);
    expect(clear.body.cleared.list).toBe(1);
    await seed(cookie, { list: 'Wantlist', binder: 'Artifacts <b>' });
    await expectPrivate(name, slugs);
  });

  it('a resource deleted before this shipped (still marked published) is not live anywhere', async () => {
    const name = 'rv-legacy';
    const { slugs } = await publishedOwner(name);
    // Tombstone both rows the way a pre-fix delete left them: publication still live.
    await getPool().query(
      `UPDATE user_binders SET data = NULL, deleted_at = 1
        WHERE user_id = (SELECT id FROM users WHERE username = $1)`,
      [name]
    );
    await getPool().query(
      `UPDATE user_lists SET data = NULL, deleted_at = 1
        WHERE user_id = (SELECT id FROM users WHERE username = $1)`,
      [name]
    );
    const live = await getPool().query(
      `SELECT 1 FROM resource_publications rp JOIN users u ON u.id = rp.user_id
        WHERE u.username = $1 AND rp.unpublished_at IS NULL`,
      [name]
    );
    expect(live.rows).toHaveLength(2);
    await expectPrivate(name, slugs);
  });

  it('a push of cards alone refreshes a published binder page', async () => {
    const name = 'rv-cards';
    const { cookie, slugs } = await publishedOwner(name);
    const page = () => request(app).get(`/api/public/binders/${slugs.binder}`);
    expect((await page()).body.data.totalCards).toBe(1);
    const push = await request(app)
      .post('/api/sync')
      .set('Cookie', cookie)
      .send({
        upserts: [
          {
            kind: 'card',
            id: 'copy-Mind Stone',
            data: card('Mind Stone', 'Artifact'),
            importId: 'import-1',
          },
        ],
        deletions: [],
      });
    expect(push.status).toBe(200);
    await expect.poll(async () => (await page()).body.data.totalCards).toBe(2);
  });
});

const userIdOf = async (name: string) =>
  (await getPool().query<{ id: string }>(`SELECT id FROM users WHERE username = $1`, [name]))
    .rows[0].id;
const pubRow = async (name: string, kind: 'binder' | 'list', id: string) =>
  (
    await getPool().query<{ reason: string | null; unpublished_at: string | null }>(
      `SELECT rp.unpublished_reason AS reason, rp.unpublished_at
         FROM resource_publications rp JOIN users u ON u.id = rp.user_id
        WHERE u.username = $1 AND rp.kind = $2 AND rp.resource_id = $3`,
      [name, kind, id]
    )
  ).rows[0];
const deleteVia = (cookie: string, kind: 'binder' | 'list', id: string) =>
  request(app)
    .post('/api/sync')
    .set('Cookie', cookie)
    .send({ upserts: [], deletions: [{ kind, id }] });
const publishVia = (cookie: string, segment: 'binders' | 'lists', id: string) =>
  request(app).post(`/api/publications/${segment}/${id}`).set('Cookie', cookie);
const restorable = (cookie: string, kind: string, ids: unknown) =>
  request(app).post('/api/publications/restorable').set('Cookie', cookie).send({ kind, ids });
const republish = (cookie: string, kind: string, ids: unknown) =>
  request(app)
    .post('/api/publications/restorable/publish')
    .set('Cookie', cookie)
    .send({ kind, ids });

// A publish and a delete of the same binder serialize on the binder row: the
// publish takes FOR SHARE on it before writing the publication. These hold a
// real delete transaction open on a second connection, start the real publish
// route, wait until Postgres shows it blocked on that row, then commit the
// delete the way the sync push does.
describe('publish and a concurrent delete serialize', () => {
  async function raceDelete(name: string, cookie: string) {
    const userId = await userIdOf(name);
    const del = await getPool().connect();
    try {
      await del.query('BEGIN');
      await del.query(
        `UPDATE user_binders SET data = NULL, deleted_at = $2, updated_at = $2
          WHERE user_id = $1 AND id = 'b-1'`,
        [userId, Date.now()]
      );
      const pending = publishVia(cookie, 'binders', 'b-1').then((r) => r);
      // The publish is waiting on the binder row the delete holds.
      await expect
        .poll(
          async () =>
            (
              await getPool().query(
                `SELECT 1 FROM pg_stat_activity
                  WHERE wait_event_type = 'Lock' AND query ILIKE '%FOR SHARE%'
                    AND query ILIKE '%user_binders%'`
              )
            ).rows.length,
          { timeout: 5000, interval: 50 }
        )
        .toBeGreaterThan(0);
      await unpublishDeleted(del, userId, 'binder', ['b-1'], ['b-1'], Date.now());
      await del.query('COMMIT');
      return await pending;
    } catch (err) {
      await del.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      del.release();
    }
  }

  it('a publish that waits on a delete of a published binder answers 404 and stays private', async () => {
    const name = 'rv-race-upd';
    const cookie = await makeUser(name);
    await seed(cookie);
    expect((await publishVia(cookie, 'binders', 'b-1')).status).toBe(201);
    const res = await raceDelete(name, cookie);
    expect(res.status).toBe(404);
    const row = await pubRow(name, 'binder', 'b-1');
    expect(row.unpublished_at).not.toBeNull();
    expect((await request(app).get(`/api/public/users/${name}`)).body.binders).toEqual([]);
  });

  it('a publish that waits on a delete of a never-published binder writes nothing', async () => {
    const name = 'rv-race-ins';
    const cookie = await makeUser(name);
    await seed(cookie);
    const res = await raceDelete(name, cookie);
    expect(res.status).toBe(404);
    expect(await pubRow(name, 'binder', 'b-1')).toBeUndefined();
  });

  it('a normal publish works, and so does publishing again after Undo, at the same address', async () => {
    const name = 'rv-republish';
    const cookie = await makeUser(name);
    await seed(cookie);
    const first = await publishVia(cookie, 'binders', 'b-1');
    expect(first.status).toBe(201);
    const slug = first.body.publication.slug as string;
    expect((await deleteVia(cookie, 'binder', 'b-1')).status).toBe(200);
    await seed(cookie); // Undo: the same id comes back, private
    expect((await pubRow(name, 'binder', 'b-1')).unpublished_at).not.toBeNull();
    const again = await publishVia(cookie, 'binders', 'b-1');
    expect(again.status).toBe(200);
    expect(again.body.publication.slug).toBe(slug);
    expect((await pubRow(name, 'binder', 'b-1')).reason).toBeNull();
    expect((await request(app).get(`/api/public/binders/${slug}`)).status).toBe(200);
  });
});

describe('why a binder or list page went down', () => {
  it('records delete, owner and share, and a publish clears it', async () => {
    const name = 'rv-reason';
    const cookie = await makeUser(name);
    await seed(cookie);
    // Owner's Private choice.
    expect((await publishVia(cookie, 'lists', 'l-1')).status).toBe(201);
    expect((await pubRow(name, 'list', 'l-1')).reason).toBeNull();
    await request(app).delete('/api/publications/lists/l-1').set('Cookie', cookie).expect(204);
    expect((await pubRow(name, 'list', 'l-1')).reason).toBe('owner');
    // A link share replacing it.
    expect((await publishVia(cookie, 'lists', 'l-1')).status).toBe(200);
    const share = await request(app)
      .post('/api/shares')
      .set('Cookie', cookie)
      .send({ kind: 'list', resourceId: 'l-1', audience: 'link' });
    expect(share.status).toBeLessThan(300);
    expect((await pubRow(name, 'list', 'l-1')).reason).toBe('share');
    // Deleted through a sync push.
    expect((await publishVia(cookie, 'binders', 'b-1')).status).toBe(201);
    expect((await deleteVia(cookie, 'binder', 'b-1')).status).toBe(200);
    expect((await pubRow(name, 'binder', 'b-1')).reason).toBe('delete');
  });

  it('clear-collection records delete', async () => {
    const name = 'rv-reason-clear';
    const cookie = await makeUser(name);
    await seed(cookie);
    expect((await publishVia(cookie, 'lists', 'l-1')).status).toBe(201);
    await request(app).post('/api/sync/clear-collection').set('Cookie', cookie).expect(200);
    expect((await pubRow(name, 'list', 'l-1')).reason).toBe('delete');
  });

  it('a binder already private when it is deleted again is not offered back', async () => {
    const name = 'rv-reason-again';
    const cookie = await makeUser(name);
    await seed(cookie);
    expect((await publishVia(cookie, 'binders', 'b-1')).status).toBe(201);
    expect((await deleteVia(cookie, 'binder', 'b-1')).status).toBe(200);
    await seed(cookie); // back, private (an Undo left private, or a stale device)
    expect((await restorable(cookie, 'binder', ['b-1'])).body.ids).toEqual(['b-1']);
    expect((await deleteVia(cookie, 'binder', 'b-1')).status).toBe(200);
    await seed(cookie);
    expect((await restorable(cookie, 'binder', ['b-1'])).body.ids).toEqual([]);
  });

  it('a delete sent again for a tombstone keeps the binder restorable', async () => {
    const name = 'rv-reason-resend';
    const cookie = await makeUser(name);
    await seed(cookie);
    expect((await publishVia(cookie, 'binders', 'b-1')).status).toBe(201);
    expect((await deleteVia(cookie, 'binder', 'b-1')).status).toBe(200);
    expect((await deleteVia(cookie, 'binder', 'b-1')).status).toBe(200); // a retried push
    await seed(cookie);
    expect((await restorable(cookie, 'binder', ['b-1'])).body.ids).toEqual(['b-1']);
  });
});

describe('Undo: restorable and re-publish in one request each', () => {
  // b-1 and l-1 deleted while public, then restored; plus one of each that
  // must never qualify.
  async function scene(name: string) {
    const cookie = await makeUser(name);
    await seed(cookie);
    expect((await publishVia(cookie, 'binders', 'b-1')).status).toBe(201);
    expect((await publishVia(cookie, 'lists', 'l-1')).status).toBe(201);
    expect((await deleteVia(cookie, 'binder', 'b-1')).status).toBe(200);
    expect((await deleteVia(cookie, 'list', 'l-1')).status).toBe(200);
    return cookie;
  }

  it('restorable names only pages a delete took down', async () => {
    const cookie = await scene('rv-restorable');
    // Still deleted: the client asks right after its Undo, before the restore lands.
    expect((await restorable(cookie, 'binder', ['b-1', 'nope'])).body.ids).toEqual(['b-1']);
    await seed(cookie);
    expect((await restorable(cookie, 'binder', ['b-1'])).body.ids).toEqual(['b-1']);
    expect((await restorable(cookie, 'list', ['l-1'])).body.ids).toEqual(['l-1']);
    // Kinds do not cross.
    expect((await restorable(cookie, 'list', ['b-1'])).body.ids).toEqual([]);
    // Made private by the owner: not restorable.
    expect((await publishVia(cookie, 'lists', 'l-1')).status).toBe(200);
    await request(app).delete('/api/publications/lists/l-1').set('Cookie', cookie).expect(204);
    expect((await restorable(cookie, 'list', ['l-1'])).body.ids).toEqual([]);
    // Another account sees none of it.
    const other = await makeUser('rv-restorable-o');
    expect((await restorable(other, 'binder', ['b-1'])).body.ids).toEqual([]);
  });

  it('a restored page stays restorable until the owner acts (control)', async () => {
    const cookie = await scene('rv-stale-control');
    await seed(cookie); // Undo, and the owner ignores the toast
    expect((await restorable(cookie, 'binder', ['b-1'])).body.ids).toEqual(['b-1']);
    expect((await restorable(cookie, 'list', ['l-1'])).body.ids).toEqual(['l-1']);
  });

  it('choosing Private on the restored, already-private page ends the offer', async () => {
    const name = 'rv-stale-private';
    const cookie = await scene(name);
    await seed(cookie);
    // Nothing live to take down, so the route answers 404 as before.
    const res = await request(app).delete('/api/publications/binders/b-1').set('Cookie', cookie);
    expect(res.status).toBe(404);
    expect((await pubRow(name, 'binder', 'b-1')).reason).toBe('owner');
    expect((await restorable(cookie, 'binder', ['b-1'])).body.ids).toEqual([]);
    expect((await republish(cookie, 'binder', ['b-1'])).body.ids).toEqual([]);
    expect((await pubRow(name, 'binder', 'b-1')).unpublished_at).not.toBeNull();
    // The other kind is untouched.
    expect((await restorable(cookie, 'list', ['l-1'])).body.ids).toEqual(['l-1']);
  });

  it('minting a link share for the restored page ends the offer', async () => {
    const name = 'rv-stale-share';
    const cookie = await scene(name);
    await seed(cookie);
    const share = await request(app)
      .post('/api/shares')
      .set('Cookie', cookie)
      .send({ kind: 'list', resourceId: 'l-1', audience: 'link' });
    expect(share.status).toBeLessThan(300);
    expect((await pubRow(name, 'list', 'l-1')).reason).toBe('share');
    expect((await restorable(cookie, 'list', ['l-1'])).body.ids).toEqual([]);
    expect((await republish(cookie, 'list', ['l-1'])).body.ids).toEqual([]);
    expect((await pubRow(name, 'list', 'l-1')).unpublished_at).not.toBeNull();
    expect((await restorable(cookie, 'binder', ['b-1'])).body.ids).toEqual(['b-1']);
  });

  it('re-publish puts back only live pages a delete took down, at the same slug', async () => {
    const name = 'rv-republish-batch';
    const cookie = await scene(name);
    const slug = (await request(app).get('/api/publications/binders/b-1').set('Cookie', cookie))
      .body.publication.slug as string;
    // Not live yet: refused.
    expect((await republish(cookie, 'binder', ['b-1'])).body.ids).toEqual([]);
    await seed(cookie);
    // Another account cannot publish it.
    const other = await makeUser('rv-republish-o');
    expect((await republish(other, 'binder', ['b-1'])).body.ids).toEqual([]);
    expect((await pubRow(name, 'binder', 'b-1')).unpublished_at).not.toBeNull();

    const res = await republish(cookie, 'binder', ['b-1', 'nope']);
    expect(res.status).toBe(200);
    expect(res.body.ids).toEqual(['b-1']);
    expect((await pubRow(name, 'binder', 'b-1')).reason).toBeNull();
    expect((await request(app).get(`/api/public/binders/${slug}`)).status).toBe(200);
    await expect
      .poll(async () => (await request(app).get(`/api/public/users/${name}`)).body.binders)
      .toHaveLength(1);
    // Only once: it is live now, so a second call publishes nothing.
    expect((await republish(cookie, 'binder', ['b-1'])).body.ids).toEqual([]);
  });

  it('re-publish refuses a page the owner or a share took down, and one never published', async () => {
    const name = 'rv-republish-no';
    const cookie = await makeUser(name);
    await seed(cookie);
    expect((await republish(cookie, 'binder', ['b-1'])).body.ids).toEqual([]); // never published
    expect((await publishVia(cookie, 'binders', 'b-1')).status).toBe(201);
    await request(app).delete('/api/publications/binders/b-1').set('Cookie', cookie).expect(204);
    expect((await republish(cookie, 'binder', ['b-1'])).body.ids).toEqual([]); // owner
    expect((await publishVia(cookie, 'lists', 'l-1')).status).toBe(201);
    await request(app)
      .post('/api/shares')
      .set('Cookie', cookie)
      .send({ kind: 'list', resourceId: 'l-1', audience: 'friends' });
    expect((await pubRow(name, 'list', 'l-1')).reason).toBe('share');
    expect((await republish(cookie, 'list', ['l-1'])).body.ids).toEqual([]); // share
    expect((await pubRow(name, 'binder', 'b-1')).unpublished_at).not.toBeNull();
    expect((await pubRow(name, 'list', 'l-1')).unpublished_at).not.toBeNull();
  });

  it(`caps a request at ${MAX_RESTORE_IDS} ids and checks its shape`, async () => {
    const cookie = await makeUser('rv-restore-cap');
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);
    expect((await restorable(cookie, 'binder', ids(MAX_RESTORE_IDS))).status).toBe(200);
    expect((await restorable(cookie, 'binder', ids(MAX_RESTORE_IDS + 1))).status).toBe(400);
    expect((await republish(cookie, 'binder', ids(MAX_RESTORE_IDS + 1))).status).toBe(400);
    expect((await restorable(cookie, 'deck', ['x'])).status).toBe(400);
    expect((await restorable(cookie, 'binder', [1])).status).toBe(400);
    expect((await restorable(cookie, 'binder', 'b-1')).status).toBe(400);
    expect((await republish(cookie, 'list', [''])).status).toBe(400);
  });

  it('needs a session', async () => {
    expect(
      (await request(app).post('/api/publications/restorable').send({ kind: 'binder', ids: [] }))
        .status
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/publications/restorable/publish')
          .send({ kind: 'binder', ids: [] })
      ).status
    ).toBe(401);
  });
});

describe('cache clearing without a following push', () => {
  it('clear-collection clears the list page and the shelf by itself', async () => {
    const name = 'rv-clear-cache';
    const cookie = await makeUser(name);
    await seed(cookie);
    const pub = await request(app).post('/api/publications/lists/l-1').set('Cookie', cookie);
    expect(pub.status).toBe(201);
    const slug = pub.body.publication.slug as string;
    // Warm both caches.
    expect((await request(app).get(`/api/public/lists/${slug}`)).status).toBe(200);
    expect((await request(app).get(`/api/public/users/${name}`)).body.lists).toHaveLength(1);

    expect(
      (await request(app).post('/api/sync/clear-collection').set('Cookie', cookie)).status
    ).toBe(200);
    await expect
      .poll(async () => (await request(app).get(`/api/public/lists/${slug}`)).status)
      .toBe(404);
    await expect
      .poll(async () => (await request(app).get(`/api/public/users/${name}`)).body.lists)
      .toEqual([]);
  });

  it('a deck-only push that claims a copy refreshes a published Spare copies binder', async () => {
    const name = 'rv-deck-push';
    const cookie = await makeUser(name);
    await setSnapshotViaSyncApi(request(app), cookie, {
      collection: {
        fileName: 'export.csv',
        cards: [
          { ...card('Sol Ring', 'Artifact'), copyId: 'copy-a' },
          { ...card('Sol Ring', 'Artifact'), copyId: 'copy-b' },
        ],
        scryfallHits: 2,
        scryfallMisses: 0,
        uploadedAt: 1700000000000,
        lists: [],
      },
      binders: [
        {
          id: 'b-spares',
          name: 'Spares',
          position: 0,
          filterGroups: [{ filter: { spareCopies: true } }],
          sorts: [{ field: 'name', dir: 'asc' }],
          pocketSize: 9,
          doubleSided: false,
          fixedCapacity: null,
          color: '#c2a14a',
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
        },
      ],
    });
    const pub = await request(app).post('/api/publications/binders/b-spares').set('Cookie', cookie);
    expect(pub.status).toBe(201);
    const page = () => request(app).get(`/api/public/binders/${pub.body.publication.slug}`);
    expect((await page()).body.data.totalCards).toBe(1); // two copies, one kept, one spare

    const push = await request(app)
      .post('/api/sync')
      .set('Cookie', cookie)
      .send({
        upserts: [
          {
            kind: 'deck',
            id: 'd-1',
            data: {
              id: 'd-1',
              name: 'Rocks',
              format: 'commander',
              cards: [{ allocatedCopyId: 'copy-b' }],
            },
          },
        ],
        deletions: [],
      });
    expect(push.status).toBe(200);
    // The deck holds one copy, so the other is the one kept: nothing is spare.
    await expect.poll(async () => (await page()).body.data.totalCards).toBe(0);
  });
});

describe('a publish whose ROLLBACK fails', () => {
  it('releases the connection with the error so the pool destroys it', async () => {
    const cookie = await makeUser('rv-rollback');
    await seed(cookie);
    const pool = getPool();
    const realConnect = pool.connect.bind(pool) as (...a: unknown[]) => unknown;
    const rollbackError = new Error('rollback failed');
    const releases: unknown[][] = [];
    const spy = vi.spyOn(pool, 'connect').mockImplementation(((...args: unknown[]) => {
      // pool.query() reaches connect() with a callback; only the promise form
      // (a caller that holds a client, as the publish transaction does) is wrapped.
      if (args.length > 0) return realConnect(...args);
      return wrapped();
    }) as unknown as typeof pool.connect);
    const wrapped = async () => {
      const client = (await realConnect()) as PoolClient;
      const realQuery = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
      const realRelease = client.release.bind(client);
      // The publish fails inside its transaction; the ROLLBACK then fails too.
      client.query = ((sql: unknown, ...rest: unknown[]) => {
        if (typeof sql === 'string' && sql.includes('FOR SHARE')) {
          return Promise.reject(new Error('boom'));
        }
        if (sql === 'ROLLBACK') return Promise.reject(rollbackError);
        return realQuery(sql, ...rest);
      }) as typeof client.query;
      client.release = ((err?: Error | boolean) => {
        releases.push([err]);
        // Destroy the real connection, which is left mid-transaction.
        realRelease(err ?? true);
      }) as typeof client.release;
      return client;
    };
    try {
      const res = await publishVia(cookie, 'binders', 'b-1');
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(releases).toEqual([[rollbackError]]);
  });
});
