// E1142 suspects 8, 9 and 10, whole-deck: the E1141 stress pass reproduced each
// as a build that broke a setting with nothing in the report saying so.
//   8: five colors under "Only mine" with no free Swamp shipped black spells
//      and no black source.
//   9: Bracket 2 with combos "a lot" boosted combos the bracket refuses, which
//      bracket convergence then cut, and nothing said the setting was held back.
//  10: an over-budget deck is graded by its over-budget note alone, at any
//      overage (deckInvariantsSettings.test.ts holds the checker half).
import { describe, it, expect, beforeEach } from 'vitest';
import { H } from './__fixtures__/generationHarness';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { checkDeckInvariants, disclosureText } from './deckInvariants';
import { colorSourceCounts } from './manabaseMath';
import {
  COMMANDER,
  POOL,
  baseContext,
  customization,
  mkSC,
} from './__fixtures__/settings-universe';
import type { EDHRECCombo, ScryfallCard } from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';

beforeEach(() => {
  H.reset();
  clearGenerationCache();
});

const cardsOf = (deck: Awaited<ReturnType<typeof generateDeck>>) =>
  Object.values(deck.categories).flat();

describe('suspect 8: a color the spells need always has a source', () => {
  const WUBRG = ['W', 'U', 'B', 'R', 'G'];
  const idx = (name: string) => Number(name.match(/_(\d+)$/)?.[1] ?? 0);
  // Each spell takes one color by its index; black spells cost {B}{B}.
  const recolor = (c: ScryfallCard): ScryfallCard => {
    if (/Land/.test(c.type_line)) return { ...c, colors: [], color_identity: [] };
    const col = WUBRG[idx(c.name) % 5];
    const pips = col === 'B' ? '{B}{B}' : `{${col}}`;
    return {
      ...c,
      colors: [col],
      color_identity: [col],
      mana_cost: `{${Math.max(0, c.cmc - pips.length / 3)}}${pips}`,
    };
  };
  // Free basics in every color but black.
  const FREE = { Plains: 10, Island: 10, Swamp: 0, Mountain: 10, Forest: 10 };

  function onlyMine(over: Parameters<typeof customization>[0] = {}): GenerationContext {
    H.transform = recolor;
    const ctx = baseContext();
    ctx.commander = { ...COMMANDER, color_identity: WUBRG, colors: WUBRG };
    ctx.colorIdentity = WUBRG;
    const names = [...POOL.scMap.keys()];
    ctx.customization = customization({
      collectionMode: true,
      collectionStrategy: 'available',
      ...over,
    });
    ctx.collectionNames = new Set([...names, ...Object.keys(FREE)]);
    ctx.collectionAvailableCounts = new Map<string, number>([
      ...names.map((n): [string, number] => [n, 1]),
      ...Object.entries(FREE),
    ]);
    ctx.collectionPool = names.map((name) => ({
      name,
      colorIdentity: recolor(POOL.scMap.get(name)!).color_identity,
    }));
    return ctx;
  }
  const blackSources = (deck: Awaited<ReturnType<typeof generateDeck>>) =>
    colorSourceCounts(cardsOf(deck), new Set(WUBRG)).B;

  it('seats a Swamp the player does not own, and says so in plain words', async () => {
    const ctx = onlyMine();
    const deck = await generateDeck(ctx);
    expect(cardsOf(deck).some((c) => !/Land/.test(c.type_line) && c.colors?.includes('B'))).toBe(
      true
    );
    expect(blackSources(deck)).toBeGreaterThan(0);
    expect(deck.landCountNote).toContain(
      "You have no free Swamp, so one Swamp you don't own is in the deck for your black cards."
    );
    expect(deck.coherenceRepairs).toContainEqual(
      expect.objectContaining({
        added: 'Swamp',
        reason: expect.stringMatching(/Nothing else in the deck made black mana\.$/),
      })
    );
    const v = checkDeckInvariants(deck, ctx).filter((x) => x.check === 'color-sources');
    expect(v).toEqual([]);
  });

  it('with Swamp excluded and no land that makes black, the note names black', async () => {
    const ctx = onlyMine({ bannedCards: ['Swamp'] });
    const deck = await generateDeck(ctx);
    expect(blackSources(deck)).toBe(0);
    expect(disclosureText(deck)).toContain(
      'No black source: Swamp is excluded, and no other land that fits makes black.'
    );
    const v = checkDeckInvariants(deck, ctx).filter((x) => x.check === 'color-sources');
    expect(v.map((x) => x.level)).toEqual(['SOFT']);
  });
});

describe('suspect 9: the target bracket wins over the combo count', () => {
  // Two-card combos of the page's least-played cards: only a combo boost seats
  // them. Untagged, so each floors a deck at Bracket 3.
  const combo = (id: string, a: string, b: string): EDHRECCombo => ({
    comboId: id,
    cards: [
      { name: a, id: a },
      { name: b, id: b },
    ],
    results: ['Infinite mana'],
    deckCount: 900,
    rank: 1,
    bracket: null,
    bracketTag: null,
    prereqCount: 0,
    cardCount: 2,
    href: null,
  });
  const COMBOS = [
    combo('c-1', 'Creature_39', 'Creature_40'),
    combo('c-2', 'Enchantment_14', 'Enchantment_15'),
    combo('c-3', 'Instant_15', 'Sorcery_15'),
  ];
  const PIECES = new Set(COMBOS.flatMap((c) => c.cards.map((p) => p.name)));
  const build = async (targetBracket: 2 | 'all') => {
    H.combos = COMBOS;
    const ctx = baseContext();
    ctx.customization = customization({ targetBracket, comboCount: 3 });
    const deck = await generateDeck(ctx);
    const touched = (deck.coherenceRepairs ?? []).filter(
      (r) => PIECES.has(r.cut) || PIECES.has(r.added)
    );
    const seated = cardsOf(deck).filter((c) => PIECES.has(c.name));
    return { deck, touched, seated };
  };

  it('at Bracket 2 boosts no combo, so convergence has none to cut, and says why', async () => {
    const { deck, touched, seated } = await build(2);
    expect(seated).toEqual([]);
    expect(touched).toEqual([]);
    expect(deck.bracketEstimation?.bracket).toBeLessThanOrEqual(2);
    // The three two-card combos, each counted once across the boost and the audit.
    expect(deck.comboAuditBracketBlockNote).toBe(
      'Left out 3 combos that would lift the deck past Bracket 2.'
    );
  });

  it('with no target the same setting seats them', async () => {
    const { deck, seated } = await build('all');
    expect(seated.length).toBeGreaterThan(0);
    expect(deck.comboAuditBracketBlockNote).toBeUndefined();
  });
});

describe('suspect 10: an over-budget deck carries the over-budget note', () => {
  const LOCKED = ['Locked_A', 'Locked_B', 'Locked_C'];
  function locked(budget: number, price: string): GenerationContext {
    for (const [i, n] of LOCKED.entries()) {
      H.extraCards.set(n, { ...mkSC(n, 'Artifact', 2, i), prices: { usd: price } });
    }
    const ctx = baseContext();
    ctx.customization = customization({ deckBudget: budget, lockedCards: LOCKED });
    return ctx;
  }

  for (const [budget, price] of [
    [25, '15.00'],
    [42, '14.00'],
  ] as const) {
    it(`$${budget} budget, three locked $${price} cards`, async () => {
      const ctx = locked(budget, price);
      const deck = await generateDeck(ctx);
      expect(deck.budgetNote).toMatch(new RegExp(`over your \\$${budget} budget`));
      expect((deck.targetMisses ?? []).some((m) => m.key === 'budget')).toBe(true);
      const v = checkDeckInvariants(deck, ctx).filter((x) => x.check.startsWith('budget'));
      expect(v.map((x) => `${x.check}:${x.level}`)).toEqual(['budget:SOFT']);
    });
  }
});
