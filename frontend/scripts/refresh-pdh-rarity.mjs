#!/usr/bin/env node
// Builds src/lib/deck/pdh-rarity.json: the cards whose printings disagree about
// Pauper Commander commander eligibility (E1150).
//
// The PDH rule (pdhhomebase.com/rules): the commander is an uncommon creature,
// and rarity is judged over paper and MTGO printings, Arena excluded. A card
// is a printing, so its own `rarity` can't answer that for a card printed at
// several rarities: Rishkar, Peema Renegade's default printing is rare, yet it
// was printed at uncommon in Commander Masters, so it may lead a PDH deck.
// Scryfall's `paupercommander` legality doesn't help either: it is the
// mainboard rule (printed at common), so Rishkar reads `not_legal` there.
//
// The file holds two short lists, keyed by lowercased front-face name:
//   - `mixed`: has an uncommon paper/MTGO printing AND some printing that isn't
//     one (another rarity, or an Arena-only uncommon). Eligible whatever
//     printing the deck stores.
//   - `digitalOnly`: printed at uncommon only on Arena. Not eligible, even when
//     the stored printing reads uncommon.
// Every other card's stored printing already gives the right answer, so the
// snapshot stays small enough to ship in the bundle and the check stays sync.
//
//   node scripts/refresh-pdh-rarity.mjs            # skips when the snapshot is under 30 days old
//   node scripts/refresh-pdh-rarity.mjs --force    # re-fetch unconditionally
//   node scripts/refresh-pdh-rarity.mjs --no-fetch # never touch the network
//
// Three Scryfall searches (about 40 pages, 120 ms apart). The refresh-snapshots
// workflow re-runs it on schedule. A card released after the snapshot falls
// back to its stored printing's rarity.

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DEST = resolve(here, '..', 'src', 'lib', 'deck', 'pdh-rarity.json');
const MAX_AGE_DAYS = 30;
// A refresh that loses more than this share of the existing names is a truncated fetch, not news.
const MAX_SHRINK_RATIO = 0.5;
const UA = 'SpellControl-PdhRarityRefresh/1.0 (github.com/spellcontrol)';
const force = process.argv.includes('--force');
const noFetch = process.argv.includes('--no-fetch');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The card kinds the app lets lead a PDH deck: a creature, or a Background
// beside a commander that chooses one.
const KINDS = '(t:creature or t:background)';
const QUALIFYING = 'r:uncommon (game:paper or game:mtgo)';

async function readExisting() {
  try {
    return JSON.parse(await readFile(DEST, 'utf8'));
  } catch {
    return null;
  }
}

const existing = await readExisting();
const stamp = existing ? new Date(existing.generatedAt).getTime() : NaN;
const age = Number.isFinite(stamp) ? (Date.now() - stamp) / 86_400_000 : Infinity;
if (noFetch || (!force && age < MAX_AGE_DAYS)) {
  console.log(`[pdh-rarity] ${DEST} is ${age.toFixed(1)}d old, skipping fetch`);
  process.exit(0);
}

async function getJson(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (res.ok) return res.json();
    // Scryfall answers 404 for a search that matches nothing.
    if (res.status === 404) return { data: [], has_more: false };
    await sleep(res.status === 429 ? 60_000 : 2000 * (i + 1));
  }
  throw new Error(`${url} kept failing`);
}

const key = (name) => name.split(' // ')[0].trim().toLowerCase();

/** Every card (one row per oracle) matching the query, as snapshot keys. */
async function names(q) {
  const out = new Set();
  let url = 'https://api.scryfall.com/cards/search?' + new URLSearchParams({ q, unique: 'cards' });
  while (url) {
    const page = await getJson(url);
    for (const card of page.data) out.add(key(card.name));
    url = page.has_more ? page.next_page : null;
    await sleep(120); // Scryfall asks for 50-100 ms between requests
  }
  return out;
}

try {
  // `r:` and `game:` judge one printing; `in:uncommon` judges the card (any printing).
  const eligible = await names(`${KINDS} ${QUALIFYING}`);
  const otherRarity = await names(`${KINDS} in:uncommon -r:uncommon`);
  const digitalUncommon = await names(`${KINDS} r:uncommon -game:paper -game:mtgo`);
  if (eligible.size < 3000) throw new Error(`only ${eligible.size} eligible cards came back`);
  const mixed = [...eligible].filter((n) => otherRarity.has(n) || digitalUncommon.has(n));
  const digitalOnly = [...digitalUncommon].filter((n) => !eligible.has(n));
  const prev = existing?.mixed?.length ?? 0;
  if (prev > 0 && mixed.length < prev * MAX_SHRINK_RATIO) {
    throw new Error(`mixed list shrank ${prev} -> ${mixed.length}; refusing to write it`);
  }
  const out = {
    generatedAt: new Date().toISOString(),
    source: `Scryfall search: ${KINDS} ${QUALIFYING}, in:uncommon -r:uncommon, r:uncommon -game:paper -game:mtgo`,
    eligible: eligible.size,
    mixed: mixed.sort(),
    digitalOnly: digitalOnly.sort(),
  };
  // Two-space indent is what prettier (format:check covers src/**/*.json) writes for this shape.
  await writeFile(DEST, JSON.stringify(out, null, 2) + '\n');
  console.log(
    `[pdh-rarity] wrote ${mixed.length} mixed, ${digitalOnly.length} digital-only (${eligible.size} eligible) -> ${DEST}`
  );
} catch (e) {
  // A stale snapshot beats none: keep the shipped file and say so.
  console.warn(`[pdh-rarity] refresh failed (${e.message}); keeping the existing snapshot`);
  if (!existing) process.exit(1);
}
