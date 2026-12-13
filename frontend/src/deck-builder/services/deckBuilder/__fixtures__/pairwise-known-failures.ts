// What the pairwise generation matrix (deckGenerator.pairwise.test-matrix.ts)
// finds on main today, pinned so CI stays green while each one waits for its
// fix. A pin is a finding key (check plus its detail, numbers blanked:
// __fixtures__/finding-key.ts). A pinned key must STILL fire, so a fix that
// clears one fails the matrix until its entry is deleted, and a pin naming no
// row fails too. Refresh with DECKGEN_MATRIX_RECORD (see the matrix's header).
import type { KnownFailures } from '../deckGenerator.matrixSupport.test-matrix';

/** Why each finding class fires on this universe: the first pattern a key matches. */
const WHY: Array<[RegExp, string]> = [
  // Product defect, being fixed in a separate PR (lib/deck/deck-validation.ts).
  [
    /^app-gate: .* cards? short of the /,
    'the save gate sizes a partner pair as one commander (deck-validation.ts validateGeneratedDeckUnderSize), so it refuses the 98-card pair deck',
  ],
  // Product defect: locks and build-around seeds are seated as must-includes
  // with no format legality check.
  [
    /^(app-gate: .*Not legal in|legality: )/,
    'a locked or build-around card illegal in the format is seated, so the app refuses the deck',
  ],
  // Product defect: the basics the land generator seats are never checked
  // against the ban list (landGenerator.ts basics loop, landTopUp.ts addBasicLands).
  [/^banned: Forest/, 'a banned basic (Forest) is seated anyway, undisclosed'],
  // Product defect: deckGenerator.ts must-include loop lists them as "no free
  // copy in your collection", and a later phase seats them.
  [
    /^report-consistency: the skip note lists/,
    'a must-include the skip note calls unowned is seated anyway',
  ],
  // Product defect, cause not traced.
  [/^game-changers: /, 'a Game Changer seated over a 0 limit (PDH partner pair, available only)'],
  // Product defect (R4): the owned-only build widens its pool from a similar
  // commander (dataAcquisition.ts applyOwnedSimilarPool) and the widened page is
  // cached (populateGenerationCachePhase); the cache key holds no collection
  // strategy, so the next any-card build reuses the owned-only pool.
  [/^MR2 /, "a warm cache seats the previous owned-only build's widened pool"],
];

const PINNED: Array<[string, string[]]> = [
  [
    'colorless collection=exclude bracket=2 budget=100 gc=none rarity=uncommon salt=3 combos=3 brew=0 tempo=midrange lands=max arena=on locks=3 buildAround=12 partner=pair themes=1 permanents=on banList=preset',
    ["app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N)."],
  ],
  [
    'brawl collection=prefer ignoreOwned=rarity bracket=5 budget=0 gc=0 rarity=common salt=0 combos=0 tempo=balanced lands=max bans=withBasic locks=3 partner=pair themes=1 budgetOption=expensive permanents=on banList=preset search=on',
    [
      "app-gate: Couldn't build a legal deck. Brawl: N card short of the Brawl size (N).",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'simic collection=prefer ignoreOwned=rarity bracket=1 rarity=common salt=3 brew=0 arena=on tiny=on must=some locks=3 buildAround=12 mana=on partner=pair budgetOption=expensive search=on',
    ["app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N)."],
  ],
  [
    'colorless brawl collection=full ignoreOwned=budget bracket=1 budget=25 price=1 gc=0 rarity=rare combos=2 lands=max tiny=on bans=withBasic locks=3 buildAround=12 partner=pair themes=1 budgetOption=budget permanents=on temp=some banList=preset',
    ["app-gate: Couldn't build a legal deck. Brawl: N card short of the Brawl size (N)."],
  ],
  [
    'collection=full ignoreOwned=budget bracket=5 gc=0 salt=0 combos=3 brew=0 tempo=late-game arena=on tiny=on locks=3 buildAround=12 partner=pair themes=1 permanents=on temp=some banList=preset search=on',
    ["app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N)."],
  ],
  [
    'simic collection=partial ignoreOwned=budget bracket=3 budget=100 gc=1 salt=3 brew=0 tempo=late-game lands=max bans=withBasic buildAround=12 mana=on themes=1 permanents=on banList=preset',
    ['banned: Forest is banned (Nx in deck)'],
  ],
  [
    'simic brawl collection=partial ignoreOwned=budget bracket=1 budget=25 price=1 combos=3 brew=1 tempo=fast-tempo lands=min bans=withBasic locks=3 buildAround=1 mana=on partner=pair budgetOption=expensive permanents=on banList=preset search=on',
    [
      "app-gate: Couldn't build a legal deck. Creature_20: Not legal in Brawl. (+N more)",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'simic collection=full ignoreOwned=rarity bracket=4 price=1 gc=1 rarity=rare salt=1 brew=0 tempo=aggressive-early lands=min arena=on locks=3 buildAround=12 mana=on partner=pair budgetOption=budget search=on',
    ["app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N)."],
  ],
  [
    'brawl collection=full ignoreOwned=rarity bracket=4 budget=25 price=5 gc=1 rarity=common salt=1 combos=3 brew=1 tempo=aggressive-early tiny=on must=some bans=withBasic themes=2 permanents=on temp=some',
    ['banned: Forest is banned (Nx in deck)'],
  ],
  [
    'collection=available ignoreOwned=budget bracket=5 budget=0 price=1 gc=1 rarity=uncommon salt=3 brew=0.75 tempo=midrange lands=min bans=withBasic mana=on permanents=on temp=some banList=preset search=on',
    ['banned: Forest is banned (Nx in deck)'],
  ],
  [
    'simic collection=partial ignoreOwned=rarity bracket=5 budget=0 price=5 gc=none rarity=uncommon salt=3 combos=2 tempo=fast-tempo lands=min arena=on tiny=on must=some bans=withBasic locks=3 buildAround=12 partner=pair themes=2 permanents=on search=on',
    [
      "app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N).",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'colorless brawl collection=available ignoreOwned=rarity bracket=5 budget=100 price=5 gc=0 rarity=rare salt=1 combos=0 brew=0 tempo=midrange lands=max arena=on tiny=on bans=withBasic buildAround=1 partner=pair themes=1 budgetOption=expensive permanents=on banList=preset search=on',
    ["app-gate: Couldn't build a legal deck. Brawl: N card short of the Brawl size (N)."],
  ],
  [
    'simic paupercommander collection=partial bracket=4 budget=100 price=5 gc=0 rarity=common combos=0 brew=1 tempo=midrange tiny=on must=some bans=withBasic locks=3 mana=on partner=pair search=on',
    [
      "app-gate: Couldn't build a legal deck. Pauper Commander: N card short of the Pauper Commander size (N).",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'simic collection=prefer ignoreOwned=rarity bracket=3 budget=25 price=1 rarity=rare salt=3 combos=3 brew=0.75 tempo=midrange tiny=on buildAround=12 mana=on partner=pair budgetOption=expensive temp=some banList=preset search=on',
    ["app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N)."],
  ],
  [
    'simic paupercommander collection=available ignoreOwned=budget bracket=2 budget=100 gc=0 rarity=common salt=1 combos=0 brew=1 tempo=fast-tempo lands=min arena=on must=some bans=withBasic locks=3 mana=on budgetOption=expensive',
    [
      'banned: Forest is banned (Nx in deck)',
      'report-consistency: the skip note lists Relic_5, but it is seated',
    ],
  ],
  [
    'collection=partial ignoreOwned=rarity bracket=3 combos=2 brew=0.75 lands=min arena=on tiny=on bans=withBasic locks=3 partner=pair budgetOption=budget temp=some banList=preset',
    [
      "app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N).",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'fuzz(seed 20261213): colorless collection=full bracket=5 rarity=common salt=1 combos=2 brew=0.75 tempo=late-game lands=max bans=withBasic buildAround=12 mana=on partner=pair budgetOption=budget temp=some',
    ["app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N)."],
  ],
  [
    'paupercommander collection=partial ignoreOwned=rarity bracket=2 budget=25 price=5 gc=0 salt=0 combos=0 brew=0 lands=max tiny=on bans=withBasic buildAround=12 mana=on budgetOption=budget permanents=on temp=some banList=preset search=on',
    [
      "app-gate: Couldn't build a legal deck. Relic_27: Not legal in Pauper Commander.",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'brawl collection=exclude bracket=3 price=5 gc=0 rarity=rare salt=1 brew=0.75 tempo=fast-tempo arena=on bans=withBasic buildAround=12 partner=pair themes=1 budgetOption=expensive permanents=on temp=some banList=preset search=on',
    [
      "app-gate: Couldn't build a legal deck. Brawl: N card short of the Brawl size (N).",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'simic paupercommander collection=exclude budget=25 price=5 gc=1 rarity=rare salt=3 combos=0 brew=1 tempo=late-game lands=min arena=on bans=withBasic partner=pair themes=1 budgetOption=expensive banList=preset search=on',
    [
      "app-gate: Couldn't build a legal deck. Pauper Commander: N card short of the Pauper Commander size (N).",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'collection=full ignoreOwned=rarity price=5 rarity=common salt=3 combos=0 brew=0 tempo=fast-tempo lands=max arena=on bans=withBasic buildAround=1 mana=on partner=pair permanents=on banList=preset search=on',
    [
      "app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N).",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'simic brawl collection=full ignoreOwned=budget budget=100 gc=1 rarity=uncommon salt=1 combos=0 brew=1 tempo=midrange arena=on tiny=on must=some bans=withBasic buildAround=12 partner=pair budgetOption=expensive',
    [
      "app-gate: Couldn't build a legal deck. Brawl: N card short of the Brawl size (N).",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'fuzz(seed 20261213): brawl collection=exclude price=5 gc=none salt=3 combos=0 brew=1 tempo=balanced arena=on must=some bans=withBasic locks=3 partner=pair budgetOption=budget permanents=on banList=preset',
    [
      "app-gate: Couldn't build a legal deck. Creature_20: Not legal in Brawl. (+N more)",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'paupercommander collection=exclude bracket=4 budget=100 price=1 gc=none rarity=common salt=0 combos=0 brew=0.75 tempo=balanced lands=min must=some bans=withBasic locks=3 buildAround=12 mana=on budgetOption=budget permanents=on',
    ['banned: Forest is banned (Nx in deck)'],
  ],
  [
    'paupercommander collection=exclude bracket=1 budget=0 price=1 gc=none rarity=uncommon salt=0 combos=3 tiny=on bans=withBasic locks=3 themes=1 budgetOption=budget temp=some banList=preset search=on',
    ['banned: Forest is banned (Nx in deck)'],
  ],
  [
    'colorless collection=available ignoreOwned=rarity budget=25 gc=none brew=0.75 tempo=late-game lands=max arena=on must=some bans=withBasic locks=3 buildAround=12 partner=pair themes=2 budgetOption=expensive banList=preset search=on',
    ["app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N)."],
  ],
  [
    'simic price=1 gc=0 rarity=common salt=0 combos=3 tempo=midrange lands=min arena=on tiny=on must=some bans=withBasic locks=3 buildAround=12 mana=on themes=2 budgetOption=budget temp=some banList=preset search=on',
    ['banned: Forest is banned (Nx in deck)'],
  ],
  [
    'brawl collection=prefer ignoreOwned=budget bracket=4 budget=100 price=5 gc=1 brew=1 tempo=late-game bans=withBasic buildAround=12 partner=pair themes=2 permanents=on temp=some search=on',
    [
      "app-gate: Couldn't build a legal deck. Creature_28: Not legal in Brawl. (+N more)",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'simic collection=full bracket=3 budget=0 price=5 gc=none salt=3 combos=0 brew=0.75 tempo=aggressive-early lands=max arena=on must=some bans=withBasic locks=3 themes=2 budgetOption=expensive temp=some search=on',
    ['banned: Forest is banned (Nx in deck)'],
  ],
  [
    'fuzz(seed 20261213): simic brawl bracket=4 budget=25 combos=0 brew=1 tempo=aggressive-early lands=min arena=on tiny=on locks=3 buildAround=12 mana=on partner=pair budgetOption=expensive temp=some banList=preset search=on',
    [
      "app-gate: Couldn't build a legal deck. Relic_20: Not legal in Brawl. (+N more)",
      'legality: Relic_20 is brawl=not_legal (forced pick, undisclosed)',
    ],
  ],
  [
    'colorless brawl collection=prefer ignoreOwned=rarity bracket=2 price=5 gc=none rarity=uncommon combos=2 brew=1 tempo=aggressive-early lands=min must=some bans=withBasic locks=3 buildAround=12 partner=pair budgetOption=expensive',
    ["app-gate: Couldn't build a legal deck. Brawl: N card short of the Brawl size (N)."],
  ],
  [
    'simic paupercommander bracket=2 price=5 gc=1 rarity=uncommon salt=0 combos=2 tempo=aggressive-early lands=min arena=on tiny=on must=some locks=3 mana=on partner=pair themes=2',
    [
      "app-gate: Couldn't build a legal deck. Pauper Commander: N card short of the Pauper Commander size (N).",
    ],
  ],
  [
    'simic collection=prefer bracket=2 rarity=common salt=1 combos=3 brew=1 tempo=fast-tempo tiny=on must=some bans=withBasic buildAround=1 mana=on budgetOption=expensive permanents=on temp=some',
    ['banned: Forest is banned (Nx in deck)'],
  ],
  [
    'fuzz(seed 20261213): colorless paupercommander bracket=3 budget=0 price=1 salt=0 combos=3 brew=0 tempo=late-game lands=min must=some bans=withBasic partner=pair budgetOption=expensive temp=some banList=preset',
    [
      "app-gate: Couldn't build a legal deck. Pauper Commander: N card short of the Pauper Commander size (N).",
    ],
  ],
  [
    'simic paupercommander budget=100 price=5 gc=none rarity=rare salt=1 combos=2 brew=0.75 bans=withBasic buildAround=1 partner=pair themes=2 permanents=on banList=preset search=on',
    [
      "app-gate: Couldn't build a legal deck. Pauper Commander: N card short of the Pauper Commander size (N).",
      'banned: Forest is banned (Nx in deck)',
    ],
  ],
  [
    'simic brawl collection=available bracket=3 price=1 gc=0 rarity=common salt=0 combos=2 tempo=late-game tiny=on locks=3 buildAround=1 mana=on partner=pair temp=some search=on',
    ["app-gate: Couldn't build a legal deck. Brawl: N card short of the Brawl size (N)."],
  ],
  [
    'simic collection=prefer bracket=1 budget=100 price=1 gc=1 salt=1 combos=0 brew=1 tempo=balanced lands=max tiny=on bans=withBasic themes=1 search=on',
    ['banned: Forest is banned (Nx in deck)'],
  ],
  [
    'colorless bracket=4 budget=100 price=1 salt=3 tempo=fast-tempo tiny=on must=some partner=pair themes=1 budgetOption=budget permanents=on temp=some banList=preset',
    ["app-gate: Couldn't build a legal deck. Commander: N card short of the Commander size (N)."],
  ],
  [
    'simic paupercommander collection=exclude bracket=5 budget=25 price=5 gc=0 rarity=common salt=0 combos=0 brew=0.75 tempo=aggressive-early lands=max tiny=on locks=3 mana=on partner=pair budgetOption=budget permanents=on temp=some search=on',
    [
      "app-gate: Couldn't build a legal deck. Pauper Commander: N card short of the Pauper Commander size (N).",
    ],
  ],
  [
    'simic paupercommander collection=available ignoreOwned=budget bracket=3 price=1 gc=0 rarity=uncommon salt=1 combos=2 brew=0 tempo=balanced tiny=on bans=withBasic locks=3 partner=pair budgetOption=expensive banList=preset search=on',
    [
      "app-gate: Couldn't build a legal deck. Pauper Commander: N card short of the Pauper Commander size (N).",
      'banned: Forest is banned (Nx in deck)',
      'game-changers: N Game Changers > limit N: Creature_1',
    ],
  ],
];

const MR: Array<[string, string]> = [
  [
    'MR2 available only, then any card',
    'creatures: Kin_13, Kin_14, Kin_19, Kin_20, Kin_25, Kin_26, Kin_8, Thin_1, Thin_2, Thin_7, Thin_8\ncreatures: Thin_1',
  ],
  [
    'MR2 owned-only (widened from a similar commander), then any card',
    'creatures: Kin_13, Kin_14, Kin_19, Kin_20, Kin_25, Kin_26, Kin_8, Thin_1, Thin_2, Thin_7, Thin_8\ncreatures: Thin_1',
  ],
];

const whyOf = (key: string) => WHY.find(([re]) => re.test(key))?.[1] ?? 'unclassified';
const why = (keys: string[]) => [...new Set(keys.map(whyOf))].join('; ');

export const KNOWN_PAIRWISE: KnownFailures = Object.fromEntries(
  PINNED.map(([row, keys]) => [row, { keys, why: why(keys) }])
);

/** Metamorphic relations that fail today, by test name: the first difference, and why. */
export const KNOWN_MR: Record<string, { diff: string; why: string }> = Object.fromEntries(
  MR.map(([name, diff]) => [name, { diff, why: whyOf(name) }])
);
