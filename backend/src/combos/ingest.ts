import { logger } from '../logger';
import crypto from 'crypto';
import { Readable, Transform } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { sql } from 'drizzle-orm';
import jsonParser from 'stream-json';
import streamArray from 'stream-json/streamers/stream-array.js';
import { getDb } from '../db';
import { comboIngestRuns } from '../db/schema';
import { SCRYFALL_USER_AGENT } from '../scryfall';
import { pipeForwardingErrors } from '../stream-utils';
import {
  acquireIngestLock,
  analyzeStaging,
  carryOverBracketTags,
  ComboIngestBusyError,
  createStaging,
  dropStaging,
  insertStagingRows,
  swapStaging,
  type SwapOptions,
} from './swap';

export { ComboIngestBusyError } from './swap';

const SPELLBOOK_BULK_URL = 'https://json.commanderspellbook.com/variants.json';

/** How many parsed combos to buffer before flushing to Postgres. Bounds peak
 * memory: ~500 combos × (combo row + ~3 card rows) ≈ a few MB regardless of
 * how big the upstream dataset gets. */
const FLUSH_AT = 500;

/**
 * Subset of the Spellbook bulk variant shape we read. The actual feed has many
 * more fields; we accept anything and only pluck what we need so a Spellbook
 * schema change can't crash ingest.
 */
interface SpellbookVariant {
  id?: unknown;
  uses?: unknown;
  produces?: unknown;
  identity?: unknown;
  manaNeeded?: unknown;
  description?: unknown;
  easyPrerequisites?: unknown;
  notablePrerequisites?: unknown;
  otherPrerequisites?: unknown;
  popularity?: unknown;
  legalities?: unknown;
  bracketTag?: unknown;
  bracket?: unknown;
  /** Unnamed-card requirements: `[{ template: { name } }]`. */
  requires?: unknown;
}

interface ParsedPrerequisites {
  easy?: string;
  notable?: string;
}

interface ParsedCombo {
  id: string;
  identity: string;
  produces: string[];
  prerequisites: ParsedPrerequisites | null;
  description: string | null;
  manaNeeded: string | null;
  popularity: number;
  legalities: Record<string, string>;
  cardCount: number;
  bracket: number | null;
  bracketTag: string | null;
  spellbookBracket: number | null;
  templates: string[] | null;
  /** Each template's `scryfallQuery`, aligned index-for-index with `templates`
   *  (null in a slot when that template has none). Absent (null) when
   *  `templates` is. */
  templateQueries: (string | null)[] | null;
  cards: Array<{ oracleId: string; cardName: string; quantity: number; position: number }>;
}

export interface IngestResult {
  written: number;
  skipped: number;
  runId: string;
}

/**
 * Streams the Spellbook bulk variants endpoint, yielding one raw variant at
 * a time. The previous implementation did `await response.json()` which
 * materialized the entire ~100 MB payload into V8 heap, peaking at several
 * hundred MB and OOM-killing small containers. Streaming bounds peak memory
 * to a few MB regardless of dataset size.
 *
 * Handles both top-level shapes the upstream endpoint has used:
 *   - `{ variants: [...] }` (current modern shape)
 *   - `[...]` (legacy / fallback)
 *
 * The detection is done by looking at the first non-whitespace byte of the
 * response stream.
 */
export async function* streamSpellbookVariants(): AsyncIterable<unknown> {
  // fetch-timeout-exempt: bulk download, streamed
  const response = await fetch(SPELLBOOK_BULK_URL, {
    headers: {
      Accept: 'application/json',
      'User-Agent': `${SCRYFALL_USER_AGENT} (combo-ingest)`,
    },
  });
  if (!response.ok) {
    throw new Error(`Spellbook bulk fetch failed: HTTP ${response.status}`);
  }
  if (!response.body) {
    throw new Error('Spellbook bulk fetch returned no body');
  }

  // Convert WHATWG ReadableStream → Node Readable so stream-json can pipe it.
  const nodeStream = Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>);

  // Peek the first non-whitespace byte to choose the right pipeline. We use a
  // small buffer because the JSON's leading byte is reliably within the first
  // few bytes (anything else is whitespace).
  const first = await peekFirstNonWhitespace(nodeStream);
  if (first === null) {
    throw new Error('Spellbook bulk response was empty');
  }

  if (first === '[') {
    // Top-level array — stream each element directly. `withParserAsStream`
    // gives us a Duplex that combines `parser()` and `streamArray()` and
    // emits `{key, value}` per array element.
    const pipeline = pipeForwardingErrors(nodeStream, streamArray.withParserAsStream());
    for await (const item of pipeline as AsyncIterable<{ key: number; value: unknown }>) {
      yield item.value;
    }
    return;
  }

  if (first === '{') {
    // `{variants: [...]}` — feed the parsed token stream through a small
    // hand-rolled pick that only forwards tokens once we're inside the
    // `variants` array, then hands those to streamArray. Keeps streaming
    // semantics for the (currently dominant) object-shape payload.
    yield* streamArrayUnderKey(nodeStream, 'variants');
    return;
  }

  throw new Error(`Spellbook bulk payload shape unrecognized (first byte: ${first})`);
}

/**
 * For a JSON payload like `{ variants: [...], otherStuff: ... }`, streams
 * the elements of the array at the named top-level key without buffering
 * the array in memory. Implemented as: parse → forward only the tokens
 * that fall inside the target array → streamArray.
 */
async function* streamArrayUnderKey(nodeStream: Readable, key: string): AsyncIterable<unknown> {
  const tokens = pipeForwardingErrors(nodeStream, jsonParser());

  // Forward tokens only while we're inside the target value's subtree. We
  // start tracking nesting depth from the moment `keyValue: <key>` is seen
  // (the next token is the start of the value); we stop forwarding when
  // depth returns to 0.
  let inside = false;
  let depth = 0;
  let nextValueIsTarget = false;

  const filter = new Transform({
    objectMode: true,
    transform(chunk: { name: string; value?: unknown }, _enc, cb) {
      if (!inside) {
        if (chunk.name === 'keyValue' && chunk.value === key) {
          nextValueIsTarget = true;
        } else if (
          nextValueIsTarget &&
          (chunk.name === 'startArray' || chunk.name === 'startObject')
        ) {
          inside = true;
          depth = 1;
          nextValueIsTarget = false;
          this.push(chunk);
        } else if (nextValueIsTarget) {
          // Scalar value at the target key — not an array, abort.
          nextValueIsTarget = false;
        }
        cb();
        return;
      }
      this.push(chunk);
      if (chunk.name === 'startArray' || chunk.name === 'startObject') depth++;
      else if (chunk.name === 'endArray' || chunk.name === 'endObject') {
        depth--;
        if (depth === 0) {
          inside = false;
          this.push(null); // signal end downstream
        }
      }
      cb();
    },
  });

  const pipeline = pipeForwardingErrors(
    pipeForwardingErrors(tokens, filter),
    streamArray.asStream()
  );
  for await (const item of pipeline as AsyncIterable<{ key: number; value: unknown }>) {
    yield item.value;
  }
}

/** Reads the first non-whitespace byte from a Node Readable, then unshifts
 * it back so the downstream pipeline still sees the full payload. */
async function peekFirstNonWhitespace(stream: Readable): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let collected = Buffer.alloc(0);
    const onReadable = () => {
      const chunk: Buffer | null = stream.read();
      if (chunk === null) return;
      collected = Buffer.concat([collected, chunk]);
      // Walk for first non-whitespace byte.
      for (let i = 0; i < collected.length; i++) {
        const ch = String.fromCharCode(collected[i]);
        if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') continue;
        // Found it — push the buffered bytes back so the downstream pipeline
        // sees the complete JSON, then resolve.
        stream.removeListener('readable', onReadable);
        stream.removeListener('error', onError);
        stream.unshift(collected);
        resolve(ch);
        return;
      }
      // All whitespace so far; keep reading.
    };
    const onError = (err: Error) => {
      stream.removeListener('readable', onReadable);
      reject(err);
    };
    const onEnd = () => {
      stream.removeListener('readable', onReadable);
      stream.removeListener('error', onError);
      resolve(null);
    };
    stream.on('readable', onReadable);
    stream.once('error', onError);
    stream.once('end', onEnd);
  });
}

/**
 * Defensive parser. Returns null when the variant is missing the bits we need
 * (id, at least one card with an oracle id) — the dataset has plenty of
 * historical/incomplete variants and we'd rather drop them silently than
 * crash the run.
 */
export function parseVariant(raw: unknown): ParsedCombo | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as SpellbookVariant;

  const id = typeof v.id === 'string' && v.id.length > 0 ? v.id : null;
  if (!id) return null;

  const cards: ParsedCombo['cards'] = [];
  const usesRaw = Array.isArray(v.uses) ? v.uses : [];
  usesRaw.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const cardObj = (entry as { card?: unknown }).card;
    if (!cardObj || typeof cardObj !== 'object') return;
    const card = cardObj as { name?: unknown; oracleId?: unknown; oracle_id?: unknown };
    const oracleIdRaw = card.oracleId ?? card.oracle_id;
    const name = card.name;
    if (typeof oracleIdRaw !== 'string' || typeof name !== 'string') return;
    if (!oracleIdRaw || !name) return;
    const quantityRaw = (entry as { quantity?: unknown }).quantity;
    const quantity =
      typeof quantityRaw === 'number' && Number.isFinite(quantityRaw) && quantityRaw > 0
        ? Math.floor(quantityRaw)
        : 1;
    // Dedupe within one combo — same oracle id with different positions is
    // possible in Spellbook (multiple instances of one card) but our PK is
    // (combo_id, oracle_id) so we keep the first occurrence and take the max
    // quantity seen across the dupes.
    const existing = cards.find((c) => c.oracleId === oracleIdRaw);
    if (existing) {
      if (quantity > existing.quantity) existing.quantity = quantity;
      return;
    }
    cards.push({ oracleId: oracleIdRaw, cardName: name, quantity, position: idx });
  });
  if (cards.length === 0) return null;

  // Exclude banned-in-Commander variants — they can't appear in a legal deck.
  // Spellbook 8.1 says so in `legalities`; the feed before it, in the 'B' tag.
  const legalities = parseLegalities(v.legalities);
  if (legalities.commander === 'not_legal' || v.bracketTag === 'B') return null;

  const produces: string[] = [];
  const producesRaw = Array.isArray(v.produces) ? v.produces : [];
  for (const entry of producesRaw) {
    if (!entry || typeof entry !== 'object') continue;
    const feature = (entry as { feature?: { name?: unknown } }).feature;
    const name = feature?.name;
    if (typeof name === 'string' && name.length > 0) produces.push(name);
  }

  return {
    id,
    identity: typeof v.identity === 'string' ? v.identity.toLowerCase() : '',
    produces,
    prerequisites: parsePrerequisites(v),
    description:
      typeof v.description === 'string' && v.description.length > 0 ? v.description : null,
    manaNeeded: typeof v.manaNeeded === 'string' && v.manaNeeded.length > 0 ? v.manaNeeded : null,
    popularity:
      typeof v.popularity === 'number' && Number.isFinite(v.popularity) ? v.popularity : 0,
    legalities,
    cardCount: cards.length,
    bracketTag: typeof v.bracketTag === 'string' ? v.bracketTag : null,
    bracket: bracketTagToNumber(v.bracketTag),
    spellbookBracket: spellbookBracketOf(v),
    templates: parseTemplates(v.requires),
    templateQueries: parseTemplateQueries(v.requires),
    cards,
  };
}

/**
 * Spellbook 8.1's `bracket`: the lowest bracket that allows the variant or
 * leaves it to a judgment call. Read only from a variant with no `bracketTag`:
 * before 8.1 a number beside a tag was derived from the tag and meant less.
 */
function spellbookBracketOf(v: SpellbookVariant): number | null {
  if (typeof v.bracketTag === 'string') return null;
  const n = v.bracket;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

/**
 * Names of the cards a variant needs but doesn't name ("Instant or Sorcery that
 * untaps a Creature"). Without them a variant whose named cards are all in a
 * deck reads as complete when it isn't, so the combos panel shows them.
 */
function parseTemplates(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const names: string[] = [];
  for (const entry of raw) {
    const name = (entry as { template?: { name?: unknown } } | null)?.template?.name;
    if (typeof name === 'string' && name.length > 0) names.push(name);
  }
  return names.length > 0 ? names : null;
}

/**
 * Each template's `scryfallQuery` (can be null on Spellbook's own data),
 * aligned index-for-index with {@link parseTemplates} — same filter (a name
 * must be present), so the two arrays always have the same length. Feeds
 * `resolveComboTemplates` (deck-metrics), which checks the requirement
 * against a deck's actual cards instead of leaving it permanently unverified.
 */
function parseTemplateQueries(raw: unknown): (string | null)[] | null {
  if (!Array.isArray(raw)) return null;
  const queries: (string | null)[] = [];
  for (const entry of raw) {
    const template = (entry as { template?: { name?: unknown; scryfallQuery?: unknown } } | null)
      ?.template;
    const name = template?.name;
    if (typeof name !== 'string' || name.length === 0) continue;
    queries.push(typeof template?.scryfallQuery === 'string' ? template.scryfallQuery : null);
  }
  return queries.length > 0 ? queries : null;
}

function parseLegalities(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [format, value] of Object.entries(raw)) {
    if (typeof value === 'boolean') {
      out[format] = value ? 'legal' : 'not_legal';
    } else if (typeof value === 'string') {
      out[format] = value;
    }
  }
  return out;
}

/**
 * Parses Spellbook's three prerequisite fields into our two-bucket structure.
 * Their `easyPrerequisites` and `notablePrerequisites` map cleanly. The legacy
 * `otherPrerequisites` field (rarely populated on modern variants) is appended
 * to `notable` so we never silently drop content.
 */
function parsePrerequisites(v: SpellbookVariant): ParsedPrerequisites | null {
  const easy = typeof v.easyPrerequisites === 'string' ? v.easyPrerequisites.trim() : '';
  const notableRaw =
    typeof v.notablePrerequisites === 'string' ? v.notablePrerequisites.trim() : '';
  const other = typeof v.otherPrerequisites === 'string' ? v.otherPrerequisites.trim() : '';
  const notableParts = [notableRaw, other].filter((p) => p.length > 0);
  const out: ParsedPrerequisites = {};
  if (easy.length > 0) out.easy = easy;
  if (notableParts.length > 0) out.notable = notableParts.join('\n\n');
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Maps Spellbook's bracketTag letter to the numeric bracket floor stored in the DB.
 * R/S = near-guaranteed early assembly; P/O = late-game 2-card; C = precon-adjacent;
 * E = "ends the game" non-infinite — not a combo floor driver, return null so the
 * estimator's 2-card count rule (not the tag) drives the floor for real combos.
 * B = Banned in Commander — excluded from ingest (parse returns null → variant skipped).
 */
export function bracketTagToNumber(tag: unknown): number | null {
  switch (tag) {
    case 'R':
      return 4; // Ruthless: fast/infinite-turns/MLD
    case 'S':
      return 3; // Spicy: competitive/casual bridge — calibrated B3 (estimator ignores this column; bracketTag drives escalation)
    case 'P':
      return 3; // Powerful: upgraded/optimized
    case 'O':
      return 3; // Oddball: hard to classify
    case 'C':
      return 2; // Core: precon-adjacent
    case 'E':
      return null; // Exhibition: non-infinite finisher; card count drives floor
    case 'B':
      return null; // Banned: excluded at ingest (see guard in parseVariant above)
    default:
      return null;
  }
}

/** Adapter: any plain Iterable becomes an AsyncIterable. Lets ingestCombos
 * accept either a streamed source (production) or a literal array (tests). */
async function* asAsync<T>(items: Iterable<T> | AsyncIterable<T>): AsyncIterable<T> {
  if (Symbol.asyncIterator in Object(items)) {
    yield* items as AsyncIterable<T>;
    return;
  }
  for (const item of items as Iterable<T>) yield item;
}

/** Longest error text stored in `combo_ingest_runs.error` and logged. */
const MAX_ERROR_CHARS = 500;

/**
 * Bounds an ingest failure for the run log and the server log, keeping what
 * explains it: the Postgres message and SQLSTATE rather than drizzle's
 * `Failed query: … params: …` wrapper, which embeds the whole batch (about
 * 290 KB for 500 combos).
 */
export function summarizeIngestError(err: unknown): Error & { code?: string } {
  // A Postgres error (pg's DatabaseError) carries `severity`; a Node errno
  // error (EPIPE, ECONNRESET) has a `code` too, but it is not a SQLSTATE.
  let pg:
    | { message?: string; code?: string; detail?: string; constraint?: string; table?: string }
    | undefined;
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    if (typeof (e as { severity?: unknown }).severity === 'string') {
      pg = e as typeof pg;
      break;
    }
  }
  const code = typeof pg?.code === 'string' ? pg.code : undefined;
  let message = err instanceof Error ? err.message : String(err);
  if (message.startsWith('Failed query:')) message = pg?.message ?? message;
  if (pg?.message && pg.message !== message && !message.includes(pg.message)) {
    message = `${message}: ${pg.message}`;
  }
  if (code && !message.includes(code)) message = `${message} (${code})`;
  const extras = (['detail', 'constraint', 'table'] as const)
    .filter((k) => typeof pg?.[k] === 'string' && pg[k] !== '')
    .map((k) => `${k}: ${pg![k]}`);
  if (extras.length > 0) message = `${message}; ${extras.join('; ')}`;
  if (message.length > MAX_ERROR_CHARS) message = `${message.slice(0, MAX_ERROR_CHARS - 1)}…`;
  return Object.assign(new Error(message), code ? { code } : {});
}

/**
 * Replaces the combo dataset wholesale. Idempotent — running twice yields the
 * same final state.
 *
 * Streams the source iterable, parses one variant at a time, and flushes
 * every FLUSH_AT combos into staging tables. Peak memory is bounded by
 * FLUSH_AT (a few MB) regardless of how many variants come through —
 * historically a single `await response.json()` would balloon to 200+ MB and
 * OOM small containers.
 *
 * The live `combos` / `combo_cards` are not locked while the feed downloads:
 * the rows go into `combos_next` / `combo_cards_next`, and only once the whole
 * feed is in does one short transaction swap them into place (combos/swap.ts).
 * Readers see the previous dataset until that commit and the new one after it,
 * never an empty or partial one. A failed or interrupted run leaves the
 * previous dataset in place, and so does a feed that yields no combos or far
 * fewer than the live dataset holds (MIN_STAGED_FRACTION in combos/swap.ts).
 *
 * A failure is rethrown as a short Error (see summarizeIngestError): a failed
 * batch's own error carries the whole 500-row JSON parameter.
 *
 * Throws ComboIngestBusyError, without writing anything, when another ingest
 * is already running.
 */
export async function ingestCombos(
  source: Iterable<unknown> | AsyncIterable<unknown>,
  swapOptions: SwapOptions = {}
): Promise<IngestResult> {
  const lock = await acquireIngestLock();
  if (!lock) throw new ComboIngestBusyError();

  const runId = crypto.randomUUID();
  const startedAt = Date.now();
  const db = getDb();

  let written = 0;
  let skipped = 0;
  let rated = 0;
  let lastError: string | null = null;

  try {
    await db.insert(comboIngestRuns).values({
      id: runId,
      startedAt,
      finishedAt: null,
      combosWritten: null,
      source: 'spellbook-bulk',
      error: null,
    });

    try {
      await createStaging(runId);

      let queue: ParsedCombo[] = [];

      const flush = async () => {
        if (queue.length === 0) return;
        // Insert combos first so the FK from combo_cards has a target.
        await insertStagingRows(
          'combos',
          queue.map((p) => ({
            id: p.id,
            identity: p.identity,
            produces: p.produces,
            prerequisites: p.prerequisites,
            description: p.description,
            mana_needed: p.manaNeeded,
            popularity: p.popularity,
            legalities: p.legalities,
            card_count: p.cardCount,
            bracket: p.bracket,
            bracket_tag: p.bracketTag ?? null,
            spellbook_bracket: p.spellbookBracket,
            templates: p.templates,
            template_queries: p.templateQueries,
            updated_at: startedAt,
          }))
        );
        await insertStagingRows(
          'combo_cards',
          queue.flatMap((p) =>
            p.cards.map((c) => ({
              combo_id: p.id,
              oracle_id: c.oracleId,
              card_name: c.cardName,
              quantity: c.quantity,
              position: c.position,
            }))
          )
        );
        written += queue.length;
        queue = [];
      };

      for await (const raw of asAsync(source)) {
        const v = raw as { bracketTag?: unknown; bracket?: unknown } | null;
        if (typeof v?.bracketTag === 'string' || typeof v?.bracket === 'number') rated++;
        const parsed = parseVariant(raw);
        if (!parsed) {
          skipped++;
          continue;
        }
        queue.push(parsed);
        if (queue.length >= FLUSH_AT) {
          await flush();
          // Yield to the event loop so the HTTP server can answer health
          // checks (and any in-flight user requests) between batches. The
          // ingest itself runs at roughly the same wall-clock as before;
          // it just stops monopolizing the worker, which is what lets a
          // shared-cpu-1x VM survive a full bulk run without flapping its
          // Fly healthchecks. Tested empirically — every flush is ~80-150ms
          // of CPU work, so a single setImmediate per ~500-combo batch is
          // enough breathing room for /health to come back well under the
          // 5s probe timeout.
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
      await flush();

      if (written === 0) {
        throw new Error('the feed yielded no combos; keeping the current dataset');
      }
      // Every combo floor is read from the numeric `bracket` (or, on the feed
      // before 8.1, the tag). A feed with neither would store every combo as
      // unrated, so SpellControl's card-count rules would take over unnoticed.
      if (rated === 0) {
        throw new Error(
          'the feed carries neither `bracket` nor `bracketTag`; keeping the current dataset'
        );
      }
      await carryOverBracketTags();
      await analyzeStaging();
      await swapStaging(runId, written, swapOptions);
    } catch (err) {
      const failure = summarizeIngestError(err);
      lastError = failure.message;
      await dropStaging(runId).catch((dropErr: unknown) => {
        logger.warn(
          `[combos] could not drop the staging tables after a failed ingest: ${summarizeIngestError(dropErr).message}`
        );
      });
      throw failure;
    } finally {
      await db
        .update(comboIngestRuns)
        .set({
          finishedAt: Date.now(),
          combosWritten: written,
          error: lastError,
        })
        .where(sql`id = ${runId}`);
    }
  } finally {
    await lock.release();
  }

  return { written, skipped, runId };
}

/**
 * Fire-and-forget background refresh: stream the bulk feed and ingest. Logs
 * outcomes; the caller (a setInterval in server.ts) doesn't await success.
 */
export async function runScheduledIngest(): Promise<void> {
  try {
    logger.info('[combos] starting scheduled ingest');
    const result = await ingestCombos(streamSpellbookVariants());
    logger.info(
      `[combos] scheduled ingest done — wrote ${result.written}, skipped ${result.skipped}`
    );
  } catch (err) {
    if (err instanceof ComboIngestBusyError) {
      logger.info('[combos] skipping scheduled ingest — another ingest is running');
      return;
    }
    logger.error('[combos] scheduled ingest failed:', err);
  }
}

/**
 * Returns the timestamp of the most recent successful ingest, or null when
 * none has finished. Used to skip nightly refreshes when one already ran
 * recently (e.g. after a backend redeploy).
 */
export async function lastSuccessfulIngestAt(): Promise<number | null> {
  const db = getDb();
  const rows = await db
    .select({ finishedAt: comboIngestRuns.finishedAt })
    .from(comboIngestRuns)
    .where(sql`finished_at IS NOT NULL AND error IS NULL`)
    .orderBy(sql`finished_at DESC`)
    .limit(1);
  return rows[0]?.finishedAt ?? null;
}
