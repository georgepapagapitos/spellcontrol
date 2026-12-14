// Pure helpers for the live stress matrix runner (live-matrix.mjs, E1141).
// Reads the live harness's per-shard summary.json entries and turns them into
// findings (one JSONL line per violation, keyed by its fingerprint) and a
// summary that groups fingerprints, counts network fallbacks and gives the
// run's verdict.

/** Shards of about `size` builds for `total` rows. */
export function shardCount(total, size) {
  return Math.max(1, Math.ceil(total / Math.max(1, size)));
}

/** A shard's directory name; 0-based k in, 1-based on disk. */
export function shardName(k, n) {
  return `shard-${String(k + 1).padStart(2, '0')}-of-${String(n).padStart(2, '0')}`;
}

/**
 * A build that ran on incomplete data: a request still failing at the row's
 * end (liveGenNetwork.ts), Scryfall requests the client gave up on, or a deck
 * built with no EDHREC data at all (dataSource 'scryfall', which no matrix row
 * asks for: PDH reports 'paupercommander'). Its findings are listed but kept
 * out of the verdict. A theme row that fell back to the base page is not
 * counted: Brawl has no theme pages, so that fallback is the product, every week.
 */
export function isDegraded(entry) {
  return (
    (entry.network?.failures?.length ?? 0) > 0 ||
    (entry.scryfall?.gaveUp ?? 0) > 0 ||
    entry.dataSource === 'scryfall'
  );
}

/** The spec rows shard k of n builds (the harness keeps index ≡ k mod n). */
export function shardRows(spec, k, n) {
  return spec.filter((_, i) => i % n === k);
}

/** A row's identity in a spec and in a summary: commander and variant. */
const rowId = (commander, variant) => `${commander}\u0000${variant}`;

/**
 * Whether a shard's summary covers every row the shard planned. A summary
 * missing a row (a crashed process, an edited spec) is not done, so a resumed
 * run builds the shard again.
 */
export function shardComplete(entries, rows) {
  if (!Array.isArray(entries)) return false;
  const built = new Set(entries.map((e) => rowId(e.commander, e.variant)));
  return rows.every((r) => built.has(rowId(r.commanderName, r.variant)));
}

/** JSON from text, or null when it is not JSON (a truncated or corrupt file). */
export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A finding's grouping key: the coarse key, or the fingerprint on older runs. */
const keyOf = (f) => f.key ?? f.fingerprint;

/** One finding per violation of every build, in shard and row order. */
export function findingsOf(shards) {
  const out = [];
  for (const { shard, entries } of shards) {
    for (const e of entries) {
      for (const v of e.violations ?? []) {
        out.push({
          fingerprint: v.fingerprint,
          key: v.key ?? v.fingerprint,
          level: v.level,
          check: v.check,
          detail: v.detail,
          baselining: !!v.baselining,
          degraded: isDegraded(e),
          shard,
          slug: e.slug,
          commander: e.commander,
          variant: e.variant,
          matrixRow: e.matrixRow ?? null,
          dump: `${shard}/${e.slug}.json`,
        });
      }
    }
  }
  return out;
}

/**
 * An earlier run's findings.jsonl as what this run diffs against: its HARD
 * keys and every check it reported. Null when the text is not findings (a
 * corrupt or truncated artifact): the run then has nothing to compare with.
 */
export function previousRun(jsonl) {
  const keys = new Set();
  const checks = new Set();
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    const f = parseJson(line);
    if (!f || typeof f !== 'object' || !f.check) return null;
    checks.add(f.check);
    if (f.level === 'HARD') keys.add(keyOf(f));
  }
  return { keys, checks };
}

/**
 * The run's summary and verdict.
 *   invalid     more than maxDegradedShare of the builds ran on degraded data,
 *               so the findings do not describe the generator (exit 2)
 *   incomplete  fewer builds than planned (a shard crashed or never ran; exit 3)
 *   fail        a HARD finding from a complete build whose check is not
 *               BASELINING (exit 1)
 *   pass        none of the above (exit 0)
 */
export function summarize(shards, opts = {}) {
  const { planned, maxDegradedShare = 0.1, previous = null } = opts;
  const entries = shards.flatMap((s) => s.entries.map((e) => ({ ...e, shard: s.shard })));
  const findings = findingsOf(shards);
  const degraded = entries.filter(isDegraded);
  const builds = entries.length;
  const sum = (f) => entries.reduce((n, e) => n + (f(e) ?? 0), 0);
  const groups = new Map();
  for (const f of findings) {
    const id = `${f.level} ${keyOf(f)}`;
    const g = groups.get(id) ?? {
      key: keyOf(f),
      fingerprint: f.fingerprint,
      fingerprints: new Set(),
      level: f.level,
      check: f.check,
      baselining: f.baselining,
      count: 0,
      decks: new Set(),
      completeCount: 0,
      example: { slug: f.slug, dump: f.dump, matrixRow: f.matrixRow },
    };
    g.count++;
    g.decks.add(f.slug);
    g.fingerprints.add(f.fingerprint);
    if (!f.degraded) g.completeCount++;
    groups.set(id, g);
  }
  const byLevel = (a, b) =>
    a.level === b.level
      ? b.count - a.count || (a.key < b.key ? -1 : 1)
      : a.level === 'HARD'
        ? -1
        : 1;
  const fingerprints = [...groups.values()]
    .map((g) => ({
      ...g,
      decks: g.decks.size,
      fingerprints: [...g.fingerprints].sort(),
      blocking: g.level === 'HARD' && !g.baselining && g.completeCount > 0,
      new: previous ? g.level === 'HARD' && !previous.keys.has(g.key) : null,
    }))
    .sort(byLevel);
  const checks = {};
  for (const f of findings) {
    const c = (checks[f.check] ??= { hard: 0, soft: 0 });
    if (f.level === 'HARD') c.hard++;
    else c.soft++;
  }
  const dataSources = {};
  for (const e of entries) {
    const k = e.error ? 'error' : (e.dataSource ?? 'unknown');
    dataSources[k] = (dataSources[k] ?? 0) + 1;
  }
  const blocking = fingerprints.filter((g) => g.blocking);
  const degradedShare = builds > 0 ? degraded.length / builds : 0;
  // A run that planned nothing or built nothing measured nothing: never a pass.
  const verdict =
    builds > 0 && degradedShare > maxDegradedShare
      ? 'invalid'
      : !planned || builds === 0 || builds < planned
        ? 'incomplete'
        : blocking.length > 0
          ? 'fail'
          : 'pass';
  const hardKeys = new Set(fingerprints.filter((g) => g.level === 'HARD').map((g) => g.key));
  return {
    verdict,
    planned: planned ?? null,
    builds,
    errored: entries.filter((e) => e.error).length,
    generationMinutes: Math.round(sum((e) => e.generationSeconds) / 6) / 10,
    fallbacks: {
      degradedBuilds: degraded.length,
      share: Math.round(degradedShare * 1000) / 1000,
      threshold: maxDegradedShare,
      examples: degraded.slice(0, 10).map((e) => ({
        slug: e.slug,
        failures: (e.network?.failures ?? []).slice(0, 3),
        scryfallGaveUp: e.scryfall?.gaveUp ?? 0,
      })),
    },
    cache: { hits: sum((e) => e.network?.cacheHits), misses: sum((e) => e.network?.cacheMisses) },
    dataSources,
    checks,
    hardFindings: findings.filter((f) => f.level === 'HARD').length,
    softFindings: findings.filter((f) => f.level !== 'HARD').length,
    blocking: blocking.map((g) => g.key),
    newFingerprints: previous ? fingerprints.filter((g) => g.new).map((g) => g.key) : null,
    goneFingerprints: previous ? [...previous.keys].filter((k) => !hardKeys.has(k)).sort() : null,
    newChecks: previous
      ? Object.keys(checks)
          .filter((c) => !previous.checks.has(c))
          .sort()
      : null,
    // Rows whose pairwise pair is covered only in name (liveStressMatrix.ts):
    // a Brawl or PDH pair row builds one commander, a PDH row's themes reach no page.
    nominal: {
      singleCommander: entries.filter((e) => /nominal: no \w+ pair/.test(e.matrixRow ?? '')).length,
      pdhThemes: entries.filter((e) => /nominal: PDH/.test(e.matrixRow ?? '')).length,
    },
    fingerprints,
  };
}

export const EXIT = { pass: 0, fail: 1, invalid: 2, incomplete: 3 };

/** A Markdown table cell: backslashes first, then pipes, on one line. */
export const cell = (s) =>
  String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 220);

/** The summary as Markdown, for summary.md and the job summary. */
export function formatMarkdown(s) {
  const lines = [
    `# Deck generation stress matrix: ${s.verdict}`,
    '',
    `${s.builds} builds${s.planned !== null ? ` of ${s.planned} planned` : ''}, ${s.errored} threw, ${s.generationMinutes} min of generation.`,
    `Network fallbacks: ${s.fallbacks.degradedBuilds} builds (${(s.fallbacks.share * 100).toFixed(1)}%, the run is invalid past ${(s.fallbacks.threshold * 100).toFixed(0)}%). Their findings are listed but never block.`,
    `HTTP cache: ${s.cache.hits} hits, ${s.cache.misses} misses.`,
    `Data sources: ${Object.entries(s.dataSources)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}.`,
    `Findings: ${s.hardFindings} HARD, ${s.softFindings} SOFT; ${s.blocking.length} blocking keys.`,
    `Nominal coverage: ${s.nominal.singleCommander} pair rows built one commander (Brawl and PDH have no pairs), ` +
      `${s.nominal.pdhThemes} PDH rows asked for themes no EDHREC page serves. Those pairwise pairs are not really exercised.`,
    '',
  ];
  if (s.newFingerprints) {
    lines.push(
      `## New HARD findings since the previous run (${s.newFingerprints.length})`,
      '',
      ...(s.newFingerprints.length ? s.newFingerprints.map((f) => `- ${cell(f)}`) : ['None.']),
      '',
      `New checks since the previous run: ${s.newChecks.length ? s.newChecks.map(cell).join(', ') : 'none'}.`,
      `Gone since the previous run: ${s.goneFingerprints.length}.`,
      ''
    );
  } else {
    lines.push('No previous run to compare with.', '');
  }
  lines.push(
    '## Findings by key',
    '',
    'A key is the finding with numbers, card names, URLs and quoted text blanked; Variants counts the exact pin keys (fingerprints) under it, listed in matrix-summary.json.',
    '',
    '| Level | Count | Decks | Variants | Blocking | Key | Example |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...s.fingerprints.map(
      (g) =>
        `| ${g.level}${g.baselining ? ' (baselining)' : ''} | ${g.count} | ${g.decks} | ${g.fingerprints.length} | ${g.blocking ? 'yes' : ''} | ${cell(g.key)} | ${cell(g.example.dump)} |`
    ),
    ''
  );
  return lines.join('\n');
}
