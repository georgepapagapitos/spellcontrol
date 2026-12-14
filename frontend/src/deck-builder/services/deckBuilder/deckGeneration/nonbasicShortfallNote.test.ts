import { describe, it, expect } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import {
  buildNonbasicShortfallNote,
  landPriceFacts,
  withNonbasicShortfall,
} from './nonbasicShortfallNote';

// Lands from the Atraxa budget75 build (E552): 20 nonbasics against a target
// of 23, the rest basics, with $0.14 of the $75 left when the land base ran.
const land = (name: string, type_line = 'Land') => ({ name, type_line }) as ScryfallCard;
const NONBASICS = [
  'Command Tower',
  'Exotic Orchard',
  'Path of Ancestry',
  'Opulent Palace',
  'Seaside Citadel',
  'Thriving Isle',
].map((n) => land(n));
const BASICS = [land('Island', 'Basic Land — Island'), land('Forest', 'Basic Land — Forest')];

describe('buildNonbasicShortfallNote', () => {
  const lands = [...NONBASICS, ...BASICS];

  it('names the slots a basic took when a price ceiling left the target short', () => {
    expect(buildNonbasicShortfallNote({ lands, targetNonBasic: 7, reason: 'budget' })).toBe(
      '1 nonbasic slot went to a basic: no fitting land under the budget.'
    );
    expect(buildNonbasicShortfallNote({ lands, targetNonBasic: 8, reason: 'budget' })).toBe(
      '2 nonbasic slots went to basics: no fitting land under the budget.'
    );
  });

  it('stays silent when the target was met or exceeded', () => {
    expect(buildNonbasicShortfallNote({ lands, targetNonBasic: 6, reason: 'budget' })).toBe(
      undefined
    );
    expect(buildNonbasicShortfallNote({ lands, targetNonBasic: 5, reason: 'pool' })).toBe(
      undefined
    );
  });

  // Zo-Zu, 2026-10-12: an owned-only build asked for 6 nonbasics, seated 3 and
  // said nothing, because the note fired only under a price ceiling.
  it('names a shortfall with no price ceiling, by its cause', () => {
    expect(buildNonbasicShortfallNote({ lands, targetNonBasic: 8, reason: 'collection' })).toBe(
      '2 nonbasic slots went to basics: no other fitting land in your collection.'
    );
    expect(buildNonbasicShortfallNote({ lands, targetNonBasic: 7, reason: 'pool' })).toBe(
      '1 nonbasic slot went to a basic: no other fitting land for this deck.'
    );
  });
});

describe('withNonbasicShortfall', () => {
  const lands = [...NONBASICS, ...BASICS];
  it('appends to an existing land note and stands alone otherwise', () => {
    expect(withNonbasicShortfall('Auto-tuned.', lands, 7, { deckBudget: 75 })).toBe(
      'Auto-tuned. 1 nonbasic slot went to a basic: no fitting land under the budget.'
    );
    expect(withNonbasicShortfall(undefined, lands, 7, { maxCardPrice: 1 })).toContain('1 nonbasic');
    expect(withNonbasicShortfall('Auto-tuned.', lands, 6, {})).toBe('Auto-tuned.');
  });

  it('reads the budget first, then the collection, then the pool', () => {
    expect(withNonbasicShortfall(undefined, lands, 7, { deckBudget: 75 }, true)).toContain(
      'under the budget'
    );
    expect(withNonbasicShortfall(undefined, lands, 7, {}, true)).toContain('in your collection');
    expect(withNonbasicShortfall(undefined, lands, 7, {})).toContain('for this deck');
  });

  // Ulamog, "available only": 6 free Wastes, so owned colorless lands took the
  // basic slots past the nonbasic target, and the note says why.
  it('names basic slots an owned-only build gave to nonbasics', () => {
    expect(withNonbasicShortfall(undefined, lands, 4, {}, true)).toBe(
      '2 basic slots went to nonbasic lands: too few free basics in your collection.'
    );
    expect(withNonbasicShortfall(undefined, lands, 5, {}, true)).toContain(
      '1 basic slot went to a nonbasic land'
    );
    // Past the target without an owned-only strategy is the user's own count.
    expect(withNonbasicShortfall(undefined, lands, 4, {})).toBe(undefined);
  });
});

// E1147: Atraxa $100 cut seven $0.26-0.61 duals to basics and said "no fitting
// land under the budget" while a $51.93 Urborg stayed. The budget clause now
// holds only when no fitting land left out (the land pass's spares) fits what
// is left of the budget.
describe('the budget clause against the lands left out (E1147)', () => {
  const urborg = land('Urborg, Tomb of Yawgmoth');
  const lands = [urborg, ...NONBASICS, ...BASICS];
  const PRICE: Record<string, number> = {
    'Urborg, Tomb of Yawgmoth': 51.93,
    'Command Tower': 0.3,
    'Exotic Orchard': 0.35,
    'Path of Ancestry': 0.25,
    'Opulent Palace': 0.2,
    'Seaside Citadel': 0.22,
    'Thriving Isle': 0.15,
    Island: 0.05,
    Forest: 0.05,
    'Watery Grave': 0.26,
    'Breeding Pool': 0.61,
  };
  const priceOf = (c: ScryfallCard) => PRICE[c.name] ?? null;
  const spare = land('Watery Grave');
  const note = (spend: number, spares: ScryfallCard[], seated = lands) =>
    withNonbasicShortfall(undefined, seated, 8, { deckBudget: 100 }, false, {
      spend,
      facts: landPriceFacts(seated, spares, priceOf),
    });

  it('names the pricier land when a cheaper fitting one fits the budget', () => {
    expect(note(93, [spare])).toBe(
      '1 nonbasic slot went to a basic: the land budget went to pricier lands such as Urborg, Tomb of Yawgmoth ($51.93).'
    );
  });

  it('says the land share ran out when no seated land costs more than the one left out', () => {
    const cheap = [...NONBASICS.slice(0, 5), ...BASICS];
    expect(note(93, [land('Breeding Pool')], cheap)).toBe(
      '2 nonbasic slots went to basics: the budget left for lands ran out.'
    );
  });

  it('blames the budget only when no land left out fits what is left of it', () => {
    expect(note(99.9, [spare])).toBe(
      '1 nonbasic slot went to a basic: no fitting land under the budget.'
    );
  });

  // Spares leave out colorless-only lands, and a land the budget pass cut is no
  // spare: with none left out, the spend alone decides, as before.
  it('keeps the budget clause when no spare is left out', () => {
    expect(note(99.9, [urborg])).toBe(
      '1 nonbasic slot went to a basic: no fitting land under the budget.'
    );
  });
});
