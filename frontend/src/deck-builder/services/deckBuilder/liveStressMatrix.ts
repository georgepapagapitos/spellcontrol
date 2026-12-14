// The LIVE stress matrix (E1141 slice 2): the pairwise covering array and a
// fuzz tail (__fixtures__/pairwise-settings.ts) as rows the live harness
// builds (deckGenerator.live.test.ts, LIVE_GEN_PANEL=matrix) against REAL
// commanders and live EDHREC/Scryfall data.
//
// The offline matrix (deckGenerator.pairwise.test-matrix.ts) maps a row onto a
// fixture universe of invented cards. Here every abstract setting becomes the
// concrete input the app would send:
//
//   commander  the row's class (mono, multicolor, colorless) and format pick a
//              real commander, rotating by row index so the panel spans mono to
//              five colors; Brawl and PDH rows get a commander legal there.
//   partner    a real pair (Partner, Partner with, a Background, a Doctor and
//              companion). No colorless pair exists, so a colorless pair row
//              builds the Doctor pair. Brawl and PDH rows have no pair to give,
//              so they build the single commander and say so in `matrixRow`
//              ("nominal: ..."), as a PDH row with themes does: those pairwise
//              pairs are covered in name only, and the run's summary counts them.
//   themes     the commander's top EDHREC themes (measured 2026-12-14).
//   cards      must-includes, bans, locks, seeds and the temporary lists are
//              real staples: colorless ones every identity can play, one per
//              color the identity has, and one off-color card the generator
//              must refuse and disclose. Disjoint by construction.
//   collection the committed owned-collection fixture; 'exclude' skips it.
//   lands      'default' leaves the counts to the harness, which starts from
//              the commander's EDHREC land averages as the app does.
//
// Every row runs every check deckInvariants.ts has, as any live row does.
import type { Customization } from '@/deck-builder/types';
import { getDeckFormatConfig } from '@/deck-builder/lib/constants/archetypes';
import { coveringArray, fuzzRows, rowName, type Row } from './__fixtures__/pairwise-settings';

/** The live harness's RunSpec fields a matrix row uses. */
export interface LiveMatrixSpec {
  commanderName: string;
  partnerName?: string;
  variant: string;
  /** The abstract row, as rowName prints it, with any substitution noted. */
  matrixRow: string;
  overrides: Partial<Customization>;
  themes: Array<{ name: string; slug: string }>;
  /** Owned cards from the committed collection fixture. */
  collection?: boolean;
  /** 'exclude': the fixture's cards are the ones the build must skip. */
  excludeOwned?: boolean;
  /** 'available': this many free copies of every owned card. */
  availableCopies?: number;
  /** IDENTITY's entry, which the live harness checks against Scryfall. */
  expectedIdentity: string;
}

interface Commander {
  name: string;
  partner?: string;
  themes: Array<{ name: string; slug: string }>;
}

const theme = (name: string, slug: string) => ({ name, slug });
const t = {
  counters: theme('+1/+1 Counters', 'plus-1-plus-1-counters'),
  tokens: theme('Tokens', 'tokens'),
  artifacts: theme('Artifacts', 'artifacts'),
  ramp: theme('Ramp', 'ramp'),
  landsMatter: theme('Lands Matter', 'lands-matter'),
  spellslinger: theme('Spellslinger', 'spellslinger'),
};

/** Commander-format singles by class, rotated by row index. */
const COMMANDER_POOL: Record<Row['commander'], Commander[]> = {
  mono: [
    { name: 'Krenko, Mob Boss', themes: [theme('Goblins', 'goblins'), t.tokens] },
    { name: 'Talrand, Sky Summoner', themes: [t.spellslinger, t.tokens] },
    {
      name: 'Giada, Font of Hope',
      themes: [theme('Angels', 'angels'), theme('Lifegain', 'lifegain')],
    },
    { name: 'Karumonix, the Rat King', themes: [theme('Infect', 'infect'), theme('Rats', 'rats')] },
    { name: 'Kodama of the West Tree', themes: [t.counters, t.ramp] },
  ],
  simic: [
    { name: 'Tatyova, Benthic Druid', themes: [t.landsMatter, theme('Landfall', 'landfall')] },
    {
      name: "Sythis, Harvest's Hand",
      themes: [theme('Enchantress', 'enchantress'), theme('Auras', 'auras')],
    },
    {
      name: 'Meren of Clan Nel Toth',
      themes: [theme('Reanimator', 'reanimator'), theme('Aristocrats', 'aristocrats')],
    },
    {
      name: "Yuriko, the Tiger's Shadow",
      themes: [theme('Ninjutsu', 'ninjutsu'), theme('Ninjas', 'ninjas')],
    },
    { name: 'Isshin, Two Heavens as One', themes: [theme('Aggro', 'aggro'), t.tokens] },
    { name: "Atraxa, Praetors' Voice", themes: [theme('Infect', 'infect'), t.counters] },
    { name: 'The Ur-Dragon', themes: [theme('Dragons', 'dragons'), theme('Flying', 'flying')] },
  ],
  colorless: [
    { name: 'Kozilek, the Great Distortion', themes: [theme('Eldrazi', 'eldrazi'), t.artifacts] },
    { name: 'Karn, Legacy Reforged', themes: [t.artifacts, t.ramp] },
  ],
};

/** Commander-format pairs by the class of the row that asks for one. */
const PAIR_POOL: Record<Row['commander'], Commander[]> = {
  mono: [
    {
      name: 'Wilson, Refined Grizzly',
      partner: 'Raised by Giants',
      themes: [theme('Voltron', 'voltron'), theme('Auras', 'auras')],
    },
  ],
  simic: [
    {
      name: 'Thrasios, Triton Hero',
      partner: 'Tymna the Weaver',
      themes: [theme('Combo', 'combo'), theme('Midrange', 'midrange')],
    },
    {
      name: 'Pir, Imaginative Rascal',
      partner: 'Toothy, Imaginary Friend',
      themes: [t.counters, theme('Card Draw', 'card-draw')],
    },
  ],
  colorless: [
    {
      name: 'The Tenth Doctor',
      partner: 'Rose Tyler',
      themes: [theme('Time Counters', 'time-counters'), theme('Suspend', 'suspend')],
    },
  ],
};

const SYR_KONRAD: Commander = {
  name: 'Syr Konrad, the Grim',
  themes: [theme('Mill', 'mill'), theme('Reanimator', 'reanimator')],
};
const KUTZIL: Commander = {
  name: 'Kutzil, Malamet Exemplar',
  themes: [t.counters, theme('Kaheera Companion', 'kaheera-companion')],
};

/** Brawl: legal on Scryfall's `brawl` list (checked 2026-12-14). */
const BRAWL_POOL: Record<Row['commander'], Commander[]> = {
  mono: [COMMANDER_POOL.mono[2], COMMANDER_POOL.mono[3], SYR_KONRAD, COMMANDER_POOL.mono[1]],
  simic: [
    COMMANDER_POOL.simic[0],
    KUTZIL,
    {
      name: 'Lotho, Corrupt Shirriff',
      themes: [theme('Combo', 'combo'), theme('Lurrus Companion', 'lurrus-companion')],
    },
    { name: 'Niv-Mizzet, Parun', themes: [t.spellslinger, theme('Combo', 'combo')] },
    {
      name: 'Aurelia, the Warleader',
      themes: [theme('Extra Combats', 'extra-combats'), theme('Angels', 'angels')],
    },
  ],
  colorless: [COMMANDER_POOL.colorless[1]],
};

/** PDH: uncommon creatures, so each can lead a Pauper Commander deck. No
 *  uncommon Partner pair exists to give a pair row. */
const PDH_POOL: Record<Row['commander'], Commander[]> = {
  mono: [
    { name: 'Murmuring Mystic', themes: [t.spellslinger, t.tokens] },
    SYR_KONRAD,
    {
      name: 'Danitha Capashen, Paragon',
      themes: [theme('Equipment', 'equipment'), theme('Auras', 'auras')],
    },
    { name: 'Rishkar, Peema Renegade', themes: [t.counters, t.ramp] },
  ],
  simic: [
    COMMANDER_POOL.simic[0],
    {
      name: 'Kardur, Doomscourge',
      themes: [theme('Forced Combat', 'forced-combat'), theme('Group Slug', 'group-slug')],
    },
    KUTZIL,
    { name: 'Balmor, Battlemage Captain', themes: [t.spellslinger, theme('Aggro', 'aggro')] },
    {
      name: 'Honest Rutstein',
      themes: [theme('Reanimator', 'reanimator'), theme('Umori Companion', 'umori-companion')],
    },
  ],
  colorless: [{ name: 'Palladium Myr', themes: [t.artifacts, t.ramp] }],
};

/**
 * Each commander's color identity (a pair's: both cards together), for the
 * card lists below. Checked against Scryfall on 2026-12-14, and on every live
 * run: each row carries it as `expectedIdentity`, and the harness fails a row
 * whose real identity differs, since a wrong entry would pick an "off-color"
 * card the deck may legally play.
 */
export const IDENTITY: Record<string, string> = {
  'Krenko, Mob Boss': 'R',
  'Talrand, Sky Summoner': 'U',
  'Giada, Font of Hope': 'W',
  'Karumonix, the Rat King': 'B',
  'Kodama of the West Tree': 'G',
  'Tatyova, Benthic Druid': 'GU',
  "Sythis, Harvest's Hand": 'GW',
  'Meren of Clan Nel Toth': 'BG',
  "Yuriko, the Tiger's Shadow": 'UB',
  'Isshin, Two Heavens as One': 'RWB',
  "Atraxa, Praetors' Voice": 'WUBG',
  'The Ur-Dragon': 'WUBRG',
  'Kozilek, the Great Distortion': '',
  'Karn, Legacy Reforged': '',
  'Wilson, Refined Grizzly': 'G',
  'Thrasios, Triton Hero': 'WUBG',
  'Pir, Imaginative Rascal': 'GU',
  'The Tenth Doctor': 'WUR', // with Rose Tyler (W): the Doctor is UR
  'Murmuring Mystic': 'U',
  'Palladium Myr': '',
  'Syr Konrad, the Grim': 'B',
  'Kutzil, Malamet Exemplar': 'GW',
  'Lotho, Corrupt Shirriff': 'WB',
  'Niv-Mizzet, Parun': 'UR',
  'Aurelia, the Warleader': 'RW',
  'Danitha Capashen, Paragon': 'W',
  'Rishkar, Peema Renegade': 'G',
  'Kardur, Doomscourge': 'BR',
  'Balmor, Battlemage Captain': 'UR',
  'Honest Rutstein': 'BG',
};

const COLOR_STAPLE: Record<string, string> = {
  W: 'Swords to Plowshares',
  U: 'Counterspell',
  B: 'Feed the Swarm',
  R: 'Chaos Warp',
  G: 'Cultivate',
};
const BASIC: Record<string, string> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
};
/** Off-color picks in the order tried: the first the identity lacks. */
const OFF_COLOR = [
  'Lightning Bolt',
  'Brainstorm',
  'Dark Ritual',
  'Llanowar Elves',
  'Path to Exile',
];
const OFF_COLOR_IDENTITY = ['R', 'U', 'B', 'G', 'W'];

/** Colorless staples, each used by exactly one list. */
const C = {
  must: 'Sol Ring',
  ban: 'Arcane Signet',
  locks: ['Swiftfoot Boots', 'Thought Vessel'],
  oneSeed: 'Skullclamp',
  twelveSeeds: [
    'Lightning Greaves',
    "Wayfarer's Bauble",
    'Burnished Hart',
    'Solemn Simulacrum',
    'Wurmcoil Engine',
    'Chromatic Lantern',
    'Darksteel Ingot',
    'Prismatic Lens',
    'Mind Stone',
    'Fellwar Stone',
    'Everflowing Chalice',
    'Hedron Archive',
  ],
  tempBans: ["Commander's Sphere", 'Coalition Relic'],
  tempMust: ['Expedition Map', 'Mana Vault'],
  preset: ['Ancient Tomb', 'Mox Diamond', 'Chrome Mox'],
};

/** The card lists a row's settings use, for a commander's identity. */
export function cardLists(identity: string) {
  const colors = identity.split('').filter(Boolean);
  const staples = colors.map((c) => COLOR_STAPLE[c]);
  const offIndex = OFF_COLOR_IDENTITY.findIndex((c) => !colors.includes(c));
  return {
    must: [C.must, ...staples.slice(0, 1), ...(offIndex >= 0 ? [OFF_COLOR[offIndex]] : [])],
    bans: [C.ban, ...staples.slice(1, 2), colors.length > 0 ? BASIC[colors[0]] : 'Wastes'],
    locks: [...C.locks, ...staples.slice(2, 3)],
    oneSeed: [C.oneSeed],
    twelveSeeds: C.twelveSeeds,
    tempBans: C.tempBans,
    tempMust: C.tempMust,
    preset: C.preset,
  };
}

/** The pool a row draws from: one per format, class and pair. */
function poolOf(row: Row): Commander[] {
  if (row.format === 'commander')
    return (row.partner === 'pair' ? PAIR_POOL : COMMANDER_POOL)[row.commander];
  return (row.format === 'brawl' ? BRAWL_POOL : PDH_POOL)[row.commander];
}

/** `slot` = how many earlier rows drew from the same pool, so each pool cycles. */
function pickCommander(row: Row, slot: number): { commander: Commander; note: string } {
  const list = poolOf(row);
  if (row.format === 'commander') return { commander: list[slot % list.length], note: '' };
  return {
    commander: list[slot % list.length],
    note: row.partner === 'pair' ? ` (nominal: no ${row.format} pair, single commander)` : '',
  };
}

/** One abstract row as the live harness's row. */
export function liveMatrixSpec(
  row: Row,
  index: number,
  prefix: string,
  slot = index
): LiveMatrixSpec {
  const { commander, note } = pickCommander(row, slot);
  const lists = cardLists(IDENTITY[commander.name]);
  const deckFormat = row.format === 'brawl' ? 60 : 99;
  const config = getDeckFormatConfig(deckFormat);
  const [min, max] = config.landRange;
  const num = (v: string) => (v === 'null' ? null : Number(v));
  const lands: Partial<Customization> =
    row.lands === 'min'
      ? { landCount: min, nonBasicLandCount: 0, landsExplicit: true }
      : row.lands === 'max'
        ? { landCount: max, nonBasicLandCount: max, landsExplicit: true }
        : deckFormat === 60
          ? { landCount: config.defaultLands, nonBasicLandCount: 8 }
          : {};
  const overrides: Partial<Customization> = {
    mtgFormat: row.format,
    deckFormat,
    ...lands,
    collectionMode: row.collection !== 'none',
    ...(row.collection === 'none' ? {} : { collectionStrategy: row.collection }),
    collectionOwnedPercent: row.collection === 'partial' ? 50 : 75,
    ignoreOwnedBudget: row.ignoreOwned === 'budget',
    ignoreOwnedRarity: row.ignoreOwned === 'rarity',
    targetBracket: row.bracket === 'all' ? 'all' : (Number(row.bracket) as 1 | 2 | 3 | 4 | 5),
    deckBudget: num(row.budget),
    maxCardPrice: num(row.price),
    gameChangerLimit:
      row.gc === 'unlimited' || row.gc === 'none' ? row.gc : (Number(row.gc) as number),
    maxRarity: row.rarity === 'null' ? null : row.rarity,
    saltTolerance: Number(row.salt) as 0 | 1 | 2 | 3,
    comboCount: Number(row.combos),
    brewLevel: Number(row.brew),
    tempoAutoDetect: row.tempo === 'auto',
    tempoPacing: row.tempo === 'auto' ? 'balanced' : row.tempo,
    arenaOnly: row.arena === 'on',
    tinyLeaders: row.tiny === 'on',
    mustIncludeCards: row.must === 'some' ? lists.must : [],
    bannedCards: row.bans === 'withBasic' ? lists.bans : [],
    lockedCards: row.locks === '3' ? lists.locks : [],
    buildAroundCards:
      row.buildAround === '1' ? lists.oneSeed : row.buildAround === '12' ? lists.twelveSeeds : [],
    manaPhilosophy:
      row.mana === 'on' ? { reliable: 0.4, greedy: 0.2, spelllands: 0.2, budget: 0.2 } : undefined,
    budgetOption: row.budgetOption,
    permanentsOnly: row.permanents === 'on',
    tempBannedCards: row.temp === 'some' ? lists.tempBans : [],
    tempMustIncludeCards: row.temp === 'some' ? lists.tempMust : [],
    banLists:
      row.banList === 'preset'
        ? [
            {
              id: row.format,
              name: 'Format bans',
              cards: lists.preset,
              isPreset: true,
              enabled: true,
            },
          ]
        : [],
    wholeDeckSearch: row.search === 'on',
  };
  const owned = row.collection !== 'none' && row.collection !== 'exclude';
  return {
    commanderName: commander.name,
    ...(commander.partner ? { partnerName: commander.partner } : {}),
    variant: `${prefix}${String(index).padStart(2, '0')}`,
    // PDH builds from a Scryfall pool (dataSource paupercommander): EDHREC has
    // no PDH data, so a PDH row's themes reach no theme page. The pair is
    // covered only nominally, and the summary says how many rows that is.
    matrixRow: `${rowName(row)}${note}${
      row.format === 'paupercommander' && row.themes !== '0'
        ? ' (nominal: PDH reads no EDHREC theme page)'
        : ''
    }`,
    expectedIdentity: IDENTITY[commander.name],
    overrides,
    themes: commander.themes.slice(0, Number(row.themes)),
    ...(owned ? { collection: true } : {}),
    ...(row.collection === 'exclude' ? { excludeOwned: true } : {}),
    ...(row.collection === 'available' ? { availableCopies: 1 } : {}),
  };
}

/** The weekly run's fuzz tail: 44 rows after the covering array's 50, about 100 builds. */
export const DEFAULT_FUZZ_SEED = 20261214;
export const DEFAULT_FUZZ_ROWS = 44;

/** The covering array, then `fuzzCount` seeded fuzz rows, as live rows. */
export function liveMatrixSpecs(fuzzSeed: number, fuzzCount: number): LiveMatrixSpec[] {
  const drawn = new Map<Commander[], number>();
  const slot = (row: Row) => {
    const n = drawn.get(poolOf(row)) ?? 0;
    drawn.set(poolOf(row), n + 1);
    return n;
  };
  return [
    ...coveringArray().map((row, i) => liveMatrixSpec(row, i, 'pw', slot(row))),
    ...fuzzRows(fuzzSeed, fuzzCount).map((row, i) => {
      const spec = liveMatrixSpec(row, i, 'fz', slot(row));
      return { ...spec, matrixRow: `fuzz(seed ${fuzzSeed}): ${spec.matrixRow}` };
    }),
  ];
}
