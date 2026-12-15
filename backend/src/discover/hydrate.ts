import { getPool } from '../db';
import { getScryfallCache, pickUsdForFinish } from '../scryfall-cache';
import { asRecord, asString, projectDeck, type PublicDeck } from '../shares/projections';
import type { ScryfallCard } from '../types';
import { storedImageUrl } from '../scryfall-images';
import { officialSource, type OfficialSource } from '../precons/official-source';

/**
 * Batch-hydrates a page of `deck_publications` listing rows with live
 * `user_decks` content: card-level oracle ids + a cache-only USD price
 * estimate. Card-level data was never denormalized onto `deck_publications`,
 * so this is the one place `w2-discover-listing-api` reads `user_decks.data`
 * — a targeted `WHERE (user_id, id) IN (...)` read of exactly the rows the
 * caller already selected from `deck_publications` by primary key, never a
 * filter/sort predicate over the JSONB (the PR's folded "no JSONB scans"
 * fix). Every hit runs through the existing `projectDeck()` rather than
 * re-parsing the deck shape — zero new deck-shape code, per the whole social
 * program's own rule.
 */

export interface PublicationListingRow {
  userId: string;
  deckId: string;
  slug: string;
  name: string;
  ownerUsername: string;
  /** Owner's editable public-profile fields (users.display_name/
   *  avatar_image_url) — null when unset, same contract as PublicProfile's
   *  own displayName/avatarImageUrl. */
  ownerDisplayName: string | null;
  ownerAvatarUrl: string | null;
  format: string;
  commanderName: string | null;
  /** The deck's own commander printing (`deck_publications.commander_image_normal`,
   *  refreshed on every sync), so a tile shows the art the owner chose rather
   *  than whatever printing a by-name lookup lands on. */
  commanderImageNormal: string | null;
  colorIdentity: string[];
  bracket: number | null;
  /** The auto-estimate, independent of `bracket` — null on a row published
   *  before the 2026-09-24 ruling, or for a deck never analyzed. */
  estimatedBracket: number | null;
  estimatedBracketFloor: boolean;
  viewCount: number;
  copyCount: number;
  likeCount: number;
  publishedAt: number;
  /** The deck's cover art (`deck_publications.og_art_crop`, #2449's "every
   *  deck gets cover art" pick — the owner's own choice, else the commander,
   *  else the deck's signature card). A tile's own thumb resolution prefers
   *  `commanderImageNormal`/a by-name lookup first; this is the fallback for
   *  a deck with neither (board E482 — a deck with no commander otherwise
   *  rendered as a flat colorless swatch, the first thing a cold visitor
   *  saw on the landing's Fresh public decks rail). */
  ogArtCrop: string | null;
  /** Listed by the house account (`users.is_official`): a precon. */
  official: boolean;
}

export interface DiscoverDeckSummary {
  slug: string;
  name: string;
  ownerUsername: string;
  ownerDisplayName: string | null;
  ownerAvatarUrl: string | null;
  format: string;
  commanderName: string | null;
  commanderImageNormal: string | null;
  colorIdentity: string[];
  bracket: number | null;
  estimatedBracket: number | null;
  estimatedBracketFloor: boolean;
  estimatedValueUsd: number | null;
  viewCount: number;
  copyCount: number;
  likeCount: number;
  publishedAt: number;
  cardOracleIds: string[];
  /** Viewer's own like/bookmark state. Always false for a guest (no
   *  viewerId passed to hydratePublicationRows) — never inferred otherwise. */
  likedByViewer: boolean;
  bookmarkedByViewer: boolean;
  /** See `PublicationListingRow.ogArtCrop` — passed through unchanged. */
  ogArtCrop: string | null;
  /** An official precon: the tile credits this product in place of an owner.
   *  Null for every player's deck. */
  officialSource: OfficialSource | null;
}

/**
 * Every raw card object that counts toward a deck's price / oracle-id set:
 * the commander(s) plus the mainboard. Sideboard is deliberately excluded —
 * it's not part of what the deck actually costs to assemble, and the spec's
 * own enumeration of hydration sources (`cards[]`/`commander`/
 * `partnerCommander`) never mentions it.
 */
function pricedCardsOf(deck: PublicDeck): unknown[] {
  const out: unknown[] = [];
  if (deck.commander) out.push(deck.commander);
  if (deck.partnerCommander) out.push(deck.partnerCommander);
  for (const slot of deck.cards) out.push(slot.card);
  return out;
}

/**
 * A deck card is the raw embedded ScryfallCard-shaped object (snake_case
 * `id`/`oracle_id`) — `projectDeck` passes it through unprojected, since a
 * decklist entry is not an owned physical copy (no `PublicCard` camelCase
 * shape applies here).
 */
function cardIds(raw: unknown): { scryfallId?: string; oracleId?: string } {
  const r = asRecord(raw);
  return r ? { scryfallId: asString(r.id), oracleId: asString(r.oracle_id) } : {};
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Sums cache-only USD value across a deck's priced cards. `estimatedValueUsd`
 * is `null` — not `$0`, not a partial sum — the moment any priced card's
 * scryfallId misses the Scryfall cache, so a budget filter never misfiles an
 * unpriced deck into `<$50` (folded blocking fix). Deck cards carry no
 * `finish` (a decklist entry isn't an owned physical copy), so pricing uses
 * `pickUsdForFinish`'s default nonfoil-first ordering.
 */
function priceDeck(
  deck: PublicDeck,
  cached: Map<string, ScryfallCard>
): { oracleIds: string[]; estimatedValueUsd: number | null } {
  const oracleIds = new Set<string>();
  const scryfallIds: (string | undefined)[] = [];
  for (const raw of pricedCardsOf(deck)) {
    const { scryfallId, oracleId } = cardIds(raw);
    if (oracleId) oracleIds.add(oracleId);
    scryfallIds.push(scryfallId);
  }
  return { oracleIds: [...oracleIds], estimatedValueUsd: sumUsd(scryfallIds, cached) };
}

/** The one pricing rule: every id must hit the cache, or the total is null. */
function sumUsd(
  scryfallIds: readonly (string | null | undefined)[],
  cached: Map<string, ScryfallCard>
): number | null {
  let total = 0;
  for (const id of scryfallIds) {
    const sc = id ? cached.get(id) : undefined;
    if (!sc) return null;
    total += pickUsdForFinish(sc);
  }
  return round2(total);
}

/**
 * The same `estimatedValueUsd` Discover shows, for one owner's decks by id:
 * the public profile's and friend hub's deck libraries sort by it.
 *
 * Postgres hands back only the Scryfall ids `pricedCardsOf` would price
 * (commander, partner, every mainboard slot that has a card), not the deck
 * JSON: a profile lists up to 200 decks and each card in a stored deck is a
 * full Scryfall object, so pulling `data` whole would move tens of MB for a
 * number. A slot whose card has no id stays in the list as NULL, which prices
 * the deck as unknown, exactly as `priceDeck` does. A deck id with no live row
 * is simply absent from the result.
 */
export async function priceStoredDecks(
  userId: string,
  deckIds: readonly string[]
): Promise<Map<string, number | null>> {
  if (deckIds.length === 0) return new Map();
  const { rows } = await getPool().query<{ id: string; scryfall_ids: (string | null)[] }>(
    `SELECT d.id,
            ARRAY(
              SELECT c->>'id' FROM (
                SELECT d.data->'commander' AS c
                UNION ALL SELECT d.data->'partnerCommander'
                UNION ALL SELECT s->'card'
                  FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(d.data->'cards') = 'array'
                         THEN d.data->'cards' ELSE '[]'::jsonb END
                  ) s
              ) priced
              WHERE c IS NOT NULL AND c <> 'null'::jsonb
            ) AS scryfall_ids
       FROM user_decks d
      WHERE d.user_id = $1 AND d.id = ANY($2) AND d.deleted_at IS NULL`,
    [userId, [...deckIds]]
  );
  const allIds = new Set<string>();
  for (const r of rows) for (const id of r.scryfall_ids) if (id) allIds.add(id);
  const cached = allIds.size > 0 ? getScryfallCache().getMany([...allIds]) : new Map();
  return new Map(rows.map((r) => [r.id, sumUsd(r.scryfall_ids, cached)]));
}

export async function hydratePublicationRows(
  rows: PublicationListingRow[],
  viewerId?: string
): Promise<DiscoverDeckSummary[]> {
  if (rows.length === 0) return [];

  const pool = getPool();
  const placeholders = rows.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(', ');
  const { rows: deckRows } = await pool.query<{ user_id: string; id: string; data: unknown }>(
    `SELECT user_id, id, data FROM user_decks WHERE (user_id, id) IN (${placeholders})`,
    rows.flatMap((r) => [r.userId, r.deckId])
  );
  const dataByKey = new Map(deckRows.map((r) => [`${r.user_id}:${r.id}`, r.data]));

  // Defensive: a publication row surviving a race past its own deck's
  // tombstone (same race routes/public.ts guards against for a single-deck
  // read). A listing page has no single-item stealth requirement, so this
  // just surfaces the publication with no oracle ids and no price rather
  // than dropping it or 500ing the whole page.
  const projected = rows.map((row) => {
    const data = dataByKey.get(`${row.userId}:${row.deckId}`);
    const deck =
      data == null ? null : projectDeck({ username: row.ownerUsername, displayName: null }, data);
    return { row, deck };
  });

  const allScryfallIds = new Set<string>();
  for (const { deck } of projected) {
    if (!deck) continue;
    for (const raw of pricedCardsOf(deck)) {
      const { scryfallId } = cardIds(raw);
      if (scryfallId) allScryfallIds.add(scryfallId);
    }
  }
  const cached =
    allScryfallIds.size > 0 ? getScryfallCache().getMany([...allScryfallIds]) : new Map();

  // Viewer's own like/bookmark state for exactly these slugs — a guest
  // (no viewerId) skips the queries entirely and both flags stay false for
  // every row, per DiscoverDeckSummary's own contract.
  let likedSlugs = new Set<string>();
  let bookmarkedSlugs = new Set<string>();
  if (viewerId) {
    const slugs = rows.map((r) => r.slug);
    const [likedResult, bookmarkedResult] = await Promise.all([
      pool.query<{ slug: string }>(
        `SELECT slug FROM deck_likes WHERE user_id = $1 AND slug = ANY($2)`,
        [viewerId, slugs]
      ),
      pool.query<{ slug: string }>(
        `SELECT slug FROM deck_bookmarks WHERE user_id = $1 AND slug = ANY($2)`,
        [viewerId, slugs]
      ),
    ]);
    likedSlugs = new Set(likedResult.rows.map((r) => r.slug));
    bookmarkedSlugs = new Set(bookmarkedResult.rows.map((r) => r.slug));
  }

  return projected.map(({ row, deck }) => {
    const { oracleIds, estimatedValueUsd } = deck
      ? priceDeck(deck, cached)
      : { oracleIds: [] as string[], estimatedValueUsd: null };
    return {
      slug: row.slug,
      name: row.name,
      ownerUsername: row.ownerUsername,
      ownerDisplayName: row.ownerDisplayName,
      ownerAvatarUrl: storedImageUrl(row.ownerAvatarUrl),
      format: row.format,
      commanderName: row.commanderName,
      commanderImageNormal: storedImageUrl(row.commanderImageNormal),
      colorIdentity: row.colorIdentity,
      bracket: row.bracket,
      estimatedBracket: row.estimatedBracket,
      estimatedBracketFloor: row.estimatedBracketFloor,
      estimatedValueUsd,
      viewCount: row.viewCount,
      copyCount: row.copyCount,
      likeCount: row.likeCount,
      publishedAt: row.publishedAt,
      cardOracleIds: oracleIds,
      likedByViewer: likedSlugs.has(row.slug),
      bookmarkedByViewer: bookmarkedSlugs.has(row.slug),
      ogArtCrop: storedImageUrl(row.ogArtCrop),
      officialSource: row.official ? officialSource(deck?.sourceProduct, row.publishedAt) : null,
    };
  });
}
