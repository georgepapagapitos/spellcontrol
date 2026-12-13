// E1142: settings the generator accepts at their edges, end to end over the
// offline settings-universe pool. Each case ships a deck the player can read:
// a $0 budget is a budget, an excluded basic stays out, a lock beats "Skip my
// cards", and a colorless deck with no Wastes to seat says why it is short.
import { beforeEach, describe, expect, it } from 'vitest';
import { H } from './__fixtures__/generation-harness';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { COMMANDER, POOL, baseContext, customization } from './__fixtures__/settings-universe';
import type { ScryfallCard } from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';

type Deck = Awaited<ReturnType<typeof generateDeck>>;
const cardsOf = (deck: Deck) => Object.values(deck.categories).flat();
const namesOf = (deck: Deck) => cardsOf(deck).map((c) => c.name);
const landMiss = (deck: Deck) => deck.targetMisses?.find((m) => m.key === 'lands');

beforeEach(() => {
  H.reset();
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
        `You excluded Forest, and too few other lands fit this deck. Delivered ${lands} lands, and spells fill the rest.`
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

  // The pool's utility lands make no colorless mana, so none stands in for a Wastes.
  const rest = 'and too few other lands that make colorless mana fit this deck';

  it('names a failed Wastes lookup as the cause of the short land count', async () => {
    const ctx = colorlessCtx();
    H.failBasics.add('Wastes');
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).not.toContain('Wastes');
    expect(landMiss(deck)?.cause).toBe(`Wastes could not be looked up, ${rest}`);
  });

  it('seats no Wastes under "Only mine" when the collection tracks basics but has none free', async () => {
    const ctx = colorlessCtx();
    onlyMine(ctx, { Forest: 20 });
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).not.toContain('Wastes');
    expect(landMiss(deck)?.cause).toBe(`you have no free Wastes, ${rest}`);
  });

  it('reads a collection with no basics as basics not tracked: the plan seats its Wastes', async () => {
    const ctx = colorlessCtx();
    onlyMine(ctx, {});
    const deck = await generateDeck(ctx);
    expect(deck.categories.lands).toHaveLength(deck.composition!.lands);
    expect(landMiss(deck)).toBeUndefined();
    // The basic slots were Wastes from the start, not nonbasics topped up later.
    expect(deck.landCountNote ?? '').not.toMatch(/too few free basics/);
  });
});
