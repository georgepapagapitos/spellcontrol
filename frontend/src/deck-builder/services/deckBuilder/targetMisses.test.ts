// @vitest-environment node
//
// E1006: the generic "target missed" channel, over the same real-card fixtures
// as the invariant checker it reads.
import { beforeAll, describe, expect, it } from 'vitest';
import { checkDeckInvariants } from './deckInvariants';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import {
  basicShortfallCause,
  basicShortfallReport,
  computeTargetMisses,
  describeTargetMiss,
  poolExhaustionCause,
  TARGET_OF_CHECK,
} from './targetMisses';
import {
  assemble,
  card,
  cleanCategories,
  context,
  customization,
  loadTaggerSnapshot,
  swap,
} from './__fixtures__/invariant-deck';

beforeAll(loadTaggerSnapshot);

const miss = (misses: ReturnType<typeof computeTargetMisses>, key: string) =>
  misses.find((m) => m.key === key);

describe('computeTargetMisses', () => {
  it('reports nothing for a deck that hit every number', () => {
    expect(computeTargetMisses(assemble(cleanCategories()), context())).toEqual([]);
  });

  it('names a nonbasic shortfall by the pool when nothing else limited it', () => {
    const m = computeTargetMisses(
      assemble(cleanCategories()),
      context({ customization: customization({ nonBasicLandCount: 8 }) })
    );
    expect(miss(m, 'nonbasic')).toEqual({
      key: 'nonbasic',
      asked: 8,
      got: 3,
      cause: 'no other fitting land for this deck',
    });
  });

  it('does not blame the budget just because one is set', () => {
    const m = computeTargetMisses(
      assemble(cleanCategories()),
      context({ customization: customization({ nonBasicLandCount: 8, deckBudget: 5000 }) })
    );
    expect(miss(m, 'nonbasic')?.cause).toBe('no other fitting land for this deck');
  });

  // E1147: with a fitting land left out that fits the budget, the slot went to a
  // basic for another reason; the build's land prices name it.
  it('names the pricier land when a cheaper fitting one was left out', () => {
    const deck = assemble(cleanCategories());
    // The spend reached the budget, with $0.50 left: room for the $0.30 land.
    const spend = Object.values(deck.categories)
      .flat()
      .reduce((n, c) => n + (parseFloat(getCardPrice(c, 'USD') ?? '') || 0), 0);
    const m = computeTargetMisses(
      deck,
      context({
        customization: customization({ nonBasicLandCount: 8, deckBudget: spend + 0.5 }),
      }),
      {
        landFacts: {
          cheapestLeftOut: 0.3,
          pricierLand: { name: "Karn's Bastion", price: 0.9 },
        },
      }
    );
    expect(miss(m, 'nonbasic')?.cause).toBe(
      "the land budget went to pricier lands such as Karn's Bastion ($0.90)"
    );
  });

  it('blames a price limit only when one was set', () => {
    const m = computeTargetMisses(
      assemble(cleanCategories()),
      context({ customization: customization({ nonBasicLandCount: 8, maxCardPrice: 1 }) })
    );
    expect(miss(m, 'nonbasic')?.cause).toBe('no fitting land under the price limit');
  });

  it('blames the coherence repair that swapped a nonbasic for a basic', () => {
    const cats = cleanCategories();
    swap(cats, "Karn's Bastion", card('Forest'));
    const deck = assemble(cats, {
      coherenceRepairs: [{ cut: "Karn's Bastion", added: 'Forest', reason: 'colorless utility' }],
    });
    expect(miss(computeTargetMisses(deck, context()), 'nonbasic')).toMatchObject({
      asked: 3,
      got: 2,
      cause: 'the deck check swapped a land that does not fit for a basic',
    });
  });

  it('blames the collection only for an owned-only build', () => {
    const cz = (collectionStrategy: 'full' | 'prefer') =>
      customization({ nonBasicLandCount: 8, collectionStrategy });
    const owned = new Set(['Command Tower']);
    const only = computeTargetMisses(
      assemble(cleanCategories()),
      context({ customization: cz('full'), collectionNames: owned })
    );
    expect(miss(only, 'nonbasic')?.cause).toBe('no other fitting land in your collection');
    const prefer = computeTargetMisses(
      assemble(cleanCategories()),
      context({ customization: cz('prefer'), collectionNames: owned })
    );
    expect(miss(prefer, 'nonbasic')?.cause).toBe('no other fitting land for this deck');
  });

  it('reports a typed land count the deck did not reach', () => {
    const typed = computeTargetMisses(
      assemble(cleanCategories()),
      context({ customization: customization({ landCount: 40 }) })
    );
    expect(miss(typed, 'lands')).toMatchObject({ asked: 40, got: 37 });
  });

  // The generator planned 70 lands and the fixture deck holds 37.
  const planned70 = (extra: object = {}) => {
    const base = assemble(cleanCategories());
    return { ...base, composition: { ...base.composition!, lands: 70 }, ...extra };
  };

  it('names the collection when an owned-only deck lands short of the lands it asked for (E1009)', () => {
    const short = (strategy: 'full' | 'available' | 'prefer', owned?: Set<string>) =>
      miss(
        computeTargetMisses(
          planned70(),
          context({
            customization: customization({ landCount: 70, collectionStrategy: strategy }),
            collectionNames: owned,
          })
        ),
        'lands'
      );
    const owned = new Set(['Brainstorm']);
    for (const strategy of ['full', 'available'] as const) {
      expect(short(strategy, owned)).toMatchObject({
        asked: 70,
        got: 37,
        cause: 'your collection has too few lands that fit this deck',
      });
    }
    // Not owned-only: the collection did not limit it, so it is not blamed.
    expect(short('prefer', owned)?.cause).toBeNull();
    expect(short('full')?.cause).toBeNull();
  });

  it('does not add a land cause when the generator already explained the land count', () => {
    const deck = planned70({ landCountNote: 'Cut to 62 lands for the curve.' });
    const m = computeTargetMisses(
      deck,
      context({
        customization: customization({ landCount: 70, collectionStrategy: 'full' }),
        collectionNames: new Set(['Brainstorm']),
      })
    );
    expect(miss(m, 'lands')?.cause).toBeNull();
  });

  it('holds an untouched land count to the generator plan, not the store default', () => {
    // One land short of the store default, so the lands check fires at all.
    const categories = cleanCategories();
    categories.lands = categories.lands.slice(1);
    const base = assemble(categories);
    const deck = { ...base, composition: { ...base.composition!, lands: 62 } };
    const m = computeTargetMisses(
      deck,
      context({ customization: customization({ landCount: 37, nonBasicLandCount: 15 }) })
    );
    expect(miss(m, 'lands')).toMatchObject({ asked: 62, got: 36 });
  });

  it('reports a blown budget with its currency', () => {
    const m = computeTargetMisses(
      assemble(cleanCategories()),
      context({ customization: customization({ deckBudget: 20 }) })
    );
    const b = miss(m, 'budget');
    expect(b).toMatchObject({ asked: 20, currency: 'USD', cause: null });
    expect(b!.got).toBeGreaterThan(21);
  });

  // E1142: a $0 budget read as "no budget", so a deck that cost money against it
  // reported nothing.
  it('reports a $0 budget the deck spent past', () => {
    const b = miss(
      computeTargetMisses(
        assemble(cleanCategories()),
        context({ customization: customization({ deckBudget: 0 }) })
      ),
      'budget'
    );
    expect(b).toMatchObject({ asked: 0, currency: 'USD' });
    expect(b!.got).toBeGreaterThan(0);
  });

  // E1142: a short deck whose basics could not fill the gap says why.
  it('names the excluded basic when the lands come up short', () => {
    const lands = (banned: string[]) =>
      miss(
        computeTargetMisses(
          planned70(),
          context({ customization: customization({ landCount: 70 }) }),
          { bannedCards: new Set(banned) }
        ),
        'lands'
      );
    expect(lands(['Island'])).toMatchObject({
      asked: 70,
      got: 37,
      cause: 'you excluded Island, and too few other lands fit this deck',
    });
    expect(lands(['Forest', 'Island'])?.cause).toBe(
      'you excluded Forest and Island, and too few other lands fit this deck'
    );
    // A basic outside the identity is no reason.
    expect(lands(['Swamp'])?.cause).toBeNull();
  });

  it('gives a blown budget the reason the converge recorded', () => {
    const m = computeTargetMisses(
      assemble(cleanCategories()),
      context({ customization: customization({ deckBudget: 20 }) }),
      {
        budgetResidualReason:
          'no cheaper alternative for the remaining cards. 2 cards have no price data',
      }
    );
    expect(miss(m, 'budget')?.cause).toBe('no cheaper alternative for the remaining cards');
  });

  it('falls back to the pool that limited a blown budget', () => {
    const m = computeTargetMisses(
      assemble(cleanCategories()),
      context({ customization: customization({ deckBudget: 20, scryfallQuery: 't:elf' }) })
    );
    expect(miss(m, 'budget')?.cause).toBe('your Scryfall filter has no cheaper card that fits');
  });

  it('reports a partial owned share that fell short', () => {
    const m = computeTargetMisses(
      assemble(cleanCategories()),
      context({
        customization: customization({
          collectionStrategy: 'partial',
          collectionOwnedPercent: 50,
        }),
        collectionNames: new Set(['Brainstorm']),
      })
    );
    const o = miss(m, 'owned');
    expect(o?.asked).toBe(50);
    expect(o!.got).toBeLessThan(45);
  });
});

describe('every user-target invariant has a targetMisses entry', () => {
  it('maps exactly the four typed targets', () => {
    const mapped = Object.values(TARGET_OF_CHECK).filter((k) => k !== null);
    expect([...mapped].sort()).toEqual(['budget', 'lands', 'nonbasic', 'owned']);
  });

  it('turns each mapped check a deck trips into an entry of that key', () => {
    const cz = customization({
      landCount: 40,
      nonBasicLandCount: 8,
      deckBudget: 20,
      collectionStrategy: 'partial',
      collectionOwnedPercent: 50,
    });
    const ctx = context({ customization: cz, collectionNames: new Set(['Brainstorm']) });
    const deck = assemble(cleanCategories());
    const tripped = new Set(checkDeckInvariants(deck, ctx).map((v) => TARGET_OF_CHECK[v.check]));
    tripped.delete(null);
    expect([...tripped].sort()).toEqual(['budget', 'lands', 'nonbasic', 'owned']);
    const keys = computeTargetMisses(deck, ctx).map((m) => m.key);
    expect(keys.sort()).toEqual(['budget', 'lands', 'nonbasic', 'owned']);
  });
});

describe('basicShortfallCause', () => {
  const rest = 'and too few other lands that make colorless mana fit this deck';
  it('names why a colorless deck seated no Wastes', () => {
    expect(basicShortfallCause([], [], new Set(['Wastes']), false)).toBe(
      `you excluded Wastes, ${rest}`
    );
    expect(basicShortfallCause([], [], undefined, true)).toBe(`you have no free Wastes, ${rest}`);
    expect(basicShortfallCause([], [], undefined, false)).toBe(
      `Wastes could not be looked up, ${rest}`
    );
  });

  it('says nothing when a basic was there to seat', () => {
    expect(basicShortfallCause([], [{ name: 'Wastes' }], undefined, true)).toBeNull();
    expect(basicShortfallCause(['G'], [], undefined, false)).toBeNull();
  });
});

describe('basicShortfallReport', () => {
  const lands = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Land ${i}` }));
  const report = (
    landCount: number,
    cards: number,
    banned = ['Forest'],
    extra: { nonbasicTarget?: number; landCountNote?: string } = {}
  ) =>
    basicShortfallReport({
      identity: ['G'],
      lands: lands(landCount),
      banned: new Set(banned),
      freeCopiesOnly: false,
      plannedLands: 36,
      nonbasicTarget: 10,
      cards,
      size: 99,
      ...extra,
    });
  const cause = 'you excluded Forest, and too few other lands fit this deck';
  const note = 'You excluded Forest, and too few other lands fit this deck.';

  it('discloses a full, land-light deck and lets it through', () => {
    expect(report(30, 99)).toEqual({
      note: `${note} Delivered 30 lands, and spells fill the rest.`,
    });
  });

  it('refuses a deck the pool could not fill to size, naming the counts', () => {
    expect(report(7, 40)).toEqual({
      note: `${note} Delivered 7 lands.`,
      refusal: `Couldn't build this deck: ${cause}. Only 40 of its 99 cards fit, 7 of them lands.`,
    });
  });

  it('refuses a full deck under the land floor (25 of 99)', () => {
    expect(report(24, 99)?.refusal).toBe(
      `Couldn't build this deck: ${cause}. Only 24 lands fit, under the 25 a deck this size needs.`
    );
    expect(report(25, 99)?.refusal).toBeUndefined();
  });

  it('says nothing when the lands are not short for want of a basic', () => {
    expect(report(36, 99)).toBeNull();
    expect(report(30, 99, [])).toBeNull();
    // An all-nonbasic plan that came up land-light wanted no basic.
    expect(report(30, 99, ['Forest'], { nonbasicTarget: 36 })).toBeNull();
  });

  it('refuses a short deck with an all-nonbasic plan: no basic could pad it', () => {
    expect(report(4, 37, ['Forest'], { nonbasicTarget: 36 })?.refusal).toBe(
      `Couldn't build this deck: ${cause}. Only 37 of its 99 cards fit, 4 of them lands.`
    );
  });

  it('folds into the land-count note, saying Delivered once', () => {
    expect(report(30, 99, ['Forest'], { landCountNote: 'Auto-tuned. Delivered 30.' })?.note).toBe(
      `Auto-tuned. Delivered 30. ${note}`
    );
  });
});

describe('poolExhaustionCause', () => {
  it('blames the collection only when it constrains the build', () => {
    expect(poolExhaustionCause({ collectionConstrains: true, hasScryfallQuery: false })).toBe(
      'your collection'
    );
    expect(poolExhaustionCause({ collectionConstrains: false, hasScryfallQuery: true })).toBe(
      'your Scryfall filter'
    );
  });
});

describe('describeTargetMiss', () => {
  it('reads as one sentence with its cause', () => {
    expect(
      describeTargetMiss({
        key: 'nonbasic',
        asked: 11,
        got: 8,
        cause: 'no fitting land under the budget',
      })
    ).toBe('Asked for 11 nonbasic lands, got 8: no fitting land under the budget.');
    expect(
      describeTargetMiss({ key: 'budget', asked: 75, got: 90.5, cause: null, currency: 'USD' })
    ).toBe('Budget of $75.00, deck costs $90.50.');
  });
});
