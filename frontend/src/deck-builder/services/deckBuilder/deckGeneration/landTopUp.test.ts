import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { ScryfallCard, DeckCategory, CollectionStrategy } from '@/deck-builder/types';

vi.mock('@/deck-builder/services/tagger/client', () => ({
  getCardDrawSubtype: () => null,
  getCardRole: () => null,
  validateCardRole: () => null,
  readsAsProtection: () => false,
  isFreeInteraction: () => false,
}));

const { offline } = vi.hoisted(() => ({ offline: new Set<string>() }));

vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getCachedCard: (name: string) => (offline.has(name) ? null : basic(name)),
  getCardByName: async (name: string) => {
    if (offline.has(name)) throw new Error('offline');
    return basic(name);
  },
  getFrontFaceTypeLine: (c: ScryfallCard) => c.type_line || '',
}));

import {
  landTopUpContextFor,
  runLandDeficitTopUp,
  runLastResortLandFill,
  type LandTopUpContext,
} from './landTopUp';
import { smartTrimPhase } from './phaseSmartTrim';
import { countAllCards } from './state';
import type { GenerationState } from './state';

function basic(name: string): ScryfallCard {
  return {
    id: `basic-${name}`,
    oracle_id: `basic-${name}`,
    name,
    cmc: 0,
    type_line: 'Basic Land',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
  } as ScryfallCard;
}

function card(name: string): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 1,
    type_line: 'Creature',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
  } as ScryfallCard;
}

function nonbasicLand(name: string): ScryfallCard {
  return { ...card(name), type_line: 'Legendary Land' };
}

function emptyCategories(): Record<DeckCategory, ScryfallCard[]> {
  return {
    lands: [],
    ramp: [],
    cardDraw: [],
    singleRemoval: [],
    boardWipes: [],
    creatures: [],
    synergy: [],
    utility: [],
  };
}

describe('runLandDeficitTopUp', () => {
  it('adds exactly the land deficit, split across the color identity', async () => {
    const ctx: LandTopUpContext = { colorIdentity: ['G', 'W', 'U'], categories: emptyCategories() };
    ctx.categories.lands = Array.from({ length: 33 }, (_, i) => card(`Land${i}`));
    await runLandDeficitTopUp(ctx, 35);
    expect(ctx.categories.lands).toHaveLength(35);
  });

  it('is a no-op at or above the land target', async () => {
    const ctx: LandTopUpContext = { colorIdentity: ['G'], categories: emptyCategories() };
    ctx.categories.lands = Array.from({ length: 35 }, (_, i) => card(`Land${i}`));
    await runLandDeficitTopUp(ctx, 35);
    expect(ctx.categories.lands).toHaveLength(35);
  });
});

// E1005: in 'Available only' mode the top-up padded with basics the player does
// not have free, past the copies generateLands itself had capped at.
describe("the top-up respects the 'available' basic counts", () => {
  const counts = new Map([
    ['Island', 3],
    ['Swamp', 1],
  ]);
  const availableBasicCount = (name: string) => counts.get(name) ?? 0;

  it('stops at the free copies and counts the ones already seated', async () => {
    const categories = emptyCategories();
    categories.lands = [basic('Island'), basic('Island')];
    const ctx: LandTopUpContext = { colorIdentity: ['U', 'B'], categories, availableBasicCount };
    await runLandDeficitTopUp(ctx, 12);
    const n = (name: string) => categories.lands.filter((c) => c.name === name).length;
    expect(n('Island')).toBe(3);
    expect(n('Swamp')).toBe(1);
    expect(categories.lands).toHaveLength(4);
  });

  it('the last-resort pad still reaches the deck size: size beats availability', async () => {
    const categories = emptyCategories();
    const ctx: LandTopUpContext = { colorIdentity: ['U', 'B'], categories, availableBasicCount };
    expect(await runLastResortLandFill(ctx, 99, 90)).toBe(9);
    expect(categories.lands).toHaveLength(9);
  });

  it('without the limit it pads the whole deficit', async () => {
    const categories = emptyCategories();
    const ctx: LandTopUpContext = { colorIdentity: ['U', 'B'], categories };
    await runLandDeficitTopUp(ctx, 12);
    expect(categories.lands).toHaveLength(12);
  });
});

// E1142: the generator and the top-up read one answer for "how many free copies
// of this basic". A collection that lists no basic means basics are not
// tracked; one that lists any is taken at its word, an unlisted basic at zero.
describe('landTopUpContextFor reads freeBasicCopies', () => {
  const limit = (counts: Map<string, number>, strategy: CollectionStrategy = 'available') =>
    landTopUpContextFor(['U'], emptyCategories(), false, strategy, counts).availableBasicCount;

  it('reads a collection with no basics as untracked', () => {
    expect(limit(new Map([['Brainstorm', 1]]))).toBeUndefined();
  });

  it('holds a collection that tracks basics to its counts, an unlisted one at zero', () => {
    const f = limit(new Map([['Forest', 20]]));
    expect(f?.('Forest')).toBe(20);
    expect(f?.('Wastes')).toBe(0);
  });

  it('binds only under "Only mine"', () => {
    expect(limit(new Map([['Forest', 20]]), 'full')).toBeUndefined();
  });
});

// E1142: an exclusion holds for a basic like any card, in every pad.
describe('the top-up never pads an excluded basic', () => {
  const n = (lands: ScryfallCard[], name: string) => lands.filter((c) => c.name === name).length;

  it('gives an excluded basic share to the other colors', async () => {
    const categories = emptyCategories();
    const ctx: LandTopUpContext = {
      colorIdentity: ['U', 'B'],
      categories,
      bannedCards: new Set(['Island']),
    };
    await runLandDeficitTopUp(ctx, 12);
    expect(n(categories.lands, 'Island')).toBe(0);
    expect(n(categories.lands, 'Swamp')).toBe(12);
  });

  it('pads no Wastes in place of a mono-color deck excluded basic, last resort included', async () => {
    const categories = emptyCategories();
    const ctx: LandTopUpContext = {
      colorIdentity: ['U'],
      categories,
      bannedCards: new Set(['Island']),
    };
    await runLandDeficitTopUp(ctx, 12);
    expect(await runLastResortLandFill(ctx, 99, 90)).toBe(0);
    expect(categories.lands).toEqual([]);
  });

  it('pads no excluded Wastes in a colorless deck', async () => {
    const categories = emptyCategories();
    const ctx: LandTopUpContext = {
      colorIdentity: [],
      categories,
      bannedCards: new Set(['Wastes']),
    };
    await runLandDeficitTopUp(ctx, 12);
    expect(categories.lands).toEqual([]);
  });
});

// A basic that didn't load is recorded where it failed, so the shortfall report
// names it from the failure, not from a basic with no copy seated.
describe('the top-up records a basic whose lookup failed', () => {
  it('names the failed basic and pads the others', async () => {
    offline.add('Swamp');
    try {
      const categories = emptyCategories();
      const failedBasics = new Set<string>();
      const ctx = { colorIdentity: ['U', 'B'], categories, failedBasics };
      await runLandDeficitTopUp(ctx, 12);
      expect([...failedBasics]).toEqual(['Swamp']);
      expect(categories.lands.every((c) => c.name === 'Island')).toBe(true);
    } finally {
      offline.clear();
    }
  });

  it('records nothing when every basic loads', async () => {
    const failedBasics = new Set<string>();
    const ctx = { colorIdentity: ['U', 'B'], categories: emptyCategories(), failedBasics };
    await runLandDeficitTopUp(ctx, 12);
    expect(failedBasics.size).toBe(0);
  });
});

describe('runLastResortLandFill', () => {
  it('never adds to a deck already at target size', async () => {
    const ctx: LandTopUpContext = { colorIdentity: ['G'], categories: emptyCategories() };
    expect(await runLastResortLandFill(ctx, 99, 99)).toBe(0);
    expect(ctx.categories.lands).toHaveLength(0);
  });
});

// Item D: an upstream land-generation duplicate (observed: Sokenzan, Crucible
// of Defiance 2x on a land-heavy deck) must be collapsed by the padding
// passes, since they're the last code to touch categories.lands. Basics
// stay duplicable (Commander's singleton rule doesn't apply to them).
describe('nonbasic land dedupe (item D)', () => {
  it('runLandDeficitTopUp collapses a duplicate nonbasic before computing the deficit', async () => {
    const categories = emptyCategories();
    categories.lands = [
      nonbasicLand('Sokenzan, Crucible of Defiance'),
      nonbasicLand('Sokenzan, Crucible of Defiance'),
      ...Array.from({ length: 33 }, (_, i) => card(`Land${i}`)),
    ];
    const ctx: LandTopUpContext = { colorIdentity: ['R'], categories };
    // 35 unique lands after dedupe (34 - 1 duplicate = 34) → 1 basic added.
    await runLandDeficitTopUp(ctx, 35);
    const sokenzanCount = ctx.categories.lands.filter(
      (c) => c.name === 'Sokenzan, Crucible of Defiance'
    ).length;
    expect(sokenzanCount).toBe(1);
    expect(ctx.categories.lands).toHaveLength(35);
  });

  it('runLastResortLandFill collapses a duplicate nonbasic and corrects the shortage math', async () => {
    const categories = emptyCategories();
    categories.lands = [
      nonbasicLand('Sokenzan, Crucible of Defiance'),
      nonbasicLand('Sokenzan, Crucible of Defiance'),
    ];
    const ctx: LandTopUpContext = { colorIdentity: ['R'], categories };
    // 2 nominal cards, but only 1 is genuinely distinct after dedupe — the
    // real shortage against a 3-card target is 2, not 1.
    const added = await runLastResortLandFill(ctx, 3, 2);
    expect(added).toBe(2);
    const sokenzanCount = ctx.categories.lands.filter(
      (c) => c.name === 'Sokenzan, Crucible of Defiance'
    ).length;
    expect(sokenzanCount).toBe(1);
    expect(ctx.categories.lands).toHaveLength(3);
  });

  it('never collapses duplicate basics', async () => {
    const categories = emptyCategories();
    categories.lands = [basic('Mountain'), basic('Mountain'), basic('Mountain')];
    const ctx: LandTopUpContext = { colorIdentity: ['R'], categories };
    await runLandDeficitTopUp(ctx, 3);
    expect(ctx.categories.lands).toHaveLength(3);
  });
});

// Regression for the "2 cards over the Commander limit (99)" generation
// failure: generateLands under-delivered lands (e.g. the owned-basics cap in
// "Available only" collection mode) while the nonland passes overshot. The
// top-up used to run AFTER Smart Trim — the trim brought the deck to exactly
// targetDeckSize, then the land-count-gated top-up pushed basics on top with
// no total-count awareness, shipping an over-size deck the generation gate
// rejected. Topping up BEFORE the trim lets the trim reconcile the surplus
// while its land budget protects the freshly added basics.
describe('land top-up before Smart Trim (over-size regression)', () => {
  it('lands under target + nonland overshoot converges to exact deck size', async () => {
    const categories = emptyCategories();
    categories.lands = Array.from({ length: 33 }, (_, i) => card(`Land${i}`));
    categories.creatures = Array.from({ length: 70 }, (_, i) => card(`Creature${i}`));
    const state = {
      categories,
      comboCardNames: new Set<string>(),
      currentRoleCounts: { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 },
      context: { customization: {} },
    } as unknown as GenerationState;
    const ctx: LandTopUpContext = { colorIdentity: ['G', 'W', 'U'], categories };

    // The orchestrator's order (deckGenerator.ts): top-up, then trim.
    await runLandDeficitTopUp(ctx, 35);
    smartTrimPhase(state, { targetDeckSize: 99, landTarget: 35, roleTargets: null });

    expect(countAllCards(state)).toBe(99);
    expect(categories.lands).toHaveLength(35);
  });

  it('deckGenerator orchestrates the top-up before the trim', () => {
    const src = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'deckGenerator.ts'),
      'utf8'
    );
    const topUp = src.indexOf('await runLandDeficitTopUp(landTopUpCtx');
    const trim = src.indexOf('smartTrimPhase(state');
    expect(topUp).toBeGreaterThan(-1);
    expect(trim).toBeGreaterThan(-1);
    expect(topUp).toBeLessThan(trim);
  });
});
