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
 * A build that ran on incomplete data: a URL still failing at the row's end
 * (liveGenNetwork.ts), or Scryfall requests the client gave up on. Its
 * findings are listed but kept out of the verdict.
 */
export function isDegraded(entry) {
  return (entry.network?.failures?.length ?? 0) > 0 || (entry.scryfall?.gaveUp ?? 0) > 0;
}

/** One finding per violation of every build, in shard and row order. */
export function findingsOf(shards) {
  const out = [];
  for (const { shard, entries } of shards) {
    for (const e of entries) {
      for (const v of e.violations ?? []) {
        out.push({
          fingerprint: v.fingerprint,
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

/** The HARD fingerprints of an earlier run's findings.jsonl text. */
export function hardFingerprints(jsonl) {
  const out = new Set();
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    const f = JSON.parse(line);
    if (f.level === 'HARD') out.add(f.fingerprint);
  }
  return out;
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
    const g = groups.get(f.fingerprint) ?? {
      fingerprint: f.fingerprint,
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
    if (!f.degraded) g.completeCount++;
    groups.set(f.fingerprint, g);
  }
  const byLevel = (a, b) =>
    a.level === b.level
      ? b.count - a.count || (a.fingerprint < b.fingerprint ? -1 : 1)
      : a.level === 'HARD'
        ? -1
        : 1;
  const fingerprints = [...groups.values()]
    .map((g) => ({
      ...g,
      decks: g.decks.size,
      blocking: g.level === 'HARD' && !g.baselining && g.completeCount > 0,
      new: previous ? g.level === 'HARD' && !previous.has(g.fingerprint) : null,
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
  const verdict =
    builds > 0 && degradedShare > maxDegradedShare
      ? 'invalid'
      : planned !== undefined && builds < planned
        ? 'incomplete'
        : blocking.length > 0
          ? 'fail'
          : 'pass';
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
    blocking: blocking.map((g) => g.fingerprint),
    newFingerprints: previous ? fingerprints.filter((g) => g.new).map((g) => g.fingerprint) : null,
    goneFingerprints: previous ? [...previous].filter((fp) => !groups.has(fp)).sort() : null,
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
    `Findings: ${s.hardFindings} HARD, ${s.softFindings} SOFT; ${s.blocking.length} blocking fingerprints.`,
    '',
  ];
  if (s.newFingerprints) {
    lines.push(
      `## New HARD fingerprints since the previous run (${s.newFingerprints.length})`,
      '',
      ...(s.newFingerprints.length ? s.newFingerprints.map((f) => `- ${cell(f)}`) : ['None.']),
      '',
      `Gone since the previous run: ${s.goneFingerprints.length}.`,
      ''
    );
  } else {
    lines.push('No previous run to compare with.', '');
  }
  lines.push(
    '## Fingerprints',
    '',
    '| Level | Count | Decks | Blocking | Fingerprint | Example |',
    '| --- | --- | --- | --- | --- | --- |',
    ...s.fingerprints.map(
      (g) =>
        `| ${g.level}${g.baselining ? ' (baselining)' : ''} | ${g.count} | ${g.decks} | ${g.blocking ? 'yes' : ''} | ${cell(g.fingerprint)} | ${cell(g.example.dump)} |`
    ),
    ''
  );
  return lines.join('\n');
}
