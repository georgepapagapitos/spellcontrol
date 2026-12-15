// What the pairwise generation matrix (deckGenerator.pairwise.test-matrix.ts)
// finds on main today, pinned so CI stays green while each one waits for its
// fix. A pin is a finding key (check plus its detail, numbers blanked:
// __fixtures__/finding-key.ts). A pinned key must STILL fire, so a fix that
// clears one fails the matrix until its entry is deleted, and a pin naming no
// row fails too. Refresh with DECKGEN_MATRIX_RECORD (see the matrix's header).
import type { KnownFailures } from '../deckGenerator.matrixSupport.test-matrix';

/** Why each finding class fires on this universe: the first pattern a key matches. */
const WHY: Array<[RegExp, string]> = [
  // E1142: an excluded basic is never seated, so a mono-green deck with Forest
  // excluded fills its land slots with spells, and where the pool has too few
  // of those too there is no deck: the generator refuses it in plain words.
  [
    /^(app-gate: Couldn't build this deck: you excluded |count: )/,
    'Forest excluded and the pool too thin to fill the deck with spells, so the build is refused in plain words',
  ],
];

const PINNED: Array<[string, string[]]> = [
  [
    'brawl collection=full ignoreOwned=rarity bracket=4 budget=25 price=5 gc=1 rarity=common salt=1 combos=3 brew=1 tempo=aggressive-early tiny=on must=some bans=withBasic themes=2 permanents=on temp=some',
    [
      "app-gate: Couldn't build this deck: you excluded Forest, and too few other lands fit this deck. Only N of its N cards fit, N of them lands. Take Forest off your excluded cards to build it.",
      'count: expected N cards (deckFormat N, N commander), got N',
    ],
  ],
  [
    'collection=available ignoreOwned=budget bracket=5 budget=0 price=1 gc=1 rarity=uncommon salt=3 brew=0.75 tempo=midrange lands=min bans=withBasic mana=on permanents=on temp=some banList=preset search=on',
    [
      "app-gate: Couldn't build this deck: you excluded Forest, and too few other lands fit this deck. Only N of its N cards fit, N of them lands. Take Forest off your excluded cards to build it.",
      'count: expected N cards (deckFormat N, N commander), got N',
    ],
  ],
  [
    'paupercommander collection=partial ignoreOwned=rarity bracket=2 budget=25 price=5 gc=0 salt=0 combos=0 brew=0 lands=max tiny=on bans=withBasic buildAround=12 mana=on budgetOption=budget permanents=on temp=some banList=preset search=on',
    [
      "app-gate: Couldn't build this deck: you excluded Forest, and too few other lands fit this deck. Only N of its N cards fit, N of them lands. Take Forest off your excluded cards to build it.",
      'count: expected N cards (deckFormat N, N commander), got N',
    ],
  ],
  [
    'paupercommander collection=exclude bracket=4 budget=100 price=1 gc=none rarity=common salt=0 combos=0 brew=0.75 tempo=balanced lands=min must=some bans=withBasic locks=3 buildAround=12 mana=on budgetOption=budget permanents=on',
    [
      "app-gate: Couldn't build this deck: you excluded Forest, and too few other lands fit this deck. Only N of its N cards fit, N of them lands. Take Forest off your excluded cards to build it.",
      'count: expected N cards (deckFormat N, N commander), got N',
    ],
  ],
  [
    'paupercommander collection=exclude bracket=1 budget=0 price=1 gc=none rarity=uncommon salt=0 combos=3 tiny=on bans=withBasic locks=3 themes=1 budgetOption=budget temp=some banList=preset search=on',
    [
      "app-gate: Couldn't build this deck: you excluded Forest, and too few other lands fit this deck. Only N of its N cards fit, N of them lands. Take Forest off your excluded cards to build it.",
      'count: expected N cards (deckFormat N, N commander), got N',
    ],
  ],
];

const MR: Array<[string, string]> = [];

const whyOf = (key: string) => WHY.find(([re]) => re.test(key))?.[1] ?? 'unclassified';
const why = (keys: string[]) => [...new Set(keys.map(whyOf))].join('; ');

export const KNOWN_PAIRWISE: KnownFailures = Object.fromEntries(
  PINNED.map(([row, keys]) => [row, { keys, why: why(keys) }])
);

/** Metamorphic relations that fail today, by test name: the first difference, and why. */
export const KNOWN_MR: Record<string, { diff: string; why: string }> = Object.fromEntries(
  MR.map(([name, diff]) => [name, { diff, why: whyOf(name) }])
);
