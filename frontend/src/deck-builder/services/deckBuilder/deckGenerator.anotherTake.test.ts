// E1116 slice 3: Another take. A regenerate that asks for another take demotes
// the last build's flexible picks (deckGeneration/anotherTake.ts). Offline, in
// two fixture universes: the settings-matrix page rescaled so most cards sit
// under the staple bar, as a real commander page does, and that page with
// Talrand, Sky Summoner's real combo rows and combo records added
// (combo-seeding.fixture.json).
//
// The identity pins at the top were recorded on main before Another take
// existed: with no take asked for, the generator must build the same deck.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest';
import type {
  Customization,
  EDHRECCard,
  EDHRECCombo,
  EDHRECCommanderData,
  ScryfallCard,
} from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';
import {
  FOREST,
  POOL,
  baseContext,
  customization,
  edhrecData,
  mkEC,
  mkSC,
} from './__fixtures__/settings-universe';
import comboFixture from './__fixtures__/combo-seeding.fixture.json';
import { TAKE_SIZE, demotedCards } from './deckGeneration/anotherTake';
import { STAPLE_ROCK_NAMES } from './deckGeneration/phaseStapleManaRocks';
import { TAKE_UNEXPLAINED } from './deckGeneration/takeVerify';
import { logger } from '@/lib/util/logger';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import {
  constrainsToCollection,
  exceedsCmcCap,
  exceedsMaxPrice,
  exceedsMaxRarity,
  notOnArena,
} from './deckFilters';

/** Which fixture universe the mocks serve; set per describe. */
const universe = vi.hoisted(() => ({
  combos: [] as EDHRECCombo[],
  extra: [] as { list: string; row: EDHRECCard }[],
  /** How many "Alt" twins each sub-staple card has (see withAlts). */
  alts: 1,
  /** Real tagger roles (the shipped snapshot cut to Talrand's cards) instead of none. */
  realRoles: false,
}));

vi.mock('@/deck-builder/services/edhrec/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/edhrec/client')>()),
  fetchCommanderData: vi.fn(async () => page()),
  fetchCommanderThemeData: vi.fn(async () => page()),
  fetchPartnerCommanderData: vi.fn(async () => page()),
  fetchPartnerThemeData: vi.fn(async () => page()),
  fetchCommanderCombos: vi.fn(async () => universe.combos),
  fetchCommanderCombosRaw: vi.fn(async () => universe.combos),
  fetchSaltIndex: vi.fn(async () => new Map()),
  fetchAverageDeckMultiCopies: vi.fn(async () => null),
  fetchCardLiftPool: vi.fn(async () => []),
  fetchTagPageData: vi.fn(async () => null),
}));

vi.mock('@/deck-builder/services/scryfall/client', async (orig) => {
  const actual = await orig<typeof import('@/deck-builder/services/scryfall/client')>();
  return {
    ...actual,
    searchCards: vi.fn(async () => ({ data: [] })),
    getCardByName: vi.fn(async (name: string) => lookup(name) ?? FOREST),
    getCardsByNames: vi.fn(async (names: string[]) => {
      const m = new Map<string, ScryfallCard>();
      for (const n of names) {
        const c = lookup(n);
        if (c) m.set(n, c);
      }
      return m;
    }),
    prefetchBasicLands: vi.fn(async () => {}),
    getCachedCard: vi.fn((name: string) => (name === 'Forest' ? FOREST : undefined)),
    getGameChangerNames: vi.fn(async () => new Set<string>()),
    upgradeCardPrintings: vi.fn(async () => {}),
    fetchMultiCopyCardNames: vi.fn(async () => new Map()),
  };
});

/** The curve targets the type passes last read (the cap a `curve` cause claims). */
const curve = vi.hoisted(() => ({ targets: {} as Record<number, number> }));
vi.mock('./curveUtils', async (orig) => {
  const actual = await orig<typeof import('./curveUtils')>();
  return {
    ...actual,
    hasCurveRoom: (
      cmc: number,
      targets: Record<number, number>,
      counts: Record<number, number>
    ) => {
      curve.targets = targets;
      return actual.hasCurveRoom(cmc, targets, counts);
    },
  };
});

/** What the passes that cut with no swap of their own really cut, read off the
 *  deck before and after them, and the cards the dependency gate turned away:
 *  the record a `trim`, `bracketCut` or `support` cause is checked against. */
const phase = vi.hoisted(() => {
  const record = {
    trim: new Set<string>(),
    bracketCut: new Set<string>(),
    unsupported: new Set<string>(),
    evictable: new Set<string>(),
    /** The picks the budget's pace priced out (state.takeBudgetSkips), as a set's size. */
    paceSkips: new Set<string>(),
  };
  const cutBy =
    <A extends unknown[], R>(into: Set<string>, run: (...a: A) => R) =>
    (...a: A): R => {
      const state = a[0] as { categories: Record<string, { name: string }[]> };
      const held = () =>
        new Set(Object.values(state.categories).flatMap((l) => l.map((c) => c.name)));
      const before = held();
      const out = run(...a);
      const after = held();
      for (const n of before) if (!after.has(n)) into.add(n);
      return out;
    };
  return { ...record, record, cutBy };
});
vi.mock('./deckGeneration/phaseSmartTrim', async (orig) => {
  const actual = await orig<typeof import('./deckGeneration/phaseSmartTrim')>();
  return { ...actual, smartTrimPhase: phase.cutBy(phase.trim, actual.smartTrimPhase) };
});
vi.mock('./deckGeneration/phaseBracketConverge', async (orig) => {
  const actual = await orig<typeof import('./deckGeneration/phaseBracketConverge')>();
  return {
    ...actual,
    applyBracketConvergence: phase.cutBy(phase.bracketCut, actual.applyBracketConvergence),
  };
});
vi.mock('./synergyDependency', async (orig) => {
  const actual = await orig<typeof import('./synergyDependency')>();
  return {
    ...actual,
    isUnsupportedSynergyPayoff: (...a: Parameters<typeof actual.isUnsupportedSynergyPayoff>) => {
      const out = actual.isUnsupportedSynergyPayoff(...a);
      if (out) phase.unsupported.add(a[0].name);
      return out;
    },
  };
});
vi.mock('./ownedShareEviction', async (orig) => {
  const actual = await orig<typeof import('./ownedShareEviction')>();
  return {
    ...actual,
    // The owned share's eviction order, weakest unowned card first.
    weakestFirst: <T extends { name: string }>(
      cards: readonly T[],
      inclusionOf: (name: string) => number
    ) => {
      const out = actual.weakestFirst(cards, inclusionOf);
      // The eviction takes the first of these its role check allows, nearly always the first.
      if (out[0]) phase.evictable.add(out[0].name);
      return out;
    },
  };
});
vi.mock('./deckGeneration/takeVerify', async (orig) => {
  const actual = await orig<typeof import('./deckGeneration/takeVerify')>();
  return {
    ...actual,
    verifyTake: (...a: Parameters<typeof actual.verifyTake>) => {
      for (let i = 0; i < a[0].takeBudgetSkips; i++) phase.paceSkips.add(String(i));
      return actual.verifyTake(...a);
    },
  };
});
const clearPhases = () => Object.values(phase.record).forEach((set) => set.clear());

vi.mock('@/deck-builder/services/tagger/client', async (orig) => {
  const actual = await orig<typeof import('@/deck-builder/services/tagger/client')>();
  return {
    ...actual,
    loadTaggerData: vi.fn(async () => {}),
    hasTaggerData: vi.fn(() => universe.realRoles),
    getCardRole: vi.fn((name: string) => (universe.realRoles ? actual.getCardRole(name) : null)),
    getCardSubtype: vi.fn(() => null),
    isTapland: vi.fn(() => false),
    isProtectionPiece: vi.fn(() => false),
    isFreeInteraction: vi.fn(() => false),
    isUntapProducer: vi.fn(() => false),
    isBlinkProducer: vi.fn(() => false),
    isExileProducer: vi.fn(() => false),
    isExtraCombatPiece: vi.fn(() => false),
    isOneSidedWipe: vi.fn(() => false),
    isExtraTurn: vi.fn(() => false),
    getWipeScope: vi.fn(() => ({
      creatures: false,
      artifacts: false,
      enchantments: false,
      planeswalkers: false,
      all: false,
    })),
  };
});

import { generateDeck, clearGenerationCache } from './deckGenerator';

/** The top three of each list stay staples (90, 89, 88); the rest fall to 8-33%. */
const rescale = (c: EDHRECCard): EDHRECCard =>
  c.inclusion >= 88 ? c : { ...c, inclusion: Math.round((c.inclusion - 40) * 0.7) };
/**
 * A real page lists several times more cards than a deck seats; the fixture
 * universe barely covers its type targets. Each sub-staple card gets an
 * "Alt" twin two points under it (same type, cost, rarity and price), so a take
 * has somewhere to go once a price cap or a budget thins the pool.
 */
const ALT = new Map<string, ScryfallCard>();
const withAlts = (list: EDHRECCard[]): EDHRECCard[] =>
  list.flatMap((c) => {
    const row = rescale(c);
    if (row.inclusion >= 40) return [row];
    return [
      row,
      ...Array.from({ length: universe.alts }, (_, i) => {
        const name = `${c.name} Alt${i > 0 ? ` ${i + 1}` : ''}`;
        ALT.set(name, {
          ...POOL.scMap.get(c.name)!,
          id: `id-${name}`,
          oracle_id: `oracle-${name}`,
          name,
        });
        return {
          ...row,
          name,
          sanitized: name,
          inclusion: Math.max(1, row.inclusion - 2 * (i + 1)),
        };
      }),
    ];
  });

/** Talrand's real rows (name, rate, list) as cards of this universe's color. */
const TALRAND = comboFixture.commanders['Talrand, Sky Summoner'];
const TYPE_OF: Record<string, [string, string]> = {
  creatures: ['creatures', 'Creature'],
  instants: ['instants', 'Instant'],
  sorceries: ['sorceries', 'Sorcery'],
  planeswalkers: ['planeswalkers', 'Planeswalker'],
  enchantments: ['enchantments', 'Enchantment'],
};
const EXTRA_CARDS = new Map<string, ScryfallCard>();
const TALRAND_ROWS = Object.entries(
  TALRAND.page as Record<string, { inclusion: number; list: string }>
)
  .filter(([, r]) => r.list !== 'lands')
  .map(([name, r], i) => {
    const [list, type] = TYPE_OF[r.list] ?? ['artifacts', 'Artifact'];
    EXTRA_CARDS.set(name, mkSC(name, type, (i % 5) + 1, i));
    return { list, row: mkEC(name, type, r.inclusion) };
  });
const TALRAND_COMBOS = TALRAND.combos as EDHRECCombo[];

function lookup(name: string): ScryfallCard | undefined {
  const extra = universe.extra.length > 0 ? EXTRA_CARDS.get(name) : undefined;
  return POOL.scMap.get(name) ?? ALT.get(name) ?? extra;
}
function page(): EDHRECCommanderData {
  const base = edhrecData();
  const l = base.cardlists;
  const plus = (list: string) => universe.extra.filter((e) => e.list === list).map((e) => e.row);
  return {
    ...base,
    cardlists: {
      creatures: [...withAlts(l.creatures), ...plus('creatures')],
      instants: [...withAlts(l.instants), ...plus('instants')],
      sorceries: [...withAlts(l.sorceries), ...plus('sorceries')],
      artifacts: [...withAlts(l.artifacts), ...plus('artifacts')],
      enchantments: [...withAlts(l.enchantments), ...plus('enchantments')],
      planeswalkers: [...withAlts(l.planeswalkers), ...plus('planeswalkers')],
      lands: l.lands,
      allNonLand: [...withAlts(l.allNonLand), ...universe.extra.map((e) => e.row)],
    },
  };
}
function useUniverse(name: 'settings' | 'talrand', alts = 1) {
  universe.alts = alts;
  universe.extra = name === 'talrand' ? TALRAND_ROWS : [];
  universe.combos = name === 'talrand' ? TALRAND_COMBOS : [];
}

function ctx(
  overrides: Parameters<typeof customization>[0] = {},
  extra: Partial<GenerationContext> = {}
): GenerationContext {
  return { ...baseContext(), customization: customization(overrides), ...extra };
}

type Deck = Awaited<ReturnType<typeof generateDeck>>;
const all = (deck: Deck) => Object.values(deck.categories).flat();
const names = (deck: Deck) =>
  all(deck)
    .map((c) => c.name)
    .sort();
const digest = (deck: Deck) => createHash('sha1').update(names(deck).join('\n')).digest('hex');
const isLand = (c: ScryfallCard) => /\bLand\b/.test(c.type_line.split(' // ')[0]);
const landCount = (deck: Deck) => all(deck).filter(isLand).length;
/** A build's nonbasic lands: what the app hands a take beside its picks. */
const nonbasicsOf = (deck: Deck) =>
  all(deck)
    .filter((c) => isLand(c) && !c.type_line.includes('Basic'))
    .map((c) => c.name);
/** The take fields the regenerate page sets from a build. */
const takeFrom = (deck: Deck) => ({
  tempDemotedCards: lastBuildOf(deck),
  tempTakeLands: nonbasicsOf(deck),
});

const OWNED = new Set(page().cardlists.allNonLand.map((c) => c.name));
const HALF_OWNED = new Set(
  page()
    .cardlists.allNonLand.filter((_, i) => i % 2 === 0)
    .map((c) => c.name)
);

beforeEach(() => {
  useUniverse('settings');
  clearGenerationCache();
  vi.spyOn(logger, 'warn');
});
// A card that leaves a take with no reason on record fails the test that built it.
afterEach(() => {
  const unexplained = vi
    .mocked(logger.warn)
    .mock.calls.filter(([msg]) => msg === TAKE_UNEXPLAINED)
    .map(([, names]) => names);
  vi.mocked(logger.warn).mockRestore();
  expect(unexplained, 'left a take with no reason on record').toEqual([]);
});

describe('Another take: no take asked for builds the deck main built', () => {
  it('the default build', async () => {
    expect(digest(await generateDeck(ctx()))).toMatchInlineSnapshot(
      `"1c80d4506e28676c089bdee9644540e7ca48bfb1"`
    );
  });

  it('an empty take list is no take', async () => {
    expect(digest(await generateDeck(ctx({ tempDemotedCards: [] })))).toMatchInlineSnapshot(
      `"1c80d4506e28676c089bdee9644540e7ca48bfb1"`
    );
  });

  it('an owned-only build with a budget', async () => {
    const deck = await generateDeck(
      ctx({ collectionMode: true, deckBudget: 150 }, { collectionNames: OWNED })
    );
    expect(digest(deck)).toMatchInlineSnapshot(`"6a88e54d3b55520a00ab9733592cb08779476e5d"`);
  });

  it('a budget build with locked nonbasic lands', async () => {
    // The land budget holds no money for a seated nonbasic only during a take.
    const deck = await generateDeck(
      ctx({ deckBudget: 150, mustIncludeCards: ['Utility Land 5', 'Utility Land 9'] })
    );
    expect(digest(deck) + ' ' + (deck.budgetNote ?? '')).toMatchInlineSnapshot(
      `"612216212e47d569b800c8d64165b6dbf492ec16 Deck totals $147.85. 13 substitutions kept it under your $150 budget."`
    );
  });

  it('a second universe: real combo rows, seeding one combo, on the Staples end', async () => {
    useUniverse('talrand');
    const deck = await generateDeck(ctx({ comboCount: 1, brewLevel: 0 }));
    expect(digest(deck)).toMatchInlineSnapshot(`"e21f884eb736d1cd12479f00fa76e1a27fbe0e16"`);
  });
});

/** What a regenerate passes for a take (lib/deck/another-take): the nonland picks. */
const lastBuildOf = (deck: Deck) =>
  all(deck)
    .filter((c) => !isLand(c))
    .map((c) => c.name);
const inclusionOf = (name: string) =>
  page().cardlists.allNonLand.find((c) => c.name === name)?.inclusion;
/** The take's demotion, worked out from the rule (anotherTake.ts's demotedCards). */
const expectedDemoted = (
  lastBuild: string[],
  kept: string[] = [],
  earlier: string[] = [],
  size?: number
) =>
  new Set(
    demotedCards({
      lastBuild,
      earlier,
      size,
      kept: [...kept, ...STAPLE_ROCK_NAMES],
      commanders: ['Test Commander'],
      inclusionOf,
      landNames: new Set(page().cardlists.lands.map((c) => c.name)),
      combos: universe.combos,
    })
  );

type Settings = Parameters<typeof customization>[0];
/**
 * A take of `first`, built warm (the generation cache holds the page) and cold
 * (a regenerate after a reload), which must agree; returns the warm one.
 */
async function takeOf(first: Deck, settings: Settings, extra: Partial<GenerationContext>) {
  const run = () => generateDeck(ctx({ ...settings, ...takeFrom(first) }, extra));
  clearPhases();
  const warm = await run();
  expect(names(await run())).toEqual(names(warm)); // deterministic
  clearGenerationCache();
  expect(names(await run())).toEqual(names(warm)); // the same on a cold cache
  return warm;
}

/** The words the line uses for each cause, so the prose can be held to the record. */
const PROSE_OF: Record<string, Record<string, RegExp>> = {
  gaveUp: {
    curve: /gave up (its|their) slots?: the new picks filled (its mana value|their mana values)/,
    role: /gave up (its|their) slots?: the new picks filled (its role|their roles)/,
    full: /gave up (its|their) slots?: the deck already had enough cards of/,
    budget: /gave up (its|their) slots?: the new picks spent the budget/,
    bracket: /gave up (its|their) slots?: the new picks reached your bracket's limits/,
    support: /gave up (its|their) slots?: the new picks dropped the cards/,
    quota: /gave up (its|their) slots?: the new picks filled the owned and unowned shares/,
    trim: /gave up (its|their) slots?: the deck ran over its size/,
    bracketCut: /gave up (its|their) slots?: cut to bring the deck down to your bracket/,
    owned: /gave up (its|their) slots?: (an owned card took it|owned cards took them)/,
  },
  stayedOut: {
    ban: /stayed out: (it is|they are) on your ban list/,
    identity: /stayed out: (it is|they are) outside the commander's color identity/,
    collection: /stayed out: (it is|they are) not in your collection/,
    bracket: /stayed out: your bracket's limits keep/,
    settings: /stayed out under these settings/,
    missing: /stayed out: (it|they) could not be loaded/,
    budget: /stayed out: no room in your \S+ budget/,
  },
};

/**
 * What the take's line says of each card it names, read off the structured
 * record the line is built from (`takeReasons`), not parsed back out of the
 * prose: a name with a comma ("Baral, Chief of Compliance") cannot split.
 * `gaveUp` maps a pick to its cause, `stayedOut` a card to why it stayed out
 * (`budget` for the budget). Every name it holds is in the line.
 */
function reasonsOf(take: Deck): { gaveUp: Map<string, string>; stayedOut: Map<string, string> } {
  const gaveUp = new Map<string, string>();
  const stayedOut = new Map<string, string>();
  const note = take.takeNote ?? '';
  for (const [n, why] of Object.entries(take.takeReasons ?? {})) {
    expect(note, `${n} is not in the line`).toContain(n);
    const [kind, key] = why.split(':');
    // A sentence that names the card gives the same cause the record does.
    const prose = PROSE_OF[kind]?.[key];
    expect(prose, `${why} has no prose`).toBeDefined();
    const said = note.split(/(?<=\.) /).filter((x) => x.includes(n));
    expect(
      said.some((x) => prose!.test(x)),
      `${n}: the line's cause is not ${why}`
    ).toBe(true);
    (kind === 'gaveUp' ? gaveUp : stayedOut).set(n, key);
  }
  return { gaveUp, stayedOut };
}
/**
 * Whether the test's own settings keep this card out: the ground truth for a
 * `settings` reason. It judges the card cap, rarity, Arena, mana value, owned-only
 * and a Game Changer limit of none. It cannot judge salt (the universe carries no
 * salt scores, and every variant runs at the default tolerance, which filters
 * nothing) or a numeric Game Changer limit (that depends on the deck, not the
 * card), so it fails on a variant that sets either: add the oracle with it.
 */
function settingKeepsOut(
  card: ScryfallCard,
  settings: NonNullable<Settings>,
  owned?: ReadonlySet<string>
): boolean {
  expect(settings.saltTolerance ?? 2, 'the oracle cannot judge salt').toBeGreaterThanOrEqual(2);
  expect(typeof settings.gameChangerLimit, 'the oracle cannot judge a numeric limit').not.toBe(
    'number'
  );
  const ownedOnly =
    !!settings.collectionMode &&
    constrainsToCollection(settings.collectionStrategy ?? 'full') &&
    !owned?.has(card.name);
  return (
    exceedsMaxPrice(card, settings.maxCardPrice ?? null, 'USD') ||
    exceedsMaxRarity(card, settings.maxRarity ?? null) ||
    notOnArena(card, !!settings.arenaOnly) ||
    exceedsCmcCap(card, settings.tinyLeaders ? 3 : null) ||
    ownedOnly ||
    (settings.gameChangerLimit === 'none' && !!card.isGameChanger)
  );
}
/** At most this many of the last build's picks leave a take without being demoted. */
const NAMED_MAX = 10;

/** The rules a take keeps, checked card by card. */
function expectTakeRules(
  first: Deck,
  take: Deck,
  kept: string[] = [],
  settings: Settings = {},
  owned?: ReadonlySet<string>
) {
  const last = lastBuildOf(first);
  const demoted = expectedDemoted(last, kept);
  // What a take may move at all: the flexible picks, demoted or not.
  const flexible = expectedDemoted(last, kept, [], Infinity);
  const inTake = new Set(names(take));
  const note = take.takeNote ?? '';
  const { gaveUp: named, stayedOut: out } = reasonsOf(take);
  // Staples, locks, build-around cards, lands and whole combos stay: every card
  // at or above the bar in the last build is in the take, unless the line says
  // the budget had no room for it (a kept card gives way last, never silently).
  for (const n of last.filter((n) => (inclusionOf(n) ?? 0) >= 40)) {
    if (inTake.has(n)) continue;
    expect(out.get(n), `staple ${n} left`).toBe('budget');
    expect(settings.deckBudget, `${n}: no budget`).toBeTruthy();
  }
  // Every piece of a combo the last build held whole stays, on the same terms.
  const built = new Set([...names(first), 'Test Commander']);
  for (const combo of universe.combos) {
    const pieces = combo.cards.map((c) => c.name);
    if (!pieces.every((p) => built.has(p))) continue;
    for (const p of pieces)
      if (!inTake.has(p) && p !== 'Test Commander')
        expect(out.get(p), `combo piece ${p} left`).toBe('budget');
  }
  const left = last.filter((n) => !inTake.has(n));
  expect(left.length).toBeGreaterThan(0); // a take is never silently the same deck
  const budgetOut = (n: string) => out.get(n) === 'budget';
  for (const n of left)
    if (!budgetOut(n)) expect(flexible, `${n} left but is not a flexible pick`).toContain(n);
  // Every card that left is demoted, or a recorded swap cut it, or the take's
  // own line names it with the cause a type pass recorded. A card that leaves
  // with none of the three is a reporting gap.
  const cuts = new Set(
    [
      take.coherenceRepairs,
      take.budgetRepairs,
      take.fixupRepairs,
      take.surplusConversions,
      take.flagshipSeatings,
      take.wholeDeckSearchSwaps,
    ].flatMap((list) => (list ?? []).map((r) => r.cut))
  );
  for (const n of left)
    expect(
      demoted.has(n) || cuts.has(n) || named.has(n) || out.has(n),
      `${n} left with no demotion and no reported reason`
    ).toBe(true);
  // Each named card is checked against the decks, not the generator's own
  // record: the cause the line gives is one the two builds show.
  const byName = new Map(all(first).map((c) => [c.name, c]));
  const bucketOf = (m: string) => {
    const c = byName.get(m) ?? lookup(m);
    return c && Math.min(Math.floor(c.cmc), 7);
  };
  // Picks the take set aside (this take's and the ones before it), and the cards a recorded swap added.
  const setAside = new Set([...(take.takeDemoted ?? []), ...demoted]);
  const added = new Set(
    [
      take.coherenceRepairs,
      take.budgetRepairs,
      take.fixupRepairs,
      take.surplusConversions,
      take.flagshipSeatings,
      take.wholeDeckSearchSwaps,
    ].flatMap((list) => (list ?? []).map((r) => r.added))
  );
  // Cards seated in the take that a reported pass then cut.
  const cutOut = new Set([
    ...cuts,
    ...[...named].filter(([, c]) => ['trim', 'bracketCut', 'owned'].includes(c)).map(([m]) => m),
    ...[...out.keys()].filter(budgetOut),
  ]);
  const fresh = all(take).filter((c) => !isLand(c) && !last.includes(c.name));
  const bucket = (c: ScryfallCard) => Math.min(Math.floor(c.cmc), 7);
  const typeOf = (c: ScryfallCard) =>
    /Creature|Instant|Sorcery|Artifact|Enchantment|Planeswalker|Battle/.exec(c.type_line)?.[0];
  for (const [n, cause] of named) {
    expect(flexible, `${n} is not a flexible pick`).toContain(n);
    expect(demoted.has(n), `${n} is demoted`).toBe(false);
    expect(inTake.has(n), `${n} is still in the take`).toBe(false);
    const card = byName.get(n)!;
    // Its mana value filled up: the take holds a new pick there, and the
    // mana value was at its cap (hasCurveRoom: target plus a tenth, at least
    // one): the cards the take holds there plus the ones a reported cut took out.
    if (cause === 'curve') {
      const b = bucket(card);
      const target = curve.targets[b] ?? 0;
      const cap = target + Math.max(1, Math.ceil(target * 0.1));
      const at = all(take).filter((c) => !isLand(c) && bucket(c) === b).length;
      const cutHere = [...cutOut].filter((m) => m !== n && bucketOf(m) === b).length;
      // A new pick there, in the take or cut by a reported swap after it filled the slot.
      expect(
        fresh.some((c) => bucket(c) === b) ||
          [...cuts].some((m) => !last.includes(m) && bucketOf(m) === b),
        `${n}: no new pick at its mana value`
      ).toBe(true);
      expect(at + cutHere, `${n}: its mana value has room`).toBeGreaterThanOrEqual(cap);
    }
    // Its type's pass filled before reaching it: no card of its type in the
    // take ranks below it on the page, unless it came in some other way (a
    // kept or forced card, a set-aside pick back as a last resort, a recorded
    // swap). A card the pass did reach puts the picks below it in the deck.
    if (cause === 'full') {
      const below = all(take).filter(
        (c) =>
          !isLand(c) &&
          typeOf(c) === typeOf(card) &&
          !c.isMustInclude &&
          !setAside.has(c.name) &&
          !added.has(c.name) &&
          (inclusionOf(c.name) ?? 0) < (inclusionOf(n) ?? 0)
      );
      expect(
        below.map((c) => c.name),
        `${n}: its type's pass reached past it`
      ).toEqual([]);
    }
    if (cause === 'role')
      expect(
        fresh.some((c) => !!c.deckRole && c.deckRole === card.deckRole),
        `${n}: no new pick in its role`
      ).toBe(true);
    if (cause === 'budget') expect(settings.deckBudget, `${n}: no budget`).toBeTruthy();
    if (cause === 'bracket') expect(settings.targetBracket, `${n}: no bracket`).toBeTruthy();
    // The passes that cut with no swap of their own: the deck before and after
    // the pass shows it took the card out.
    if (cause === 'trim') expect(phase.trim, `${n}: the size trim never cut it`).toContain(n);
    if (cause === 'bracketCut')
      expect(phase.bracketCut, `${n}: the bracket pass never cut it`).toContain(n);
    if (cause === 'support')
      expect(phase.unsupported, `${n}: the dependency gate never turned it away`).toContain(n);
    // An owned card's eviction: the card is not owned, and the eviction weighed it.
    if (cause === 'owned') {
      expect(settings.collectionStrategy, `${n}: no owned share`).toBe('partial');
      expect(owned?.has(n), `${n} is owned`).toBe(false);
      expect(phase.evictable, `${n}: the owned share never put it first`).toContain(n);
    }
  }
  // Why a card stayed out, against what the test itself controls.
  for (const [n, why] of out) {
    const card = byName.get(n) ?? lookup(n);
    if (why === 'missing') expect(card, `${n} resolves, so it was not missing`).toBeUndefined();
    if (why === 'settings')
      expect(
        card && settingKeepsOut(card, settings ?? {}, owned),
        `${n}: no setting keeps it out`
      ).toBe(true);
    if (why === 'collection') expect(owned?.has(n), `${n} is owned`).toBe(false);
    if (why === 'budget') expect(settings.deckBudget, `${n}: no budget`).toBeTruthy();
    if (why === 'ban') expect(settings.tempBannedCards ?? [], `${n}: not banned`).toContain(n);
  }
  // Bounded: the demoted picks are most of what moves.
  expect(named.size, 'named picks').toBeLessThanOrEqual(NAMED_MAX);
  // The take's line states how many picks it swapped, and says so when few are left.
  expect(note).toContain(
    `Another take swapped ${left.length} of the last build's ${last.length} picks.`
  );
  // Under 15, the line says why, by the cause: few flexible picks to set aside,
  // the budget held the new picks back, or the picks set aside came back.
  const own = take.takeDemoted ?? [];
  const back = own.filter((n) => inTake.has(n)).length;
  const held = /Your \S+ budget held back (\d+) new picks?: no cheaper new card fit/.exec(note);
  expect(note.includes('Few fresh picks are left for this commander at these settings.')).toBe(
    left.length < 15 && own.length < 15
  );
  if (held) {
    expect(left.length).toBeLessThan(15);
    expect(settings.deckBudget, 'a budget line with no budget').toBeTruthy();
    // The picks set aside that came back, all of them when the pace priced the
    // new picks out, and any a budget swap brought back in place of any card.
    const backNames = own.filter((n) => inTake.has(n));
    const viaSwap = (take.budgetRepairs ?? [])
      .map((r) => r.added)
      .filter((n) => backNames.includes(n));
    const expected = new Set([...(phase.paceSkips.size > 0 ? backNames : []), ...viaSwap]).size;
    expect(Number(held[1])).toBe(expected);
  }
  expect(/came back: no other card fit/.test(note)).toBe(
    left.length < 15 && own.length >= 15 && !held && back > 0
  );
  // Same shape: size, every nonbasic land, and basics that differ only by the
  // budget's padding, which the report states.
  expect(names(take)).toHaveLength(names(first).length);
  for (const n of nonbasicsOf(first)) expect(nonbasicsOf(take), `land ${n}`).toContain(n);
  if (landCount(take) !== landCount(first)) {
    expect(first.poolExhaustionNote, 'the first build padded with basics').toBeTruthy();
    expect(landCount(take)).toBeLessThan(landCount(first));
  }
  for (const n of kept) expect(inTake).toContain(n);
  // A take is never reported as the player's ban.
  expect(JSON.stringify(take)).not.toMatch(/was cut earlier|you banned|your ban list/i);
  return { left, demoted, returned: last.filter((n) => demoted.has(n) && inTake.has(n)) };
}

describe('Another take: a different deck at the same settings', () => {
  const variants: Array<[string, Settings, Partial<GenerationContext>]> = [
    ['default settings', {}, {}],
    [
      'owned-only, $150 budget',
      { collectionMode: true, deckBudget: 150 },
      { collectionNames: OWNED },
    ],
    ['bracket 3 on the Staples end of the dial', { targetBracket: 3, brewLevel: 0 }, {}],
    ['Synergy end of the dial, $5 card cap', { brewLevel: 1, maxCardPrice: 5 }, {}],
    // Tight totals: the take's own picks cost more than the cards they replace,
    // and the budget pace once priced an 88% staple out at pick time.
    ['$120 budget', { deckBudget: 120 }, {}],
    ['$80 budget', { deckBudget: 80 }, {}],
    [
      'owned-only, $100 budget',
      { collectionMode: true, deckBudget: 100 },
      { collectionNames: OWNED },
    ],
    // Half the page owned, three quarters wanted: the owned share evicts unowned picks.
    [
      'partial collection, half the page owned',
      { collectionMode: true, collectionStrategy: 'partial', collectionOwnedPercent: 75 },
      { collectionNames: HALF_OWNED },
    ],
  ];

  it.each(variants)('%s', async (_label, settings, extra) => {
    const first = await generateDeck(ctx(settings, extra));
    const second = await takeOf(first, settings, extra);
    expectTakeRules(first, second, [], settings, extra.collectionNames);
    // A take of the take moves again.
    clearGenerationCache();
    const third = await takeOf(second, settings, extra);
    expectTakeRules(second, third, [], settings, extra.collectionNames);
    // Every staple of the first build is in every take, unless the budget had no room.
    for (const n of lastBuildOf(first).filter((n) => (inclusionOf(n) ?? 0) >= 40))
      for (const take of [second, third])
        if (!names(take).includes(n))
          expect(reasonsOf(take).stayedOut.get(n), `staple ${n}`).toBe('budget');
  });

  it('with room to move, no demoted card comes back', async () => {
    // Every demoted card here has a twin a point or two under it that the last
    // build did not seat, so a demoted card returning means one was passed over.
    const first = await generateDeck(ctx());
    expect(expectTakeRules(first, await takeOf(first, {}, {})).returned).toEqual([]);
  });

  it('keeps locked and build-around cards that a take would otherwise demote', async () => {
    const first = await generateDeck(ctx());
    const plain = await generateDeck(ctx(takeFrom(first)));
    // Three cards a plain take moves out.
    const [lockA, lockB, around] = lastBuildOf(first).filter((n) => !names(plain).includes(n));
    expect(around).toBeDefined();
    const settings = { lockedCards: [lockA, lockB], buildAroundCards: [around] };
    expectTakeRules(first, await takeOf(first, settings, {}), [lockA, lockB, around], settings);
  });
});

/** Takes in a row, each carrying the ones behind it as the saved deck does. */
async function takesInARow(n: number, settings: Settings, extra: Partial<GenerationContext>) {
  const decks = [await generateDeck(ctx(settings, extra))];
  let history: Customization['tempEarlierTakes'];
  for (let i = 0; i < n; i++) {
    const prev = decks[decks.length - 1];
    const next = await generateDeck(
      ctx({ ...settings, ...takeFrom(prev), tempEarlierTakes: history }, extra)
    );
    expect(next.takeDemoted?.length ?? 0).toBeLessThanOrEqual(TAKE_SIZE);
    // What the saved deck carries (lib/deck/another-take's nextTakes).
    history = {
      settings: 'same',
      takes: [...(history?.takes ?? []), next.takeDemoted ?? []].slice(-3),
      combos: history?.combos ?? next.takeCombos,
      swapped: next.takeSwapped,
    };
    decks.push(next);
  }
  return decks;
}
/** Nonland cards of `a` that `b` does not hold. */
const moved = (a: Deck, b: Deck) => {
  const inB = new Set(lastBuildOf(b));
  return lastBuildOf(a).filter((n) => !inB.has(n)).length;
};

describe('Another take: takes in a row', () => {
  // Three twins per flexible card: a page deep enough for three takes, as a
  // real one is. With one twin a third take has nothing new left to seat.
  beforeEach(() => useUniverse('settings', 3));
  // A take changes 15 to 25 cards; each one differs from every build before it
  // by at least MIN, so takes never swing back and forth.
  const MIN = 15;
  it.each([
    ['default settings', {}, {}],
    ['bracket 3 on the Staples end of the dial', { targetBracket: 3, brewLevel: 0 }, {}],
  ] as Array<[string, Settings, Partial<GenerationContext>]>)('%s', async (_l, settings, extra) => {
    const [a, b, c, d] = await takesInARow(3, settings, extra);
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, d],
    ]) {
      expect(moved(from, to)).toBeGreaterThanOrEqual(MIN);
      expect(moved(from, to)).toBeLessThanOrEqual(25);
      expect(names(to)).toHaveLength(names(a).length);
    }
    // Take 2 differs from both builds before it, take 3 from all three.
    expect(moved(a, c)).toBeGreaterThanOrEqual(MIN);
    for (const before of [a, b, c]) expect(moved(before, d)).toBeGreaterThanOrEqual(MIN);
  });

  it('a $5 card cap runs the creature pool dry by the third take: it returns earlier picks, never the last build', async () => {
    // Under the cap there are too few creatures left for three takes in a row.
    // The third take still differs from the two builds before it, and what
    // comes back is the first build's: an earlier take's cards are tried last,
    // not banned.
    const [a, b, c, d] = await takesInARow(3, { brewLevel: 1, maxCardPrice: 5 }, {});
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, d],
    ])
      expect(moved(from, to)).toBeGreaterThanOrEqual(MIN);
    expect(moved(a, c)).toBeGreaterThanOrEqual(MIN);
    expect(moved(b, d)).toBeGreaterThanOrEqual(MIN);
    expect(names(d)).toHaveLength(names(a).length);
    const first = new Set(b.takeDemoted);
    expect(lastBuildOf(d).filter((n) => first.has(n)).length).toBeGreaterThan(0);
  });

  // The budget always wins: a take never leaves a deck over a budget its last
  // build met, however many takes in a row; what it keeps gives way last, and
  // the line names it.
  it.each([80, 120])('a $%s budget holds over three takes in a row', async (budget) => {
    const decks = await takesInARow(3, { deckBudget: budget }, {});
    const total = (d: Deck) =>
      all(d).reduce((sum, c) => sum + (parseFloat(getCardPrice(c, 'USD') ?? '') || 0), 0);
    expect(total(decks[0])).toBeLessThanOrEqual(budget);
    for (const [i, take] of decks.slice(1).entries()) {
      expect(total(take), `take ${i + 1}`).toBeLessThanOrEqual(budget);
      // A staple of the build before it stays unless the line names the budget.
      const before = decks[i];
      for (const n of lastBuildOf(before).filter((m) => (inclusionOf(m) ?? 0) >= 40))
        if (!names(take).includes(n))
          expect(reasonsOf(take).stayedOut.get(n), `staple ${n}`).toBe('budget');
    }
  });

  it('an earlier take only orders: when the pool runs dry its cards come back, and the deck stays whole', async () => {
    // The collection is the first build's cards and nothing else, so the
    // second take has only earlier picks to fill with.
    const first = await generateDeck(ctx({ collectionMode: true }, { collectionNames: OWNED }));
    const extra = { collectionNames: new Set(lastBuildOf(first)) };
    const settings = { collectionMode: true };
    clearGenerationCache();
    const [a, b, c] = await takesInARow(2, settings, extra);
    for (const take of [b, c]) {
      expect(names(take)).toHaveLength(names(a).length);
      expect(landCount(take)).toBe(landCount(a));
    }
    const earlier = new Set(b.takeDemoted);
    expect(earlier.size).toBeGreaterThan(0);
    expect(lastBuildOf(c).filter((n) => earlier.has(n)).length).toBeGreaterThan(0);
    expect(JSON.stringify(c)).not.toMatch(/was cut earlier|you banned|your ban list/i);
  });
});

describe('Another take: demoted is a last resort, not a ban', () => {
  it('an owned-only build whose collection is its last build seats the demoted cards again', async () => {
    // The collection holds exactly the last build's cards: every flexible slot
    // has only a demoted card to fill it, so all of them come back.
    const first = await generateDeck(ctx({ collectionMode: true }, { collectionNames: OWNED }));
    const small = new Set(lastBuildOf(first));
    const settings = { collectionMode: true, deckBudget: 60 };
    const extra = { collectionNames: small };
    clearGenerationCache();
    const base = await generateDeck(ctx(settings, extra));
    const take = await takeOf(base, settings, extra);
    expect(names(take)).toHaveLength(names(base).length);
    // Never more basics: the demoted cards fill what nothing else can.
    expect(landCount(take)).toBeLessThanOrEqual(landCount(base));
    const demoted = expectedDemoted(lastBuildOf(base));
    expect(demoted.size).toBeGreaterThan(0);
    expect(lastBuildOf(take).filter((n) => demoted.has(n)).length).toBeGreaterThan(0);
    expect(take.collectionRelaxedCount ?? 0).toBe(base.collectionRelaxedCount ?? 0);
  });

  it('a tight total budget still fills the deck, from demoted cards where nothing else fits', async () => {
    const settings = { deckBudget: 40 };
    const first = await generateDeck(ctx(settings));
    const take = await takeOf(first, settings, {});
    expect(names(take)).toHaveLength(names(first).length);
    // The budget pads with basics where no spell fits: a take never pads more.
    expect(landCount(first)).toBeGreaterThan(37);
    // More basics only where the budget priced the new picks out, and a line says so:
    // the take's, or the budget note when even the first build could not fit $40.
    // The two never disagree: a deck still over is not "held back" by its budget.
    const over = /over your \$40 budget/.test(take.budgetNote ?? '');
    if (landCount(take) > landCount(first))
      expect(over || /Your \$40 budget held back \d+ new picks?\./.test(take.takeNote ?? '')).toBe(
        true
      );
    if (over) expect(take.takeNote).not.toMatch(/held back/);
    const demoted = expectedDemoted(lastBuildOf(first));
    const left = lastBuildOf(first).filter((n) => !names(take).includes(n));
    // Each card that left is demoted, cut by a recorded swap, or named in the line.
    const cut = new Set((take.budgetRepairs ?? []).map((r) => r.cut));
    const { gaveUp, stayedOut } = reasonsOf(take);
    for (const n of left)
      expect(
        demoted.has(n) || cut.has(n) || gaveUp.has(n) || stayedOut.has(n),
        `${n} left with no reason`
      ).toBe(true);
    for (const n of lastBuildOf(first).filter((n) => (inclusionOf(n) ?? 0) >= 40))
      expect(names(take), `staple ${n}`).toContain(n);
  });
});

describe('Another take with real tagger roles (Talrand rows)', () => {
  beforeAll(async () => {
    const tags = JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          'deckObjective/__fixtures__/talrand-tagger-tags.fixture.json'
        ),
        'utf8'
      )
    );
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => tags }));
    const real = await vi.importActual<typeof import('@/deck-builder/services/tagger/client')>(
      '@/deck-builder/services/tagger/client'
    );
    if (!(await real.loadTaggerData())) throw new Error('tagger data failed to load');
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    useUniverse('talrand');
    universe.realRoles = true;
  });
  afterEach(() => {
    universe.realRoles = false;
  });

  it.each([0, 0.5, 1])(
    'a take keeps every role floor the first build met, dial %s',
    async (brewLevel) => {
      const settings = { brewLevel };
      const first = await generateDeck(ctx(settings));
      const take = await takeOf(first, settings, {});
      expectTakeRules(first, take, [], settings);
      const targets = first.roleTargets ?? {};
      expect(Object.keys(targets).length).toBeGreaterThan(0);
      // The roles are real: Talrand's removal and card draw are tagged.
      expect(first.roleCounts?.removal ?? 0).toBeGreaterThan(0);
      for (const [role, target] of Object.entries(targets)) {
        const met = Math.min(first.roleCounts?.[role] ?? 0, target);
        expect(take.roleCounts?.[role] ?? 0, role).toBeGreaterThanOrEqual(met);
      }
    }
  );
});

describe('Another take with real combos (Talrand rows)', () => {
  beforeEach(() => useUniverse('talrand'));

  it('completes the combo it seeds, and never blames the take on a ban', async () => {
    const settings = { comboCount: 1 };
    const first = await generateDeck(ctx(settings));
    const seeded = (first.coherenceRepairs ?? []).filter((r) => r.reason.includes('Completes the'));
    const take = await takeOf(first, settings, {});
    const { left } = expectTakeRules(first, take, [], settings);
    // Every combo the take holds whole stays whole; every seeded piece is in.
    for (const combo of take.detectedCombos ?? [])
      if (combo.isComplete) for (const p of combo.cards) expect(names(take)).toContain(p);
    for (const r of seeded) expect(names(take)).toContain(r.added);
    expect(left.length).toBeGreaterThan(0);
  });

  it("three takes in a row keep the chain's first combos, and the kept set never grows", async () => {
    // A combo a later take happens to complete is not kept, so takes keep moving.
    const [, ...takes] = await takesInARow(3, {}, {});
    const keptOf = (d: Deck) => all(d).filter((c) => c.mustIncludeSource === 'take').length;
    const chain = new Set(takes[0].takeCombos);
    for (const take of takes.slice(1)) {
      for (const n of take.takeCombos ?? []) expect(chain, `combo piece ${n}`).toContain(n);
      expect(keptOf(take)).toBeLessThanOrEqual(keptOf(takes[0]));
    }
  });

  it('a take whose list names a piece of the seeded combo still completes it', async () => {
    // The seed is chosen from the page, so a take can name its piece without
    // the rest of the combo (here: the last build minus one piece of each whole
    // combo), which demotes it. The piece is the combo's, not the take's: the
    // seed still completes, and the report never calls it cut or banned.
    const settings = { comboCount: 1 };
    const plain = await generateDeck(ctx(settings));
    const whole = (plain.detectedCombos ?? []).filter((c) => c.isComplete);
    expect(whole.length).toBeGreaterThan(0);
    const dropped = new Set(whole.map((c) => c.cards[0]));
    const list = lastBuildOf(plain).filter((n) => !dropped.has(n));
    const named = whole.flatMap((c) => c.cards.slice(1)).filter((n) => list.includes(n));
    expect(named.length).toBeGreaterThan(0);
    clearGenerationCache();
    const take = await generateDeck(ctx({ ...settings, tempDemotedCards: list }));
    for (const c of whole) for (const p of c.cards) expect(names(take)).toContain(p);
    expect(JSON.stringify(take)).not.toMatch(/was cut earlier|you banned|your ban list/i);
  });
});
