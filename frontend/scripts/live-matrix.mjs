#!/usr/bin/env node
// The LIVE deck generation stress matrix (board E1141, slice 2).
//
// Builds the pairwise covering array over the generator's settings, plus a
// seeded fuzz tail, against REAL commanders and live EDHREC/Scryfall data
// (src/deck-builder/services/deckBuilder/liveStressMatrix.ts maps each abstract
// row to a commander, cards and themes), runs every check deckInvariants.ts has
// on every deck, and keeps the findings by fingerprint (check + detail with the
// numbers blanked, __fixtures__/finding-key.ts).
//
//   node scripts/live-matrix.mjs plan   --out DIR [--fuzz-seed N] [--fuzz-rows N] [--shard-size 25]
//   node scripts/live-matrix.mjs warm   --out DIR --cache DIR
//   node scripts/live-matrix.mjs run    --out DIR [--cache DIR] [--replay] [--max-shards N]
//   node scripts/live-matrix.mjs report --out DIR [--previous findings.jsonl] [--max-degraded 0.1]
//
// plan    writes DIR/spec.json, the concrete rows the harness reads, and
//         DIR/matrix.json, the shard size (once: a later plan, run or report
//         reuses both, so a resumed run builds exactly what it planned and
//         the report reads the shards the run wrote).
// warm    fetches every EDHREC page and card each row reads by name into the
//         HTTP cache (liveGenWarm.ts), one request at a time, so the builds
//         read mostly from disk. Searches a build composes as it goes are
//         recorded by the first build that asks. Only an optimization: a slow
//         or failed warm-up is logged and the builds fetch what it missed.
// run     builds the rows in shards of about the shard size, ONE vitest
//         process per shard and one build at a time. A shard whose summary.json
//         holds every row it planned is done and skipped, so rerunning the
//         same command resumes; a partial or corrupt summary is built again.
//         --max-shards stops after that many new shards. --replay fails a row
//         on any request the cache does not hold (LIVE_GEN_HTTP_CACHE_MODE).
// report  writes DIR/findings.jsonl (one line per violation), DIR/matrix-summary.json
//         and DIR/summary.md (findings grouped by coarse key with an example
//         dump each, new keys and checks against --previous), and exits by
//         the verdict: 0 pass, 1 a blocking HARD finding, 2 invalid (network
//         fallbacks past --max-degraded), 3 incomplete (a shard missing,
//         partial or corrupt, or nothing planned or built). A HARD finding
//         blocks only when its check has left BASELINING_CHECKS and it came
//         from a build whose data was complete; findings from a degraded
//         build are listed, not counted. A corrupt --previous file means
//         nothing to compare with, not a failure.
//
// Never in PR CI: the live harness skips without LIVE_GEN, and this script is
// run by the weekly workflow (.github/workflows/weekly-deckgen-matrix.yml) or
// by hand. On a shared machine take the live lock first:
//   bash .claude/skills/deckgen-eval-gate/scripts/live-lock.sh <owner> node scripts/live-matrix.mjs run ...
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  EXIT,
  findingsOf,
  formatMarkdown,
  parseJson,
  previousRun,
  shardComplete,
  shardCount,
  shardName,
  shardRows,
  summarize,
} from './live-matrix-lib.mjs';

const TEST = 'src/deck-builder/services/deckBuilder/deckGenerator.live.test.ts';

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else out[key] = argv[++i];
  }
  return out;
}

/** One vitest process over the live harness; output streams to `log`. */
function harness(extraEnv, log) {
  const fd = openSync(log, 'w');
  const t0 = Date.now();
  const r = spawnSync(
    './node_modules/.bin/vitest',
    ['run', '--mode', 'production', '--disableConsoleIntercept', TEST],
    {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        LIVE_GEN: '1',
        // The Spellbook bracket tags the app sees (E1128).
        LIVE_GEN_BRACKET_TAGS: process.env.LIVE_GEN_BRACKET_TAGS ?? '1',
        ...extraEnv,
      },
      stdio: ['ignore', fd, fd],
    }
  );
  closeSync(fd);
  return { status: r.status, minutes: Math.round((Date.now() - t0) / 6000) / 10 };
}

function specPath(out) {
  return join(out, 'spec.json');
}

/** JSON from a file, or null when it is missing or corrupt. */
function readJson(file) {
  return existsSync(file) ? parseJson(readFileSync(file, 'utf8')) : null;
}

/** The planned rows and shard size, or null when there is no valid plan. */
function readPlan(out) {
  const rows = readJson(specPath(out));
  const meta = readJson(join(out, 'matrix.json'));
  if (!Array.isArray(rows) || !Number.isInteger(meta?.shardSize) || meta.shardSize < 1) return null;
  return { rows, shardSize: meta.shardSize, shards: shardCount(rows.length, meta.shardSize) };
}

function plan(opts) {
  const size = Number(opts['shard-size'] ?? 25);
  if (!Number.isInteger(size) || size < 1)
    throw new Error(`--shard-size must be a whole number above 0`);
  const out = resolve(opts.out);
  mkdirSync(out, { recursive: true });
  const file = specPath(out);
  const meta = join(out, 'matrix.json');
  const existing = readJson(file);
  if (Array.isArray(existing)) {
    if (!existsSync(meta)) {
      writeFileSync(meta, JSON.stringify({ shardSize: size }));
    }
    const p = readPlan(out);
    if (opts['shard-size'] && p && Number(opts['shard-size']) !== p.shardSize) {
      throw new Error(
        `plan: ${meta} says shard size ${p.shardSize}; a resumed run keeps it (got --shard-size ${opts['shard-size']})`
      );
    }
    console.log(`plan: ${file} exists (${existing.length} rows, shard size ${p?.shardSize})`);
    return;
  }
  const r = harness(
    {
      LIVE_GEN_PANEL: 'matrix',
      LIVE_GEN_EMIT: file,
      ...(opts['fuzz-seed'] ? { LIVE_GEN_MATRIX_FUZZ_SEED: String(opts['fuzz-seed']) } : {}),
      ...(opts['fuzz-rows'] ? { LIVE_GEN_MATRIX_FUZZ_ROWS: String(opts['fuzz-rows']) } : {}),
    },
    join(out, 'plan.log')
  );
  const rows = readJson(file);
  if (r.status !== 0 || !Array.isArray(rows) || rows.length === 0) {
    throw new Error(`plan failed (exit ${r.status}); see ${join(out, 'plan.log')}`);
  }
  writeFileSync(meta, JSON.stringify({ shardSize: size }));
  console.log(`plan: ${rows.length} rows in ${file}`);
}

function warm(opts) {
  if (!opts.cache) throw new Error('warm needs --cache DIR');
  plan(opts);
  const out = resolve(opts.out);
  const dir = join(out, 'warm');
  mkdirSync(dir, { recursive: true });
  const r = harness(
    {
      LIVE_GEN_SPEC: specPath(out),
      LIVE_GEN_WARM: '1',
      LIVE_GEN_HTTP_CACHE: resolve(opts.cache),
      LIVE_GEN_OUTDIR: dir,
    },
    join(out, 'warm.log')
  );
  const warmed = readJson(join(dir, 'warm.json'));
  const rows = Array.isArray(warmed) ? warmed : [];
  const total = (k) => rows.reduce((n, x) => n + (x[k] ?? 0), 0);
  console.log(
    `warm: exit ${r.status}, ${r.minutes} min, ${rows.length} rows, ${total('pages')} pages ` +
      `(${total('pageFailures')} failed), ${total('cards')} cards, ` +
      `${rows.filter((x) => x.error).length} rows threw or gave up`
  );
  // An optimization only: the builds fetch whatever the warm-up missed.
  if (r.status !== 0) {
    console.log(`warm: did not finish cleanly; the builds go on (see ${join(out, 'warm.log')})`);
  }
}

function run(opts) {
  plan(opts);
  const out = resolve(opts.out);
  const { rows, shards: n } = readPlan(out);
  const max = opts['max-shards'] ? Number(opts['max-shards']) : Infinity;
  let ran = 0;
  for (let k = 0; k < n; k++) {
    const name = shardName(k, n);
    const dir = join(out, name);
    if (shardComplete(readJson(join(dir, 'summary.json')), shardRows(rows, k, n))) {
      console.log(`${name}: done, skipped`);
      continue;
    }
    if (ran >= max) {
      console.log(`${name}: left for the next run (--max-shards ${max})`);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    const r = harness(
      {
        LIVE_GEN_SPEC: specPath(out),
        LIVE_GEN_SHARD: `${k}/${n}`,
        LIVE_GEN_OUTDIR: dir,
        ...(opts.cache ? { LIVE_GEN_HTTP_CACHE: resolve(opts.cache) } : {}),
        ...(opts.replay ? { LIVE_GEN_HTTP_CACHE_MODE: 'replay' } : {}),
      },
      join(out, `${name}.log`)
    );
    ran++;
    const done = shardComplete(readJson(join(dir, 'summary.json')), shardRows(rows, k, n));
    console.log(
      `${name}: exit ${r.status}, ${r.minutes} min, ${done ? 'every row built' : 'NOT complete (rerun resumes it)'}`
    );
  }
}

function report(opts) {
  const out = resolve(opts.out);
  // No valid plan: nothing planned, so the verdict is incomplete, not pass.
  const p = readPlan(out);
  const planned = p ? p.rows.length : 0;
  const shards = [];
  for (let k = 0; k < (p?.shards ?? 0); k++) {
    const name = shardName(k, p.shards);
    const entries = readJson(join(out, name, 'summary.json'));
    // A corrupt summary counts as missing: its rows read as not built.
    if (Array.isArray(entries)) shards.push({ shard: name, entries });
    else if (existsSync(join(out, name, 'summary.json')))
      console.log(`report: ${name}/summary.json is not valid JSON; its rows count as not built`);
  }
  let previous = null;
  if (opts.previous && existsSync(resolve(opts.previous))) {
    previous = previousRun(readFileSync(resolve(opts.previous), 'utf8'));
    if (!previous)
      console.log(`report: ${opts.previous} is not a findings file; nothing to compare with`);
  }
  const summary = summarize(shards, {
    planned,
    previous,
    maxDegradedShare: Number(opts['max-degraded'] ?? 0.1),
  });
  writeFileSync(
    join(out, 'findings.jsonl'),
    findingsOf(shards)
      .map((f) => JSON.stringify(f))
      .join('\n') + '\n'
  );
  writeFileSync(join(out, 'matrix-summary.json'), JSON.stringify(summary, null, 2));
  const md = formatMarkdown(summary);
  writeFileSync(join(out, 'summary.md'), md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `verdict=${summary.verdict}\n`);
  console.log(md);
  process.exitCode = EXIT[summary.verdict];
}

const COMMANDS = { plan, warm, run, report };
const [cmd] = process.argv.slice(2);
const opts = args(process.argv.slice(3));
if (!opts.out || !COMMANDS[cmd]) {
  console.error(
    'usage: live-matrix.mjs plan|warm|run|report --out DIR [--cache DIR] [--replay] ' +
      '[--shard-size 25 (plan)] [--max-shards N] [--fuzz-seed N] [--fuzz-rows N] ' +
      '[--previous findings.jsonl] [--max-degraded 0.1]'
  );
  process.exit(2);
}
COMMANDS[cmd](opts);
