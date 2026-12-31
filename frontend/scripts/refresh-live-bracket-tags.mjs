#!/usr/bin/env node
// Refreshes __fixtures__/live-bracket-tags.fixture.json (board E1128): Spellbook's
// bracket tag for every combo id in the LIVE_GEN HTTP cache's EDHREC combo pages,
// as production's /api/combos/bracket-tags returns it. The live panel answers the
// app's tag lookup from it under LIVE_GEN_BRACKET_TAGS=1 (deckGenerator.live.test.ts).
//
//   node scripts/refresh-live-bracket-tags.mjs [--cache DIR] [--api https://spellcontrol.com]
//
// The ids are read from the recorded combo pages, so run a panel with
// LIVE_GEN_HTTP_CACHE first for any commander the fixture should cover.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const cacheDir = arg('cache', join(homedir(), 'dev', '.deckgen-http-cache'));
const api = arg('api', 'https://spellcontrol.com');
const out = resolve(
  import.meta.dirname,
  '..',
  'src/deck-builder/services/deckBuilder/__fixtures__/live-bracket-tags.fixture.json'
);

const ids = new Set();
for (const file of readdirSync(cacheDir)) {
  if (!file.endsWith('.json')) continue;
  const text = readFileSync(join(cacheDir, file), 'utf8');
  if (!text.includes('comboId')) continue;
  let body;
  try {
    body = JSON.parse(JSON.parse(text).body);
  } catch {
    continue;
  }
  for (const entry of body?.container?.json_dict?.cardlists ?? []) {
    if (entry?.combo?.comboId) ids.add(entry.combo.comboId);
  }
}

const tags = {};
const brackets = {};
const all = [...ids].sort();
for (let i = 0; i < all.length; i += 200) {
  const res = await fetch(`${api}/api/combos/bracket-tags`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: all.slice(i, i + 200) }),
  });
  if (!res.ok) throw new Error(`bracket-tags ${res.status}`);
  const data = await res.json();
  Object.assign(tags, data.tags);
  Object.assign(brackets, data.brackets);
}
const byId = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
const sorted = byId(tags);
writeFileSync(
  out,
  JSON.stringify(
    {
      _source: `${api}/api/combos/bracket-tags for every combo id in the LIVE_GEN HTTP cache's EDHREC combo pages, ${new Date().toISOString().slice(0, 10)}. Ids Spellbook doesn't know are absent.`,
      tags: sorted,
      brackets: byId(brackets),
    },
    null,
    2
  ) + '\n'
);
console.log(`${all.length} ids, ${Object.keys(sorted).length} tagged -> ${out}`);
