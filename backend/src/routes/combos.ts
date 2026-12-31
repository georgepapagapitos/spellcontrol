import { logger } from '../logger';
import { errorMessage } from '../error-utils';
import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { testAwareLimiter } from '../route-utils';
import { and, asc, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import { requireAuth, requireAdmin } from '../auth';
import { getDb } from '../db';
import { combos, comboCards, comboIngestRuns } from '../db/schema';
import { matchCombos, type ComboInput } from '../combos/match';
import { ComboIngestBusyError, ingestCombos, streamSpellbookVariants } from '../combos/ingest';

export const combosRouter: Router = Router();

// /match is the heaviest endpoint in the app: up to MAX_OWNED_IDS ids, three
// Postgres round-trips, SHA-256 + in-JS bucketing, all in a 256MB container
// that has OOM-crashed under load. Without a limiter any one authed user can
// loop it (varying inputs to dodge the LRU cache) and 502 everyone. Disabled
// under test so the suite can fire many matches without tripping it.
const matchLimiter = testAwareLimiter({ windowMs: 60_000, max: 30 });
const detailLimiter = testAwareLimiter({ windowMs: 60_000, max: 60 });

const MAX_OWNED_IDS = 10_000;
const MAX_DECK_IDS = 500;

/**
 * Hard cap on how many candidate combos we materialize per request. With a
 * large collection (5000+ unique oracle ids) the naive "load every combo
 * touching any owned card" pulls 30k+ rows of metadata + ~100k card rows
 * into memory — easily 50MB+ of allocation in a 256MB container, on top of
 * the phash store and node baseline. That's been crashing the backend mid-
 * request and returning 502s through nginx.
 *
 * 2000 most-popular candidates covers virtually every combo a player would
 * actually care about (Spellbook's long tail is dominated by combos with
 * 1-10 deck registrations). Bounded memory; bounded latency.
 */
const MAX_CANDIDATE_COMBOS = 2000;

/**
 * Server-side LRU cache for /match responses. The result is a deterministic
 * function of (ownedOracleIds, deckOracleIds, format) plus the dataset
 * version (only changes nightly when ingest runs). The cache key is the
 * SHA-256 of the normalized inputs; entries live for an hour. First request
 * hits Postgres; subsequent identical requests hit memory in microseconds.
 *
 * 64 entries × ~50 KB per response = ~3 MB cap on cache memory.
 */
interface CacheEntry {
  body: unknown;
  expiresAt: number;
}
const matchCache = new Map<string, CacheEntry>();
const MATCH_CACHE_TTL_MS = 60 * 60 * 1000;
const MATCH_CACHE_LIMIT = 64;

function rememberMatch(key: string, body: unknown): void {
  if (matchCache.size >= MATCH_CACHE_LIMIT) {
    const oldest = matchCache.keys().next().value;
    if (oldest) matchCache.delete(oldest);
  }
  matchCache.set(key, { body, expiresAt: Date.now() + MATCH_CACHE_TTL_MS });
}

function readMatchCache(key: string): unknown | null {
  const entry = matchCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    matchCache.delete(key);
    return null;
  }
  // Re-insert at the end so this entry is now the most-recently-used.
  matchCache.delete(key);
  matchCache.set(key, entry);
  return entry.body;
}

/**
 * Dataset version = the most recent finished combo ingest, folded into the match
 * cache key so a re-ingest immediately invalidates every cached response (rather
 * than serving stale brackets/combo data until the 1h TTL expires — which is what
 * happened after the first bracket_tag ingest: decks kept showing "Bracket unknown"
 * for combos that were freshly tagged). Memoized briefly so the common case (cache
 * hit) stays a microsecond in-memory lookup and doesn't add a DB round-trip per
 * request to the heaviest endpoint; the only cost is up to DATASET_VERSION_TTL_MS
 * of lag before a brand-new ingest is reflected.
 */
let datasetVersion: { value: string; expiresAt: number } | null = null;
const DATASET_VERSION_TTL_MS = 5 * 60 * 1000;

async function getDatasetVersion(): Promise<string> {
  if (datasetVersion && datasetVersion.expiresAt > Date.now()) return datasetVersion.value;
  let value = '0';
  try {
    const rows = await getDb()
      .select({ finishedAt: comboIngestRuns.finishedAt })
      .from(comboIngestRuns)
      .where(isNotNull(comboIngestRuns.finishedAt))
      .orderBy(desc(comboIngestRuns.finishedAt))
      .limit(1);
    if (rows[0]?.finishedAt != null) value = String(rows[0].finishedAt);
  } catch (err) {
    // Never fail a match on the version probe — fall back to an unversioned key.
    logger.warn('[combos] dataset version probe failed; using unversioned cache key:', err);
  }
  datasetVersion = { value, expiresAt: Date.now() + DATASET_VERSION_TTL_MS };
  return value;
}

function matchCacheKey(
  datasetVersion: string,
  owned: string[],
  deck: string[] | undefined,
  format: string | undefined
): string {
  const h = createHash('sha256');
  h.update(datasetVersion);
  h.update('|');
  h.update(format ?? '');
  h.update('|');
  // Sort so order doesn't fragment cache hits.
  for (const id of [...owned].sort()) h.update(id + ',');
  h.update('|');
  if (deck) for (const id of [...deck].sort()) h.update(id + ',');
  return h.digest('hex');
}

/** Reset hook for tests. */
export function __resetMatchCacheForTesting(): void {
  matchCache.clear();
  datasetVersion = null;
}

/**
 * Expire only the memoized dataset version (leaving the response cache intact) so
 * a test can prove a fresh ingest re-keys and invalidates cached responses, rather
 * than waiting out DATASET_VERSION_TTL_MS.
 */
export function __expireDatasetVersionForTesting(): void {
  datasetVersion = null;
}

function asStringArray(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of value) {
    if (typeof v !== 'string' || v.length === 0) continue;
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

async function hasComboData(): Promise<boolean> {
  return (await getDb().select({ id: combos.id }).from(combos).limit(1)).length > 0;
}

/**
 * Loads candidate combos that touch at least one of the supplied oracle
 * ids. Capped at MAX_CANDIDATE_COMBOS (most-popular first) so a request
 * from a user with thousands of owned oracle ids can't try to materialize
 * every combo in the dataset and OOM the container.
 *
 * The oracle index handles the first hop fast. We then join against the
 * combos table to take the top-N by popularity, then fetch the card list
 * for just those N. Two round-trips total (vs. three in the naive shape).
 */
export async function loadRelevantCombos(oracleIds: string[]): Promise<ComboInput[]> {
  return (await loadRelevantCombosWithMeta(oracleIds)).combos;
}

/**
 * `loadRelevantCombos` plus whether the MAX_CANDIDATE_COMBOS cap actually
 * dropped candidates. `/match` reports it so the client can tell an exact
 * answer from a truncated one (it is the default matcher for visitors who have
 * not downloaded the dataset, so most answers are exact and must read that way).
 */
export async function loadRelevantCombosWithMeta(
  oracleIds: string[],
  /** Also seed one-named-card combos from these (owned cards, not in the deck). */
  oneCardIds: string[] = []
): Promise<{ combos: ComboInput[]; truncated: boolean }> {
  if (oracleIds.length === 0 && oneCardIds.length === 0) return { combos: [], truncated: false };
  const db = getDb();

  // Hops 1 and 2 in ONE statement: the candidate combo ids stay a subquery, never
  // a bound list. Binding them was a 500 for a large collection (a 4,000-card
  // collection touches ~39k combos, past the 32,767-parameter limit of one
  // Postgres bind message), and `/match` is the default matcher now (E560).
  // Take the top-N by popularity (id breaks ties, so the cut is stable), plus
  // one so a dropped candidate shows up as `truncated` without a count query.
  const candidateIds = db
    .select({ comboId: comboCards.comboId })
    .from(comboCards)
    .where(inArray(comboCards.oracleId, oracleIds));
  const fetched = await db
    .select()
    .from(combos)
    .where(inArray(combos.id, candidateIds))
    .orderBy(desc(combos.popularity), asc(combos.id))
    .limit(MAX_CANDIDATE_COMBOS + 1);
  const truncated = fetched.length > MAX_CANDIDATE_COMBOS;
  const comboRows = truncated ? fetched.slice(0, MAX_CANDIDATE_COMBOS) : fetched;
  // Fetched apart, so they can never push the deck's own combos past the cap.
  if (oneCardIds.length > 0) {
    const owned = db
      .select({ comboId: comboCards.comboId })
      .from(comboCards)
      .where(inArray(comboCards.oracleId, oneCardIds));
    const have = new Set(comboRows.map((r) => r.id));
    const extra = await db
      .select()
      .from(combos)
      .where(and(eq(combos.cardCount, 1), inArray(combos.id, owned)))
      .orderBy(desc(combos.popularity), asc(combos.id))
      .limit(MAX_CANDIDATE_COMBOS);
    comboRows.push(...extra.filter((r) => !have.has(r.id)));
  }
  if (comboRows.length === 0) return { combos: [], truncated: false };
  const ids = comboRows.map((r) => r.id);

  // Hop 3: load ONLY the cards belonging to the surviving candidates. With
  // N=2000 combos × ~3 cards each, this is ~6000 rows — tiny.
  const cardRows = await db
    .select()
    .from(comboCards)
    .where(inArray(comboCards.comboId, ids))
    .orderBy(comboCards.position);

  const cardsByCombo = new Map<string, ComboInput['cards']>();
  for (const r of cardRows) {
    const list = cardsByCombo.get(r.comboId) ?? [];
    list.push({ oracleId: r.oracleId, cardName: r.cardName, quantity: r.quantity });
    cardsByCombo.set(r.comboId, list);
  }

  const combosOut = comboRows.map((row) => ({
    id: row.id,
    identity: row.identity,
    produces: row.produces,
    prerequisites: row.prerequisites,
    description: row.description,
    manaNeeded: row.manaNeeded,
    popularity: row.popularity,
    legalities: row.legalities,
    cardCount: row.cardCount,
    bracket: row.bracket,
    bracketTag: row.bracketTag ?? null,
    spellbookBracket: row.spellbookBracket ?? null,
    templates: row.templates ?? null,
    templateQueries: row.templateQueries ?? null,
    cards: cardsByCombo.get(row.id) ?? [],
  }));
  return { combos: combosOut, truncated };
}

// Public on purpose: the combo dataset is global reference data (the whole of it
// is already served unauthenticated at /api/offline/combos), and a signed-out
// visitor opening a deck is the common caller now that the browser no longer
// downloads the dataset unless asked to (E560). The limiter is what bounds it.
combosRouter.post('/match', matchLimiter, async (req: Request, res: Response) => {
  const body = req.body as {
    ownedOracleIds?: unknown;
    deckOracleIds?: unknown;
    format?: unknown;
  };

  const ownedOracleIds = asStringArray(body.ownedOracleIds, MAX_OWNED_IDS);
  if (!ownedOracleIds) {
    return res.status(400).json({ error: 'ownedOracleIds must be a string array.' });
  }
  const deckOracleIds =
    body.deckOracleIds === undefined ? undefined : asStringArray(body.deckOracleIds, MAX_DECK_IDS);
  if (body.deckOracleIds !== undefined && deckOracleIds === null) {
    return res.status(400).json({ error: 'deckOracleIds must be a string array if provided.' });
  }
  const format = typeof body.format === 'string' ? body.format : undefined;

  // Cache hit? — match results are deterministic given (inputs + dataset version).
  // The dataset version is the latest combo ingest, so a re-ingest busts the cache
  // immediately; TTL expiry is the secondary invalidator. Saves the entire query +
  // JS bucketing on identical subsequent requests (e.g. the user reloading the page
  // or switching between decks with the same collection).
  const version = await getDatasetVersion();
  const cacheKey = matchCacheKey(version, ownedOracleIds, deckOracleIds ?? undefined, format);
  const cached = readMatchCache(cacheKey);
  if (cached) {
    res.set('X-Combos-Cache', 'hit');
    res.json(cached);
    return;
  }

  // With a deck, `matchCombos` buckets on the deck alone, so only its cards
  // seed the candidates: seeding the collection too let other combos push the
  // deck's own past the cap. Without one, the collection is the subject.
  // One exception: a combo naming a single card (the rest a kind of card) is
  // one card away when that card is only owned.
  const seedIds = deckOracleIds ?? ownedOracleIds;

  const { combos: relevant, truncated } = await loadRelevantCombosWithMeta(
    seedIds,
    deckOracleIds ? ownedOracleIds : []
  );
  // An empty dataset (never ingested) is not "no combos": say so, and don't
  // cache it. A 200, so a fresh install logs no failed request.
  if (relevant.length === 0 && seedIds.length > 0 && !(await hasComboData())) {
    res.json({ ...matchCombos({ combos: [], ownedOracleIds }), unavailable: true });
    return;
  }
  const result = {
    ...matchCombos({
      combos: relevant,
      ownedOracleIds,
      deckOracleIds: deckOracleIds ?? undefined,
      format,
    }),
    truncated,
  };

  rememberMatch(cacheKey, result);
  res.set('X-Combos-Cache', 'miss');
  res.json(result);
});

// Bracket tags for a handful of combo ids (deck generation tags the combos
// EDHREC returns, which carry none). Public for the same reason as /match, and
// small by construction: one indexed lookup, MAX_TAG_IDS ids.
const MAX_TAG_IDS = 200;
combosRouter.post('/bracket-tags', matchLimiter, async (req: Request, res: Response) => {
  const ids = asStringArray((req.body as { ids?: unknown }).ids, MAX_TAG_IDS);
  if (!ids) return res.status(400).json({ error: 'ids must be a string array.' });
  if (ids.length === 0) return res.json({ tags: {}, brackets: {} });
  const rows = await getDb()
    .select({
      id: combos.id,
      bracketTag: combos.bracketTag,
      spellbookBracket: combos.spellbookBracket,
    })
    .from(combos)
    .where(inArray(combos.id, ids));
  const tags: Record<string, string | null> = {};
  const brackets: Record<string, number | null> = {};
  for (const r of rows) {
    tags[r.id] = r.bracketTag ?? null;
    brackets[r.id] = r.spellbookBracket ?? null;
  }
  res.json({ tags, brackets });
});

combosRouter.get('/:id', requireAuth, detailLimiter, async (req: Request, res: Response) => {
  const id = req.params.id;
  if (typeof id !== 'string' || id.length === 0) {
    return res.status(400).json({ error: 'id is required.' });
  }
  const db = getDb();
  const [comboRow] = await db.select().from(combos).where(eq(combos.id, id)).limit(1);
  if (!comboRow) {
    return res.status(404).json({ error: 'Combo not found.' });
  }
  const cards = await db
    .select()
    .from(comboCards)
    .where(eq(comboCards.comboId, id))
    .orderBy(comboCards.position);

  res.json({
    id: comboRow.id,
    identity: comboRow.identity,
    produces: comboRow.produces,
    prerequisites: comboRow.prerequisites,
    description: comboRow.description,
    manaNeeded: comboRow.manaNeeded,
    popularity: comboRow.popularity,
    legalities: comboRow.legalities,
    cardCount: comboRow.cardCount,
    bracket: comboRow.bracket,
    bracketTag: comboRow.bracketTag ?? null,
    spellbookBracket: comboRow.spellbookBracket ?? null,
    templates: comboRow.templates ?? null,
    templateQueries: comboRow.templateQueries ?? null,
    cards: cards.map((c) => ({
      oracleId: c.oracleId,
      cardName: c.cardName,
      quantity: c.quantity,
      position: c.position,
    })),
  });
});

combosRouter.post(
  '/admin/refresh',
  requireAdmin,
  matchLimiter,
  async (_req: Request, res: Response) => {
    try {
      const result = await ingestCombos(streamSpellbookVariants());
      res.json(result);
    } catch (err) {
      if (err instanceof ComboIngestBusyError) {
        res.status(409).json({ error: 'A combo refresh is already running.' });
        return;
      }
      logger.error('[combos] admin refresh failed:', err);
      const message = errorMessage(err);
      res.status(500).json({ error: `Refresh failed: ${message}` });
    }
  }
);
