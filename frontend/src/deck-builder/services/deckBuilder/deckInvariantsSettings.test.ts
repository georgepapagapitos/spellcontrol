// @vitest-environment node
//
// The stress-matrix invariants (deckInvariantsSettings.ts) over the real-card
// Tatyova deck from __fixtures__/invariant-deck.ts: each check once with a deck
// that breaks it and once with one that keeps it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Customization, GeneratedDeck } from '@/deck-builder/types';
import { checkDeckInvariants, type InvariantCheck } from './deckInvariants';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import {
  assemble,
  card,
  checks,
  cleanCategories,
  context,
  customization,
  loadTaggerSnapshot,
  swap,
} from './__fixtures__/invariant-deck';
import { appGateViolations } from './deckGenerator.matrixSupport.test-matrix';

beforeAll(loadTaggerSnapshot);
afterAll(() => vi.unstubAllGlobals());

const levelOf = (v: ReturnType<typeof checkDeckInvariants>, check: InvariantCheck) =>
  v.filter((x) => x.check === check).map((x) => x.level);

function spend(deck: GeneratedDeck): number {
  return Object.values(deck.categories)
    .flat()
    .reduce((s, c) => s + (parseFloat(getCardPrice(c, 'USD') ?? '') || 0), 0);
}

describe('locks and build-around cards', () => {
  it('flags a locked card that is neither seated nor named in the skip note', () => {
    const cz = customization({ lockedCards: ['Craterhoof Behemoth'] });
    expect(
      levelOf(
        checkDeckInvariants(assemble(cleanCategories()), context({ customization: cz })),
        'locked'
      )
    ).toEqual(['HARD']);
    const told = assemble(cleanCategories(), {
      mustIncludeSkippedNote: 'Skipped 1 must-include card. Craterhoof Behemoth: off-color.',
    });
    expect(levelOf(checkDeckInvariants(told, context({ customization: cz })), 'locked')).toEqual([
      'SOFT',
    ]);
  });

  it('passes a locked card that is seated, and a lock the ban list overrules', () => {
    const cats = cleanCategories();
    swap(cats, 'Explore', card('Craterhoof Behemoth', { color_identity: ['G'] }));
    const seated = customization({ lockedCards: ['Craterhoof Behemoth'] });
    expect(
      checks(checkDeckInvariants(assemble(cats), context({ customization: seated })))
    ).not.toContain('locked');
    const banned = customization({ lockedCards: ['Wrath of God'], bannedCards: ['Wrath of God'] });
    expect(
      checks(checkDeckInvariants(assemble(cleanCategories()), context({ customization: banned })))
    ).not.toContain('locked');
  });

  it('reads buildAroundCards itself: a missing seed is HARD, a seated one passes', () => {
    const missing = customization({ buildAroundCards: ['Fact or Fiction'] });
    expect(
      levelOf(
        checkDeckInvariants(assemble(cleanCategories()), context({ customization: missing })),
        'build-around-seeds'
      )
    ).toEqual(['HARD']);
    const present = customization({ buildAroundCards: ['Brainstorm'] });
    expect(
      checks(checkDeckInvariants(assemble(cleanCategories()), context({ customization: present })))
    ).not.toContain('build-around-seeds');
  });
});

describe('budget', () => {
  const total = spend(assemble(cleanCategories()));

  it('reports an overage under 5% as SOFT budget-band, and nothing at or under budget', () => {
    const near = customization({ deckBudget: Math.floor((total / 1.03) * 100) / 100 });
    const v = checkDeckInvariants(assemble(cleanCategories()), context({ customization: near }));
    expect(levelOf(v, 'budget-band')).toEqual(['SOFT']);
    expect(checks(v)).not.toContain('budget');
    const exact = customization({ deckBudget: Math.ceil(total * 100) / 100 });
    const ok = checkDeckInvariants(assemble(cleanCategories()), context({ customization: exact }));
    expect(checks(ok).filter((c) => c.startsWith('budget'))).toEqual([]);
  });

  it('counts only the budget note as disclosure, not any note that says "budget"', () => {
    const cz = customization({ deckBudget: 20 });
    const landNote = assemble(cleanCategories(), {
      landCountNote: 'Nonbasic land budget raised to fit the manabase.',
    });
    expect(
      levelOf(checkDeckInvariants(landNote, context({ customization: cz })), 'budget')
    ).toEqual(['HARD']);
    const owned = assemble(cleanCategories(), {
      budgetNote: `Deck totals $${total.toFixed(2)}, $${(total - 20).toFixed(2)} over your $20 budget.`,
    });
    const v = checkDeckInvariants(owned, context({ customization: cz }));
    expect(levelOf(v, 'budget')).toEqual(['SOFT']);
    expect(checks(v)).not.toContain('budget-note');
  });

  it("flags a budget note whose total is not the deck's", () => {
    const cz = customization({ deckBudget: 20 });
    const wrong = assemble(cleanCategories(), {
      budgetNote: 'Deck totals $21.00, $1.00 over your $20 budget.',
    });
    expect(
      levelOf(checkDeckInvariants(wrong, context({ customization: cz })), 'budget-note')
    ).toEqual(['HARD']);
  });

  it('treats a $0 budget as a budget, as the customizer and the generator do', () => {
    const v = checkDeckInvariants(
      assemble(cleanCategories()),
      context({ customization: customization({ deckBudget: 0 }) })
    );
    expect(levelOf(v, 'budget')).toEqual(['HARD']);
  });
});

describe('land range', () => {
  it("flags a land count outside the format's range, and passes one inside it", () => {
    // The clean fixture runs 64 lands so 35 real spells fill the 99.
    expect(
      levelOf(checkDeckInvariants(assemble(cleanCategories()), context()), 'land-range')
    ).toEqual(['HARD']);
    const cats = cleanCategories();
    cats.lands = cats.lands.slice(0, 37);
    expect(checks(checkDeckInvariants(assemble(cats), context()))).not.toContain('land-range');
  });
});

describe('bracket', () => {
  const stax = (name: string) => card('Mind Stone', { name, oracle_id: `stax-${name}` });

  // The tagger files the orbs under mass land denial too, so only the stax
  // line is asserted here.
  const staxLevels = (deck: GeneratedDeck, cz: Customization) =>
    checkDeckInvariants(deck, context({ customization: cz }))
      .filter((v) => v.check === 'bracket-signals' && v.detail.includes(' stax '))
      .map((v) => v.level);

  it('flags stax over the target bracket ceiling, and passes the ceiling itself', () => {
    const cz = customization({ targetBracket: 2 });
    const over = cleanCategories();
    for (const n of ['Winter Orb', 'Static Orb', 'Damping Field']) over.synergy.push(stax(n));
    expect(staxLevels(assemble(over), cz)).toEqual(['HARD']);
    const at = cleanCategories();
    for (const n of ['Winter Orb', 'Static Orb']) at.synergy.push(stax(n));
    expect(staxLevels(assemble(at), cz)).toEqual([]);
  });

  it('flags an estimated bracket above the target, and passes one at it', () => {
    const cats = cleanCategories();
    swap(cats, 'Explore', card('Cyclonic Rift'));
    const low = checkDeckInvariants(
      assemble(cats),
      context({ customization: customization({ targetBracket: 2 }) })
    );
    expect(levelOf(low, 'bracket-estimate')).toEqual(['HARD']);
    const high = checkDeckInvariants(
      assemble(cats),
      context({ customization: customization({ targetBracket: 5 }) })
    );
    expect(checks(high)).not.toContain('bracket-estimate');
  });
});

describe('color sources', () => {
  function noBlueSources() {
    const cats = cleanCategories();
    cats.lands = cats.lands.map((c) =>
      c.name === 'Island' || c.name === 'Command Tower' ? card('Forest') : c
    );
    swap(cats, 'Arcane Signet', card('Mind Stone'));
    // A Treasure maker taps for any color.
    swap(cats, 'Tireless Provisioner', card('Craterhoof Behemoth'));
    return cats;
  }

  it('flags a color the spells need with no source, SOFT once the manabase note says so', () => {
    const v = checkDeckInvariants(assemble(noBlueSources()), context());
    expect(levelOf(v, 'color-sources')).toEqual(['HARD']);
    const told = assemble(noBlueSources(), {
      manabase: { lines: [], totalLands: 64, nonlandSources: 0, note: '12 blue sources short' },
    });
    expect(levelOf(checkDeckInvariants(told, context()), 'color-sources')).toEqual(['SOFT']);
  });

  it('passes the clean two-color deck', () => {
    expect(checks(checkDeckInvariants(assemble(cleanCategories()), context()))).not.toContain(
      'color-sources'
    );
  });
});

describe('report consistency', () => {
  const flagged = (extra: Partial<GeneratedDeck>, cz = customization()) =>
    checkDeckInvariants(assemble(cleanCategories(), extra), context({ customization: cz })).filter(
      (x) => x.check === 'report-consistency'
    );

  it('flags names the report lists that the deck does not hold', () => {
    expect(flagged({ collectionRelaxedNames: ['Craterhoof Behemoth'] })).toHaveLength(1);
    expect(flagged({ cardProvenance: { 'Fact or Fiction': 'EDHREC staple' } })).toHaveLength(1);
    expect(
      flagged({ coherenceRepairs: [{ cut: 'Explore', added: 'Fact or Fiction', reason: 'x' }] })
    ).toHaveLength(1);
    expect(
      flagged({
        buildAround: [{ seed: 'Brainstorm', broughtIn: ['Fact or Fiction'] }],
      })
    ).toHaveLength(1);
  });

  it('flags a combo marked complete with a piece missing, and a skipped pick that is seated', () => {
    const combo = {
      comboId: 'c1',
      cards: ['Brainstorm', "Thassa's Oracle"],
      results: ['Win'],
      isComplete: true,
      missingCards: [],
      deckCount: 1,
      bracket: null,
      cardCount: 2,
    };
    expect(flagged({ detectedCombos: [combo] })).toHaveLength(1);
    expect(
      flagged(
        { mustIncludeSkippedNote: 'Skipped 1 must-include card. Brainstorm: not on Arena.' },
        customization({ mustIncludeCards: ['Brainstorm'] })
      )
    ).toHaveLength(1);
  });

  it('passes a report that matches the deck, a swap a later swap undid included', () => {
    expect(
      flagged({
        collectionRelaxedNames: ['Brainstorm'],
        cardProvenance: { Ponder: 'EDHREC staple' },
        coherenceRepairs: [{ cut: 'Explore', added: 'Fact or Fiction', reason: 'x' }],
        wholeDeckSearchSwaps: [{ cut: 'Fact or Fiction', added: 'Ponder', reason: 'y' }],
        detectedCombos: [
          {
            comboId: 'c2',
            cards: ['Brainstorm', 'Tatyova, Benthic Druid'],
            results: ['Value'],
            isComplete: true,
            missingCards: [],
            deckCount: 1,
            bracket: null,
            cardCount: 2,
          },
        ],
      })
    ).toEqual([]);
  });
});

describe('the app gate', () => {
  it('turns a deck the app would refuse into a HARD app-gate violation', () => {
    const cats = cleanCategories();
    cats.lands = cats.lands.slice(0, 10);
    expect(appGateViolations(assemble(cats), customization())).toEqual([
      expect.objectContaining({ level: 'HARD', check: 'app-gate' }),
    ]);
  });

  it('passes a deck the app would save', () => {
    expect(appGateViolations(assemble(cleanCategories()), customization())).toEqual([]);
  });
});
