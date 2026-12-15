import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createTestEnv } from '../test-helpers';
import { getScryfallCache } from '../scryfall-cache';
import type { ScryfallCard } from '../types';
import { hydratePublicationRows, priceStoredDecks, type PublicationListingRow } from './hydrate';

let pool: Pool;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const env = await createTestEnv();
  pool = env.pool;
  cleanup = env.cleanup;
});

afterAll(async () => {
  if (cleanup) await cleanup();
});

async function makeUser(id: string, username: string): Promise<void> {
  await pool.query(`INSERT INTO users (id, username, created_at) VALUES ($1, $2, $3)`, [
    id,
    username,
    Date.now(),
  ]);
}

async function makeDeck(
  userId: string,
  deckId: string,
  deck: Record<string, unknown>
): Promise<void> {
  await pool.query(
    `INSERT INTO user_decks (user_id, id, data, rev, updated_at) VALUES ($1, $2, $3::jsonb, 1, $4)`,
    [userId, deckId, JSON.stringify(deck), Date.now()]
  );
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

function listingRow(overrides: Partial<PublicationListingRow>): PublicationListingRow {
  return {
    userId: 'hyd-user',
    deckId: 'hyd-deck',
    slug: 'hyd-deck-slug',
    name: 'Hydrate Test Deck',
    ownerUsername: 'hyd-owner',
    ownerDisplayName: null,
    ownerAvatarUrl: null,
    format: 'commander',
    commanderName: 'Test Commander',
    commanderImageNormal: null,
    colorIdentity: ['U'],
    bracket: 3,
    estimatedBracket: null,
    estimatedBracketFloor: false,
    viewCount: 0,
    copyCount: 0,
    likeCount: 0,
    publishedAt: Date.now(),
    ogArtCrop: null,
    official: false,
    ...overrides,
  };
}

describe('hydratePublicationRows', () => {
  it('returns [] for empty input', async () => {
    expect(await hydratePublicationRows([])).toEqual([]);
  });

  it('carries estimatedBracket straight through from the listing row', async () => {
    await makeUser('hyd-user-est', 'hyd-owner-est');
    await makeDeck('hyd-user-est', 'deck-est', {
      id: 'deck-est',
      name: 'Estimate Deck',
      format: 'commander',
      cards: [],
    });
    const [row] = await hydratePublicationRows([
      listingRow({
        userId: 'hyd-user-est',
        deckId: 'deck-est',
        slug: 'estimate-deck',
        bracket: 2,
        estimatedBracket: 4,
      }),
    ]);
    expect(row.bracket).toBe(2);
    expect(row.estimatedBracket).toBe(4);
  });

  it('sums price per physical copy, dedupes cardOracleIds, nulls the value on partial cache coverage, and attributes both correctly per deck with no cross-deck bleed', async () => {
    await makeUser('hyd-user-1', 'hyd-owner-1');

    getScryfallCache().setMany([
      scryfallCard('disc-hyd-a', 'disc-hyd-oracle-a', '10.00'),
      scryfallCard('disc-hyd-b', 'disc-hyd-oracle-b', '5.00'),
      // disc-hyd-c is deliberately never cached (cache miss).
    ]);

    // Deck A: fully priced. Two physical copies of card B (same scryfallId)
    // so price sums per copy while cardOracleIds still dedupes.
    await makeDeck('hyd-user-1', 'deck-a', {
      id: 'deck-a',
      name: 'Deck A',
      format: 'commander',
      commander: { id: 'disc-hyd-a', oracle_id: 'disc-hyd-oracle-a', name: 'Card A' },
      partnerCommander: null,
      cards: [
        {
          slotId: 's1',
          card: { id: 'disc-hyd-b', oracle_id: 'disc-hyd-oracle-b', name: 'Card B' },
        },
        {
          slotId: 's2',
          card: { id: 'disc-hyd-b', oracle_id: 'disc-hyd-oracle-b', name: 'Card B' },
        },
      ],
      sideboard: [],
    });

    // Deck B: one mainboard card (C) is never cached -> the whole deck's
    // value must be null, not a partial sum, even though its commander (A)
    // and card C's oracle id both still resolve.
    await makeDeck('hyd-user-1', 'deck-b', {
      id: 'deck-b',
      name: 'Deck B',
      format: 'commander',
      commander: { id: 'disc-hyd-a', oracle_id: 'disc-hyd-oracle-a', name: 'Card A' },
      partnerCommander: null,
      cards: [
        {
          slotId: 's1',
          card: { id: 'disc-hyd-c', oracle_id: 'disc-hyd-oracle-c', name: 'Card C' },
        },
      ],
      sideboard: [
        // Sideboard is excluded from both price and cardOracleIds.
        { slotId: 's2', card: { id: 'disc-hyd-b', oracle_id: 'disc-hyd-oracle-sideboard-only' } },
      ],
    });

    const rows: PublicationListingRow[] = [
      listingRow({ userId: 'hyd-user-1', deckId: 'deck-a', slug: 'slug-a', name: 'Deck A' }),
      listingRow({ userId: 'hyd-user-1', deckId: 'deck-b', slug: 'slug-b', name: 'Deck B' }),
    ];

    const [a, b] = await hydratePublicationRows(rows);

    expect(a.slug).toBe('slug-a');
    expect(a.estimatedValueUsd).toBe(20); // 10 (commander) + 5 + 5 (two copies of B)
    expect([...a.cardOracleIds].sort()).toEqual(['disc-hyd-oracle-a', 'disc-hyd-oracle-b']);

    expect(b.slug).toBe('slug-b');
    expect(b.estimatedValueUsd).toBeNull(); // card C misses the cache
    // No bleed from deck A's card B, and the sideboard-only oracle id is excluded.
    expect([...b.cardOracleIds].sort()).toEqual(['disc-hyd-oracle-a', 'disc-hyd-oracle-c']);
  });

  it('surfaces a publication row with no backing user_decks row as empty/null rather than throwing', async () => {
    await makeUser('hyd-user-2', 'hyd-owner-2');
    const rows = [
      listingRow({ userId: 'hyd-user-2', deckId: 'missing-deck', slug: 'slug-missing' }),
    ];
    const [result] = await hydratePublicationRows(rows);
    expect(result.cardOracleIds).toEqual([]);
    expect(result.estimatedValueUsd).toBeNull();
    expect(result.slug).toBe('slug-missing');
  });

  it('passes ownerDisplayName/ownerAvatarUrl through untouched, including when both are null', async () => {
    await makeUser('hyd-user-owner', 'hyd-owner-plain');
    await makeDeck('hyd-user-owner', 'deck-owner', { id: 'deck-owner', name: 'Deck', cards: [] });
    const rows = [
      listingRow({
        userId: 'hyd-user-owner',
        deckId: 'deck-owner',
        slug: 'slug-owner-fields',
        ownerUsername: 'hyd-owner-plain',
        ownerDisplayName: 'Hyd Display Name',
        ownerAvatarUrl: 'https://cards.scryfall.io/art_crop/x.jpg',
      }),
    ];
    const [result] = await hydratePublicationRows(rows);
    expect(result.ownerDisplayName).toBe('Hyd Display Name');
    // A stored JPEG URL is served as WebP (Scryfall retires the JPEG on 2027-01-01).
    expect(result.ownerAvatarUrl).toBe('https://cards.scryfall.io/art/x.webp');

    const [unset] = await hydratePublicationRows([
      listingRow({
        userId: 'hyd-user-owner',
        deckId: 'deck-owner',
        slug: 'slug-owner-unset',
      }),
    ]);
    expect(unset.ownerDisplayName).toBeNull();
    expect(unset.ownerAvatarUrl).toBeNull();
  });

  it('leaves likedByViewer/bookmarkedByViewer false for every row when no viewerId is passed (guest)', async () => {
    await makeUser('hyd-user-3', 'hyd-owner-3');
    await makeDeck('hyd-user-3', 'deck-guest', { id: 'deck-guest', name: 'Deck Guest', cards: [] });
    const rows = [
      listingRow({
        userId: 'hyd-user-3',
        deckId: 'deck-guest',
        slug: 'slug-guest',
        likeCount: 12,
      }),
    ];
    const [result] = await hydratePublicationRows(rows);
    expect(result.likeCount).toBe(12);
    expect(result.likedByViewer).toBe(false);
    expect(result.bookmarkedByViewer).toBe(false);
  });

  it('batch-checks deck_likes/deck_bookmarks for the given viewerId, scoped per row with no cross-slug bleed', async () => {
    await makeUser('hyd-user-4', 'hyd-owner-4');
    await makeUser('hyd-viewer-4', 'hyd-viewer-username-4');
    await makeDeck('hyd-user-4', 'deck-liked', { id: 'deck-liked', name: 'Liked', cards: [] });
    await makeDeck('hyd-user-4', 'deck-bookmarked', {
      id: 'deck-bookmarked',
      name: 'Bookmarked',
      cards: [],
    });
    await makeDeck('hyd-user-4', 'deck-neither', {
      id: 'deck-neither',
      name: 'Neither',
      cards: [],
    });

    await pool.query(
      `INSERT INTO deck_likes (user_id, slug, deck_owner_id, created_at) VALUES ($1, $2, $3, $4)`,
      ['hyd-viewer-4', 'slug-liked', 'hyd-user-4', Date.now()]
    );
    await pool.query(
      `INSERT INTO deck_bookmarks (user_id, slug, deck_owner_id, created_at) VALUES ($1, $2, $3, $4)`,
      ['hyd-viewer-4', 'slug-bookmarked', 'hyd-user-4', Date.now()]
    );

    const rows = [
      listingRow({ userId: 'hyd-user-4', deckId: 'deck-liked', slug: 'slug-liked' }),
      listingRow({ userId: 'hyd-user-4', deckId: 'deck-bookmarked', slug: 'slug-bookmarked' }),
      listingRow({ userId: 'hyd-user-4', deckId: 'deck-neither', slug: 'slug-neither' }),
    ];
    const results = await hydratePublicationRows(rows, 'hyd-viewer-4');
    const byslug = new Map(results.map((r) => [r.slug, r]));

    expect(byslug.get('slug-liked')).toMatchObject({
      likedByViewer: true,
      bookmarkedByViewer: false,
    });
    expect(byslug.get('slug-bookmarked')).toMatchObject({
      likedByViewer: false,
      bookmarkedByViewer: true,
    });
    expect(byslug.get('slug-neither')).toMatchObject({
      likedByViewer: false,
      bookmarkedByViewer: false,
    });
  });
});

describe('priceStoredDecks', () => {
  const card = (id: string) => ({ id, oracle_id: `${id}-oracle`, name: id });

  beforeAll(async () => {
    await makeUser('psd-user', 'psd-owner');
    await makeUser('psd-other', 'psd-other-owner');
    getScryfallCache().setMany([
      scryfallCard('psd-cmd', 'psd-cmd-oracle', '3.50'),
      scryfallCard('psd-partner', 'psd-partner-oracle', '1.25'),
      scryfallCard('psd-x', 'psd-x-oracle', '2.00'),
    ]);
    // Priced: commander + partner + two copies of X; the sideboard, a
    // card-less slot and a non-slot entry don't count.
    await makeDeck('psd-user', 'psd-full', {
      id: 'psd-full',
      name: 'Full',
      commander: card('psd-cmd'),
      partnerCommander: card('psd-partner'),
      cards: [
        { slotId: 'a', card: card('psd-x') },
        { slotId: 'b', card: card('psd-x') },
        { slotId: 'c' },
      ],
      sideboard: [{ slotId: 'd', card: card('psd-never-cached') }],
    });
    // A mainboard card with no id: unknown, same as a cache miss.
    await makeDeck('psd-user', 'psd-idless', {
      id: 'psd-idless',
      name: 'Idless',
      commander: card('psd-cmd'),
      cards: [{ slotId: 'a', card: { name: 'No id' } }],
    });
    await makeDeck('psd-user', 'psd-miss', {
      id: 'psd-miss',
      name: 'Miss',
      cards: [{ slotId: 'a', card: card('psd-never-cached') }],
    });
    await makeDeck('psd-other', 'psd-theirs', { id: 'psd-theirs', name: 'Theirs', cards: [] });
  });

  it('prices each deck the way Discover does, by deck id', async () => {
    const values = await priceStoredDecks('psd-user', ['psd-full', 'psd-idless', 'psd-miss']);
    expect(values.get('psd-full')).toBe(8.75); // 3.50 + 1.25 + 2 + 2
    expect(values.get('psd-idless')).toBeNull();
    expect(values.get('psd-miss')).toBeNull();
  });

  it('agrees with hydratePublicationRows on the same stored decks', async () => {
    const ids = ['psd-full', 'psd-idless', 'psd-miss'];
    const values = await priceStoredDecks('psd-user', ids);
    const hydrated = await hydratePublicationRows(
      ids.map((deckId) => listingRow({ userId: 'psd-user', deckId, slug: `slug-${deckId}` }))
    );
    expect(hydrated.map((h) => h.estimatedValueUsd)).toEqual(ids.map((id) => values.get(id)));
  });

  it('only reads the named owner, and leaves out ids with no live deck', async () => {
    await pool.query(`UPDATE user_decks SET deleted_at = $1 WHERE id = 'psd-miss'`, [Date.now()]);
    const values = await priceStoredDecks('psd-user', ['psd-theirs', 'psd-miss', 'nope']);
    expect(values.size).toBe(0);
    expect(await priceStoredDecks('psd-user', [])).toEqual(new Map());
  });
});
