// Relabels the committed corpus (calibration/fixtures/corpus.json) under the
// current bracket scheme without its raw sources: the decklists, Spellbook
// answers and combo data it carries are frozen, and only the labels move.
// build-fixtures.mjs does the same through the same rule on a full rebuild.
//
//   npm run build && node calibration/relabel.mjs
//
// It also rebuilds the synthetic decks from fixtures/synthetic.json (the
// baseline precon plus each case's cards, combos re-derived from the corpus's
// own combo table) and moves the Game Changer list in `meta` to the official one.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { preconLabel, PRECON_LABEL_RULE } from './precon-label.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const dm = require(path.join(HERE, '../dist/cjs/index.js'));
const corpusPath = path.join(HERE, 'fixtures/corpus.json');
const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));
const synthetic = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures/synthetic.json'), 'utf8'));

const gc = new Set(dm.reconcileGameChangers(corpus.meta.gameChangers.names));
const fastManaGc = new Set(dm.PERMANENT_FAST_MANA_GAME_CHANGERS);
const BASICS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);

let moved = 0;
for (const d of corpus.decks) {
  if (d.set !== 'precon') continue;
  const names = [...d.commanders, ...Object.keys(d.cards)];
  const l = preconLabel(names, d.commanders, d.spellbook, gc, fastManaGc);
  if (l.label !== d.label) moved++;
  d.label = l.label;
  d.labelSource = l.labelSource;
}

// Synthetic decks: the baseline case's list plus each case's adds in place of basics.
const base = corpus.decks.find((d) => d.id === 'synthetic:baseline');
const synth = synthetic.cases.map((c) => {
  const cards = { ...base.cards };
  for (const add of c.add) {
    const basic = Object.keys(cards).find((n) => BASICS.has(n) && cards[n] > 0);
    cards[basic] -= 1;
    if (cards[basic] === 0) delete cards[basic];
    cards[add] = (cards[add] ?? 0) + 1;
  }
  for (const n of Object.keys(cards)) {
    if (!corpus.cards[n]) throw new Error(`no card facts for ${n} (case ${c.id})`);
  }
  const commanders = c.commanders ?? base.commanders;
  const inDeck = new Set([...commanders, ...Object.keys(cards)]);
  const complete = [];
  const oneAway = [];
  for (const [id, [, , pieces]] of Object.entries(corpus.combos)) {
    const miss = pieces.filter((p) => !inDeck.has(p)).length;
    if (miss === 0) complete.push(id);
    else if (miss === 1) oneAway.push(id);
  }
  const old = corpus.decks.find((d) => d.id === `synthetic:${c.id}`);
  return {
    id: `synthetic:${c.id}`,
    set: 'synthetic',
    name: c.id,
    url: synthetic.sources[c.source],
    commanders,
    cards,
    label: c.expected,
    labelSource: `${c.authority}: ${c.rule}`,
    // A frozen case keeps its combos (built from the full Spellbook dataset);
    // a new one reads them from the corpus's combo table.
    combos: old ? old.combos : complete.sort(),
    oneAway: old ? old.oneAway : oneAway.sort(),
    templatesSatisfied: old ? old.templatesSatisfied : [],
  };
});
corpus.decks = [...corpus.decks.filter((d) => d.set !== 'synthetic'), ...synth];

corpus.meta.gameChangers = {
  source:
    'The official Commander Game Changers list as of the Commander Brackets Beta Update of 2026-12-14 (HARDCODED_GAME_CHANGERS, front faces)',
  fetched: corpus.meta.gameChangers.fetched,
  names: [...gc].sort(),
};
corpus.meta.preconLabel = PRECON_LABEL_RULE;
corpus.meta.relabeled = '2026-12-15';
corpus.meta.scheme = dm.BRACKET_SCHEME;

fs.writeFileSync(corpusPath, JSON.stringify(corpus));
console.log(`precons relabeled: ${moved} moved; synthetic cases: ${synth.length}`);
