import { Router, type Request, type Response } from 'express';
import { sendCompressedJson } from '../gzip-json';
import { logger } from '../logger';
import { requireOwner } from '../owner-guard';
import { testAwareLimiter } from '../route-utils';
import { getPool } from '../db';
import { invalidateResourcePublications, refreshDeckPublications } from '../publications/sync-hook';
import { unpublishDeleted } from '../publications/unpublish';
import { claimSettlement, parseSettle, type SettleVerdict } from '../trades/settle-claim';

export const syncRouter: Router = Router();

// Runaway-client backstop, NOT a human ceiling. Web pushes one POST per
// mutation (no debounce) and a 429 there REVERTS the local edit with a
// "could not be saved" toast, so this must stay far above anything a table
// of people behind one game-store NAT can produce by hand. Native drains a
// debounced queue and imports chunk at 500 ops per POST, both well under it.
const syncLimiter = testAwareLimiter({ windowMs: 60_000, max: 600 });

/**
 * Delta sync.
 *
 *   GET  /api/sync?since=<rev>&limit=<n>&capped=1
 *     → { rows, cursor, hasMore }
 *
 *   POST /api/sync
 *     body { upserts: [{ kind, id, data, importId?, clientRev? }],
 *            deletions: [{ kind, id }],
 *            cardGroupChecks?: [{ scryfallId, finish, baseline: copyId[] }] }
 *     → { applied, conflicts, cursor }
 *     `settleTrade: { offerId, counterpartyId }`: the batch settles a trade, see trades/settle-claim.ts.
 *
 * Every user-data row carries its own monotonic `rev` (from `user_data_rev_seq`)
 * and a `deleted_at` tombstone. Clients pull deltas since the last cursor and
 * apply tombstones, so a deletion on one device propagates to every other
 * device on its next pull — replacing the prior whole-blob model that could
 * resurrect deletions from a stale device.
 *
 * No `baseVersion`, no 409 (HTTP always 200). Last-write-wins per row for
 * every kind except decks, which use per-row optimistic concurrency via
 * `clientRev`: a stale write is rejected in-band and returned in `conflicts[]`.
 *
 * Owner check (E1126): a request may name the account the client believes it is
 * acting for in `X-SpellControl-Owner`; a mismatch with the session is 412
 * `owner_mismatch` and nothing is read or written (owner-guard.ts). No header is
 * accepted, so older bundles keep syncing.
 *
 * Deleting an import cascades to all `user_cards` rows with that `import_id`
 * inside the same transaction — each cascaded card gets its own tombstone row
 * with a fresh `rev`, so peers see the cards disappear too.
 *
 * Cards get a narrower reject-stale of their own (E129): a card row's `rev`
 * is still unconditional LWW, but quantity is row CARDINALITY (one row per
 * copy), so two devices adding/removing different copyIds of the same
 * printing from a stale shared count never collide per-row — the server
 * would otherwise silently union to a total neither device intended. The
 * optional `cardGroupChecks` on the POST body assert the client's believed
 * live copyIds for a (scryfallId, finish) group; if the group's actual live
 * set no longer matches, every upsert/deletion in this batch touching that
 * group is rejected together and reported via the SAME `conflicts[]` shape
 * as decks (kind: 'card'), so the client's existing conflict-apply path
 * handles it with no new code. Absent/empty `cardGroupChecks` (old clients,
 * or a batch with no cardinality-changing card op) skips this entirely —
 * unconditional last-write-wins, byte-identical to before E129.
 */

const DEFAULT_PAGE_LIMIT = 2000;
const MAX_PAGE_LIMIT = 5000;
/**
 * A page also stops once its rows' data passes this many STORED bytes: a deck
 * row is hundreds of KB, so 2,000 rows alone put a whole account (100 MB and
 * more) in one response. Measured with `pg_column_size`, which reads a row's
 * size without detoasting it. That is the compressed size, a little under half
 * of the JSON for decks (0.46 on local accounts), so 4 MiB stored is about
 * 9 MB of page. Card rows are small and barely compressed, so a card page
 * still ends at the row limit. Only for a request that asks (`capped=1`): a
 * tab on older code gets the pages it always got. Env-overridable so the test
 * can hit it.
 */
export function pullPageCapBytes(): number {
  const raw = Number(process.env.SYNC_PAGE_CAP_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : 4 * 1024 * 1024;
}
/** A pull smaller than this goes out as-is: most delta pulls fit in one packet. */
const MIN_COMPRESS_BYTES = 1024;
/** Cap on (upserts + deletions) in a single POST. Protects the tx + JSON body. */
const MAX_BATCH_SIZE = 5000;

type Kind = 'import' | 'card' | 'binder' | 'deck' | 'game' | 'list' | 'cube';

/**
 * Per-account storage ceiling, so one account (a bug, or someone scripting
 * the API) can't grow the database bill without bound. Sized from prod: the
 * largest real account is ~25 MB, and a full 200k-card import (MAX_TOTAL_CARDS)
 * lands around 330 MB. Env-overridable so the test can hit it.
 */
export function storageCapBytes(): number {
  const raw = Number(process.env.USER_STORAGE_CAP_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : 512 * 1024 * 1024;
}
/**
 * What every row costs beyond its data: tuple header, primary key and rev
 * index entries. Tombstones are kept forever and a deletion of an unknown id
 * still inserts one, so rows are charged even when `data` is NULL; without
 * this, deletions alone could fill the disk.
 */
const ROW_OVERHEAD_BYTES = 200;

const KIND_TO_TABLE: Record<Kind, string> = {
  import: 'user_imports',
  card: 'user_cards',
  binder: 'user_binders',
  deck: 'user_decks',
  game: 'user_games',
  list: 'user_lists',
  cube: 'user_cubes',
};

// `hasOwnProperty`, not `in`: `in` walks the prototype chain, so a body with
// `kind: "toString"` (or "constructor", "__proto__") passed validation and then
// interpolated an Object.prototype member into `INSERT INTO ${…}` below — a
// Postgres syntax error and a 500 on a request that should be a clean 400.
function isKind(x: unknown): x is Kind {
  return typeof x === 'string' && Object.prototype.hasOwnProperty.call(KIND_TO_TABLE, x);
}

interface UpsertOp {
  kind: Kind;
  id: string;
  data: unknown;
  importId?: string;
  /**
   * Deck-only optimistic-concurrency token: the `rev` the client last saw for
   * this deck. When > 0 the server only writes if the stored rev still matches,
   * otherwise it reports a conflict (see the deck reject-stale path below).
   * Absent/0 = unconditional last-write-wins, the behavior for every other kind.
   */
  clientRev?: number;
}
interface DeletionOp {
  kind: Kind;
  id: string;
}
export interface AppliedRow {
  kind: Kind;
  id: string;
  rev: number;
  deletedAt: number | null;
}

function parseUpserts(raw: unknown): { value: UpsertOp[] } | { error: string } {
  if (raw == null) return { value: [] };
  if (!Array.isArray(raw)) return { error: 'upserts must be an array.' };
  const out: UpsertOp[] = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i] as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return { error: `upserts[${i}] must be an object.` };
    if (!isKind(r.kind)) return { error: `upserts[${i}].kind is invalid.` };
    if (typeof r.id !== 'string' || r.id.length === 0)
      return { error: `upserts[${i}].id must be a non-empty string.` };
    if (r.kind === 'card') {
      if (r.importId !== undefined && typeof r.importId !== 'string')
        return { error: `upserts[${i}].importId must be a string when provided.` };
    }
    if (r.kind === 'deck' && r.clientRev !== undefined) {
      if (typeof r.clientRev !== 'number' || !Number.isFinite(r.clientRev) || r.clientRev < 0)
        return { error: `upserts[${i}].clientRev must be a non-negative number when provided.` };
    }
    out.push({
      kind: r.kind,
      id: r.id,
      data: r.data,
      ...(r.kind === 'card' && typeof r.importId === 'string' ? { importId: r.importId } : {}),
      ...(r.kind === 'deck' && typeof r.clientRev === 'number' ? { clientRev: r.clientRev } : {}),
    });
  }
  return { value: out };
}

/** E129: a client's asserted baseline for one (scryfallId, finish) printing group. */
interface CardGroupCheck {
  scryfallId: string;
  finish: string;
  baseline: string[];
}

const MAX_GROUP_CHECKS = 500;

function parseCardGroupChecks(raw: unknown): { value: CardGroupCheck[] } | { error: string } {
  if (raw == null) return { value: [] };
  if (!Array.isArray(raw)) return { error: 'cardGroupChecks must be an array.' };
  if (raw.length > MAX_GROUP_CHECKS)
    return { error: `Too many cardGroupChecks; max ${MAX_GROUP_CHECKS} per request.` };
  const out: CardGroupCheck[] = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i] as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return { error: `cardGroupChecks[${i}] must be an object.` };
    if (typeof r.scryfallId !== 'string' || r.scryfallId.length === 0)
      return { error: `cardGroupChecks[${i}].scryfallId must be a non-empty string.` };
    if (typeof r.finish !== 'string' || r.finish.length === 0)
      return { error: `cardGroupChecks[${i}].finish must be a non-empty string.` };
    if (!Array.isArray(r.baseline) || r.baseline.some((x) => typeof x !== 'string'))
      return { error: `cardGroupChecks[${i}].baseline must be an array of strings.` };
    out.push({ scryfallId: r.scryfallId, finish: r.finish, baseline: r.baseline as string[] });
  }
  return { value: out };
}

/** Delimiter is safe: scryfallId is a UUID and finish is one of a small enum, neither contains it. */
function cardGroupKey(scryfallId: string, finish: string): string {
  return `${scryfallId}::${finish}`;
}

/** A card row's own (scryfallId, finish) group key, read off its stored JSON data. */
function cardGroupOfData(data: unknown): string | undefined {
  const d = data as { scryfallId?: string; finish?: string } | null;
  return d?.scryfallId ? cardGroupKey(d.scryfallId, d.finish ?? 'nonfoil') : undefined;
}

function parseDeletions(raw: unknown): { value: DeletionOp[] } | { error: string } {
  if (raw == null) return { value: [] };
  if (!Array.isArray(raw)) return { error: 'deletions must be an array.' };
  const out: DeletionOp[] = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i] as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return { error: `deletions[${i}] must be an object.` };
    if (!isKind(r.kind)) return { error: `deletions[${i}].kind is invalid.` };
    if (typeof r.id !== 'string' || r.id.length === 0)
      return { error: `deletions[${i}].id must be a non-empty string.` };
    out.push({ kind: r.kind, id: r.id });
  }
  return { value: out };
}

function parseSince(raw: unknown): number {
  if (raw == null || raw === '') return 0;
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function parseLimit(raw: unknown): number {
  if (raw == null || raw === '') return DEFAULT_PAGE_LIMIT;
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PAGE_LIMIT;
  return Math.min(Math.floor(n), MAX_PAGE_LIMIT);
}

/**
 * Paged delta pull. UNION ALL across the entity tables filtered by
 * `rev > since`, ordered by `rev ASC` so the client can apply in order and
 * advance its cursor monotonically. A page ends at `limit` rows or, with
 * `capped=1`, at the byte cap, whichever comes first.
 */
syncRouter.get('/', syncLimiter, requireOwner, async (req: Request, res: Response) => {
  const userId = req.user!.id;
  const since = parseSince(req.query.since);
  const limit = parseLimit(req.query.limit);
  // `fresh=1` ⇒ the client has no local rows (bootstrap pull), so skip every
  // tombstone and return only live rows — it has nothing to delete, and a
  // long-lived account's historical tombstones would otherwise dominate the
  // first pull. Only on the FIRST page (`since` 0): a later page of the same
  // pull must carry the tombstone of a row an earlier page delivered and that
  // was deleted since, or the device keeps it for good (E1171).
  // `$3 = includeTombstones`.
  const includeTombstones = since > 0 || req.query.fresh !== '1';

  // No cap without the flag: no row's `bytes_before` reaches this.
  const capBytes = req.query.capped === '1' ? pullPageCapBytes() : Number.MAX_SAFE_INTEGER;

  // Fetch limit+1 to detect hasMore without a second COUNT query. A row past
  // the byte cap comes back as `over`, without its data: it marks where the
  // page ends. `bytes_before` sums only the rows with a LOWER rev (GROUPS), so
  // the first row is never over, whatever its size, and rows that share a rev
  // are never split, which `rev > cursor` on the next page would skip.
  const { rows } = await getPool().query<{
    kind: Kind;
    id: string;
    data: unknown;
    rev: string;
    deleted_at: string | null;
    import_id: string | null;
    over: boolean;
  }>(
    `
    SELECT kind, id, rev, deleted_at, import_id, bytes_before >= $5 AS over,
           CASE WHEN bytes_before < $5 THEN data END AS data
      FROM (
    SELECT page.*, COALESCE(SUM(pg_column_size(data)) OVER (
             ORDER BY rev GROUPS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
           ), 0) AS bytes_before
      FROM (
    SELECT 'import'::text AS kind, id, data, rev, deleted_at, NULL::text AS import_id
      FROM user_imports WHERE user_id = $1 AND rev > $2 AND ($3 OR deleted_at IS NULL)
    UNION ALL
    SELECT 'card'::text AS kind, id, data, rev, deleted_at, import_id
      FROM user_cards WHERE user_id = $1 AND rev > $2 AND ($3 OR deleted_at IS NULL)
    UNION ALL
    SELECT 'binder'::text AS kind, id, data, rev, deleted_at, NULL::text
      FROM user_binders WHERE user_id = $1 AND rev > $2 AND ($3 OR deleted_at IS NULL)
    UNION ALL
    SELECT 'deck'::text AS kind, id, data, rev, deleted_at, NULL::text
      FROM user_decks WHERE user_id = $1 AND rev > $2 AND ($3 OR deleted_at IS NULL)
    UNION ALL
    SELECT 'game'::text AS kind, id, data, rev, deleted_at, NULL::text
      FROM user_games WHERE user_id = $1 AND rev > $2 AND ($3 OR deleted_at IS NULL)
    UNION ALL
    SELECT 'list'::text AS kind, id, data, rev, deleted_at, NULL::text
      FROM user_lists WHERE user_id = $1 AND rev > $2 AND ($3 OR deleted_at IS NULL)
    UNION ALL
    SELECT 'cube'::text AS kind, id, data, rev, deleted_at, NULL::text
      FROM user_cubes WHERE user_id = $1 AND rev > $2 AND ($3 OR deleted_at IS NULL)
    ORDER BY rev ASC
    LIMIT $4
      ) page
      ) sized
     ORDER BY rev ASC
    `,
    [userId, since, includeTombstones, limit + 1, capBytes]
  );

  const cut = rows.findIndex((r) => r.over);
  const page = rows.slice(0, cut === -1 ? limit : Math.min(cut, limit));
  const hasMore = page.length < rows.length;

  // On the LAST page only, report how many live rows the account actually holds
  // per kind, so the client can check its local store against the truth instead
  // of assuming a delta stream kept it complete. It cannot verify that itself: a
  // delta pull returns only rows newer than the cursor, so anything whose rev
  // fell below it (an earlier push the server rejected, say) is never
  // re-delivered and silently disappears from that device. One account carried
  // 36,883 live cards while its app showed 500 (E291). Counting on every page of
  // a multi-page bootstrap would be wasted work — the client only reconciles
  // once the stream is drained.
  const counts = hasMore ? undefined : await liveCountsByKind(userId);
  const out = page.map((r) => ({
    kind: r.kind,
    id: r.id,
    data: r.data,
    rev: Number(r.rev),
    deletedAt: r.deleted_at == null ? null : Number(r.deleted_at),
    ...(r.kind === 'card' ? { importId: r.import_id ?? '' } : {}),
  }));
  const cursor = out.length > 0 ? out[out.length - 1].rev : since;
  sendCompressedJson(
    req,
    res,
    { rows: out, cursor, hasMore, ...(counts ? { counts } : {}) },
    'sync',
    { encodings: ['br', 'gzip'], minBytes: MIN_COMPRESS_BYTES }
  );
});

/**
 * Bytes the account occupies across every user-data table, tombstones
 * included. Measuring it is a scan of the account's rows, so it is cached and
 * advanced by an over-estimate of each batch, and only re-measured when the
 * estimate goes stale or would cross the cap.
 * Per-process cache; with >1 machine each one estimates separately,
 * which is still bounded (every machine re-measures before refusing).
 */
const STORAGE_USAGE_TTL_MS = 10 * 60_000;
const storageUsage = new Map<string, { bytes: number; at: number }>();

async function measureStorageBytes(userId: string): Promise<number> {
  const parts = Object.values(KIND_TO_TABLE).map(
    (t) =>
      `SELECT COALESCE(SUM(COALESCE(pg_column_size(data), 0) + $2), 0) AS b FROM ${t} WHERE user_id = $1`
  );
  const { rows } = await getPool().query<{ b: string }>(
    `SELECT SUM(b)::text AS b FROM (${parts.join(' UNION ALL ')}) s`,
    [userId, ROW_OVERHEAD_BYTES]
  );
  const bytes = Number(rows[0]?.b ?? 0);
  storageUsage.set(userId, { bytes, at: Date.now() });
  return bytes;
}

/** Upper bound on what a batch adds: JSON text is never smaller than its stored jsonb. */
function batchBytes(upserts: UpsertOp[], deletionCount: number): number {
  let bytes = (upserts.length + deletionCount) * ROW_OVERHEAD_BYTES;
  for (const u of upserts) {
    if (u.data !== undefined) bytes += Buffer.byteLength(JSON.stringify(u.data));
  }
  return bytes;
}

/** False when the batch would take the account past its cap, after an exact re-measure. */
async function fitsStorageCap(userId: string, incoming: number): Promise<boolean> {
  const cap = storageCapBytes();
  const hit = storageUsage.get(userId);
  const fresh = hit && Date.now() - hit.at < STORAGE_USAGE_TTL_MS;
  let used = fresh ? hit.bytes : await measureStorageBytes(userId);
  if (used + incoming > cap && fresh) used = await measureStorageBytes(userId);
  return used + incoming <= cap;
}

/** Live (non-tombstoned) row count per kind, in one round trip. */
async function liveCountsByKind(userId: string): Promise<Record<Kind, number>> {
  const { rows } = await getPool().query<{ kind: Kind; n: string }>(
    `
    SELECT 'import'::text AS kind, count(*) AS n FROM user_imports WHERE user_id = $1 AND deleted_at IS NULL
    UNION ALL
    SELECT 'card'::text,   count(*) FROM user_cards   WHERE user_id = $1 AND deleted_at IS NULL
    UNION ALL
    SELECT 'binder'::text, count(*) FROM user_binders WHERE user_id = $1 AND deleted_at IS NULL
    UNION ALL
    SELECT 'deck'::text,   count(*) FROM user_decks   WHERE user_id = $1 AND deleted_at IS NULL
    UNION ALL
    SELECT 'game'::text,   count(*) FROM user_games   WHERE user_id = $1 AND deleted_at IS NULL
    UNION ALL
    SELECT 'list'::text,   count(*) FROM user_lists   WHERE user_id = $1 AND deleted_at IS NULL
    UNION ALL
    SELECT 'cube'::text,   count(*) FROM user_cubes   WHERE user_id = $1 AND deleted_at IS NULL
    `,
    [userId]
  );
  const out = {} as Record<Kind, number>;
  for (const r of rows) out[r.kind] = Number(r.n);
  return out;
}

/**
 * Apply a delta batch. One transaction; each operation gets a fresh `rev`
 * from the shared sequence. Deleting an import cascades to its cards (each
 * cascade tombstone gets its own rev, surfaced in `applied` so the client
 * can stamp them locally).
 *
 * A delete that targets a row the server doesn't have inserts a tombstone-
 * only row anyway — defensive, so a future upsert with the same id from a
 * peer can still observe the deletion.
 */
syncRouter.post('/', syncLimiter, requireOwner, async (req: Request, res: Response) => {
  const userId = req.user!.id;
  const body = req.body as {
    upserts?: unknown;
    deletions?: unknown;
    cardGroupChecks?: unknown;
    settleTrade?: unknown;
  };

  const upserts = parseUpserts(body.upserts);
  if ('error' in upserts) return res.status(400).json({ error: upserts.error });
  const deletions = parseDeletions(body.deletions);
  if ('error' in deletions) return res.status(400).json({ error: deletions.error });
  const cardGroupChecks = parseCardGroupChecks(body.cardGroupChecks);
  if ('error' in cardGroupChecks) return res.status(400).json({ error: cardGroupChecks.error });

  if (upserts.value.length + deletions.value.length > MAX_BATCH_SIZE) {
    return res.status(413).json({
      error: `Batch too large; max ${MAX_BATCH_SIZE} operations per request.`,
    });
  }

  const incomingBytes = batchBytes(upserts.value, deletions.value.length);
  if (!(await fitsStorageCap(userId, incomingBytes))) {
    const mb = Math.round(storageCapBytes() / (1024 * 1024));
    return res.status(413).json({
      error: `This account has reached its ${mb} MB storage limit. Delete something to make room.`,
    });
  }

  // One body can name a row in both lists: a tab older than E1190 sends a queued
  // delete with the Undo that followed it, or an edit with the delete that
  // followed. The two look the same here (the lists have no order between
  // them), so the delete wins, as it always has: an edit then delete must
  // delete. The upsert is dropped up front, so it can't half-apply as a deck
  // conflict, a card group conflict or a second `applied` entry for the row.
  const deleted = new Set(deletions.value.map((d) => `${d.kind}:${d.id}`));
  const writes = upserts.value.filter((u) => !deleted.has(`${u.kind}:${u.id}`));

  const claim = parseSettle(body.settleTrade);
  if ('error' in claim) return res.status(400).json({ error: claim.error });
  let settle: SettleVerdict | null = null;

  const now = Date.now();
  const applied: AppliedRow[] = [];
  const conflicts: Array<{
    kind: 'deck' | 'card';
    id: string;
    serverRev: number;
    serverData: unknown;
    /** Card-only; the row's owning import so the client's restore doesn't lose it. */
    importId?: string;
  }> = [];
  const client = await getPool().connect();
  // A failed ROLLBACK leaves the connection in an aborted-transaction state;
  // pass it to release() so pg destroys it instead of recycling a poisoned
  // connection back into the pool (which would corrupt the next request).
  let rollbackFailed: Error | undefined;
  try {
    await client.query('BEGIN');
    await lockUserRevs(client, userId);

    // A trade's card changes and its settled mark commit together, or neither.
    if (claim.value) {
      settle = await claimSettlement(client, userId, claim.value, [
        ['user_cards', deletions.value.filter((d) => d.kind === 'card').map((d) => d.id)],
        ['user_binders', writes.filter((u) => u.kind === 'binder').map((u) => u.id)],
      ]);
      if (settle !== 'done') {
        await client.query('ROLLBACK');
        if (!settle) return res.status(404).json({ error: 'Trade offer not found.' });
        return res.json({ applied: [], conflicts: [], settle });
      }
    }

    // ── E129: card printing-group reject-stale check. Runs BEFORE any of this
    //    transaction's own writes, so it reflects the pre-batch server state.
    //    Absent/empty cardGroupChecks (old clients, or a batch with no
    //    cardinality-changing card op) leaves staleGroups empty and every
    //    branch below is a no-op — unconditional LWW, unchanged. ──
    //    ONE query for every group in the batch, not one per group: a
    //    collection-wide delete sends 500 checks per batch, and 500 sequential
    //    round-trips is what made a single POST take the better part of a
    //    minute.
    // Two verdicts per group, because adds and removes assert different things
    // (see the comments where they are filled in below).
    const staleForUpserts = new Set<string>();
    const staleForDeletes = new Set<string>();
    const staleGroups = new Set<string>(); // union — only gates the lookup below
    if (cardGroupChecks.value.length > 0) {
      const { rows: liveRows } = await client.query<{
        sid: string;
        finish: string;
        id: string;
      }>(
        `SELECT data->>'scryfallId' AS sid,
                COALESCE(data->>'finish', 'nonfoil') AS finish,
                id
         FROM user_cards
         WHERE user_id = $1 AND deleted_at IS NULL
           AND (data->>'scryfallId', COALESCE(data->>'finish', 'nonfoil'))
               IN (SELECT * FROM unnest($2::text[], $3::text[]))`,
        [
          userId,
          cardGroupChecks.value.map((c) => c.scryfallId),
          cardGroupChecks.value.map((c) => c.finish),
        ]
      );
      const liveByGroup = new Map<string, Set<string>>();
      for (const r of liveRows) {
        const k = cardGroupKey(r.sid, r.finish);
        const set = liveByGroup.get(k);
        if (set) set.add(r.id);
        else liveByGroup.set(k, new Set([r.id]));
      }
      for (const chk of cardGroupChecks.value) {
        const key = cardGroupKey(chk.scryfallId, chk.finish);
        const live = liveByGroup.get(key) ?? new Set<string>();
        const baseline = new Set(chk.baseline);
        // An ADD needs the group's true size: the client is expressing "make
        // this N copies" from a believed count, so any difference at all means
        // its intended total is not the one this batch would produce.
        if (live.size !== baseline.size || [...baseline].some((id) => !live.has(id))) {
          staleForUpserts.add(key);
        }
        // A REMOVE names specific copies, so it only conflicts when one of the
        // copies the client believes it is removing from is already gone —
        // that is the two-devices-decrementing-a-shared-count race. Copies the
        // server holds that the client has never heard of are NOT a conflict:
        // deleting the named rows is exactly what the user asked for and the
        // extras are untouched. Requiring an exact match here is what made
        // deletion impossible for any client whose view of the account is
        // partial, which a delta-pull client can be permanently (E291).
        if ([...baseline].some((id) => !live.has(id))) staleForDeletes.add(key);
      }
    }

    // Current server state for every card id this batch touches — needed only
    // when a group turned out stale, both to identify which specific
    // upserts/deletions belong to it (a deletion carries no data of its own to
    // derive a group from) and to hand the client back what to self-heal to.
    for (const k of staleForUpserts) staleGroups.add(k);
    for (const k of staleForDeletes) staleGroups.add(k);

    let staleCardServerRows = new Map<string, { data: unknown; rev: number; importId: string }>();
    if (staleGroups.size > 0) {
      const touchedCardIds = [
        ...writes.filter((u) => u.kind === 'card').map((u) => u.id),
        ...deletions.value.filter((d) => d.kind === 'card').map((d) => d.id),
      ];
      if (touchedCardIds.length > 0) {
        const { rows: current } = await client.query<{
          id: string;
          data: unknown;
          rev: string;
          import_id: string;
        }>(
          `SELECT id, data, rev, import_id FROM user_cards
           WHERE user_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL`,
          [userId, touchedCardIds]
        );
        staleCardServerRows = new Map(
          current.map((r) => [r.id, { data: r.data, rev: Number(r.rev), importId: r.import_id }])
        );
      }
    }

    // Allocate every rev this request needs in ONE sequence round-trip. The
    // old code called nextval() once per row inside the loop, so a 2000-row
    // chunk meant 2000 extra round-trips to the DB (~24s on prod). Pairing
    // this with the batched writes below collapses a chunk to a handful of
    // queries total. nextval() is non-transactional, so a rollback just leaves
    // unused gaps in the sequence — harmless. (Import-cascade tombstones draw
    // their revs from nextval() inside the cascade UPDATE itself, below.)
    const revs = await allocRevs(client, writes.length + deletions.value.length);
    let ri = 0;

    // ── Upserts: one bulk INSERT … ON CONFLICT per kind via unnest. ──
    // De-dupe by id within a kind (last write wins) so a batch that happens to
    // carry the same id twice can't trip "ON CONFLICT cannot affect row a
    // second time". data is passed as text[] and cast per-row to jsonb, which
    // sidesteps the fiddlier jsonb[] array binding.
    type UpsertBucket = Map<string, { data: string | null; rev: number; importId: string }>;
    const upsertByKind = new Map<Kind, UpsertBucket>();
    // Decks are handled separately (optimistic concurrency, below), not in the
    // bulk unnest path. De-duped by id like the buckets — last write wins.
    const deckUpserts = new Map<string, { data: string | null; rev: number; clientRev: number }>();
    for (const u of writes) {
      const r = revs[ri++];
      if (u.kind === 'deck') {
        deckUpserts.set(u.id, {
          data: u.data === undefined ? null : JSON.stringify(u.data),
          rev: r,
          clientRev: u.clientRev ?? 0,
        });
        continue;
      }
      if (u.kind === 'card' && staleForUpserts.size > 0) {
        const gk = cardGroupOfData(u.data);
        if (gk && staleForUpserts.has(gk)) {
          const server = staleCardServerRows.get(u.id);
          conflicts.push({
            kind: 'card',
            id: u.id,
            serverRev: server?.rev ?? 0,
            serverData: server?.data ?? null,
            ...(server ? { importId: server.importId } : {}),
          });
          continue; // rejected: group changed elsewhere — don't apply, rev r goes unused
        }
      }
      const bucket = upsertByKind.get(u.kind) ?? new Map();
      upsertByKind.set(u.kind, bucket);
      bucket.set(u.id, {
        data: u.data === undefined ? null : JSON.stringify(u.data),
        rev: r,
        importId: u.importId ?? '',
      });
    }
    for (const [kind, bucket] of upsertByKind) {
      const ids = [...bucket.keys()];
      const datas = ids.map((id) => bucket.get(id)!.data);
      const bucketRevs = ids.map((id) => bucket.get(id)!.rev);
      if (kind === 'card') {
        const importIds = ids.map((id) => bucket.get(id)!.importId);
        await client.query(
          `INSERT INTO user_cards (user_id, id, import_id, data, rev, deleted_at, updated_at)
           SELECT $1, u.id, u.import_id, u.data::jsonb, u.rev, NULL, $2
           FROM unnest($3::text[], $4::text[], $5::text[], $6::bigint[])
             AS u(id, import_id, data, rev)
           ON CONFLICT (user_id, id) DO UPDATE
             SET import_id = EXCLUDED.import_id, data = EXCLUDED.data, rev = EXCLUDED.rev,
                 deleted_at = NULL, updated_at = EXCLUDED.updated_at`,
          [userId, now, ids, importIds, datas, bucketRevs]
        );
      } else {
        await client.query(
          `INSERT INTO ${KIND_TO_TABLE[kind]} (user_id, id, data, rev, deleted_at, updated_at)
           SELECT $1, u.id, u.data::jsonb, u.rev, NULL, $2
           FROM unnest($3::text[], $4::text[], $5::bigint[]) AS u(id, data, rev)
           ON CONFLICT (user_id, id) DO UPDATE
             SET data = EXCLUDED.data, rev = EXCLUDED.rev,
                 deleted_at = NULL, updated_at = EXCLUDED.updated_at`,
          [userId, now, ids, datas, bucketRevs]
        );
      }
      for (const id of ids) applied.push({ kind, id, rev: bucket.get(id)!.rev, deletedAt: null });
    }

    // ── Decks: optimistic concurrency (reject-stale). A deck is a rich blob
    //    where a silent last-write-wins clobber loses real work, so when the
    //    client sends the rev it last saw (clientRev > 0) we only write if the
    //    stored rev still matches; otherwise we report the server's current row
    //    as a conflict and leave it untouched (server wins, client re-pulls).
    //    clientRev 0/absent keeps the unconditional last-write-wins every other
    //    kind uses — back-compat for non-deck kinds and any pre-clientRev client. ──
    for (const [id, d] of deckUpserts) {
      if (d.clientRev > 0) {
        const upd = await client.query(
          `UPDATE user_decks
           SET data = $3::jsonb, rev = $4, deleted_at = NULL, updated_at = $5
           WHERE user_id = $1 AND id = $2 AND rev = $6
           RETURNING id`,
          [userId, id, d.data, d.rev, now, d.clientRev]
        );
        if (upd.rowCount === 1) {
          applied.push({ kind: 'deck', id, rev: d.rev, deletedAt: null });
          continue;
        }
        // clientRev didn't match. If a row exists at a different rev it changed
        // on another device → conflict. If no row exists at all the client
        // referenced a rev for a deck we don't have → fall through to insert
        // rather than drop the user's data.
        const cur = await client.query<{ data: unknown; rev: string }>(
          `SELECT data, rev FROM user_decks WHERE user_id = $1 AND id = $2`,
          [userId, id]
        );
        if (cur.rows.length > 0) {
          conflicts.push({
            kind: 'deck',
            id,
            serverRev: Number(cur.rows[0].rev),
            serverData: cur.rows[0].data,
          });
          continue;
        }
      }
      // Unconditional last-write-wins: clientRev 0/absent, or a missing row above.
      await client.query(
        `INSERT INTO user_decks (user_id, id, data, rev, deleted_at, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, NULL, $5)
         ON CONFLICT (user_id, id) DO UPDATE
           SET data = EXCLUDED.data, rev = EXCLUDED.rev,
               deleted_at = NULL, updated_at = EXCLUDED.updated_at`,
        [userId, id, d.data, d.rev, now]
      );
      applied.push({ kind: 'deck', id, rev: d.rev, deletedAt: null });
    }

    // ── Deletions (+ cascades). ──
    const delByKind = new Map<Kind, Map<string, number>>();
    for (const d of deletions.value) {
      const r = revs[ri++];
      if (d.kind === 'card' && staleForDeletes.size > 0) {
        const server = staleCardServerRows.get(d.id);
        const gk = server ? cardGroupOfData(server.data) : undefined;
        if (server && gk && staleForDeletes.has(gk)) {
          conflicts.push({
            kind: 'card',
            id: d.id,
            serverRev: server.rev,
            serverData: server.data,
            importId: server.importId,
          });
          continue; // rejected: group changed elsewhere — leave this row alone
        }
      }
      const bucket = delByKind.get(d.kind) ?? new Map();
      delByKind.set(d.kind, bucket);
      bucket.set(d.id, r);
      applied.push({ kind: d.kind, id: d.id, rev: r, deletedAt: now });
    }

    // Import-delete cascades: tombstone every live card under a deleted
    // import in ONE atomic UPDATE, drawing revs from nextval() in-statement.
    // The old pre-SELECT → bulk-UPDATE pair left a READ COMMITTED window
    // where a concurrently-committed card upsert slipped between the SELECT
    // and the UPDATE and survived as a live orphan under a tombstoned import
    // (E67). Running the cascade after this batch's upserts also means a
    // card upserted in the same batch as its import's deletion is cascaded
    // too — the delete wins, matching cross-batch semantics. (A card that
    // commits in another transaction after this one has no fix at the
    // cascade side; that residual is cosmetic import-grouping only.)
    const importDeleteIds = [...(delByKind.get('import')?.keys() ?? [])];
    if (importDeleteIds.length > 0) {
      const cascaded = await client.query<{ id: string; rev: string }>(
        `UPDATE user_cards
         SET data = NULL, rev = nextval('user_data_rev_seq'), deleted_at = $2, updated_at = $2
         WHERE user_id = $1 AND import_id = ANY($3::text[]) AND deleted_at IS NULL
         RETURNING id, rev`,
        [userId, now, importDeleteIds]
      );
      for (const row of cascaded.rows) {
        applied.push({ kind: 'card', id: row.id, rev: Number(row.rev), deletedAt: now });
      }
    }

    // The binders and lists this push deletes while they are still live, read
    // before the tombstones go in (a re-sent delete of a tombstone is not one).
    const liveBefore = new Map<'binder' | 'list', string[]>();
    for (const kind of ['binder', 'list'] as const) {
      const ids = [...(delByKind.get(kind)?.keys() ?? [])];
      if (ids.length === 0) continue;
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM ${KIND_TO_TABLE[kind]}
          WHERE user_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL`,
        [userId, ids]
      );
      liveBefore.set(
        kind,
        rows.map((r) => r.id)
      );
    }

    for (const [kind, bucket] of delByKind) {
      const ids = [...bucket.keys()];
      const delRevs = ids.map((id) => bucket.get(id)!);
      const updated = await client.query<{ id: string }>(
        `UPDATE ${KIND_TO_TABLE[kind]} AS t
         SET data = NULL, rev = v.rev, deleted_at = $2, updated_at = $2
         FROM unnest($3::text[], $4::bigint[]) AS v(id, rev)
         WHERE t.user_id = $1 AND t.id = v.id
         RETURNING t.id`,
        [userId, now, ids, delRevs]
      );
      // Tombstone-of-an-unknown-row: any requested id the UPDATE didn't hit gets
      // a tombstone shell so a later peer upsert still observes the deletion
      // (last-write-wins by rev). Defensive — clients normally delete known rows.
      const matched = new Set(updated.rows.map((r) => r.id));
      const missing = ids.filter((id) => !matched.has(id));
      if (missing.length > 0) {
        const missingRevs = missing.map((id) => bucket.get(id)!);
        if (kind === 'card') {
          await client.query(
            `INSERT INTO user_cards (user_id, id, import_id, data, rev, deleted_at, updated_at)
             SELECT $1, v.id, '', NULL, v.rev, $2, $2
             FROM unnest($3::text[], $4::bigint[]) AS v(id, rev)
             ON CONFLICT (user_id, id) DO NOTHING`,
            [userId, now, missing, missingRevs]
          );
        } else {
          await client.query(
            `INSERT INTO ${KIND_TO_TABLE[kind]} (user_id, id, data, rev, deleted_at, updated_at)
             SELECT $1, v.id, NULL, v.rev, $2, $2
             FROM unnest($3::text[], $4::bigint[]) AS v(id, rev)
             ON CONFLICT (user_id, id) DO NOTHING`,
            [userId, now, missing, missingRevs]
          );
        }
      }
    }

    // A deleted binder or list stops being public, in this transaction, so the
    // two commit together. Otherwise a stale device re-sending the same id
    // (which clears deleted_at) would bring it back public without the owner
    // choosing that. Undo restores it private. Caches clear after COMMIT
    // (invalidateResourcePublications, below).
    for (const kind of ['binder', 'list'] as const) {
      const ids = [...(delByKind.get(kind)?.keys() ?? [])];
      await unpublishDeleted(client, userId, kind, ids, liveBefore.get(kind) ?? [], now);
    }

    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr) {
      rollbackFailed = rbErr instanceof Error ? rbErr : new Error(String(rbErr));
      logger.warn(`[sync] POST.rollback-failed user=${userId}`, rbErr);
    }
    logger.warn(`[sync] POST.fail user=${userId}`, err);
    throw err;
  } finally {
    client.release(rollbackFailed);
  }

  const cursor = applied.reduce((mx, a) => Math.max(mx, a.rev), 0);
  // Rejected ops (conflicts) can now come from either upserts or deletions
  // (E129 card-group check, not just the deck path), so back out cascade
  // count from the total submitted minus whatever wasn't applied.
  const cascaded = applied.length - (writes.length + deletions.value.length - conflicts.length);
  logger.debug(
    `[sync] POST.ok user=${userId} upserts=${writes.length} ` +
      `deletions=${deletions.value.length} conflicts=${conflicts.length} ` +
      `cascaded=${cascaded} cursor=${cursor}`
  );

  // Fire-and-forget: keeps deck_publications' denormalized listing columns in
  // sync with any published deck this batch touched. Never awaited, so it can
  // never add latency to or fail the client's sync response (see sync-hook.ts).
  const usage = storageUsage.get(userId);
  if (usage) usage.bytes += incomingBytes;

  refreshDeckPublications(userId, applied).catch((err) =>
    logger.warn(`[sync] publications refresh failed user=${userId}`, err)
  );
  invalidateResourcePublications(userId, applied).catch((err) =>
    logger.warn(`[sync] resource page invalidation failed user=${userId}`, err)
  );

  res.json({ applied, conflicts, cursor, ...(settle ? { settle } : {}) });
});

/**
 * Empty the collection server-side: tombstone every live card, import and list
 * row in one statement per table, each row taking its own fresh rev so peers
 * pull the deletion normally.
 *
 * This exists because the client CANNOT do this job by enumerating rows. It can
 * only delete what it has locally, and a client's local view can be an
 * arbitrarily small subset of what the server holds — a delta pull only ever
 * returns rows newer than the client's cursor, so rows whose rev fell below it
 * (say, because an earlier push was rejected and never re-delivered) are
 * invisible to that client forever. One account reached 36,883 live rows while
 * its app could see 500, and "Delete entire collection" could not touch the
 * rest no matter how many times it ran.
 *
 * Binders, decks, games and cubes are deliberately untouched — this is the
 * collection, not the account.
 */
syncRouter.post('/clear-collection', syncLimiter, requireOwner, async (req, res) => {
  const userId = req.user!.id;
  const now = Date.now();
  const client = await getPool().connect();
  let rollbackFailed: Error | undefined;
  try {
    await client.query('BEGIN');
    await lockUserRevs(client, userId);
    const cleared: Record<string, number> = {};
    const applied: AppliedRow[] = [];
    let cursor = 0;
    for (const [kind, table] of [
      ['card', 'user_cards'],
      ['import', 'user_imports'],
      ['list', 'user_lists'],
    ] as const) {
      // nextval() is evaluated per updated row, so each tombstone gets its own
      // increasing rev — same ordering guarantee the batched POST path relies on.
      const { rows } = await client.query<{ id: string; rev: string }>(
        `UPDATE ${table}
            SET data = NULL,
                deleted_at = $2,
                updated_at = $2,
                rev = nextval('user_data_rev_seq')
          WHERE user_id = $1 AND deleted_at IS NULL
        RETURNING id, rev`,
        [userId, now]
      );
      cleared[kind] = rows.length;
      for (const r of rows) {
        cursor = Math.max(cursor, Number(r.rev));
        applied.push({ kind, id: r.id, rev: Number(r.rev), deletedAt: now });
      }
    }
    // Deleted lists stop being public, as on the push path.
    const listIds = applied.filter((r) => r.kind === 'list').map((r) => r.id);
    // Every one was live (the UPDATE above only takes live rows).
    await unpublishDeleted(client, userId, 'list', listIds, listIds, now);
    await client.query('COMMIT');
    invalidateResourcePublications(userId, applied).catch((err) =>
      logger.warn(`[sync] resource page invalidation failed user=${userId}`, err)
    );
    storageUsage.delete(userId); // it shrank; re-measure on the next push
    logger.debug(
      `[sync] clear-collection user=${userId} cards=${cleared.card} ` +
        `imports=${cleared.import} lists=${cleared.list} cursor=${cursor}`
    );
    res.json({ cleared, cursor });
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr) {
      rollbackFailed = rbErr as Error;
    }
    logger.warn(`[sync] clear-collection failed user=${userId}`, err);
    res.status(500).json({ error: "Couldn't clear the collection." });
  } finally {
    client.release(rollbackFailed);
  }
});

/**
 * Serialize one user's rev-drawing transactions (E354). Revs come from a global
 * sequence, but a row only becomes visible to a puller when its transaction
 * COMMITS. Without this, tx A draws rev 100, tx B (another device, same
 * account) draws 101 and commits first, a peer pulls and advances its cursor to
 * 101, then A commits rev 100 below that cursor and the peer never receives it,
 * not even after a full reload (the cursor is persisted). Holding a per-user
 * transaction-scoped advisory lock from before the first nextval() until
 * COMMIT/ROLLBACK makes rev order equal commit order per account, so a cursor
 * can never pass an uncommitted row. Take it right after BEGIN, before any
 * nextval().
 */
export async function lockUserRevs(client: QueryClient, userId: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [userId]);
}

interface QueryClient {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<{ rows: T[]; rowCount: number | null }>;
}

/**
 * Allocate `n` consecutive revs from the shared sequence in a single query.
 * `SELECT nextval(seq) FROM generate_series(1, n)` evaluates nextval() once per
 * generated row, yielding n distinct increasing values — the bulk-allocation
 * idiom that replaces the old one-round-trip-per-row pattern.
 */
async function allocRevs(client: QueryClient, n: number): Promise<number[]> {
  if (n <= 0) return [];
  const { rows } = await client.query<{ rev: string }>(
    `SELECT nextval('user_data_rev_seq') AS rev FROM generate_series(1, $1)`,
    [n]
  );
  return rows.map((r) => Number(r.rev));
}
