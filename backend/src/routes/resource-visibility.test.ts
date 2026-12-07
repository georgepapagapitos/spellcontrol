import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import { createTestEnv, extractSessionCookie, setSnapshotViaSyncApi } from '../test-helpers';
import * as resourcePages from '../publications/resource-pages';
import { resourceLandingLookup } from '../publications/resource-pages';
import { loadDynamicEntries } from '../sitemap';
import { getPool } from '../db';
import { lookupPublicUserLandingMeta } from './public';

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

async function seed(cookie: string, names = { list: 'Wantlist', binder: 'Artifacts <b>' }) {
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
        sorts: [{ field: 'color', dir: 'asc' }],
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

// A publish that read the resource as live just before another device deleted
// it must not bring the tombstone back public: both publish statements re-check
// liveness themselves.
describe('publish requires a live resource', () => {
  const emptyBinders = (cookie: string) =>
    setSnapshotViaSyncApi(request(app), cookie, {
      collection: {
        fileName: 'export.csv',
        cards: [card('Sol Ring', 'Artifact')],
        scryfallHits: 1,
        scryfallMisses: 0,
        uploadedAt: 1700000000000,
        lists: [],
      },
      binders: [],
    });
  const liveCount = async (name: string) =>
    (
      await getPool().query(
        `SELECT 1 FROM resource_publications rp JOIN users u ON u.id = rp.user_id
          WHERE u.username = $1 AND rp.unpublished_at IS NULL`,
        [name]
      )
    ).rows.length;
  const publish = (cookie: string) =>
    request(app).post('/api/publications/binders/b-1').set('Cookie', cookie);

  it('a publish racing a delete does not revive a published binder (UPDATE path)', async () => {
    const name = 'rv-race-upd';
    const cookie = await makeUser(name);
    await seed(cookie);
    expect((await publish(cookie)).status).toBe(201);
    await emptyBinders(cookie); // deleted on another device: unpublished in the same commit
    expect(await liveCount(name)).toBe(0);
    // This request read the binder as live before that delete committed.
    vi.spyOn(resourcePages, 'readResourceName').mockResolvedValueOnce('Artifacts');
    const res = await publish(cookie);
    expect(res.status).toBe(404);
    expect(await liveCount(name)).toBe(0);
    expect((await request(app).get(`/api/public/users/${name}`)).body.binders).toEqual([]);
  });

  it('a publish racing a delete does not publish a never-published binder (INSERT path)', async () => {
    const name = 'rv-race-ins';
    const cookie = await makeUser(name);
    await seed(cookie);
    await emptyBinders(cookie);
    vi.spyOn(resourcePages, 'readResourceName').mockResolvedValueOnce('Artifacts');
    expect((await publish(cookie)).status).toBe(404);
    const rows = await getPool().query(
      `SELECT 1 FROM resource_publications rp JOIN users u ON u.id = rp.user_id
        WHERE u.username = $1`,
      [name]
    );
    expect(rows.rows).toHaveLength(0);
  });

  it('a normal publish works, and so does publishing again after Undo, at the same address', async () => {
    const name = 'rv-republish';
    const cookie = await makeUser(name);
    await seed(cookie);
    const first = await publish(cookie);
    expect(first.status).toBe(201);
    const slug = first.body.publication.slug as string;
    await emptyBinders(cookie);
    await seed(cookie); // Undo: the same id comes back, private
    expect(await liveCount(name)).toBe(0);
    const again = await publish(cookie);
    expect(again.status).toBe(200);
    expect(again.body.publication.slug).toBe(slug);
    expect((await request(app).get(`/api/public/binders/${slug}`)).status).toBe(200);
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
