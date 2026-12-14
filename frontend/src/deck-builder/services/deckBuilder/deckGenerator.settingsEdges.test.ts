// E1142: settings the generator accepts at their edges, end to end over the
// offline settings-universe pool. Each case ships a deck the player can read:
// a $0 budget is a budget, an excluded basic stays out, a lock beats "Skip my
// cards", and a colorless deck with no Wastes to seat says why it is short.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { H } from './__fixtures__/settings-mocks';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { sweepUnownedLands } from './deckGeneration/ownedLandSweep';
import { COMMANDER, POOL, baseContext, customization } from './__fixtures__/settings-universe';
import type { ScryfallCard } from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';

// The real sweep, wrapped so one case can make it find unowned lands to take out.
vi.mock('./deckGeneration/ownedLandSweep', async (orig) => {
  const actual = await orig<typeof import('./deckGeneration/ownedLandSweep')>();
  return { sweepUnownedLands: vi.fn(actual.sweepUnownedLands) };
});

type Deck = Awaited<ReturnType<typeof generateDeck>>;
// Recorded from main (f5a5f1b4a): see the D2 case below. Every one of the
// pool's 30 utility lands, then 7 Forest padded after.
const MAIN_MONO_G_LANDS: Record<string, number> = Object.fromEntries([
  ['Forest', 7],
  ...Array.from({ length: 30 }, (_, i) => [`Utility Land ${i + 1}`, 1]),
]);
const cardsOf = (deck: Deck) => Object.values(deck.categories).flat();
const namesOf = (deck: Deck) => cardsOf(deck).map((c) => c.name);
const landMiss = (deck: Deck) => deck.targetMisses?.find((m) => m.key === 'lands');

beforeEach(() => {
  H.reset();
  H.allBasics = true;
  clearGenerationCache();
});

describe('a $0 budget', () => {
  it('is a budget: the deck that costs money against it reports the miss', async () => {
    const ctx = baseContext();
    ctx.customization = customization({ deckBudget: 0 });
    const deck = await generateDeck(ctx);
    expect(deck.budgetNote).toMatch(/over your \$0 budget/);
    const miss = deck.targetMisses?.find((m) => m.key === 'budget');
    expect(miss).toMatchObject({ asked: 0, currency: 'USD' });
    expect(miss!.got).toBeGreaterThan(0);
  });
});

function onlyMine(ctx: GenerationContext, basics: Record<string, number>) {
  // The pool's own cards; the basics it holds are set by `basics` alone.
  const names = [...POOL.scMap.values()]
    .filter((c) => !c.type_line.includes('Basic'))
    .map((c) => c.name);
  ctx.customization = customization({ collectionMode: true, collectionStrategy: 'available' });
  ctx.collectionNames = new Set([...names, ...Object.keys(basics)]);
  ctx.collectionAvailableCounts = new Map<string, number>([
    ...names.map((n): [string, number] => [n, 1]),
    ...Object.entries(basics),
  ]);
  ctx.collectionPool = names.map((name) => ({ name, colorIdentity: [] }));
}

describe('an excluded basic', () => {
  for (const field of ['bannedCards', 'tempBannedCards'] as const) {
    it(`is never seated (${field}), and the short land count names it`, async () => {
      const ctx = baseContext();
      ctx.customization = customization({ [field]: ['Forest'] });
      const deck = await generateDeck(ctx);
      expect(namesOf(deck)).not.toContain('Forest');
      // Mono-green: no other basic can take Forest's slots, and the pool has
      // fewer nonbasic lands than the plan has land slots.
      expect(landMiss(deck)?.cause).toBe(
        'you excluded Forest, and too few other lands fit this deck'
      );
      // Spells take the rest: the deck is full size, land-light, and says so
      // where the land-count check reads it. Nothing refuses it.
      const lands = deck.categories.lands.length;
      expect(cardsOf(deck)).toHaveLength(99);
      expect(deck.landCountNote).toContain(
        `You excluded Forest, and too few other lands fit this deck. Delivered ${lands} lands, and spells fill the rest. Take Forest off your excluded cards for more lands.`
      );
      expect(deck.buildRefusal).toBeUndefined();
    });
  }
});

describe('"Skip my cards"', () => {
  const LOCKED = 'Enchantment_15'; // low on the page: seated only if the lock holds

  it('keeps a locked card the player owns, with no ban note', async () => {
    expect(POOL.scMap.has(LOCKED)).toBe(true);
    const ctx = baseContext();
    ctx.customization = customization({
      collectionMode: true,
      collectionStrategy: 'exclude',
      lockedCards: [LOCKED],
    });
    ctx.excludedOwnedNames = new Set([LOCKED, 'Creature_1']);
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).toContain(LOCKED);
    expect(namesOf(deck)).not.toContain('Creature_1');
    expect(deck.mustIncludeSkippedNote ?? '').not.toContain('ban list');
  });
});

describe('a colorless deck with no Wastes to seat', () => {
  const colorless = (c: ScryfallCard): ScryfallCard => ({
    ...c,
    colors: [],
    color_identity: [],
    mana_cost: c.cmc > 0 ? `{${c.cmc}}` : '',
  });

  function colorlessCtx(): GenerationContext {
    H.transform = colorless;
    const ctx = baseContext();
    ctx.commander = colorless(COMMANDER);
    ctx.colorIdentity = [];
    return ctx;
  }

  // The pool's utility lands make no colorless mana, so none stands in for a Wastes.
  const rest = 'and too few other lands that make colorless mana fit this deck';

  it('names a failed Wastes lookup as the cause of the short land count', async () => {
    const ctx = colorlessCtx();
    H.failBasics.add('Wastes');
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).not.toContain('Wastes');
    expect(landMiss(deck)?.cause).toBe(`Wastes didn't load, ${rest}`);
  });

  // D6: a collection that lists no basic does not track them, so a deck with
  // no Wastes under "Only mine" lost them to the lookup, not to free copies.
  it('names a failed Wastes lookup under "Only mine" when the collection lists no basic', async () => {
    const ctx = colorlessCtx();
    onlyMine(ctx, {});
    H.failBasics.add('Wastes');
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).not.toContain('Wastes');
    expect(landMiss(deck)?.cause).toBe(`Wastes didn't load, ${rest}`);
  });

  it('seats no Wastes under "Only mine" when the collection tracks basics but has none free', async () => {
    const ctx = colorlessCtx();
    onlyMine(ctx, { Forest: 20 });
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).not.toContain('Wastes');
    expect(landMiss(deck)?.cause).toBe(`you have no free Wastes, ${rest}`);
  });

  it('reads a collection with no basics as basics not tracked: the deck reaches its lands', async () => {
    const ctx = colorlessCtx();
    onlyMine(ctx, {});
    const deck = await generateDeck(ctx);
    expect(deck.categories.lands).toHaveLength(deck.composition!.lands);
    expect(landMiss(deck)).toBeUndefined();
  });
});

// D2: an "Only mine" collection that lists no basic builds the lands main
// built: owned nonbasics first, then basics, unbounded. Recorded from main
// (f5a5f1b4a) with this harness; a change to it goes through the deck-gen eval.
describe('an "Only mine" collection that lists no basic', () => {
  const landsOf = (deck: Deck) => {
    const tally = new Map<string, number>();
    for (const c of deck.categories.lands) tally.set(c.name, (tally.get(c.name) ?? 0) + 1);
    return Object.fromEntries([...tally].sort(([a], [b]) => a.localeCompare(b)));
  };

  it('builds the lands main built, mono-green', async () => {
    const ctx = baseContext();
    onlyMine(ctx, {});
    const deck = await generateDeck(ctx);
    expect(landsOf(deck)).toEqual(MAIN_MONO_G_LANDS);
  });
});

// D1: the sweep is the last phase that changes the land count, so the
// shortfall report reads the deck after it. Here a late phase "seated" every
// nonbasic land unowned: the sweep takes them out, has no owned spare, and
// cannot pad the excluded Forest.
describe('the land shortfall after the owned-land sweep', () => {
  it('describes the deck the sweep left, in the note, the refusal and the miss', async () => {
    vi.mocked(sweepUnownedLands).mockImplementationOnce(
      async (state, owned, relaxed, spares, topUp) => {
        const lands = new Set([...state.categories.lands, ...spares].map((c) => c.name));
        const unowned = new Set([...(owned ?? [])].filter((n) => !lands.has(n)));
        const real = await vi.importActual<typeof import('./deckGeneration/ownedLandSweep')>(
          './deckGeneration/ownedLandSweep'
        );
        return real.sweepUnownedLands(state, unowned, relaxed, spares, topUp);
      }
    );
    const ctx = baseContext();
    onlyMine(ctx, {});
    ctx.customization = { ...ctx.customization, bannedCards: ['Forest'] };
    const deck = await generateDeck(ctx);
    const lands = deck.categories.lands.length;
    const cards = cardsOf(deck).length;
    expect(namesOf(deck)).not.toContain('Forest');
    expect(cards).toBeLessThan(99);
    expect(landMiss(deck)).toMatchObject({
      got: lands,
      cause: 'you excluded Forest, and too few other lands fit this deck',
    });
    expect(deck.landCountNote).toContain(`Delivered ${lands} land`);
    expect(deck.buildRefusal).toBe(
      `Couldn't build this deck: you excluded Forest, and too few other lands fit this deck. Only ${cards} of its 99 cards fit, ${lands} of them lands. Take Forest off your excluded cards to build it.`
    );
  });
});
