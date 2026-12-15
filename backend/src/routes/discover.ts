import { Router, type Request, type Response } from 'express';
import { testAwareLimiter } from '../route-utils';
import { requireAuth, optionalAuth } from '../auth';
import { requireOwner } from '../owner-guard';
import { getPool } from '../db';
import { parseColorMatchMode, type ColorMatchMode } from '@spellcontrol/binder-routing';
import { hydratePublicationRows, type PublicationListingRow } from '../discover/hydrate';
import { storedImageUrl } from '../scryfall-images';
import { publishedBrackets, storedBracketSql } from '../publications/bracket-scheme';

/**
 * Public, unauthenticated, filtered/sorted/paginated deck browse for
 * Discover. Pure read — no view/copy tracking here; `view_count` is kept by
 * `routes/public.ts`'s view beacon and `copy_count` is derived from live
 * copies by `publications/copies.ts`. Every filter/sort predicate hits
 * only `deck_publications`' own real, denormalized columns — never a
 * `user_decks` JSONB scan (the required fold). The only JSONB touched by a
 * WHERE/ORDER BY is `deck_publications.color_identity`, a small per-
 * publication array column, not `user_decks.data`.
 */
export const discoverRouter: Router = Router();

const discoverReadLimiter = testAwareLimiter({ windowMs: 60_000, max: 60 });
// Tighter than the read limiter — mirrors publicRouter's own read/write split
// for the same reason: a like/bookmark toggle is a write, not a hot read.
const discoverWriteLimiter = testAwareLimiter({ windowMs: 60_000, max: 20 });

const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 48;
// Cheap, slim-table safety cap on the budget-filter candidate set — hydrating
// is the expensive part, not this SELECT. hasMore is bounded to this window,
// not the true total in the band (amendment carried forward from the
// original bucket spec).
const BUDGET_CANDIDATE_CAP = 500;

type SortKey = 'newest' | 'most-copied' | 'most-viewed' | 'most-liked';
const SORT_COLUMNS: Record<SortKey, string> = {
  newest: 'dp.published_at',
  'most-copied': 'dp.copy_count',
  'most-viewed': 'dp.view_count',
  'most-liked': 'dp.like_count',
};
// Ties are the norm on the count sorts (most decks have 0 likes, copies and
// views), and OFFSET paging over an unstable order repeats or skips decks
// between pages. Newest first, then the unique slug, makes it total.
const TIEBREAK = 'dp.published_at DESC, dp.slug';

type BudgetKey = 'under50' | '50to150' | '150to400' | '400plus';
const BUDGET_BANDS: Record<BudgetKey, (v: number) => boolean> = {
  under50: (v) => v < 50,
  '50to150': (v) => v >= 50 && v < 150,
  '150to400': (v) => v >= 150 && v < 400,
  '400plus': (v) => v >= 400,
};

const VALID_COLORS = new Set(['W', 'U', 'B', 'R', 'G', 'C']);

function parseString(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s || null;
}

function parseSort(raw: unknown): SortKey {
  return typeof raw === 'string' && raw in SORT_COLUMNS ? (raw as SortKey) : 'newest';
}

function parseBudget(raw: unknown): BudgetKey | null {
  return typeof raw === 'string' && raw in BUDGET_BANDS ? (raw as BudgetKey) : null;
}

function parseColors(raw: unknown): string[] | null {
  if (typeof raw !== 'string' || !raw) return null;
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const up = part.trim().toUpperCase();
    if (VALID_COLORS.has(up) && !out.includes(up)) out.push(up);
  }
  return out.length > 0 ? out : null;
}

function parseBrackets(raw: unknown): number[] | null {
  if (typeof raw !== 'string' || !raw) return null;
  const out: number[] = [];
  for (const part of raw.split(',')) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 5 && !out.includes(n)) out.push(n);
  }
  return out.length > 0 ? out : null;
}

function parsePage(raw: unknown): number {
  const n = typeof raw === 'string' ? parseInt(raw, 10) : NaN;
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

function parsePageSize(raw: unknown): number {
  const n = typeof raw === 'string' ? parseInt(raw, 10) : NaN;
  if (!Number.isInteger(n) || n < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(n, MAX_PAGE_SIZE);
}

interface PublicationSqlRow {
  user_id: string;
  deck_id: string;
  slug: string;
  deck_name: string;
  owner_username: string;
  owner_display_name: string | null;
  owner_avatar_url: string | null;
  format: string;
  commander_name: string | null;
  commander_image_normal: string | null;
  color_identity: string[];
  bracket: number | null;
  estimated_bracket: number | null;
  estimated_bracket_floor: boolean;
  bracket_scheme: string | null;
  card_count: number;
  view_count: number;
  copy_count: number;
  like_count: number;
  published_at: string;
  og_art_crop: string | null;
  owner_official: boolean;
}

function toListingRow(row: PublicationSqlRow): PublicationListingRow {
  return {
    userId: row.user_id,
    deckId: row.deck_id,
    slug: row.slug,
    name: row.deck_name,
    ownerUsername: row.owner_username,
    ownerDisplayName: row.owner_display_name,
    ownerAvatarUrl: storedImageUrl(row.owner_avatar_url),
    format: row.format,
    commanderName: row.commander_name,
    commanderImageNormal: storedImageUrl(row.commander_image_normal),
    colorIdentity: row.color_identity,
    ...publishedBrackets(row),
    estimatedBracketFloor: row.estimated_bracket_floor,
    viewCount: row.view_count,
    copyCount: row.copy_count,
    likeCount: row.like_count,
    publishedAt: Number(row.published_at),
    ogArtCrop: storedImageUrl(row.og_art_crop),
    official: row.owner_official,
  };
}

// Shared by the main listing query below AND GET /bookmarks — the folded
// blocking fix, by construction: there is only one place a listing row's
// column set is ever defined, so a bookmarks read can never drift narrower.
const LISTING_COLUMNS = `dp.user_id, dp.deck_id, dp.slug, dp.deck_name, u.username AS owner_username,
       u.display_name AS owner_display_name, u.avatar_image_url AS owner_avatar_url,
       dp.format, dp.commander_name, dp.commander_image_normal, dp.color_identity,
       dp.bracket, dp.estimated_bracket, dp.estimated_bracket_floor, dp.bracket_scheme, dp.card_count, dp.view_count, dp.copy_count,
       dp.like_count, dp.published_at, dp.og_art_crop, u.is_official AS owner_official`;

// Real deck_publications columns only — the required fold. $4 (colorIdentity)
// is the one JSONB predicate, over deck_publications' own small denormalized
// array column, not user_decks.data. $5 drops one owner's decks: Home asks for
// `exclude=mine` because its Discover row is "decks from other players", and
// since new decks default to public the newest listings were mostly the
// viewer's own. The browse page leaves it off, so your published deck still
// shows up in the gallery. $6 is the free-text search box: a substring match
// over the deck's name, its commander and its builder, already escaped for
// LIKE by `likeContains`. $7 picks the shelf: community decks, or the house
// account's precons (`source=precons`). The two never mix, so seeded decks
// can't fill the community grid or pass for someone's brew.
// $3 filters on the bracket read in today's scheme (E1153): once the scheme
// flips, "Bracket 5" also matches a legacy row stored as 4. A function, not a
// constant, so it reads the scheme per request.
const listingWhere = () => `dp.unpublished_at IS NULL
      AND ($1::text IS NULL OR dp.commander_name = $1)
      AND ($2::text IS NULL OR dp.format = $2)
      AND ($3::int[] IS NULL OR ${storedBracketSql('dp.bracket', 'dp.bracket_scheme')} = ANY($3))
      AND ($4::text[] IS NULL OR CASE $8::text
             WHEN 'any' THEN (dp.color_identity ?| $4::text[]
                              OR (jsonb_array_length(dp.color_identity) = 0 AND 'C' = ANY($4::text[])))
             WHEN 'all' THEN ((dp.color_identity <@ to_jsonb($4::text[])
                               AND dp.color_identity @> to_jsonb($4::text[]))
                              OR (jsonb_array_length(dp.color_identity) = 0 AND $4::text[] = ARRAY['C']))
             ELSE dp.color_identity <@ to_jsonb($4::text[])
           END)
      AND ($5::text IS NULL OR dp.user_id <> $5)
      AND ($6::text IS NULL OR dp.deck_name ILIKE $6 OR dp.commander_name ILIKE $6
           OR u.username ILIKE $6 OR u.display_name ILIKE $6)
      AND u.is_official = $7`;

const MAX_QUERY_LENGTH = 80;

/** `%term%` for ILIKE, with the term's own `%`, `_` and `\` matched literally. */
function likeContains(raw: unknown): string | null {
  const q = parseString(raw)?.slice(0, MAX_QUERY_LENGTH);
  return q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;
}

interface ParsedFilters {
  query: string | null;
  commander: string | null;
  format: string | null;
  brackets: number[] | null;
  colors: string[] | null;
  colorMode: ColorMatchMode;
  sort: SortKey;
  budget: BudgetKey | null;
  page: number;
  pageSize: number;
  excludeMine: boolean;
  precons: boolean;
}

function parseFilters(query: Request['query']): ParsedFilters {
  return {
    query: likeContains(query.q),
    commander: parseString(query.commander),
    format: parseString(query.format)?.toLowerCase() ?? null,
    brackets: parseBrackets(query.bracket),
    colors: parseColors(query.colors),
    // 'within' (identity fits inside the picks) was the only behavior before the mode existed.
    colorMode: parseColorMatchMode(query.colorMode, 'within'),
    sort: parseSort(query.sort),
    budget: parseBudget(query.budget),
    page: parsePage(query.page),
    pageSize: parsePageSize(query.pageSize),
    excludeMine: query.exclude === 'mine',
    precons: query.source === 'precons',
  };
}

discoverRouter.get(
  '/decks',
  discoverReadLimiter,
  optionalAuth,
  async (req: Request, res: Response) => {
    const filters = parseFilters(req.query);
    const pool = getPool();
    const viewerId = req.user?.id;
    const whereParams = [
      filters.commander,
      filters.format,
      filters.brackets,
      filters.colors,
      filters.excludeMine ? (viewerId ?? null) : null,
      filters.query,
      filters.precons,
      filters.colorMode,
    ];
    const sortCol = SORT_COLUMNS[filters.sort];

    if (!filters.budget) {
      // Fetch pageSize+1 to detect hasMore without a second COUNT query
      // (mirrors routes/sync.ts's delta-pull pagination).
      const offset = (filters.page - 1) * filters.pageSize;
      const { rows } = await pool.query<PublicationSqlRow>(
        `SELECT ${LISTING_COLUMNS}
         FROM deck_publications dp JOIN users u ON u.id = dp.user_id
        WHERE ${listingWhere()}
        ORDER BY ${sortCol} DESC, ${TIEBREAK}
        LIMIT $9 OFFSET $10`,
        [...whereParams, filters.pageSize + 1, offset]
      );
      const hasMore = rows.length > filters.pageSize;
      const pageRows = hasMore ? rows.slice(0, filters.pageSize) : rows;
      const decks = await hydratePublicationRows(pageRows.map(toListingRow), viewerId);
      return res.json({ decks, page: filters.page, hasMore });
    }

    // Budget path: candidate window first, hydrate all of it (cache-only price
    // is only known post-hydration), drop unpriced decks, filter to the band,
    // then paginate the remainder in Node.
    const { rows } = await pool.query<PublicationSqlRow>(
      `SELECT ${LISTING_COLUMNS}
       FROM deck_publications dp JOIN users u ON u.id = dp.user_id
      WHERE ${listingWhere()}
      ORDER BY ${sortCol} DESC, ${TIEBREAK}
      LIMIT ${BUDGET_CANDIDATE_CAP}`,
      whereParams
    );
    const hydrated = await hydratePublicationRows(rows.map(toListingRow), viewerId);
    const inBand = BUDGET_BANDS[filters.budget];
    const filtered = hydrated.filter(
      (d) => d.estimatedValueUsd !== null && inBand(d.estimatedValueUsd)
    );
    const start = (filters.page - 1) * filters.pageSize;
    const decks = filtered.slice(start, start + filters.pageSize);
    const hasMore = start + filters.pageSize < filtered.length;
    return res.json({ decks, page: filters.page, hasMore });
  }
);

const DECK_NOT_FOUND = { error: 'Deck not found.' } as const;

/** Mirrors publicRouter's readSlugParam — Express types a single-segment
 *  `:slug` as `string | string[]`; it's always a string in practice. */
function readSlugParam(req: Request): string {
  const raw = req.params.slug;
  return typeof raw === 'string' ? raw : raw[0];
}

/**
 * Live (published) owner lookup — the shared 404 gate for both toggle-on
 * routes below (also prevents probing unpublished-slug existence), and the
 * source of `deck_owner_id` for the insert, resolved once here rather than
 * joined through slug on every future "likes on decks I own" read.
 */
async function resolveLiveOwnerId(slug: string): Promise<string | null> {
  const { rows } = await getPool().query<{ user_id: string }>(
    `SELECT user_id FROM deck_publications WHERE slug = $1 AND unpublished_at IS NULL`,
    [slug]
  );
  return rows[0]?.user_id ?? null;
}

/**
 * Like/unlike. No self-like guard (decided, not left open) — a user liking
 * their own public deck is harmless, same as anyone else's engagement.
 * A repeat like is a 201 no-op (ON CONFLICT DO NOTHING); an unlike is always
 * 204, whether or not a like existed — both idempotent by construction.
 */
discoverRouter.post(
  '/decks/:slug/like',
  discoverWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const slug = readSlugParam(req);
    const ownerId = await resolveLiveOwnerId(slug);
    if (!ownerId) return res.status(404).json(DECK_NOT_FOUND);

    const pool = getPool();
    const inserted = await pool.query(
      `INSERT INTO deck_likes (user_id, slug, deck_owner_id, created_at)
       VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, slug) DO NOTHING`,
      [req.user!.id, slug, ownerId, Date.now()]
    );

    let likeCount: number;
    if ((inserted.rowCount ?? 0) > 0) {
      const updated = await pool.query<{ like_count: number }>(
        `UPDATE deck_publications SET like_count = like_count + 1 WHERE slug = $1 RETURNING like_count`,
        [slug]
      );
      likeCount = updated.rows[0].like_count;
    } else {
      const current = await pool.query<{ like_count: number }>(
        `SELECT like_count FROM deck_publications WHERE slug = $1`,
        [slug]
      );
      likeCount = current.rows[0]?.like_count ?? 0;
    }
    res.status(201).json({ likeCount });
  }
);

discoverRouter.delete(
  '/decks/:slug/like',
  discoverWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const slug = readSlugParam(req);
    const pool = getPool();
    const deleted = await pool.query(`DELETE FROM deck_likes WHERE user_id = $1 AND slug = $2`, [
      req.user!.id,
      slug,
    ]);
    if ((deleted.rowCount ?? 0) > 0) {
      await pool.query(
        `UPDATE deck_publications SET like_count = GREATEST(like_count - 1, 0) WHERE slug = $1`,
        [slug]
      );
    }
    res.status(204).end();
  }
);

/** Bookmark/unbookmark — identical shape to like/unlike, minus a counter
 *  (bookmarks are private, never publicly aggregated). */
discoverRouter.post(
  '/decks/:slug/bookmark',
  discoverWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const slug = readSlugParam(req);
    const ownerId = await resolveLiveOwnerId(slug);
    if (!ownerId) return res.status(404).json(DECK_NOT_FOUND);

    await getPool().query(
      `INSERT INTO deck_bookmarks (user_id, slug, deck_owner_id, created_at)
       VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, slug) DO NOTHING`,
      [req.user!.id, slug, ownerId, Date.now()]
    );
    res.status(201).end();
  }
);

discoverRouter.delete(
  '/decks/:slug/bookmark',
  discoverWriteLimiter,
  requireOwner,
  async (req: Request, res: Response) => {
    const slug = readSlugParam(req);
    await getPool().query(`DELETE FROM deck_bookmarks WHERE user_id = $1 AND slug = $2`, [
      req.user!.id,
      slug,
    ]);
    res.status(204).end();
  }
);

/**
 * Private "Saved" list (SavedDecksPage). No pagination — personal lists are
 * realistically small. Reuses LISTING_COLUMNS + hydratePublicationRows() —
 * the exact same row shape the main listing route returns, never a bespoke
 * narrower SELECT (the folded, both-lenses-flagged blocking fix). A bookmark
 * whose target later goes private/unpublished is never deleted — the
 * `dp.unpublished_at IS NULL` filter just omits it from this read, so a
 * re-publish makes it reappear with no cleanup job.
 */
discoverRouter.get(
  '/bookmarks',
  requireAuth,
  discoverReadLimiter,
  async (req: Request, res: Response) => {
    const { rows } = await getPool().query<PublicationSqlRow>(
      `SELECT ${LISTING_COLUMNS}
         FROM deck_bookmarks db
         JOIN deck_publications dp ON dp.slug = db.slug
         JOIN users u ON u.id = dp.user_id
        WHERE db.user_id = $1 AND dp.unpublished_at IS NULL
        ORDER BY db.created_at DESC`,
      [req.user!.id]
    );
    const decks = await hydratePublicationRows(rows.map(toListingRow), req.user!.id);
    res.json({ decks });
  }
);

interface CommanderRow {
  commander_name: string;
}

discoverRouter.get(
  '/decks/commanders',
  discoverReadLimiter,
  async (req: Request, res: Response) => {
    const q = parseString(req.query.q);
    if (!q) return res.status(400).json({ error: 'q is required.' });
    if (q.length > 40) return res.status(400).json({ error: 'q must be 40 characters or fewer.' });

    const { rows } = await getPool().query<CommanderRow>(
      `SELECT DISTINCT dp.commander_name FROM deck_publications dp JOIN users u ON u.id = dp.user_id
        WHERE dp.unpublished_at IS NULL AND lower(dp.commander_name) LIKE lower($1) || '%'
          AND u.is_official = $2
        ORDER BY dp.commander_name LIMIT 10`,
      [q, req.query.source === 'precons']
    );
    res.json({ commanders: rows.map((r) => r.commander_name) });
  }
);
