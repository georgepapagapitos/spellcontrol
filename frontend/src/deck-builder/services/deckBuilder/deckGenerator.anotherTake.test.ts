// E1116 slice 3: Another take. A regenerate that asks for another take demotes
// the last build's flexible picks (deckGeneration/anotherTake.ts). Offline, on
// the settings-matrix fixture universe with its page rescaled so most cards sit
// under the staple bar, as a real commander page does.
//
// The identity pins at the top were recorded on main before Another take
// existed: with no take asked for, the generator must build the same deck.
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EDHRECCard, EDHRECCommanderData, ScryfallCard } from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';
import {
  FOREST,
  POOL,
  baseContext,
  customization,
  edhrecData,
} from './__fixtures__/settings-universe';

vi.mock('@/deck-builder/services/edhrec/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/edhrec/client')>()),
  fetchCommanderData: vi.fn(async () => page()),
  fetchCommanderThemeData: vi.fn(async () => page()),
  fetchPartnerCommanderData: vi.fn(async () => page()),
  fetchPartnerThemeData: vi.fn(async () => page()),
  fetchCommanderCombos: vi.fn(async () => []),
  fetchCommanderCombosRaw: vi.fn(async () => []),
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
function lookup(name: string): ScryfallCard | undefined {
  return POOL.scMap.get(name) ?? ALT.get(name);
}
function page(): EDHRECCommanderData {
  const base = edhrecData();
  const l = base.cardlists;
  return {
    ...base,
    cardlists: {
      creatures: withAlts(l.creatures),
      instants: withAlts(l.instants),
      sorceries: withAlts(l.sorceries),
      artifacts: withAlts(l.artifacts),
      enchantments: withAlts(l.enchantments),
      planeswalkers: withAlts(l.planeswalkers),
      lands: l.lands,
      allNonLand: withAlts(l.allNonLand),
    },
  };
}

function ctx(
  overrides: Parameters<typeof customization>[0] = {},
  extra: Partial<GenerationContext> = {}
): GenerationContext {
  return { ...baseContext(), customization: customization(overrides), ...extra };
}

type Deck = Awaited<ReturnType<typeof generateDeck>>;
const names = (deck: Deck) =>
  Object.values(deck.categories)
    .flat()
    .map((c) => c.name)
    .sort();
const digest = (deck: Deck) => createHash('sha1').update(names(deck).join('\n')).digest('hex');

const OWNED = new Set(page().cardlists.allNonLand.map((c) => c.name));

beforeEach(() => clearGenerationCache());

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
});

/** What a regenerate passes for a take (lib/deck/another-take): the nonland picks. */
const lastBuildOf = (deck: Deck) =>
  Object.values(deck.categories)
    .flat()
    .filter((c) => !/\bLand\b/.test(c.type_line))
    .map((c) => c.name);
const changed = (a: Deck, b: Deck) => {
  const before = new Set(names(a));
  return names(b).filter((n) => !before.has(n)).length;
};
const PAGE_INCLUSION = new Map(page().cardlists.allNonLand.map((c) => [c.name, c.inclusion]));

describe('Another take: a different deck at the same settings', () => {
  const variants: Array<[string, Parameters<typeof customization>[0], Partial<GenerationContext>]> =
    [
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
    const take = (from: Deck) =>
      generateDeck(ctx({ ...settings, tempDemotedCards: lastBuildOf(from) }, extra));

    const second = await take(first);
    // Deterministic: the same last build and settings give the same take.
    expect(names(await take(first))).toEqual(names(second));
    // Not the same deck: the flexible picks move, and a take of the take moves again.
    expect(changed(first, second)).toBeGreaterThanOrEqual(10);
    const third = await take(second);
    expect(changed(second, third)).toBeGreaterThanOrEqual(10);
    // Same size, and every staple of the last build stays.
    expect(names(second)).toHaveLength(names(first).length);
    const staples = lastBuildOf(first).filter((n) => (PAGE_INCLUSION.get(n) ?? 0) >= 40);
    expect(staples.length).toBeGreaterThan(0);
    for (const n of staples) expect(names(second)).toContain(n);
  });

  it('keeps locked and build-around cards that a take would otherwise demote', async () => {
    const first = await generateDeck(ctx());
    const plain = await generateDeck(ctx({ tempDemotedCards: lastBuildOf(first) }));
    // Three cards a plain take moves out.
    const [lockA, lockB, around] = lastBuildOf(first).filter((n) => !names(plain).includes(n));
    expect(around).toBeDefined();

    const kept = await generateDeck(
      ctx({
        lockedCards: [lockA, lockB],
        buildAroundCards: [around],
        tempDemotedCards: lastBuildOf(first),
      })
    );
    for (const n of [lockA, lockB, around]) expect(names(kept)).toContain(n);
    expect(changed(first, kept)).toBeGreaterThanOrEqual(10);
  });
});
