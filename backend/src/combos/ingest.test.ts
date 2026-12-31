import { describe, it, expect, beforeAll, afterAll, beforeEach, vi, afterEach } from 'vitest';
import { Pool } from 'pg';
import { Readable } from 'node:stream';
import { drizzle } from 'drizzle-orm/node-postgres';
import crypto from 'crypto';
import * as schema from '../db/schema';
import { setDbForTesting, closeDb } from '../db';
import {
  summarizeIngestError,
  ingestCombos,
  parseVariant,
  streamSpellbookVariants,
  bracketTagToNumber,
} from './ingest';
import { testDatabaseUrl } from '../test-helpers';
import variants81 from './__fixtures__/spellbook-8.1-variants.json';

/** Builds a minimal Response-shaped object whose `body` is a WHATWG
 * ReadableStream emitting `bodyText`. Lets us drive `streamSpellbookVariants`
 * end-to-end without hitting the network. */
function jsonStreamResponse(
  bodyText: string,
  init: { ok?: boolean; status?: number } = {}
): Response {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(bodyText));
      controller.close();
    },
  });
  return new Response(stream, {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('streamSpellbookVariants', () => {
  // ⛔ Both of these guard the bug class that took production down on
  // 2026-08-17 (#1657, and this file was still carrying it): `.pipe()` does
  // NOT forward errors from the source, and an unhandled `'error'` on a stream
  // is PROCESS-FATAL. A dropped Commander Spellbook download therefore killed
  // the server instead of failing the ingest.
  //
  // A rejected promise is the whole point. Without the forward these do not
  // fail — they CRASH the worker, which is precisely the production behavior.
  // (Verified: with `pipeForwardingErrors` reverted to a bare `.pipe()`, the
  // run dies with "Channel closed"/worker exit rather than reporting a failure.)
  it('a dropped download rejects the caller instead of killing the process (object payload)', async () => {
    const body = new Readable({ read() {} });
    // `{variants: [...]}` — the dominant upstream shape, and the branch with
    // the deepest pipe chain (parser -> filter -> streamArray).
    body.push('{"variants":[{"id":"a","uses":[{"card":{"name":"A","oracleId":"oa"}}]},');
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      body: Readable.toWeb(body),
    } as unknown as Response);

    const iter = streamSpellbookVariants()[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.value).toMatchObject({ id: 'a' });

    body.destroy(new Error('terminated')); // how undici surfaces a dead socket
    await expect(iter.next()).rejects.toThrow();
  });

  it('a dropped download rejects the caller instead of killing the process (array payload)', async () => {
    const body = new Readable({ read() {} });
    body.push('[{"id":"a","uses":[{"card":{"name":"A","oracleId":"oa"}}]},');
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      body: Readable.toWeb(body),
    } as unknown as Response);

    const iter = streamSpellbookVariants()[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.value).toMatchObject({ id: 'a' });

    body.destroy(new Error('terminated'));
    await expect(iter.next()).rejects.toThrow();
  });
  it('streams variants out of a `{variants: [...]}` payload', async () => {
    const body = JSON.stringify({
      variants: [
        { id: 'a', uses: [{ card: { name: 'A', oracleId: 'oa' } }] },
        { id: 'b', uses: [{ card: { name: 'B', oracleId: 'ob' } }] },
        { id: 'c', uses: [{ card: { name: 'C', oracleId: 'oc' } }] },
      ],
      schemaVersion: 'v3',
    });
    vi.spyOn(global, 'fetch').mockResolvedValue(jsonStreamResponse(body));

    const seen: unknown[] = [];
    for await (const v of streamSpellbookVariants()) seen.push(v);

    expect(seen).toHaveLength(3);
    expect((seen[0] as { id: string }).id).toBe('a');
    expect((seen[2] as { id: string }).id).toBe('c');
  });

  it('streams variants out of a top-level `[...]` payload', async () => {
    const body = JSON.stringify([
      { id: 'x', uses: [{ card: { name: 'X', oracleId: 'ox' } }] },
      { id: 'y', uses: [{ card: { name: 'Y', oracleId: 'oy' } }] },
    ]);
    vi.spyOn(global, 'fetch').mockResolvedValue(jsonStreamResponse(body));

    const seen: unknown[] = [];
    for await (const v of streamSpellbookVariants()) seen.push(v);

    expect(seen.map((v) => (v as { id: string }).id)).toEqual(['x', 'y']);
  });

  it('tolerates leading whitespace before the JSON content', async () => {
    const body = '   \n\t  ' + JSON.stringify({ variants: [{ id: 'p' }] });
    vi.spyOn(global, 'fetch').mockResolvedValue(jsonStreamResponse(body));

    const seen: unknown[] = [];
    for await (const v of streamSpellbookVariants()) seen.push(v);

    expect(seen).toHaveLength(1);
  });

  it('throws when the upstream response is not OK', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response('upstream error', { status: 502 }));
    await expect(async () => {
      for await (const _ of streamSpellbookVariants()) break;
    }).rejects.toThrow(/HTTP 502/);
  });

  it('throws when the payload is neither an array nor an object', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(jsonStreamResponse('"a string"'));
    await expect(async () => {
      for await (const _ of streamSpellbookVariants()) break;
    }).rejects.toThrow(/shape unrecognized/);
  });

  it('yields nothing when the variants key holds a scalar value', async () => {
    // Spec is `{variants: [...]}`; if Spellbook ever returned a scalar at
    // that key the under-key streamer should bail without yielding instead
    // of crashing.
    vi.spyOn(global, 'fetch').mockResolvedValue(
      jsonStreamResponse(JSON.stringify({ variants: 'oops' }))
    );

    const seen: unknown[] = [];
    for await (const v of streamSpellbookVariants()) seen.push(v);

    expect(seen).toHaveLength(0);
  });
});

describe('parseVariant', () => {
  it('returns null when id is missing', () => {
    expect(parseVariant({ uses: [] })).toBeNull();
  });

  it('returns null when no cards have an oracle id', () => {
    expect(parseVariant({ id: 'x', uses: [{ card: { name: 'no oracle' } }] })).toBeNull();
  });

  it('parses a typical Spellbook variant shape', () => {
    const parsed = parseVariant({
      id: 'thoracle-consult',
      identity: 'UB',
      uses: [
        { card: { name: "Thassa's Oracle", oracleId: 'abc' } },
        { card: { name: 'Demonic Consultation', oracleId: 'def' } },
      ],
      produces: [
        { feature: { name: 'Win the game' } },
        { feature: { name: 'Exile your library' } },
      ],
      legalities: { commander: true, modern: false, vintage: 'restricted' },
      popularity: 12345,
      manaNeeded: '{U}{B}',
      easyPrerequisites: 'You have 2 mana.',
      notablePrerequisites: 'Library has at least 1 card.',
      description: 'Cast Demonic Consultation naming a card not in your library.',
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.id).toBe('thoracle-consult');
    expect(parsed!.identity).toBe('ub');
    expect(parsed!.cards).toHaveLength(2);
    expect(parsed!.produces).toEqual(['Win the game', 'Exile your library']);
    expect(parsed!.legalities).toEqual({
      commander: 'legal',
      modern: 'not_legal',
      vintage: 'restricted',
    });
    expect(parsed!.popularity).toBe(12345);
    expect(parsed!.cardCount).toBe(2);
    expect(parsed!.prerequisites?.easy).toContain('You have 2 mana');
    expect(parsed!.prerequisites?.notable).toContain('Library has at least 1 card');
  });

  it('also accepts snake_case oracle_id', () => {
    const parsed = parseVariant({
      id: 'x',
      uses: [{ card: { name: 'Card', oracle_id: 'orc' } }],
    });
    expect(parsed!.cards[0].oracleId).toBe('orc');
  });

  it('dedupes duplicate oracle ids within one combo', () => {
    const parsed = parseVariant({
      id: 'dup',
      uses: [
        { card: { name: 'Same', oracleId: 'orc' } },
        { card: { name: 'Same again', oracleId: 'orc' } },
      ],
    });
    expect(parsed!.cards).toHaveLength(1);
  });

  it('reads bracketTag, not bracket — variant with bracketTag R yields bracket 4', () => {
    const result = parseVariant({
      id: 'x',
      uses: [{ card: { name: 'Card', oracleId: 'oa' } }],
      bracketTag: 'R',
      bracket: undefined,
    });
    expect(result?.bracket).toBe(4);
    expect(result?.bracketTag).toBe('R');
  });

  it('reads template requirement names from `requires` (null when there are none)', () => {
    // Real shape of Spellbook 5534--28 (Stella Lee, Wild Card).
    const withTemplate = parseVariant({
      id: '5534--28',
      uses: [{ card: { name: 'Stella Lee, Wild Card', oracleId: 'os' } }],
      requires: [
        { quantity: 1, template: { id: 28, name: 'Instant or Sorcery that untaps a Creature' } },
      ],
    });
    expect(withTemplate?.templates).toEqual(['Instant or Sorcery that untaps a Creature']);
    const plain = parseVariant({ id: 'y', uses: [{ card: { name: 'Card', oracleId: 'oa' } }] });
    expect(plain?.templates).toBeNull();
  });

  it("reads each template's scryfallQuery aligned with `templates` (null slot when Spellbook has none)", () => {
    const withQuery = parseVariant({
      id: '5034--46',
      uses: [{ card: { name: 'Hullbreaker Horror', oracleId: 'oh' } }],
      requires: [
        {
          quantity: 1,
          template: {
            id: 46,
            name: 'Permanent Castable for {C}',
            scryfallQuery: 'mv<=1 (mana={0} or mana={1} or mana={C}) is:permanent',
          },
        },
      ],
    });
    expect(withQuery?.templateQueries).toEqual([
      'mv<=1 (mana={0} or mana={1} or mana={C}) is:permanent',
    ]);

    const nullQuery = parseVariant({
      id: '1--199',
      uses: [{ card: { name: 'Card', oracleId: 'oa' } }],
      requires: [
        {
          quantity: 1,
          template: {
            id: 199,
            name: 'Activated ability that untaps five lands',
            scryfallQuery: null,
          },
        },
      ],
    });
    expect(nullQuery?.templateQueries).toEqual([null]);

    const plain = parseVariant({ id: 'y', uses: [{ card: { name: 'Card', oracleId: 'oa' } }] });
    expect(plain?.templateQueries).toBeNull();
  });

  it('variant with bracketTag B is excluded (returns null)', () => {
    expect(
      parseVariant({
        id: 'x',
        uses: [{ card: { name: 'Card', oracleId: 'oa' } }],
        bracketTag: 'B',
      })
    ).toBeNull();
  });

  it('variant with no bracketTag yields bracket null', () => {
    const result = parseVariant({
      id: 'x',
      uses: [{ card: { name: 'Card', oracleId: 'oa' } }],
      bracketTag: undefined,
    });
    expect(result?.bracket).toBeNull();
    expect(result?.bracketTag).toBeNull();
  });

  it('old numeric v.bracket field is ignored in favor of bracketTag', () => {
    const result = parseVariant({
      id: 'x',
      uses: [{ card: { name: 'Card', oracleId: 'oa' } }],
      bracket: 3,
      bracketTag: undefined,
    });
    expect(result?.bracket).toBeNull(); // bracketTagToNumber(undefined) = null; v.bracket ignored
  });
});

describe('bracketTagToNumber', () => {
  it.each<[unknown, number | null]>([
    ['R', 4],
    ['S', 3],
    ['P', 3],
    ['O', 3],
    ['C', 2],
    ['E', null],
    ['B', null], // banned → null (excluded at parse, never stored)
    ['X', null], // unknown letter
    [undefined, null],
    [42, null], // wrong type
  ])('bracketTagToNumber(%s) → %s', (tag, expected) => {
    expect(bracketTagToNumber(tag)).toBe(expected);
  });
});

let pool: Pool;
let schemaName: string;

describe('ingestCombos (db)', () => {
  beforeAll(async () => {
    schemaName = `t_${crypto.randomBytes(6).toString('hex')}`;
    const bootstrap = new Pool({ connectionString: testDatabaseUrl(), max: 1 });
    await bootstrap.query(`CREATE SCHEMA IF NOT EXISTS ${schemaName}`);
    await bootstrap.end();
    // search_path as a startup option, not a SET on 'connect': the ingest now
    // uses several connections, and a query can beat a racing SET to one
    // (see createTestEnv in test-helpers.ts).
    pool = new Pool({
      connectionString: testDatabaseUrl(),
      max: 4,
      options: `-c search_path=${schemaName}`,
    });
    await pool.query(`
      CREATE TABLE combos (
        id TEXT PRIMARY KEY,
        identity TEXT NOT NULL,
        produces JSONB NOT NULL,
        prerequisites JSONB,
        description TEXT,
        mana_needed TEXT,
        popularity INTEGER NOT NULL DEFAULT 0,
        legalities JSONB NOT NULL,
        card_count INTEGER NOT NULL,
        bracket INTEGER,
        bracket_tag TEXT,
        spellbook_bracket INTEGER,
        templates JSONB,
        template_queries JSONB,
        updated_at BIGINT NOT NULL
      );
      CREATE TABLE combo_cards (
        combo_id TEXT NOT NULL REFERENCES combos(id) ON DELETE CASCADE,
        oracle_id TEXT NOT NULL,
        card_name TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 1,
        position INTEGER NOT NULL,
        PRIMARY KEY (combo_id, oracle_id)
      );
      CREATE TABLE combo_ingest_runs (
        id TEXT PRIMARY KEY,
        started_at BIGINT NOT NULL,
        finished_at BIGINT,
        combos_written INTEGER,
        source TEXT NOT NULL,
        error TEXT
      );
    `);
    setDbForTesting(pool, drizzle(pool, { schema }));
  });

  // Each test replaces the dataset from scratch: the swap refuses a feed under
  // half the live count (MIN_STAGED_FRACTION), and these feeds are tiny.
  beforeEach(async () => {
    await pool.query('DELETE FROM combos');
  });

  afterAll(async () => {
    if (pool) {
      await pool.query(`DROP SCHEMA ${schemaName} CASCADE`);
      await closeDb();
    }
  });

  it('writes combos and combo_cards', async () => {
    const variants = [
      {
        id: 'c1',
        identity: 'U',
        uses: [
          { card: { name: 'Card A', oracleId: 'a' } },
          { card: { name: 'Card B', oracleId: 'b' } },
        ],
        produces: [{ feature: { name: 'Infinite mana' } }],
        legalities: { commander: true },
        bracket: 1,
        popularity: 100,
      },
    ];
    const result = await ingestCombos(variants);
    expect(result.written).toBe(1);
    const combos = await pool.query('SELECT * FROM combos');
    expect(combos.rows).toHaveLength(1);
    const cards = await pool.query('SELECT * FROM combo_cards ORDER BY position');
    expect(cards.rows).toHaveLength(2);
    expect(cards.rows[0].oracle_id).toBe('a');
  });

  // Spellbook 8.1 (2026-12-30): `bracketTag` gone, a numeric `bracket` in its
  // place, null on a banned variant. Real variants, trimmed to what is read.
  it('reads the 8.1 number into spellbook_bracket and skips banned variants', async () => {
    const result = await ingestCombos(Object.values(variants81));
    expect(result).toMatchObject({ written: 7, skipped: 1 });
    const rows = await pool.query(
      'SELECT id, spellbook_bracket, bracket, bracket_tag FROM combos ORDER BY id'
    );
    const byId = Object.fromEntries(rows.rows.map((r) => [r.id, r]));
    expect(byId[variants81.n1two.id].spellbook_bracket).toBe(1);
    expect(byId[variants81.n3.id].spellbook_bracket).toBe(3);
    expect(byId[variants81.n4two.id].spellbook_bracket).toBe(4);
    expect(byId[variants81.n5.id].spellbook_bracket).toBe(5);
    expect(byId[variants81.banned.id]).toBeUndefined();
    // The old columns stay empty on a first ingest: nothing to carry over.
    expect(rows.rows.every((r) => r.bracket === null && r.bracket_tag === null)).toBe(true);
  });

  it('still reads a feed from before 8.1, with no number of its own', async () => {
    await ingestCombos([
      {
        id: 'old',
        bracketTag: 'R',
        bracket: 4,
        uses: [{ card: { name: 'Card A', oracleId: 'a' } }],
        legalities: { commander: true },
      },
    ]);
    const rows = await pool.query('SELECT bracket, bracket_tag, spellbook_bracket FROM combos');
    expect(rows.rows).toEqual([{ bracket: 4, bracket_tag: 'R', spellbook_bracket: null }]);
  });

  // The id is the card ids joined, the same in both formats.
  it("keeps each combo's last known tag when the 8.1 feed replaces it", async () => {
    const { n1two, n3, n4two } = variants81;
    const tagged = (v: typeof n1two, bracketTag: string) => ({ ...v, bracket: null, bracketTag });
    const tags = async () => {
      const r = await pool.query('SELECT id, bracket_tag FROM combos');
      return Object.fromEntries(r.rows.map((x) => [x.id, x.bracket_tag]));
    };
    await ingestCombos([tagged(n1two, 'C'), tagged(n3, 'S')]);

    await ingestCombos([n1two, n3, n4two]);
    const carried = { [n1two.id]: 'C', [n3.id]: 'S', [n4two.id]: null };
    expect(await tags()).toEqual(carried);
    // And from one 8.1 ingest to the next.
    await ingestCombos([n1two, n3, n4two]);
    expect(await tags()).toEqual(carried);

    // A feed with its own tag overwrites what was carried.
    await ingestCombos([tagged(n1two, 'R'), tagged(n3, 'E')]);
    expect(await tags()).toEqual({ [n1two.id]: 'R', [n3.id]: 'E' });
  });

  // A dataset that already took the tagless feed has nothing to carry: the ids
  // here are real pairs from low-power-seed.json.
  it('falls back to the seed of old low-power ratings, under a live tag', async () => {
    const [toothAndClaw, mechanized] = ['1245-3129', '2047-6465'].map((id) => ({
      ...variants81.n1two,
      id,
    }));
    const tags = async () => {
      const r = await pool.query('SELECT bracket_tag FROM combos ORDER BY id');
      return r.rows.map((x) => x.bracket_tag);
    };
    await ingestCombos([toothAndClaw, mechanized]);
    expect(await tags()).toEqual(['E', 'C']);

    await ingestCombos([{ ...toothAndClaw, bracket: null, bracketTag: 'S' }, mechanized]);
    await ingestCombos([toothAndClaw, mechanized]);
    expect(await tags()).toEqual(['S', 'C']);
  });

  it('refuses a feed with neither a number nor a tag and keeps the current dataset', async () => {
    const card = (name: string, oracleId: string) => ({ card: { name, oracleId } });
    await ingestCombos([variants81.n3]);
    await expect(
      ingestCombos([{ id: 'bare', uses: [card('Card B', 'b')], legalities: { commander: true } }])
    ).rejects.toThrow(/neither/);
    const combos = await pool.query('SELECT id FROM combos');
    expect(combos.rows).toEqual([{ id: variants81.n3.id }]);
  });

  it('is idempotent — re-running yields the same final state', async () => {
    const variants = [
      {
        id: 'idem',
        identity: 'B',
        uses: [{ card: { name: 'X', oracleId: 'x' } }],
        produces: [{ feature: { name: 'Win' } }],
        legalities: { commander: true },
        bracket: 1,
        popularity: 1,
      },
    ];
    await ingestCombos(variants);
    await ingestCombos(variants);
    const combos = await pool.query("SELECT * FROM combos WHERE id = 'idem'");
    expect(combos.rows).toHaveLength(1);
    const cards = await pool.query("SELECT * FROM combo_cards WHERE combo_id = 'idem'");
    expect(cards.rows).toHaveLength(1);
  });

  it('accepts an AsyncIterable source (streaming path) and inserts in batches', async () => {
    // Far more variants than FLUSH_AT (500) to exercise multiple flushes
    // into the staging tables before the swap.
    const TOTAL = 1200;
    async function* gen(): AsyncIterable<unknown> {
      for (let i = 0; i < TOTAL; i++) {
        yield {
          id: `streamed-${i}`,
          identity: '',
          uses: [{ card: { name: `Card ${i}`, oracleId: `oracle-${i}` } }],
          produces: [{ feature: { name: 'Infinite ETB' } }],
          legalities: { commander: true },
          bracket: 1,
          popularity: i,
        };
      }
    }

    const result = await ingestCombos(gen());
    expect(result.written).toBe(TOTAL);

    const combos = await pool.query(
      "SELECT count(*)::int AS n FROM combos WHERE id LIKE 'streamed-%'"
    );
    expect(combos.rows[0].n).toBe(TOTAL);
    const cards = await pool.query(
      "SELECT count(*)::int AS n FROM combo_cards WHERE combo_id LIKE 'streamed-%'"
    );
    expect(cards.rows[0].n).toBe(TOTAL);
  });

  it('skips variants with no oracle ids and records the run', async () => {
    const variants = [
      {
        id: 'has',
        bracket: 1,
        identity: '',
        uses: [{ card: { name: 'A', oracleId: 'oa' } }],
        produces: [],
        legalities: {},
        popularity: 0,
      },
      {
        id: 'noOracle',
        identity: '',
        uses: [{ card: { name: 'A' } }],
        produces: [],
        legalities: {},
        popularity: 0,
      },
    ];
    const result = await ingestCombos(variants);
    expect(result.written).toBe(1);
    expect(result.skipped).toBe(1);
    const runs = await pool.query('SELECT * FROM combo_ingest_runs WHERE id = $1', [result.runId]);
    expect(runs.rows[0].finished_at).not.toBeNull();
    expect(runs.rows[0].error).toBeNull();
  });

  it('bracketTag S variant persisted with bracket 3 and bracket_tag S', async () => {
    await ingestCombos([
      {
        id: 'tag-s',
        identity: 'U',
        uses: [{ card: { name: 'Card A', oracleId: 'xa' } }],
        produces: [{ feature: { name: 'Win the game' } }],
        legalities: { commander: true },
        bracket: 1,
        popularity: 1,
        bracketTag: 'S',
      },
    ]);
    const row = await pool.query("SELECT bracket, bracket_tag FROM combos WHERE id = 'tag-s'");
    expect(row.rows[0].bracket).toBe(3);
    expect(row.rows[0].bracket_tag).toBe('S');
  });

  it('bracketTag E variant persisted with bracket null', async () => {
    await ingestCombos([
      {
        id: 'tag-e',
        identity: 'G',
        uses: [{ card: { name: 'Card B', oracleId: 'xb' } }],
        produces: [{ feature: { name: 'Infinite mana' } }],
        legalities: { commander: true },
        bracket: 1,
        popularity: 1,
        bracketTag: 'E',
      },
    ]);
    const row = await pool.query("SELECT bracket, bracket_tag FROM combos WHERE id = 'tag-e'");
    expect(row.rows[0].bracket).toBeNull();
    expect(row.rows[0].bracket_tag).toBe('E');
  });

  it('bracketTag B variant is excluded from ingest (skipped)', async () => {
    const result = await ingestCombos([
      {
        id: 'tag-b-sibling',
        identity: 'U',
        uses: [{ card: { name: 'Card E', oracleId: 'xe' } }],
        produces: [{ feature: { name: 'Win the game' } }],
        legalities: { commander: true },
        bracket: 1,
        popularity: 1,
      },
      {
        id: 'tag-b',
        identity: 'UB',
        uses: [{ card: { name: 'Card C', oracleId: 'xc' } }],
        produces: [{ feature: { name: 'Win the game' } }],
        legalities: { commander: false },
        popularity: 1,
        bracketTag: 'B',
      },
    ]);
    expect(result.skipped).toBe(1);
    expect(result.written).toBe(1);
    const row = await pool.query("SELECT * FROM combos WHERE id = 'tag-b'");
    expect(row.rows).toHaveLength(0);
  });
});

describe('summarizeIngestError', () => {
  it('keeps the Postgres message, SQLSTATE, detail, constraint and table, and drops the query', () => {
    const pgErr = Object.assign(
      new Error('duplicate key value violates unique constraint "combos_next_pkey"'),
      {
        severity: 'ERROR',
        code: '23505',
        detail: 'Key (id)=(b-0) already exists.',
        constraint: 'combos_next_pkey',
        table: 'combos_next',
      }
    );
    const wrapped = Object.assign(
      new Error(`Failed query: INSERT …\nparams: ${'x'.repeat(300_000)}`),
      {
        cause: pgErr,
      }
    );
    const out = summarizeIngestError(wrapped);
    expect(out.code).toBe('23505');
    expect(out.message).toBe(
      'duplicate key value violates unique constraint "combos_next_pkey" (23505); detail: Key (id)=(b-0) already exists.; constraint: combos_next_pkey; table: combos_next'
    );
  });

  it('does not label a Node errno code as a SQLSTATE', () => {
    const out = summarizeIngestError(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    expect(out.message).toBe('write EPIPE');
    expect(out.code).toBeUndefined();
  });

  it('caps the message at 500 characters', () => {
    const out = summarizeIngestError(new Error('y'.repeat(2000)));
    expect(out.message).toHaveLength(500);
    expect(out.message.endsWith('…')).toBe(true);
  });
});
