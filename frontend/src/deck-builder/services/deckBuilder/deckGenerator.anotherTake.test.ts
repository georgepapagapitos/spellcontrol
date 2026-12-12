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
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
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
import { demotedCards } from './deckGeneration/anotherTake';
import { STAPLE_ROCK_NAMES } from './deckGeneration/phaseStapleManaRocks';

/** Which fixture universe the mocks serve; set per describe. */
const universe = vi.hoisted(() => ({
  combos: [] as EDHRECCombo[],
  extra: [] as { list: string; row: EDHRECCard }[],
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

vi.mock('@/deck-builder/services/tagger/client', async (orig) => {
  const actual = await orig<typeof import('@/deck-builder/services/tagger/client')>();
  return {
    ...actual,
    loadTaggerData: vi.fn(async () => {}),
    hasTaggerData: vi.fn(() => false),
    getCardRole: vi.fn(() => null),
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
    const name = `${c.name} Alt`;
    ALT.set(name, {
      ...POOL.scMap.get(c.name)!,
      id: `id-${name}`,
      oracle_id: `oracle-${name}`,
      name,
    });
    return [row, { ...row, name, sanitized: name, inclusion: Math.max(1, row.inclusion - 2) }];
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
function useUniverse(name: 'settings' | 'talrand') {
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

const OWNED = new Set(page().cardlists.allNonLand.map((c) => c.name));

beforeEach(() => {
  useUniverse('settings');
  clearGenerationCache();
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
const expectedDemoted = (lastBuild: string[], kept: string[] = []) =>
  new Set(
    demotedCards({
      lastBuild,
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
  const run = () => generateDeck(ctx({ ...settings, tempDemotedCards: lastBuildOf(first) }, extra));
  const warm = await run();
  expect(names(await run())).toEqual(names(warm)); // deterministic
  clearGenerationCache();
  expect(names(await run())).toEqual(names(warm)); // the same on a cold cache
  return warm;
}

/** The rules a take keeps, checked card by card. */
function expectTakeRules(first: Deck, take: Deck, kept: string[] = []) {
  const last = lastBuildOf(first);
  const demoted = expectedDemoted(last, kept);
  const inTake = new Set(names(take));
  // Every card that left was demoted: staples, locks, build-around cards,
  // lands and whole combos stay.
  const left = last.filter((n) => !inTake.has(n));
  expect(left.length).toBeGreaterThan(0); // a take is never silently the same deck
  for (const n of left) expect(demoted, `${n} left but was not demoted`).toContain(n);
  for (const n of last.filter((n) => (inclusionOf(n) ?? 0) >= 40)) expect(inTake).toContain(n);
  for (const n of kept) expect(inTake).toContain(n);
  // Same shape: size and land count.
  expect(names(take)).toHaveLength(names(first).length);
  expect(landCount(take)).toBe(landCount(first));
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
  ];

  it.each(variants)('%s', async (_label, settings, extra) => {
    const first = await generateDeck(ctx(settings, extra));
    const second = await takeOf(first, settings, extra);
    expectTakeRules(first, second);
    // A take of the take moves again.
    clearGenerationCache();
    expectTakeRules(second, await takeOf(second, settings, extra));
  });

  it('with room to move, no demoted card comes back', async () => {
    // Every demoted card here has a twin a point or two under it that the last
    // build did not seat, so a demoted card returning means one was passed over.
    const first = await generateDeck(ctx());
    expect(expectTakeRules(first, await takeOf(first, {}, {})).returned).toEqual([]);
  });

  it('keeps locked and build-around cards that a take would otherwise demote', async () => {
    const first = await generateDeck(ctx());
    const plain = await generateDeck(ctx({ tempDemotedCards: lastBuildOf(first) }));
    // Three cards a plain take moves out.
    const [lockA, lockB, around] = lastBuildOf(first).filter((n) => !names(plain).includes(n));
    expect(around).toBeDefined();
    const settings = { lockedCards: [lockA, lockB], buildAroundCards: [around] };
    expectTakeRules(first, await takeOf(first, settings, {}), [lockA, lockB, around]);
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
    expect(landCount(take)).toBe(landCount(base));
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
    expect(landCount(take)).toBeLessThanOrEqual(landCount(first));
    const demoted = expectedDemoted(lastBuildOf(first));
    const left = lastBuildOf(first).filter((n) => !names(take).includes(n));
    for (const n of left) expect(demoted).toContain(n);
  });
});

describe('Another take with real combos (Talrand rows)', () => {
  beforeEach(() => useUniverse('talrand'));

  it('completes the combo it seeds, and never blames the take on a ban', async () => {
    const settings = { comboCount: 1 };
    const first = await generateDeck(ctx(settings));
    const seeded = (first.coherenceRepairs ?? []).filter((r) => r.reason.includes('Completes the'));
    const take = await takeOf(first, settings, {});
    const { left } = expectTakeRules(first, take);
    // Every combo the take holds whole stays whole; every seeded piece is in.
    for (const combo of take.detectedCombos ?? [])
      if (combo.isComplete) for (const p of combo.cards) expect(names(take)).toContain(p);
    for (const r of seeded) expect(names(take)).toContain(r.added);
    expect(left.length).toBeGreaterThan(0);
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
