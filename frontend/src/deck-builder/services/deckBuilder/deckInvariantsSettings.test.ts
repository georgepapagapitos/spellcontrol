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
import { buildOverBudgetNote } from './deckGenerator';
import { FETCH_LANDS } from './__fixtures__/fetch-lands';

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

  it("takes the generator's own not-seated build-around row as disclosure", () => {
    const cz = customization({ buildAroundCards: ['Fact or Fiction'] });
    const told = assemble(cleanCategories(), {
      buildAround: [{ seed: 'Fact or Fiction', broughtIn: [], notSeated: true }],
    });
    expect(
      levelOf(checkDeckInvariants(told, context({ customization: cz })), 'build-around-seeds')
    ).toEqual(['SOFT']);
  });

  it("matches the skip note's entries, not a substring of another card's name", () => {
    // "Explore" inside "Explorer's Scope: …" is not a disclosure of Explore.
    const cats = cleanCategories();
    swap(cats, 'Explore', card('Fact or Fiction'));
    const cz = customization({ lockedCards: ['Explore'] });
    const near = assemble(cats, {
      mustIncludeSkippedNote:
        "Couldn't include 1 of your must-include cards. Explorer's Scope: not on Arena.",
    });
    expect(levelOf(checkDeckInvariants(near, context({ customization: cz })), 'locked')).toEqual([
      'HARD',
    ]);
  });
});

describe('budget', () => {
  const total = spend(assemble(cleanCategories()));

  it('reports any undisclosed overage as HARD budget, however small, and nothing at or under budget', () => {
    const near = customization({ deckBudget: Math.floor((total / 1.03) * 100) / 100 });
    const v = checkDeckInvariants(assemble(cleanCategories()), context({ customization: near }));
    expect(levelOf(v, 'budget')).toEqual(['HARD']);
    const cent = customization({ deckBudget: Math.round(total * 100) / 100 - 0.01 });
    expect(
      levelOf(
        checkDeckInvariants(assemble(cleanCategories()), context({ customization: cent })),
        'budget'
      )
    ).toEqual(['HARD']);
    const exact = customization({ deckBudget: Math.ceil(total * 100) / 100 });
    const ok = checkDeckInvariants(assemble(cleanCategories()), context({ customization: exact }));
    expect(checks(ok).filter((c) => c.startsWith('budget'))).toEqual([]);
  });

  // The generator's own note builder, so a copy change there reaches the check.
  const note = (finalTotal: number, deckBudget: number, convergedSwapCount = 0) =>
    buildOverBudgetNote({
      finalTotal,
      deckBudget,
      currency: 'USD',
      comboBudgetSkipCount: 0,
      convergedSwapCount,
    });

  it('accepts only the over-budget note as disclosure, not another note that says "budget"', () => {
    const cz = customization({ deckBudget: 20 });
    const landNote = assemble(cleanCategories(), {
      landCountNote: '37 lands for a midrange deck. Nonbasic land budget raised to 30 to match.',
    });
    const loose = checkDeckInvariants(landNote, context({ customization: cz }));
    expect(levelOf(loose, 'budget')).toEqual(['HARD']);
    const owned = assemble(cleanCategories(), { budgetNote: note(total, 20) });
    const v = checkDeckInvariants(owned, context({ customization: cz }));
    expect(levelOf(v, 'budget')).toEqual(['SOFT']);
    expect(checks(v)).not.toContain('budget-note');
  });

  it("flags a budget note whose total is not the deck's, and reads the under-budget form", () => {
    const cz = customization({ deckBudget: 20 });
    const wrong = assemble(cleanCategories(), { budgetNote: note(21, 20) });
    expect(
      levelOf(checkDeckInvariants(wrong, context({ customization: cz })), 'budget-note')
    ).toEqual(['HARD']);
    // "Deck totals $X. 2 substitutions kept it under …": the period after X is
    // not part of the number.
    const roomy = customization({ deckBudget: Math.ceil(total) + 10 });
    const under = assemble(cleanCategories(), { budgetNote: note(total, roomy.deckBudget!, 2) });
    expect(under.budgetNote).toMatch(/kept it under/);
    expect(checks(checkDeckInvariants(under, context({ customization: roomy })))).not.toContain(
      'budget-note'
    );
  });

  it('treats a $0 budget as a budget', () => {
    const v = checkDeckInvariants(
      assemble(cleanCategories()),
      context({ customization: customization({ deckBudget: 0 }) })
    );
    expect(levelOf(v, 'budget')).toEqual(['HARD']);
  });
});

describe('land range', () => {
  const withLands = (n: number) => {
    const cats = cleanCategories();
    const fillers = cats.creatures.filter((c) => c.name.startsWith('Grove Tender'));
    cats.creatures = cats.creatures.filter((c) => !c.name.startsWith('Grove Tender'));
    for (let i = 37; i < n; i++) cats.lands.push(card('Forest'));
    cats.creatures.push(...fillers.slice(0, fillers.length - (n - 37)));
    return cats;
  };

  it("passes the clean deck, and fails a plan outside the format's range", () => {
    expect(checks(checkDeckInvariants(assemble(cleanCategories()), context()))).not.toContain(
      'land-range'
    );
    // assemble() plans the count it holds: 50 planned, 50 delivered.
    expect(levelOf(checkDeckInvariants(assemble(withLands(50)), context()), 'land-range')).toEqual([
      'HARD',
    ]);
  });

  it('is SOFT only for an in-range plan whose padding the deck discloses', () => {
    const padded = (extra: Partial<GeneratedDeck>) => {
      const deck = assemble(withLands(50), extra);
      deck.composition = { ...deck.composition!, lands: 37 };
      return levelOf(checkDeckInvariants(deck, context()), 'land-range');
    };
    expect(padded({})).toEqual(['HARD']);
    expect(padded({ poolExhaustionNote: 'Ran out of cards after 49 spells.' })).toEqual(['SOFT']);
    expect(padded({ filterShortfall: 13 })).toEqual(['SOFT']);
    // The land note discloses the count it names, read as a whole number (E1142).
    expect(padded({ landCountNote: 'Delivered 50 lands.' })).toEqual(['SOFT']);
    expect(padded({ landCountNote: 'Delivered 500 lands.' })).toEqual(['HARD']);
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

  // The weekly stress matrix (#3330) flagged 13 Bracket 1 builds that read 2,
  // the lowest the estimator ever says for a deck with no hard floor.
  it('passes a Bracket 1 deck reading the estimator baseline, not one with a floor', () => {
    const cz = customization({ targetBracket: 1 });
    const plain = checkDeckInvariants(assemble(cleanCategories()), context({ customization: cz }));
    expect(checks(plain)).not.toContain('bracket-estimate');
    const cats = cleanCategories();
    swap(cats, 'Explore', card('Cyclonic Rift'));
    const floored = checkDeckInvariants(assemble(cats), context({ customization: cz }));
    expect(levelOf(floored, 'bracket-estimate')).toEqual(['HARD']);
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

  it('flags a color the spells need with no source, SOFT only once a note says which and why', () => {
    const v = checkDeckInvariants(assemble(noBlueSources()), context());
    expect(levelOf(v, 'color-sources')).toEqual(['HARD']);
    // The manabase line names every short color, so it discloses nothing (E1142).
    const short = assemble(noBlueSources(), {
      manabase: { lines: [], totalLands: 37, nonlandSources: 0, note: '12 blue sources short' },
    });
    expect(levelOf(checkDeckInvariants(short, context()), 'color-sources')).toEqual(['HARD']);
    const told = assemble(noBlueSources(), {
      landCountNote: 'No blue source: Island is excluded, and no other land that fits makes blue.',
    });
    expect(levelOf(checkDeckInvariants(told, context()), 'color-sources')).toEqual(['SOFT']);
  });

  it('passes the clean two-color deck', () => {
    expect(checks(checkDeckInvariants(assemble(cleanCategories()), context()))).not.toContain(
      'color-sources'
    );
  });

  // A fetch is a source only of the colors the lands it can find make (E1142).
  it('counts no fetch for a color the deck holds no land for it to find', () => {
    for (const fetch of [FETCH_LANDS['Evolving Wilds'], FETCH_LANDS['Polluted Delta']]) {
      const cats = noBlueSources();
      cats.lands[cats.lands.findIndex((c) => c.name === 'Forest')] = fetch;
      expect(levelOf(checkDeckInvariants(assemble(cats), context()), 'color-sources')).toEqual([
        'HARD',
      ]);
    }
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

  it("does not read a basic's name inside another card's skip entry", () => {
    expect(
      flagged(
        {
          mustIncludeSkippedNote:
            "Couldn't include 1 of your must-include cards. Snow-Covered Island: not on Arena.",
        },
        customization({ mustIncludeCards: ['Island'] })
      )
    ).toEqual([]);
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
