// E1141 weekly: what the first weekly live stress run (#3330) found in the
// generator, each reproduced end to end over the offline settings-universe
// pool through the real pipeline.
//
//   - A deck on its land plan that ran out of spells with its only basic
//     excluded reached the app's gate short and unexplained (Giada, Brawl,
//     Plains excluded: 43 of 59). It is refused in plain words, like a deck
//     short of lands.
//   - A combo-panel pick that is a Game Changer was seated past the target
//     bracket's ceiling when no Game Changer limit was set (Karumonix,
//     bracket 1: Mana Vault). Every other pick answers to that ceiling.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { H } from './__fixtures__/settings-mocks';
import { getGameChangerNames } from '@/deck-builder/services/scryfall/client';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { checkDeckInvariants, hardViolations } from './deckInvariants';
import { GC_NAMES, POOL, baseContext, customization } from './__fixtures__/settings-universe';
import type { GenerationContext } from './deckGeneration/state';

type Deck = Awaited<ReturnType<typeof generateDeck>>;
const cardsOf = (deck: Deck) => Object.values(deck.categories).flat();
const namesOf = (deck: Deck) => cardsOf(deck).map((c) => c.name);

beforeEach(() => {
  H.reset();
  H.allBasics = true;
  clearGenerationCache();
  vi.mocked(getGameChangerNames).mockResolvedValue(new Set());
});

/** "Only mine": the pool's lands and the first `spells` of its spells, one copy each. */
function ownsLandsAndSpells(ctx: GenerationContext, spells: number) {
  const pool = [...POOL.scMap.values()].filter((c) => !c.type_line.includes('Basic'));
  const lands = pool.filter((c) => c.type_line.includes('Land')).map((c) => c.name);
  const rest = pool.filter((c) => !c.type_line.includes('Land')).map((c) => c.name);
  const names = [...lands, ...rest.slice(0, spells)];
  ctx.collectionNames = new Set(names);
  ctx.collectionAvailableCounts = new Map(names.map((n): [string, number] => [n, 1]));
  ctx.collectionPool = names.map((name) => ({ name, colorIdentity: [] }));
}

describe('a deck on its land plan that runs out of spells, its basic excluded', () => {
  it('is refused in plain words, with the counts it reached', async () => {
    const ctx = baseContext();
    ctx.customization = customization({
      collectionMode: true,
      collectionStrategy: 'available',
      bannedCards: ['Forest'],
      // A 60-card deck: the pool's 30 utility lands cover its 24-land plan.
      deckFormat: 60,
      landCount: 24,
      nonBasicLandCount: 24,
      landsExplicit: true,
    });
    ownsLandsAndSpells(ctx, 10);
    const deck = await generateDeck(ctx);
    const cards = cardsOf(deck).length;
    const lands = deck.categories.lands.length;
    expect(namesOf(deck)).not.toContain('Forest');
    expect(cards).toBeLessThan(59);
    expect(lands).toBeGreaterThanOrEqual(deck.composition!.lands);
    expect(deck.buildRefusal).toBe(
      `Couldn't build this deck: you excluded Forest, and too few other cards fit this deck. Only ${cards} of its 59 cards fit, ${lands} of them lands. Take Forest off your excluded cards to build it.`
    );
    // The refusal is the outcome: no count or land finding, and it is the deck's.
    expect(hardViolations(checkDeckInvariants(deck, ctx))).toEqual([]);
  });
});

describe('an all-nonbasic land plan its excluded basic could not pad', () => {
  // Murmuring Mystic (PDH, lands at max, Island excluded): 13 of 42 planned
  // nonbasic lands, spells in the rest, and not a word. Here the pool's 30
  // utility lands stand in for a 37-land all-nonbasic plan.
  it('says the deck runs land-light and why', async () => {
    const ctx = baseContext();
    ctx.customization = customization({
      bannedCards: ['Forest'],
      landCount: 37,
      nonBasicLandCount: 37,
      landsExplicit: true,
    });
    const deck = await generateDeck(ctx);
    const lands = deck.categories.lands.length;
    expect(cardsOf(deck)).toHaveLength(99);
    expect(lands).toBeLessThan(deck.composition!.lands);
    expect(deck.landCountNote).toContain(
      `You excluded Forest, and too few other lands fit this deck. Delivered ${lands} lands, and spells fill the rest.`
    );
    expect(
      hardViolations(checkDeckInvariants(deck, ctx)).filter((v) => /^land/.test(v.check))
    ).toEqual([]);
  });
});

describe("a Game Changer past the target bracket's ceiling", () => {
  it('is left out when it came from the combo panel, with no Game Changer limit set', async () => {
    vi.mocked(getGameChangerNames).mockResolvedValue(GC_NAMES);
    const ctx = baseContext();
    ctx.customization = customization({
      targetBracket: 1,
      gameChangerLimit: 'unlimited',
      tempMustIncludeCards: ['Creature_1'],
    });
    const deck = await generateDeck(ctx);
    expect(namesOf(deck).filter((n) => GC_NAMES.has(n))).toEqual([]);
    expect(
      checkDeckInvariants(deck, ctx).filter((v) => v.check === 'bracket-game-changers')
    ).toEqual([]);
  });

  it("is kept when the player typed it in: their pick beats the bracket's ceiling", async () => {
    vi.mocked(getGameChangerNames).mockResolvedValue(GC_NAMES);
    const ctx = baseContext();
    ctx.customization = customization({
      targetBracket: 1,
      gameChangerLimit: 'unlimited',
      mustIncludeCards: ['Creature_1'],
    });
    const deck = await generateDeck(ctx);
    expect(namesOf(deck).filter((n) => GC_NAMES.has(n))).toEqual(['Creature_1']);
    expect(
      hardViolations(checkDeckInvariants(deck, ctx)).filter(
        (v) => v.check === 'bracket-game-changers'
      )
    ).toEqual([]);
  });
});
