// What the pairwise generation matrix (deckGenerator.pairwise.test-matrix.ts)
// finds on main today, pinned so CI stays green while each one waits for its
// fix. A pinned check must STILL fire: a fix that clears one fails the matrix
// until its entry here is deleted. Refresh with DECKGEN_MATRIX_RECORD (see the
// matrix's header): the rows below are that file's rows with HARD findings.
import type { InvariantCheck } from '../deckInvariants';
import type { KnownFailures } from '../deckGenerator.matrixSupport.test-matrix';

/** Why each check fires on this universe, by check. */
const WHY: Partial<Record<InvariantCheck, string>> = {
  // The fixture pool is thin, and a row's caps (rarity, price, budget, Arena,
  // collection) leave too few spells. The generator pads with basics
  // (landTopUp.ts runLastResortLandFill and the land-squeeze reconcile) and
  // says so in its pool-exhaustion note (E529), so the count lands far
  // outside the format's range. Every pinned row carries that note.
  'land-range': 'basic padding past the range after the pool ran dry, disclosed by the E529 note',
  // The ban list holds Forest. The basics the land generator seats are never
  // checked against the ban list, and no note says so (landGenerator.ts
  // basics loop; landTopUp.ts addBasicLands).
  banned: 'a banned basic (Forest) is seated anyway, undisclosed',
  // Locked cards are seated without a format legality check: the gate names
  // Creature_20 (not Brawl-legal) and Relic_20 (not Brawl- or PDH-legal), and
  // the app's save gate refuses the decks that hold them.
  'app-gate': 'a locked card illegal in the format is seated, so the app refuses the deck',
  // collection=available in PDH: must-includes Creature_10 and Relic_5 are
  // listed as "no free copy in your collection" (deckGenerator.ts must-include
  // loop) and then seated by a later phase.
  'report-consistency': 'a must-include the skip note calls unowned is seated anyway',
};

const PINNED: Array<[string, InvariantCheck[]]> = [
  [
    'colorless paupercommander collection=full ignoreOwned=rarity bracket=3 budget=0 price=1 gc=0 rarity=rare brew=1 lands=min tiny=on must=some bans=withBasic locks=3 mana=on',
    ['land-range'],
  ],
  [
    'paupercommander collection=available ignoreOwned=rarity bracket=1 price=5 rarity=uncommon combos=0 brew=1 tempo=late-game lands=max arena=on must=some locks=3',
    ['report-consistency'],
  ],
  [
    'brawl collection=available ignoreOwned=rarity bracket=5 budget=25 price=5 gc=1 rarity=common salt=0 combos=0 brew=0 tempo=fast-tempo lands=max bans=withBasic buildAround=12 mana=on',
    ['land-range', 'banned'],
  ],
  [
    'simic brawl bracket=3 budget=25 gc=0 rarity=rare salt=0 combos=0 brew=0.75 lands=max arena=on tiny=on must=some locks=3 buildAround=1',
    ['land-range'],
  ],
  [
    'simic collection=available ignoreOwned=rarity budget=0 price=1 rarity=common salt=0 combos=2 brew=1 tempo=fast-tempo arena=on tiny=on must=some buildAround=1',
    ['land-range'],
  ],
  [
    'simic collection=full ignoreOwned=rarity bracket=1 budget=0 price=1 gc=none salt=0 combos=0 brew=0.75 tempo=balanced lands=min arena=on tiny=on bans=withBasic locks=3',
    ['land-range', 'banned'],
  ],
  [
    'simic brawl collection=full ignoreOwned=rarity bracket=2 budget=25 rarity=uncommon salt=3 combos=3 brew=0 tempo=aggressive-early lands=max arena=on tiny=on must=some',
    ['land-range'],
  ],
  [
    'brawl collection=partial bracket=3 budget=100 price=5 gc=none rarity=rare salt=3 combos=3 brew=0 tempo=late-game tiny=on bans=withBasic locks=3 buildAround=12',
    ['banned'],
  ],
  [
    'brawl bracket=1 budget=0 price=1 gc=1 rarity=common salt=1 combos=3 brew=0 tempo=midrange buildAround=12 mana=on',
    ['land-range'],
  ],
  [
    'colorless bracket=5 budget=25 price=5 gc=none rarity=uncommon salt=1 combos=2 brew=1 tempo=balanced lands=min tiny=on must=some bans=withBasic mana=on',
    ['land-range'],
  ],
  [
    'paupercommander collection=exclude bracket=3 budget=0 price=5 gc=1 rarity=uncommon salt=0 combos=3 brew=0 tempo=balanced lands=max arena=on must=some locks=3 buildAround=1',
    ['land-range'],
  ],
  [
    'colorless brawl bracket=2 budget=100 price=1 gc=none rarity=rare salt=1 combos=3 tempo=fast-tempo lands=min arena=on tiny=on must=some bans=withBasic buildAround=1 mana=on',
    ['land-range'],
  ],
  [
    'collection=exclude bracket=1 budget=25 price=5 rarity=rare combos=2 brew=0 tempo=midrange lands=min tiny=on must=some bans=withBasic buildAround=1',
    ['land-range', 'banned'],
  ],
  [
    'colorless paupercommander collection=partial ignoreOwned=rarity bracket=4 budget=25 price=5 rarity=uncommon salt=1 combos=0 brew=0.75 lands=min must=some bans=withBasic mana=on',
    ['land-range'],
  ],
  [
    'colorless collection=partial bracket=1 budget=100 price=1 gc=0 rarity=uncommon lands=min arena=on tiny=on must=some locks=3 buildAround=1',
    ['land-range'],
  ],
  [
    'simic collection=available ignoreOwned=rarity bracket=3 budget=100 price=5 gc=1 rarity=common salt=0 brew=0 tempo=aggressive-early bans=withBasic locks=3 buildAround=12',
    ['land-range', 'banned'],
  ],
  [
    'simic bracket=5 budget=100 price=1 gc=0 combos=2 lands=min bans=withBasic buildAround=1 mana=on',
    ['land-range', 'banned'],
  ],
  [
    'fuzz(seed 20261213): brawl collection=exclude price=5 gc=none salt=3 combos=0 brew=1 tempo=balanced arena=on must=some bans=withBasic locks=3',
    ['land-range', 'banned', 'app-gate'],
  ],
  [
    'simic brawl collection=available bracket=3 price=5 rarity=uncommon tempo=fast-tempo lands=max tiny=on bans=withBasic locks=3 buildAround=1',
    ['land-range', 'banned'],
  ],
  [
    'fuzz(seed 20261213): colorless paupercommander collection=available bracket=5 budget=25 price=1 gc=1 salt=3 brew=0.75 tempo=midrange lands=max arena=on locks=3 buildAround=1 mana=on',
    ['land-range', 'app-gate'],
  ],
  [
    'colorless brawl collection=prefer ignoreOwned=budget bracket=4 budget=100 price=5 gc=1 rarity=common combos=2 brew=0 tempo=balanced lands=max arena=on tiny=on must=some locks=3 buildAround=12',
    ['land-range'],
  ],
  [
    'collection=full ignoreOwned=budget bracket=2 budget=100 price=5 gc=0 rarity=rare salt=1 combos=2 tempo=aggressive-early bans=withBasic buildAround=12 mana=on',
    ['land-range', 'banned'],
  ],
  [
    'brawl collection=partial ignoreOwned=rarity bracket=4 budget=100 price=1 gc=none rarity=uncommon salt=0 tempo=midrange lands=max must=some bans=withBasic buildAround=12 mana=on',
    ['land-range', 'banned'],
  ],
  [
    'colorless collection=available ignoreOwned=budget bracket=3 budget=100 price=5 salt=1 combos=3 must=some bans=withBasic buildAround=12 mana=on',
    ['land-range'],
  ],
  [
    'colorless paupercommander collection=full bracket=4 gc=1 rarity=rare salt=3 combos=0 brew=1 tempo=midrange lands=min arena=on must=some locks=3 buildAround=1 mana=on',
    ['land-range', 'report-consistency'],
  ],
  [
    'colorless brawl collection=available ignoreOwned=rarity bracket=4 budget=0 gc=none rarity=common salt=1 combos=3 tempo=balanced must=some bans=withBasic locks=3 mana=on',
    ['land-range'],
  ],
  [
    'simic collection=partial bracket=5 budget=0 price=5 gc=1 salt=1 brew=0 tempo=midrange lands=min arena=on tiny=on must=some locks=3 buildAround=1 mana=on',
    ['land-range'],
  ],
  [
    'colorless paupercommander collection=partial bracket=2 budget=25 price=5 rarity=uncommon combos=2 brew=0 tempo=balanced must=some locks=3 buildAround=1 mana=on',
    ['land-range'],
  ],
  [
    'simic paupercommander collection=exclude budget=25 price=5 gc=0 rarity=common salt=0 combos=2 brew=0.75 tempo=midrange lands=min locks=3 buildAround=1 mana=on',
    ['land-range'],
  ],
  [
    'brawl collection=available ignoreOwned=budget bracket=4 price=1 gc=0 combos=2 tempo=aggressive-early arena=on tiny=on bans=withBasic buildAround=1',
    ['land-range', 'banned'],
  ],
  [
    'paupercommander collection=prefer ignoreOwned=budget bracket=5 gc=0 rarity=rare salt=3 brew=0 tempo=balanced bans=withBasic locks=3 buildAround=1',
    ['banned'],
  ],
  [
    'fuzz(seed 20261213): collection=full budget=100 gc=1 rarity=uncommon salt=3 combos=2 brew=0 tempo=aggressive-early lands=max must=some locks=3 buildAround=12 mana=on',
    ['land-range'],
  ],
  [
    'colorless paupercommander collection=partial ignoreOwned=budget bracket=2 budget=0 gc=1 rarity=common combos=0 brew=1 tempo=aggressive-early lands=min arena=on must=some buildAround=1',
    ['land-range'],
  ],
  [
    'simic paupercommander collection=partial ignoreOwned=budget bracket=1 price=1 gc=0 rarity=uncommon salt=0 combos=3 tempo=fast-tempo lands=max arena=on tiny=on locks=3 mana=on',
    ['land-range'],
  ],
  [
    'collection=full ignoreOwned=rarity bracket=5 budget=100 gc=0 rarity=common salt=0 combos=3 brew=0.75 tempo=late-game lands=min arena=on bans=withBasic',
    ['land-range', 'banned'],
  ],
  [
    'simic brawl collection=prefer ignoreOwned=rarity bracket=3 budget=0 price=1 rarity=rare salt=0 combos=3 brew=0.75 tempo=midrange lands=max arena=on tiny=on must=some locks=3 buildAround=12',
    ['land-range'],
  ],
  [
    'simic paupercommander collection=partial bracket=1 price=1 gc=none rarity=rare salt=1 combos=2 brew=0.75 tempo=aggressive-early lands=min arena=on tiny=on must=some bans=withBasic buildAround=1',
    ['land-range', 'banned'],
  ],
  [
    'collection=partial ignoreOwned=rarity bracket=5 budget=25 price=1 salt=3 combos=0 tempo=aggressive-early arena=on tiny=on bans=withBasic buildAround=12',
    ['land-range', 'banned'],
  ],
  [
    'fuzz(seed 20261213): colorless collection=partial ignoreOwned=budget bracket=1 budget=100 gc=none rarity=uncommon salt=3 tempo=balanced lands=max must=some locks=3',
    ['land-range'],
  ],
  [
    'colorless bracket=1 budget=0 rarity=uncommon salt=3 tempo=late-game bans=withBasic buildAround=1 mana=on',
    ['land-range'],
  ],
  [
    'colorless paupercommander bracket=4 budget=25 gc=none combos=3 brew=0.75 tempo=fast-tempo tiny=on bans=withBasic',
    ['land-range'],
  ],
  [
    'colorless collection=prefer ignoreOwned=budget budget=25 price=1 gc=1 rarity=common salt=0 combos=0 tempo=late-game lands=min arena=on tiny=on bans=withBasic locks=3',
    ['land-range'],
  ],
  [
    'colorless brawl collection=exclude bracket=5 budget=100 price=1 rarity=rare tempo=fast-tempo lands=min arena=on tiny=on must=some locks=3 mana=on',
    ['land-range'],
  ],
  [
    'collection=exclude bracket=2 price=1 gc=none salt=3 combos=3 tempo=aggressive-early arena=on tiny=on must=some locks=3 buildAround=1',
    ['land-range'],
  ],
  [
    'simic collection=prefer budget=0 price=5 gc=none rarity=uncommon combos=3 brew=0 lands=max arena=on tiny=on must=some bans=withBasic locks=3',
    ['land-range', 'banned'],
  ],
  [
    'simic brawl collection=prefer ignoreOwned=budget price=1 gc=none salt=1 combos=3 brew=1 tempo=balanced lands=min bans=withBasic buildAround=12 mana=on',
    ['banned', 'app-gate'],
  ],
  [
    'paupercommander collection=exclude bracket=3 gc=1 rarity=common salt=3 combos=2 brew=0.75 lands=min buildAround=12 mana=on',
    ['land-range'],
  ],
  [
    'colorless brawl price=5 gc=none combos=0 brew=0.75 tempo=aggressive-early bans=withBasic locks=3 buildAround=1 mana=on',
    ['app-gate'],
  ],
  [
    'simic collection=exclude bracket=4 budget=100 price=5 gc=0 salt=1 combos=0 brew=1 tempo=late-game lands=max arena=on must=some bans=withBasic locks=3 buildAround=1 mana=on',
    ['land-range', 'banned'],
  ],
  [
    'brawl collection=available budget=25 price=5 gc=0 rarity=rare salt=3 brew=0.75 tempo=midrange lands=min tiny=on must=some bans=withBasic locks=3',
    ['land-range', 'banned'],
  ],
  [
    'colorless collection=prefer ignoreOwned=rarity bracket=2 price=5 rarity=common salt=0 brew=0.75 tempo=aggressive-early tiny=on must=some bans=withBasic buildAround=12',
    ['land-range'],
  ],
  [
    'simic brawl collection=full ignoreOwned=budget budget=100 price=5 rarity=rare salt=3 combos=2 brew=0.75 tempo=fast-tempo must=some bans=withBasic locks=3 buildAround=12 mana=on',
    ['banned'],
  ],
  [
    'simic paupercommander collection=available ignoreOwned=rarity bracket=2 budget=25 price=5 gc=1 rarity=uncommon salt=0 combos=3 brew=0.75 tempo=midrange arena=on tiny=on must=some bans=withBasic mana=on',
    ['land-range', 'banned'],
  ],
  [
    'colorless collection=available ignoreOwned=rarity bracket=2 budget=25 gc=0 rarity=common salt=3 combos=2 brew=0 tempo=late-game lands=max tiny=on must=some bans=withBasic locks=3 buildAround=1',
    ['land-range'],
  ],
  [
    'fuzz(seed 20261213): paupercommander collection=prefer ignoreOwned=budget bracket=4 budget=25 price=1 gc=0 rarity=common combos=0 brew=1 tempo=midrange locks=3',
    ['land-range'],
  ],
  [
    'brawl collection=prefer ignoreOwned=budget bracket=2 budget=100 price=5 gc=1 salt=3 combos=2 lands=min tiny=on bans=withBasic locks=3 buildAround=12',
    ['banned', 'app-gate'],
  ],
  [
    'fuzz(seed 20261213): simic collection=partial bracket=1 budget=25 gc=none rarity=uncommon combos=2 brew=0.75 tempo=balanced arena=on tiny=on must=some buildAround=12 mana=on',
    ['land-range'],
  ],
];

export const KNOWN_PAIRWISE: KnownFailures = Object.fromEntries(
  PINNED.map(([row, checks]) => [row, { checks, why: checks.map((c) => WHY[c]).join('; ') }])
);

/** Metamorphic relations (MR1-MR3) that fail today, by test name, with why. None do. */
export const KNOWN_MR: Record<string, string> = {};
