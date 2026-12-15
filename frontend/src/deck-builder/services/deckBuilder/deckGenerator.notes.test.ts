// Unit coverage for the two note-composition seams pulled out of
// generateDeck()'s tail (see deckGenerator.ts): landCountNote and budgetNote
// must reflect the FINAL deck (post combo-floor/fixup/coherence-repair/
// bracket-convergence), never the values known at the earlier decision point.
// These are plain pure functions precisely so that reconciliation is testable
// without standing up the full generateDeck orchestration (covered instead by
// deckGenerator.golden.test.ts / .live.test.ts, which this file doesn't touch).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Archetype } from '@/deck-builder/types';
import type {
  DetectedCombo,
  EDHRECCard,
  EDHRECCommanderData,
  ScryfallCard,
} from '@/deck-builder/types';
import type { RoleKey } from '@/deck-builder/services/tagger/client';

// isOverRoleCap/bumpRoleCapCount/roleCapOverage (E77 iter-4 round 2) call
// validateCardRole directly — stub it to a simple name->role map so these
// pure-logic tests don't depend on real tagger data or oracle text.
const ROLES: Record<string, RoleKey> = {};
// computeTrimResistance (E87-new Slice A) also calls readsAsProtection
// directly — stub it the same way (name-set membership, not real oracle
// text; the classifier's own regex is covered in tagger/client.test.ts).
const PROTECTED_NAMES = new Set<string>();
// computeTrimResistance (iter-10 Slice A) also calls isFreeInteraction —
// same stub shape.
const FREE_INTERACTION_NAMES = new Set<string>();
// countFinalWipeAsymmetry (E109 fix round) calls getCardRole (name->role,
// same shape as validateCardRole above but keyed straight off the name) and
// isOneSidedWipe — stub both the same way (name-keyed, not real oracle
// text; isOneSidedWipe's own regex is covered in tagger/client.test.ts).
const ONE_SIDED_WIPE_NAMES = new Set<string>();
vi.mock('@/deck-builder/services/tagger/client', () => ({
  getCardDrawSubtype: () => null,
  validateCardRole: (card: { name: string }) => ROLES[card.name] ?? null,
  getCardRole: (name: string) => ROLES[name] ?? null,
  readsAsProtection: (card: { name: string }) => PROTECTED_NAMES.has(card.name),
  isFreeInteraction: (card: { name: string }) => FREE_INTERACTION_NAMES.has(card.name),
  isOneSidedWipe: (card: { name: string }) => ONE_SIDED_WIPE_NAMES.has(card.name),
}));

import {
  buildEdhrecCoverageNote,
  buildLandCountNote,
  buildLandCountClampNote,
  buildPoolExhaustionNote,
  buildOverBudgetNote,
  buildThinPoolFillNote,
  THIN_POOL_FILL_LABEL,
  buildRoleCapOverflowNote,
  buildPriceSanityNote,
  countFinalPriceSanityPicks,
  buildBracketPriceDisclosureNote,
  buildGameChangerBracketConflictNote,
  buildWipeAsymmetryNote,
  countFinalWipeAsymmetry,
  buildComboAuditBracketBlockNote,
  buildLandSqueezeTrimNote,
  reconcileLandSqueezeDisclosure,
  buildComboUpsideNotes,
  resolvePriceSanity,
  isOverRoleCap,
  bumpRoleCapCount,
  roleCapOverage,
  computeTrimResistance,
  hasReusableTapAbility,
  hasExilePayoffIdentity,
  STAPLE_PROTECTION_BOOST,
  PROTECTION_PIECE_BOOST,
  FREE_INTERACTION_BOOST,
  ROLE_SURPLUS_TRIM_PENALTY,
  assembleCardProvenance,
} from './deckGenerator';
import { buildComboCompletionNote } from './deckGeneration/phaseDetectCombos';

function sc(name: string): ScryfallCard {
  return {
    id: 'id',
    oracle_id: 'oracle',
    name,
    cmc: 2,
    type_line: 'Creature',
    oracle_text: '',
    color_identity: [],
    keywords: [],
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
  };
}

describe('buildLandCountNote', () => {
  it('names the archetype when confidence is high, with no delivered clause when counts agree', () => {
    const note = buildLandCountNote({
      resolvedLandCount: 37,
      finalLandCount: 37,
      archetype: Archetype.ENCHANTRESS,
      isLowConfidence: false,
      edhrecRampCount: 10,
      finalAvgCmc: 3.2,
    });
    expect(note).toContain('for an Enchantress deck');
    expect(note).not.toContain('delivered');
  });

  it('softens the copy instead of naming a low-confidence archetype guess', () => {
    const note = buildLandCountNote({
      resolvedLandCount: 37,
      finalLandCount: 37,
      archetype: Archetype.VOLTRON, // e.g. Atraxa's mislabeled keyword-vote guess
      isLowConfidence: true,
      edhrecRampCount: 10,
      finalAvgCmc: 3.2,
    });
    expect(note).toContain("for this deck's profile");
    expect(note).not.toContain('Voltron');
  });

  it('headlines the RESOLVED tune target and discloses the delivered count when they differ', () => {
    // Kozilek shape: the tune resolved 36, but colorless-pool backfill delivered
    // 40 — printing "Auto-tuned to 40" misstates what the tune did (real
    // differ-gate trust misread). The headline must be the resolved count, the
    // delivered count disclosed alongside it.
    const note = buildLandCountNote({
      resolvedLandCount: 36,
      finalLandCount: 40,
      archetype: Archetype.GOODSTUFF,
      isLowConfidence: false,
      edhrecRampCount: 8,
      finalAvgCmc: 3.4,
    });
    expect(note).toContain('36 lands');
    expect(note).toContain('Delivered 40 after later adjustments');
  });

  it('still reconciles curve stats to FINAL state, not auto-tune-time values', () => {
    // average mana value must reflect the shipped deck even when composed late — only the
    // "Auto-tuned to N" headline is pinned to the tune's own resolved output.
    const note = buildLandCountNote({
      resolvedLandCount: 36,
      finalLandCount: 35, // a later phase delivered one fewer land
      archetype: Archetype.MIDRANGE,
      isLowConfidence: false,
      edhrecRampCount: 8,
      finalAvgCmc: 3.4, // final curve, not the 3.0 known at decision time
    });
    expect(note).toContain('36 lands');
    expect(note).toContain('average mana value 3.4');
    expect(note).toContain('Delivered 35 after later adjustments');
  });

  it('formats CMC to one decimal place', () => {
    const note = buildLandCountNote({
      resolvedLandCount: 36,
      finalLandCount: 36,
      archetype: Archetype.GOODSTUFF,
      isLowConfidence: false,
      edhrecRampCount: 9,
      finalAvgCmc: 3,
    });
    expect(note).toContain('average mana value 3.0');
  });

  // E100: the nonbasic-budget scaling (computeEffectiveNonBasicLandCount) is
  // a silent composition change unless disclosed here — every live-differ
  // reviewer flagged the un-disclosed swap as a trust issue.
  it('discloses the nonbasic budget raise when the scaling actually fired', () => {
    const note = buildLandCountNote({
      resolvedLandCount: 43,
      finalLandCount: 43,
      archetype: Archetype.CONTROL,
      isLowConfidence: false,
      edhrecRampCount: 8,
      finalAvgCmc: 4.0,
      nonBasicLandCount: 15,
      effectiveNonBasicLandCount: 17,
    });
    expect(note).toContain('Nonbasic land budget raised to 17 to match');
  });

  it('says nothing about the nonbasic budget when the scaling never fired (values equal)', () => {
    const note = buildLandCountNote({
      resolvedLandCount: 37,
      finalLandCount: 37,
      archetype: Archetype.GOODSTUFF,
      isLowConfidence: false,
      edhrecRampCount: 10,
      finalAvgCmc: 3.2,
      nonBasicLandCount: 15,
      effectiveNonBasicLandCount: 15,
    });
    expect(note).not.toContain('nonbasic land budget');
  });

  it('says nothing about the nonbasic budget when the params are omitted (backward compatible)', () => {
    const note = buildLandCountNote({
      resolvedLandCount: 37,
      finalLandCount: 37,
      archetype: Archetype.GOODSTUFF,
      isLowConfidence: false,
      edhrecRampCount: 10,
      finalAvgCmc: 3.2,
    });
    expect(note).not.toContain('nonbasic land budget');
  });

  // LIVE-CONFIRMED: an invalid Scryfall filter shipped "Auto-tuned to 36
  // lands … Delivered 98 after post-tune deck adjustments" — misattributing
  // pool exhaustion to a legitimate downstream tune adjustment.
  it('suppresses the delivered clause when the delta is pool exhaustion', () => {
    const note = buildLandCountNote({
      resolvedLandCount: 36,
      finalLandCount: 98,
      archetype: Archetype.GOODSTUFF,
      isLowConfidence: false,
      edhrecRampCount: 8,
      finalAvgCmc: 3.4,
      deliveredByPoolExhaustion: true,
    });
    expect(note).toContain('36 lands');
    expect(note).not.toContain('Delivered');
    expect(note).not.toContain('post-tune deck adjustments');
  });
});

describe('buildLandCountClampNote', () => {
  it('discloses when targetCounts.ts clamped a below-floor request upward', () => {
    // LIVE-CONFIRMED: `landCount: 25` shipped 33 lands with zero disclosure —
    // only the archetype auto-tune branch composed a note.
    const note = buildLandCountClampNote(25, 32, 32);
    expect(note).toContain('The land count was set to 25');
    expect(note).toContain('needs at least 32');
    expect(note).not.toContain('Delivered');
  });

  // A live rerun caught the clamp note itself misreporting the floor: a
  // 32-floor request said "needs at least 33", where 33 was a LATER +1
  // land-generation adjustment, not the clamp. The plan (32) and the
  // delivered count (33) must be named separately.
  it('names the plan and a later delivered-count drift separately', () => {
    const note = buildLandCountClampNote(25, 32, 33);
    expect(note).toContain('needs at least 32');
    expect(note).toContain('Delivered 33');
    expect(note).not.toContain('needs at least 33');
  });

  it('discloses when an absurd request got capped down to deckCards-1', () => {
    const note = buildLandCountClampNote(999, 98, 98);
    expect(note).toContain('only has room for 98');
  });

  // E405: the sliders pre-fill from EDHREC, so "You set land count to 29" was
  // wrong for Thrasios + Tymna, whose pair page averages 29.
  it("names EDHREC's average when the request is that average", () => {
    const note = buildLandCountClampNote(29, 32, 32, {
      label: 'Thrasios, Triton Hero and Tymna the Weaver',
      averageLands: 29,
    });
    expect(note).toBe(
      "EDHREC's average for Thrasios, Triton Hero and Tymna the Weaver is 29 lands, but this deck size needs at least 32."
    );
    expect(note).not.toMatch(/you set/i);
  });

  it('stays neutral when the request differs from the average', () => {
    const note = buildLandCountClampNote(25, 32, 32, { label: 'Krenko', averageLands: 34 });
    expect(note).toBe('The land count was set to 25, but this deck size needs at least 32.');
  });

  it('is undefined when the plan matches what was typed', () => {
    expect(buildLandCountClampNote(37, 37, 37)).toBeUndefined();
  });
});

describe('buildPoolExhaustionNote', () => {
  // E529: a 1-3 land excess was called rounding and never disclosed, but
  // land generation delivers its planned count exactly; the extra basics are
  // padding for spells the pool ran out of (Tatyova PDH shipped 39 on 38).
  it('discloses a one-land excess', () => {
    expect(
      buildPoolExhaustionNote({
        plannedLandCount: 38,
        finalLandCount: 39,
        finalNonLandCount: 60,
        hasScryfallQuery: false,
        hasCollectionNames: false,
      })
    ).toBe(
      'Ran out of cards after 60 spells. 1 slot is a basic land because your budget and card limits left too few options.'
    );
  });

  it('is undefined when the deck ships its planned land count or fewer', () => {
    for (const finalLandCount of [37, 36]) {
      expect(
        buildPoolExhaustionNote({
          plannedLandCount: 37,
          finalLandCount,
          finalNonLandCount: 62,
          hasScryfallQuery: false,
          hasCollectionNames: false,
        })
      ).toBeUndefined();
    }
  });

  it('names your Scryfall filter as the cause when one is set', () => {
    // LIVE-CONFIRMED: a valid-but-narrow query shipped a nearly-all-basics
    // deck labeled only as an auto-tune raise.
    const note = buildPoolExhaustionNote({
      plannedLandCount: 37,
      finalLandCount: 98,
      finalNonLandCount: 1,
      hasScryfallQuery: true,
      hasCollectionNames: false,
    });
    expect(note).toContain('Ran out of cards after 1 spell.');
    expect(note).toContain('61 slots');
    expect(note).toContain('your Scryfall filter');
  });

  it('names your collection as the cause when a collection is set, even with a filter also set', () => {
    const note = buildPoolExhaustionNote({
      plannedLandCount: 37,
      finalLandCount: 49,
      finalNonLandCount: 50,
      hasScryfallQuery: true,
      hasCollectionNames: true,
    });
    expect(note).toContain('your collection');
    expect(note).not.toContain('your Scryfall filter');
  });

  it('names your other settings when neither a filter nor a collection is set', () => {
    // LIVE-CONFIRMED: a plain budget+price+rarity+arena+bracket squeeze with
    // neither set padded ~55% basics with zero disclosure.
    const note = buildPoolExhaustionNote({
      plannedLandCount: 37,
      finalLandCount: 90,
      finalNonLandCount: 8,
      hasScryfallQuery: false,
      hasCollectionNames: false,
    });
    expect(note).toContain('your budget and card limits');
  });
});

describe('buildGameChangerBracketConflictNote', () => {
  it('discloses when bracket 4 (six Game Changers) meets a lower limit', () => {
    // E1153: Bracket 4 allows six Game Changers since the December 2026 update.
    const note = buildGameChangerBracketConflictNote(4, 2);
    expect(note).toContain('Bracket 4 allows up to 6 Game Changers');
    expect(note).toContain('caps this deck at 2');
  });

  it("says 'zero' for a gameChangerLimit of none", () => {
    const note = buildGameChangerBracketConflictNote(5, 0);
    expect(note).toContain('caps this deck at zero');
  });

  it('is undefined below bracket 4', () => {
    expect(buildGameChangerBracketConflictNote(3, 0)).toBeUndefined();
  });

  it('is undefined when the limit is already unlimited', () => {
    expect(buildGameChangerBracketConflictNote(5, Infinity)).toBeUndefined();
  });
});

describe('buildThinPoolFillNote (E282)', () => {
  const card = (name: string, edhrec_rank?: number): ScryfallCard =>
    ({ name, edhrec_rank, type_line: 'Artifact', color_identity: [] }) as unknown as ScryfallCard;
  const prov = (names: string[]) => Object.fromEntries(names.map((n) => [n, THIN_POOL_FILL_LABEL]));

  it('is undefined when every slot came from the commander data', () => {
    expect(
      buildThinPoolFillNote({
        nonLandCards: [card('A')],
        cardProvenance: { A: 'EDHREC staple for this commander' },
        liftScoreOf: () => 0,
      })
    ).toBeUndefined();
  });

  it('counts the fills and names the weakest five first (no lift, then least played)', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const note = buildThinPoolFillNote({
      nonLandCards: names.map((n, i) => card(n, (i + 1) * 1000)),
      cardProvenance: prov(names),
      liftScoreOf: (n) => (n === 'G' ? 0 : n === 'A' ? 50 : 10),
    });
    expect(note).toContain('7 slots came from your collection');
    // G has no lift link → first; then the highest (worst) global rank among the 10-lift cards, F..B; A (lift 50) never makes the five.
    expect(note).toContain('Weakest first: G, F, E, D, C.');
    expect(note).not.toContain('A,');
  });

  it('uses the singular for one slot', () => {
    expect(
      buildThinPoolFillNote({
        nonLandCards: [card('Only')],
        cardProvenance: prov(['Only']),
        liftScoreOf: () => 0,
      })
    ).toContain('1 slot came from your collection');
  });
});

describe('buildOverBudgetNote', () => {
  // E1045: isshin-budget25 summed to $25.00 by float addition, a hair over 25,
  // and the note read "$0.00 over your $25 budget ... No cheaper alternative".
  it('reads a total that sums to exactly the budget as within it', () => {
    const total = [24.37, 0.42, 0.21].reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(25); // the float sum lands past the budget
    expect(
      buildOverBudgetNote({
        finalTotal: total,
        deckBudget: 25,
        currency: 'USD',
        comboBudgetSkipCount: 0,
        convergedSwapCount: 11,
      })
    ).toBe('Deck totals $25.00. 11 substitutions kept it under your $25 budget.');
  });

  it('returns undefined when the final total is within budget', () => {
    expect(
      buildOverBudgetNote({
        finalTotal: 45,
        deckBudget: 50,
        currency: 'USD',
        comboBudgetSkipCount: 0,
      })
    ).toBeUndefined();
  });

  it("states the total with a take's skipped combo upgrades, under budget with no swap (E1116)", () => {
    const skipped = { finalTotal: 99.79, deckBudget: 100, currency: 'USD' as const };
    expect(
      buildOverBudgetNote({ ...skipped, comboBudgetSkipCount: 2, skippedWithTotal: true })
    ).toBe('Deck totals $99.79. Some combo upgrades were skipped to honor your $100 budget.');
    // A plain build's note is unchanged: the generator keeps its own wording.
    expect(buildOverBudgetNote({ ...skipped, comboBudgetSkipCount: 2 })).toBeUndefined();
  });

  it('states the actual total and the over-budget delta', () => {
    const note = buildOverBudgetNote({
      finalTotal: 70.24,
      deckBudget: 50,
      currency: 'USD',
      comboBudgetSkipCount: 0,
    });
    expect(note).toContain('$70.24');
    expect(note).toContain('$20.24');
    expect(note).toContain('$50');
  });

  it('keeps the skipped-upgrades clause when combo candidates were also skipped', () => {
    const note = buildOverBudgetNote({
      finalTotal: 60,
      deckBudget: 50,
      currency: 'USD',
      comboBudgetSkipCount: 2,
    });
    expect(note).toContain('over your $50 budget');
    expect(note).toContain('skipped');
  });

  it('names the cards you would buy when owned cards are excluded (E281)', () => {
    const note = buildOverBudgetNote({
      finalTotal: 60,
      deckBudget: 50,
      currency: 'USD',
      comboBudgetSkipCount: 0,
      ownedExcluded: true,
    });
    expect(note).toContain("Cards you'd buy total $60.00");
    expect(note).not.toContain('Deck totals');
  });

  it('uses the euro symbol for EUR', () => {
    const note = buildOverBudgetNote({
      finalTotal: 60,
      deckBudget: 50,
      currency: 'EUR',
      comboBudgetSkipCount: 0,
    });
    expect(note).toContain('€60.00');
    expect(note).toContain('€50');
  });

  // E79: phaseBudgetConverge.ts now actively swaps expensive cards for
  // cheaper ones instead of only disclosing the overage — these variants
  // cover the "landed under budget" and "still over, here's why" outcomes.
  describe('convergence variants (E79)', () => {
    it('names the substitution count when convergence brought the deck under budget', () => {
      const note = buildOverBudgetNote({
        finalTotal: 48.75,
        deckBudget: 50,
        currency: 'USD',
        comboBudgetSkipCount: 0,
        convergedSwapCount: 6,
      });
      expect(note).toBe('Deck totals $48.75. 6 substitutions kept it under your $50 budget.');
    });

    it('uses singular phrasing for exactly one substitution', () => {
      const note = buildOverBudgetNote({
        finalTotal: 49,
        deckBudget: 50,
        currency: 'USD',
        comboBudgetSkipCount: 0,
        convergedSwapCount: 1,
      });
      expect(note).toContain('1 substitution kept it');
      expect(note).not.toContain('1 substitutions');
    });

    it('states total, overage, substitution count, and why it is still stuck', () => {
      const note = buildOverBudgetNote({
        finalTotal: 53.1,
        deckBudget: 50,
        currency: 'USD',
        comboBudgetSkipCount: 0,
        convergedSwapCount: 9,
        residualReason: 'the rest is must-includes and combo pieces with no cheaper equivalent',
      });
      expect(note).toBe(
        'Deck totals $53.10, $3.10 over your $50 budget after 9 substitutions. ' +
          'The rest is must-includes and combo pieces with no cheaper equivalent.'
      );
    });

    it('the $70.24 fixture is now the residual-with-no-convergence-run case (offline/no pool)', () => {
      // Same numbers as the original pinned fixture above, but now explicitly
      // representing "convergence never ran" (0 swaps, no residual reason) —
      // the plain over-budget sentence, unchanged from before E79.
      const note = buildOverBudgetNote({
        finalTotal: 70.24,
        deckBudget: 50,
        currency: 'USD',
        comboBudgetSkipCount: 0,
        convergedSwapCount: 0,
      });
      expect(note).toBe('Deck totals $70.24, $20.24 over your $50 budget.');
    });

    it('falls back to the combo-skip clause when convergence never ran and combo candidates were skipped', () => {
      const note = buildOverBudgetNote({
        finalTotal: 60,
        deckBudget: 50,
        currency: 'USD',
        comboBudgetSkipCount: 2,
        convergedSwapCount: 0,
      });
      expect(note).toBe(
        'Deck totals $60.00, $10.00 over your $50 budget. Some combo upgrades were skipped for budget.'
      );
    });
  });
});

describe('isOverRoleCap / bumpRoleCapCount / roleCapOverage (E77 iter-4 round 2)', () => {
  const roleTargets: Record<RoleKey, number> = { ramp: 1, removal: 0, boardwipe: 0, cardDraw: 0 };
  // target=1 -> tolerance = max(2, round(1*0.2)) = 2 -> cap = 3.

  it('is never over cap when balanced roles is off (roleTargets null)', () => {
    ROLES.Ramp1 = 'ramp';
    expect(isOverRoleCap(sc('Ramp1'), null, { ramp: 99 } as Record<RoleKey, number>)).toBe(false);
  });

  it('is never over cap for a role-null card, no matter the counts', () => {
    delete ROLES['Untagged'];
    expect(
      isOverRoleCap(sc('Untagged'), roleTargets, { ramp: 99 } as Record<RoleKey, number>)
    ).toBe(false);
  });

  it('flags over cap once current >= target + tolerance, not before', () => {
    ROLES.Ramp1 = 'ramp';
    expect(isOverRoleCap(sc('Ramp1'), roleTargets, { ramp: 2 } as Record<RoleKey, number>)).toBe(
      false
    ); // 2 < cap(3)
    expect(isOverRoleCap(sc('Ramp1'), roleTargets, { ramp: 3 } as Record<RoleKey, number>)).toBe(
      true
    ); // 3 >= cap(3)
  });

  it('bumpRoleCapCount increments the live count, and the overflow counter only when marked overflow', () => {
    ROLES.Ramp1 = 'ramp';
    const currentRoleCounts: Record<RoleKey, number> = {
      ramp: 0,
      removal: 0,
      boardwipe: 0,
      cardDraw: 0,
    };
    const overflowCounts: Partial<Record<RoleKey, number>> = {};
    bumpRoleCapCount(sc('Ramp1'), roleTargets, currentRoleCounts, overflowCounts, false);
    expect(currentRoleCounts.ramp).toBe(1);
    expect(overflowCounts.ramp).toBeUndefined();

    bumpRoleCapCount(sc('Ramp1'), roleTargets, currentRoleCounts, overflowCounts, true);
    expect(currentRoleCounts.ramp).toBe(2);
    expect(overflowCounts.ramp).toBe(1);
  });

  it('roleCapOverage reports how far over (or under) target the role currently sits', () => {
    ROLES.Ramp1 = 'ramp';
    expect(roleCapOverage(sc('Ramp1'), roleTargets, { ramp: 4 } as Record<RoleKey, number>)).toBe(
      3
    ); // 4 - 1
    expect(roleCapOverage(sc('Ramp1'), roleTargets, { ramp: 0 } as Record<RoleKey, number>)).toBe(
      -1
    ); // 0 - 1
  });
});

describe('buildRoleCapOverflowNote (E77 iter-4 round 3 — narrow escape-hatch-only wording)', () => {
  it('returns undefined when the cap was never breached', () => {
    expect(buildRoleCapOverflowNote({})).toBeUndefined();
    expect(buildRoleCapOverflowNote({ ramp: 0 })).toBeUndefined();
  });

  it('names the total and the dominant role, not per-card spam', () => {
    const note = buildRoleCapOverflowNote({ ramp: 3, cardDraw: 1 });
    expect(note).toContain('4 cards');
    expect(note).toContain('ramp');
  });

  it('uses singular phrasing for exactly one card', () => {
    const note = buildRoleCapOverflowNote({ removal: 1 });
    expect(note).toContain('1 card');
    expect(note).not.toContain('1 cards');
  });

  // Round 3: 3 independent critics flagged the round-2 copy ("N cards kept
  // over its role target") as reading like the deck's TOTAL role overshoot,
  // contradicting a larger roleExcesses total on the same report (the rest
  // comes from exempt picks — must-includes/combo floor — plus in-tolerance
  // amounts, not the hatch). The copy must scope itself to escape-hatch
  // admissions only and point at Overbuilt roles for the full accounting.
  it('scopes the claim to escape-hatch admissions, not the total role overshoot', () => {
    const note = buildRoleCapOverflowNote({ ramp: 1 });
    expect(note).not.toMatch(/kept over its role target/i);
    expect(note).toContain('went past a role cap');
  });

  it('points at Overbuilt roles for the full accounting instead of implying this IS the total', () => {
    const note = buildRoleCapOverflowNote({ ramp: 1 });
    expect(note).toContain('Overbuilt roles');
    expect(note).not.toMatch(/\btotal (role )?overshoot\b/i);
  });

  // E532: a staple is never held back by a role cap. That is not a thin pool,
  // so the note names the real reason for those cards.
  it('names staples as staples, never as a thin pool', () => {
    expect(buildRoleCapOverflowNote({}, { cardDraw: 1 })).toBe(
      "1 card went past a role cap. It's in 40% or more of this commander's decks. See Overbuilt roles for the total."
    );
    expect(buildRoleCapOverflowNote({ ramp: 2 }, { cardDraw: 1 })).toBe(
      "3 cards went past a role cap. The ramp pool was thin. 1 is in 40% or more of this commander's decks. See Overbuilt roles for the total."
    );
  });

  it('names a protected combo piece as one', () => {
    expect(buildRoleCapOverflowNote({}, { cardDraw: 1 }, { ramp: 1 })).toBe(
      "2 cards went past a role cap. 1 is in 40% or more of this commander's decks. 1 is part of a combo the deck can assemble. See Overbuilt roles for the total."
    );
  });
});

describe('resolvePriceSanity (E80 — ships as the default, not opt-in)', () => {
  it('defaults ON when priceSanity is unset and budgetOption is not "expensive"', () => {
    expect(resolvePriceSanity({ priceSanity: undefined, budgetOption: 'any' })).toBe(true);
    expect(resolvePriceSanity({ priceSanity: undefined, budgetOption: 'budget' })).toBe(true);
  });

  it('defaults OFF when priceSanity is unset and the user asked for the expensive pool', () => {
    expect(resolvePriceSanity({ priceSanity: undefined, budgetOption: 'expensive' })).toBe(false);
  });

  it('an explicit true/false always wins over the budgetOption inference', () => {
    expect(resolvePriceSanity({ priceSanity: false, budgetOption: 'any' })).toBe(false);
    expect(resolvePriceSanity({ priceSanity: true, budgetOption: 'expensive' })).toBe(true);
  });
});

describe('buildPriceSanityNote (E80)', () => {
  it('returns undefined when the tie-break never decided an outcome', () => {
    expect(buildPriceSanityNote(0)).toBeUndefined();
  });

  it('names the count with plural phrasing', () => {
    const note = buildPriceSanityNote(3);
    expect(note).toBe(
      'Picked 3 cheaper cards over near-identical pricier ones. Set Card pool to Expensive to keep the pricier picks.'
    );
  });

  it('uses singular phrasing for exactly one decided pick', () => {
    const note = buildPriceSanityNote(1);
    expect(note).toBe(
      'Picked 1 cheaper card over near-identical pricier ones. Set Card pool to Expensive to keep the pricier picks.'
    );
  });
});

describe('countFinalPriceSanityPicks (E126 — post-hoc scan replaces priceSanityDecided)', () => {
  // Post-hoc replacement for a comparator-collector version that proved
  // dishonest at disclosure altitude: priceSanityDecided counted comparator
  // FIRINGS (an Array.sort() implementation detail), not surviving picks —
  // between two runs that shipped BYTE-IDENTICAL decklists the count still
  // shifted, and a sythis build whose only visible swap ADDED a pricier card
  // still claimed "one more cheaper pick". This scans the FINAL deck against
  // the EDHREC pool directly instead (mirrors buildComboUpsideNotes/
  // countFinalWipeAsymmetry's own post-hoc precedent).
  function priced(name: string, usd: string): ScryfallCard {
    return { ...sc(name), prices: { usd } };
  }

  function edhrecCard(name: string, inclusion: number): EDHRECCard {
    return {
      name,
      sanitized: name.toLowerCase(),
      primary_type: 'Artifact',
      inclusion,
      num_decks: 100,
    };
  }

  function edhrecData(nonLand: EDHRECCard[]): EDHRECCommanderData {
    return {
      themes: [],
      stats: {
        avgPrice: 0,
        numDecks: 0,
        deckSize: 99,
        manaCurve: {},
        typeDistribution: {
          creature: 0,
          instant: 0,
          sorcery: 0,
          artifact: 0,
          enchantment: 0,
          land: 0,
          planeswalker: 0,
          battle: 0,
        },
        landDistribution: { basic: 0, nonbasic: 0, total: 0 },
      },
      cardlists: {
        creatures: [],
        instants: [],
        sorceries: [],
        artifacts: nonLand,
        enchantments: [],
        planeswalkers: [],
        lands: [],
        allNonLand: nonLand,
      },
      similarCommanders: [],
    };
  }

  beforeEach(() => {
    Object.keys(ROLES).forEach((k) => delete ROLES[k]);
    ROLES['Mind Stone'] = 'ramp';
    ROLES['Grim Monolith'] = 'ramp';
    ROLES['Swords to Plowshares'] = 'removal';
  });

  it('counts a shipped cheap card that beat a same-role, comparable-inclusion, dramatically pricier alt', () => {
    const mindStone = priced('Mind Stone', '2.00');
    const grim = priced('Grim Monolith', '472.00'); // never shipped
    const pool = edhrecData([edhrecCard('Mind Stone', 86), edhrecCard('Grim Monolith', 80)]);
    const poolCardMap = new Map([
      ['Mind Stone', mindStone],
      ['Grim Monolith', grim],
    ]);

    const count = countFinalPriceSanityPicks([mindStone], pool, poolCardMap, 'USD', true);
    expect(count).toBe(1);
  });

  it('is 0 when price-sanity was never active for this generation', () => {
    const mindStone = priced('Mind Stone', '2.00');
    const grim = priced('Grim Monolith', '472.00');
    const pool = edhrecData([edhrecCard('Mind Stone', 86), edhrecCard('Grim Monolith', 80)]);
    const poolCardMap = new Map([
      ['Mind Stone', mindStone],
      ['Grim Monolith', grim],
    ]);

    const count = countFinalPriceSanityPicks([mindStone], pool, poolCardMap, 'USD', false);
    expect(count).toBe(0);
  });

  // The sythis regression this closes: a decided pair whose PRICIER member
  // actually shipped must never count — the deck paid the premium, so
  // there's nothing left to credit as "preferred cheaper".
  it('sythis-shaped: does not count when the pricier alternative also shipped', () => {
    const mindStone = priced('Mind Stone', '2.00');
    const grim = priced('Grim Monolith', '472.00');
    const pool = edhrecData([edhrecCard('Mind Stone', 86), edhrecCard('Grim Monolith', 80)]);
    const poolCardMap = new Map([
      ['Mind Stone', mindStone],
      ['Grim Monolith', grim],
    ]);

    // Both cards shipped — the "premium pick" was never actually passed over.
    const count = countFinalPriceSanityPicks([mindStone, grim], pool, poolCardMap, 'USD', true);
    expect(count).toBe(0);
  });

  it('is silent on a different-role alternative — never a valid substitute', () => {
    const mindStone = priced('Mind Stone', '2.00');
    const removal = priced('Swords to Plowshares', '400.00');
    const pool = edhrecData([edhrecCard('Mind Stone', 86), edhrecCard('Swords to Plowshares', 90)]);
    const poolCardMap = new Map([
      ['Mind Stone', mindStone],
      ['Swords to Plowshares', removal],
    ]);

    const count = countFinalPriceSanityPicks([mindStone], pool, poolCardMap, 'USD', true);
    expect(count).toBe(0);
  });

  it('is silent when the price gap is not dramatic (below PRICE_SANITY_RATIO)', () => {
    const mindStone = priced('Mind Stone', '2.00');
    const cheapish = priced('Grim Monolith', '10.00'); // 5x — below the 20x ratio
    const pool = edhrecData([edhrecCard('Mind Stone', 86), edhrecCard('Grim Monolith', 80)]);
    const poolCardMap = new Map([
      ['Mind Stone', mindStone],
      ['Grim Monolith', cheapish],
    ]);

    const count = countFinalPriceSanityPicks([mindStone], pool, poolCardMap, 'USD', true);
    expect(count).toBe(0);
  });

  it('is silent when inclusion is too far apart to be a near-equivalent', () => {
    const mindStone = priced('Mind Stone', '2.00');
    const grim = priced('Grim Monolith', '472.00');
    // 86 - 40 = 46pt gap, well past PRICE_SANITY_INCLUSION_BAND (15).
    const pool = edhrecData([edhrecCard('Mind Stone', 86), edhrecCard('Grim Monolith', 40)]);
    const poolCardMap = new Map([
      ['Mind Stone', mindStone],
      ['Grim Monolith', grim],
    ]);

    const count = countFinalPriceSanityPicks([mindStone], pool, poolCardMap, 'USD', true);
    expect(count).toBe(0);
  });

  // Stability proof: the old priceSanityDecided-derived count could shift
  // between two runs that shipped the SAME final decklist, because it was a
  // property of which pairs Array.sort() happened to compare (an
  // implementation detail), not of the deck itself. This function takes no
  // "decided" set at all — feeding it the same final deck against pool maps
  // built in different insertion/iteration order (standing in for two
  // different comparator-firing histories that could have produced the same
  // shipped deck) must still produce an identical count, and
  // buildPriceSanityNote must render identical text either way.
  it('stability: identical final deck + pool yields an identical count/note regardless of pool iteration order', () => {
    const mindStone = priced('Mind Stone', '2.00');
    const grim = priced('Grim Monolith', '472.00');
    const staple = priced('Sol Ring', '3.00');
    ROLES['Sol Ring'] = 'ramp';
    const pool = edhrecData([
      edhrecCard('Mind Stone', 86),
      edhrecCard('Grim Monolith', 80),
      edhrecCard('Sol Ring', 95),
    ]);

    const poolMapA = new Map([
      ['Mind Stone', mindStone],
      ['Grim Monolith', grim],
      ['Sol Ring', staple],
    ]);
    const poolMapB = new Map([
      ['Sol Ring', staple],
      ['Grim Monolith', grim],
      ['Mind Stone', mindStone],
    ]);

    const finalDeck = [mindStone, staple];
    const countA = countFinalPriceSanityPicks(finalDeck, pool, poolMapA, 'USD', true);
    const countB = countFinalPriceSanityPicks(finalDeck, pool, poolMapB, 'USD', true);
    expect(countA).toBe(countB);
    expect(buildPriceSanityNote(countA)).toBe(buildPriceSanityNote(countB));
  });
});

describe('buildBracketPriceDisclosureNote (E110 — disclosure-only)', () => {
  const base = {
    targetBracket: 2 as const,
    deckBudget: null,
    finalTotal: 582,
    currency: 'USD' as const,
  };

  it('fires for a casual-bracket ask, no budget, high total', () => {
    expect(buildBracketPriceDisclosureNote(base)).toBe(
      'Bracket 2 limits power, not price. The deck totals $582.00. Set a budget to cap cost.'
    );
  });

  it('also fires at bracket 1', () => {
    expect(buildBracketPriceDisclosureNote({ ...base, targetBracket: 1 })).toContain('Bracket 1');
  });

  it('is silent once a budget is set (price is already an explicit knob)', () => {
    expect(buildBracketPriceDisclosureNote({ ...base, deckBudget: 500 })).toBeUndefined();
  });

  it('is silent above the casual end (bracket 3+)', () => {
    expect(buildBracketPriceDisclosureNote({ ...base, targetBracket: 3 })).toBeUndefined();
  });

  it('is silent when no bracket was targeted', () => {
    expect(buildBracketPriceDisclosureNote({ ...base, targetBracket: undefined })).toBeUndefined();
  });

  it('is silent below the threshold', () => {
    expect(buildBracketPriceDisclosureNote({ ...base, finalTotal: 120 })).toBeUndefined();
  });

  it('uses the EUR symbol', () => {
    expect(buildBracketPriceDisclosureNote({ ...base, currency: 'EUR' })).toContain('€582.00');
  });
});

describe('buildWipeAsymmetryNote (E109)', () => {
  it('returns undefined when the plan was not board-centric (neither half fired)', () => {
    expect(buildWipeAsymmetryNote(false, 0, 0)).toBeUndefined();
  });

  it('names only the target shave when no one-sided wipe survived to the final deck', () => {
    expect(buildWipeAsymmetryNote(true, 0, 2)).toBe(
      'This deck builds a board, so it runs one fewer board wipe.'
    );
  });

  it('names only the surviving one-sided count (singular) when the target was not shaved', () => {
    expect(buildWipeAsymmetryNote(false, 1, 2)).toBe(
      'This deck builds a board, so 1 of its 2 wipes spares your own board.'
    );
  });

  it('names both, with plural wording, when the target was shaved and multiple wipes survive one-sided', () => {
    expect(buildWipeAsymmetryNote(true, 2, 3)).toBe(
      'This deck builds a board, so it runs one fewer board wipe and 2 of its 3 wipes spare your own board.'
    );
  });

  it('uses singular "wipe" when the deck ran exactly one wipe total', () => {
    expect(buildWipeAsymmetryNote(false, 1, 1)).toBe(
      'This deck builds a board, so its wipe spares your own board.'
    );
  });
});

describe('countFinalWipeAsymmetry (E109 fix round)', () => {
  beforeEach(() => {
    Object.keys(ROLES).forEach((k) => delete ROLES[k]);
    ONE_SIDED_WIPE_NAMES.clear();
  });

  it('counts a one-sided wipe when the preference was active', () => {
    ROLES['Ruinous Ultimatum'] = 'boardwipe';
    ONE_SIDED_WIPE_NAMES.add('Ruinous Ultimatum');
    const result = countFinalWipeAsymmetry([sc('Ruinous Ultimatum')], true);
    expect(result).toEqual({ oneSidedCount: 1, totalCount: 1 });
  });

  // Lathril-shaped regression (E109 fix round): the pick-time tie-break was
  // active for this generation, but the ONLY boardwipe-role card that
  // survived to the final deck is symmetric (Golgari Charm) — a later pass
  // cut whatever one-sided wipe the comparator preferred. The note must not
  // claim a one-sided wipe that isn't actually in the deck.
  it('lathril-shaped: preference active, but the only surviving wipe is symmetric — zero one-sided, no credit', () => {
    ROLES['Golgari Charm'] = 'boardwipe';
    // Golgari Charm not added to ONE_SIDED_WIPE_NAMES — it's symmetric.
    const result = countFinalWipeAsymmetry([sc('Golgari Charm')], true);
    expect(result).toEqual({ oneSidedCount: 0, totalCount: 1 });
    expect(buildWipeAsymmetryNote(false, result.oneSidedCount, result.totalCount)).toBeUndefined();
  });

  it('never credits a one-sided wipe when the preference was not active, even if one is in the deck', () => {
    ROLES['Ruinous Ultimatum'] = 'boardwipe';
    ONE_SIDED_WIPE_NAMES.add('Ruinous Ultimatum');
    const result = countFinalWipeAsymmetry([sc('Ruinous Ultimatum')], false);
    expect(result).toEqual({ oneSidedCount: 0, totalCount: 1 });
  });

  it('ignores non-boardwipe-role cards', () => {
    ROLES['Sol Ring'] = 'ramp';
    const result = countFinalWipeAsymmetry([sc('Sol Ring')], true);
    expect(result).toEqual({ oneSidedCount: 0, totalCount: 0 });
  });
});

describe('buildComboAuditBracketBlockNote (E104)', () => {
  it('returns undefined when auditAdd never hit the bracket-ceiling backstop', () => {
    expect(buildComboAuditBracketBlockNote(0)).toBeUndefined();
  });

  it('names the count with plural phrasing', () => {
    expect(buildComboAuditBracketBlockNote(2)).toBe(
      '2 combo swaps skipped to stay in your target bracket'
    );
  });

  it('uses singular phrasing for exactly one block', () => {
    expect(buildComboAuditBracketBlockNote(1)).toBe(
      '1 combo swap skipped to stay in your target bracket'
    );
  });

  // E1142: the combo setting held back for the target bracket is said, not silent.
  it('counts the combos left out at Bracket 1-2, and blames no setting', () => {
    expect(buildComboAuditBracketBlockNote(0, 7, 2)).toBe(
      'Left out 7 combos that would lift the deck past Bracket 2.'
    );
  });

  it('counts the combos left out at Bracket 3, before any blocked swap', () => {
    expect(buildComboAuditBracketBlockNote(1, 2, 3)).toBe(
      'Left out 2 combos that would lift the deck past Bracket 3. 1 combo swap skipped to stay in your target bracket'
    );
    expect(buildComboAuditBracketBlockNote(0, 1, 3)).toBe(
      'Left out 1 combo that would lift the deck past Bracket 3.'
    );
  });

  // E1142: a line the picks completed stays at Bracket 1-2, and the report names it.
  it('names the complete combos a Bracket 1-2 deck holds, before what it left out', () => {
    const kept = [{ cards: ['Resourceful Defense', 'Crystalline Crawler', 'Doubling Season'] }];
    expect(buildComboAuditBracketBlockNote(0, 0, 2, kept)).toBe(
      'Holds a combo that Bracket 2 allows: Resourceful Defense + Crystalline Crawler + Doubling Season.'
    );
    expect(buildComboAuditBracketBlockNote(0, 1, 1, [...kept, { cards: ['A', 'B', 'C'] }])).toBe(
      'Holds 2 combos that Bracket 1 allows: Resourceful Defense + Crystalline Crawler + Doubling Season; A + B + C. Left out 1 combo that would lift the deck past Bracket 1.'
    );
    expect(buildComboAuditBracketBlockNote(0, 0, 3, kept)).toBeUndefined();
    expect(buildComboAuditBracketBlockNote(0, 0, 'all', kept)).toBeUndefined();
  });

  it('says nothing of a hold with no numeric target', () => {
    expect(buildComboAuditBracketBlockNote(0, 3, 'all')).toBeUndefined();
    expect(buildComboAuditBracketBlockNote(0, 3, undefined)).toBeUndefined();
  });
});

describe('buildLandSqueezeTrimNote (E88 + E82 attempt 6, E94 cause-honest rewrite)', () => {
  it('returns undefined when nothing was cut and no wildcard was kept', () => {
    expect(buildLandSqueezeTrimNote([], [], 40)).toBeUndefined();
  });

  it('land-driven only (no wildcards): plural phrasing, no per-cut count restated', () => {
    // landDriven = 2 - 0 = 2, wildcardCount = 0
    const note = buildLandSqueezeTrimNote(['Card A', 'Card B'], [], 40);
    expect(note).toBe(
      'Raising lands to 40 cost 2 spell slots. Cut the lowest-value picks: Card A, Card B.'
    );
  });

  it('land-driven only: singular phrasing for exactly one cut card', () => {
    // landDriven = 1 - 0 = 1, wildcardCount = 0
    const note = buildLandSqueezeTrimNote(['Card A'], [], 38);
    expect(note).toBe('Raising lands to 38 cost 1 spell slot. Cut the lowest-value pick: Card A.');
  });

  it('both drivers: land delta AND wildcard displacement each take their own named share', () => {
    // landDriven = 3 - 1 = 2 (land count's own share), wildcardCount = 1
    const note = buildLandSqueezeTrimNote(['Card A', 'Card B', 'Card C'], ['Card D'], 39);
    expect(note).toBe(
      'Raising lands to 39 cost 2 spell slots. 1 stronger card (Card D) bumped 3 weaker picks: Card A, Card B, Card C.'
    );
  });

  it('exactly-37 resolve (landDriven === 0): no land-count blame at all, wildcard-only wording', () => {
    // The auto-tune resolved back to the 37-land baseline — it took ZERO
    // slots of its own. landDriven = 1 - 1 = 0, so every cut is credited to
    // the wildcard scan, and the note must not mention the land count.
    const note = buildLandSqueezeTrimNote(['Card A'], ['Card B'], 37);
    expect(note).toBe('1 stronger card (Card B) replaced the lowest-value pick: Card A.');
    expect(note).not.toMatch(/land count/i);
  });

  it('defensive: landDriven negative (a land-count-lowering tune) still falls back to wildcard-only wording', () => {
    // landDriven = 1 - 2 = -1 — inconsistent/negative, must not surface a
    // negative number or blame the land count.
    const note = buildLandSqueezeTrimNote(['Card A'], ['Card B', 'Card C'], 34);
    expect(note).toBe('2 stronger cards (Card B, Card C) replaced the lowest-value pick: Card A.');
    expect(note).not.toMatch(/-1|land count/i);
  });

  it('wildcard-only (no cuts at all): degrades gracefully instead of naming an empty pick list', () => {
    // Only reachable post-reconcile-to-final-deck (a downstream repair
    // restored every originally-cut incumbent) — landDriven = 0 - 2 = -2,
    // wildcardCount = 2, cutNames empty.
    const note = buildLandSqueezeTrimNote([], ['Card B', 'Card C'], 34);
    expect(note).toBe('2 stronger cards (Card B, Card C) added, nothing needed to be cut.');
  });
});

describe('reconcileLandSqueezeDisclosure (E82 fix-round)', () => {
  // The property this exists to guarantee: every name reconcile hands to
  // buildLandSqueezeTrimNote must be on the correct side of the FINAL deck —
  // never a stale name from the reconcile phase's own intermediate
  // bookkeeping (a differ audit caught both directions: a "kept" wildcard
  // that a downstream phase later cut back out, and a "cut" incumbent that
  // came right back via a downstream repair).
  it('drops a wildcard from wildcardsKept when a downstream phase cut it back out', () => {
    const finalNames = new Set(['Incumbent A']);
    const result = reconcileLandSqueezeDisclosure(
      ['Incumbent A'], // reconcile thought it cut this, but a repair re-added it
      ['Wildcard B'], // reconcile thought it kept this, but a later phase cut it
      finalNames
    );
    expect(result.cut).toEqual([]);
    expect(result.wildcardsKept).toEqual([]);
  });

  it('mixed case: self-cancelled wildcard + genuinely kept wildcard + genuine incumbent cut all resolve correctly', () => {
    // Reconcile's own bookkeeping (as phaseLandSqueezeReconcile.ts would
    // report it): two incumbents cut, two wildcards kept.
    const reconcileCut = ['Incumbent A', 'Incumbent B'];
    const reconcileWildcardsKept = ['Wildcard C', 'Wildcard D'];
    // The FINAL deck, after every downstream phase has run: Incumbent A
    // never came back (genuine cut) — but Incumbent B was re-added by an
    // unrelated repair. Wildcard C survived to the end (genuine keep) — but
    // Wildcard D got swapped back out by a later role-cap conversion (a
    // "self-cancelled" wildcard from the final deck's point of view).
    const finalNonLandNames = new Set(['Incumbent B', 'Wildcard C', 'Some Other Card']);

    const result = reconcileLandSqueezeDisclosure(
      reconcileCut,
      reconcileWildcardsKept,
      finalNonLandNames
    );

    expect(result.cut).toEqual(['Incumbent A']);
    expect(result.wildcardsKept).toEqual(['Wildcard C']);

    // The property under test: every disclosed name is on the correct side
    // of the actual final deck — a cut name is never in the final deck, a
    // kept-wildcard name is always in the final deck.
    for (const name of result.cut) {
      expect(finalNonLandNames.has(name)).toBe(false);
    }
    for (const name of result.wildcardsKept) {
      expect(finalNonLandNames.has(name)).toBe(true);
    }
  });

  it('is a no-op when everything reconcile reported still matches the final deck', () => {
    const finalNonLandNames = new Set(['Wildcard C', 'Other Card']);
    const result = reconcileLandSqueezeDisclosure(
      ['Incumbent A'],
      ['Wildcard C'],
      finalNonLandNames
    );
    expect(result.cut).toEqual(['Incumbent A']);
    expect(result.wildcardsKept).toEqual(['Wildcard C']);
  });
});

describe('computeTrimResistance — staple-rock protection', () => {
  const roleTargets: Record<RoleKey, number> = { ramp: 10, removal: 0, boardwipe: 0, cardDraw: 0 };
  // 14 >= target(10) + 3 → role-surplus penalty applies to every ramp card here.
  const surplusRoleCounts: Record<RoleKey, number> = {
    ramp: 14,
    removal: 0,
    boardwipe: 0,
    cardDraw: 0,
  };
  const noComboCards = new Set<string>();

  it('gives a staple rock at the tail position more resistance than an unflagged card at the same position', () => {
    ROLES.Filler = 'ramp';
    ROLES.ArcaneSignet = 'ramp';
    const filler = sc('Filler');
    const staple = { ...sc('ArcaneSignet'), isStapleRock: true };

    const rFiller = computeTrimResistance(
      filler,
      20,
      21,
      'ramp',
      noComboCards,
      roleTargets,
      surplusRoleCounts
    );
    const rStaple = computeTrimResistance(
      staple,
      20,
      21,
      'ramp',
      noComboCards,
      roleTargets,
      surplusRoleCounts
    );
    expect(rStaple - rFiller).toBe(STAPLE_PROTECTION_BOOST);
  });

  it('lets the staple rock survive a trim where, unflagged, it would have been first cut — cut COUNT unchanged', () => {
    ROLES.A = ROLES.B = ROLES.C = ROLES.D = ROLES.ArcaneSignet = 'ramp';
    const cards = [
      sc('A'),
      sc('B'),
      sc('C'),
      sc('D'),
      { ...sc('ArcaneSignet'), isStapleRock: true },
    ];

    const ranked = cards
      .map((card, i) => ({
        card,
        r: computeTrimResistance(
          card,
          i,
          cards.length,
          'ramp',
          noComboCards,
          roleTargets,
          surplusRoleCounts
        ),
      }))
      .sort((a, b) => a.r - b.r);

    const excess = 1;
    const toRemove = ranked.slice(0, excess);
    expect(toRemove.length).toBe(excess); // Smart Trim still cuts exactly `excess`
    expect(toRemove.map((x) => x.card.name)).not.toContain('ArcaneSignet');
    expect(toRemove[0].card.name).toBe('D'); // now-lowest position takes the cut instead
  });

  it('gives a protection-class card at the tail position more resistance than a same-position filler (E87-new Slice A)', () => {
    ROLES.Filler2 = 'ramp';
    ROLES.HeroicIntervention = 'ramp'; // role identity is irrelevant here — only the boost is under test
    PROTECTED_NAMES.add('HeroicIntervention');
    try {
      const filler = sc('Filler2');
      const protection = sc('HeroicIntervention');

      const rFiller = computeTrimResistance(
        filler,
        20,
        21,
        'ramp',
        noComboCards,
        roleTargets,
        surplusRoleCounts
      );
      const rProtection = computeTrimResistance(
        protection,
        20,
        21,
        'ramp',
        noComboCards,
        roleTargets,
        surplusRoleCounts
      );
      expect(rProtection - rFiller).toBe(PROTECTION_PIECE_BOOST);
    } finally {
      PROTECTED_NAMES.delete('HeroicIntervention');
    }
  });

  it('leaves a non-protection card unaffected by PROTECTION_PIECE_BOOST', () => {
    ROLES.PlainCard = 'ramp';
    const plain = sc('PlainCard');
    const r = computeTrimResistance(
      plain,
      20,
      21,
      'ramp',
      noComboCards,
      roleTargets,
      surplusRoleCounts
    );
    // Base resistance only: position (21-20=1) + role-surplus penalty, no protection boost.
    expect(r).toBe(21 - 20 + ROLE_SURPLUS_TRIM_PENALTY);
  });

  it('gives a free-interaction-class card at the tail position more resistance than a same-position filler (iter-10 Slice A)', () => {
    ROLES.Filler3 = 'ramp';
    ROLES.Commandeer = 'ramp'; // role identity is irrelevant here — only the boost is under test
    FREE_INTERACTION_NAMES.add('Commandeer');
    try {
      const filler = sc('Filler3');
      const freeInteraction = sc('Commandeer');

      const rFiller = computeTrimResistance(
        filler,
        20,
        21,
        'ramp',
        noComboCards,
        roleTargets,
        surplusRoleCounts
      );
      const rFreeInteraction = computeTrimResistance(
        freeInteraction,
        20,
        21,
        'ramp',
        noComboCards,
        roleTargets,
        surplusRoleCounts
      );
      expect(rFreeInteraction - rFiller).toBe(FREE_INTERACTION_BOOST);
    } finally {
      FREE_INTERACTION_NAMES.delete('Commandeer');
    }
  });
});

describe('buildComboUpsideNotes (combo-upside price disclosure — post-hoc scan)', () => {
  // Post-hoc replacement for a comparator-collector version that proved
  // structurally dead: a live Kozilek run showed Array.sort()'s O(n log n)
  // comparisons never actually compare a deep-pool combo piece against the
  // pool's real cheap staple, so the collector stayed empty all generation.
  // This scans the FINAL deck + EDHREC pool directly instead of relying on
  // which pairs a sort happened to compare.
  function priced(name: string, usd: string): ScryfallCard {
    return { ...sc(name), prices: { usd } };
  }

  function edhrecCard(name: string, inclusion: number): EDHRECCard {
    return {
      name,
      sanitized: name.toLowerCase(),
      primary_type: 'Artifact',
      inclusion,
      num_decks: 100,
    };
  }

  function edhrecData(nonLand: EDHRECCard[]): EDHRECCommanderData {
    return {
      themes: [],
      stats: {
        avgPrice: 0,
        numDecks: 0,
        deckSize: 99,
        manaCurve: {},
        typeDistribution: {
          creature: 0,
          instant: 0,
          sorcery: 0,
          artifact: 0,
          enchantment: 0,
          land: 0,
          planeswalker: 0,
          battle: 0,
        },
        landDistribution: { basic: 0, nonbasic: 0, total: 0 },
      },
      cardlists: {
        creatures: [],
        instants: [],
        sorceries: [],
        artifacts: nonLand,
        enchantments: [],
        planeswalkers: [],
        lands: [],
        allNonLand: nonLand,
      },
      similarCommanders: [],
    };
  }

  function combo(overrides: Partial<DetectedCombo> = {}): DetectedCombo {
    return {
      comboId: 'combo-1',
      cards: ['Grim Monolith', 'Rings of Brighthearth'],
      results: ['Infinite colorless mana'],
      isComplete: false,
      missingCards: ['Rings of Brighthearth'],
      deckCount: 500,
      bracket: 3,
      cardCount: 2,
      ...overrides,
    };
  }

  beforeEach(() => {
    ROLES['Grim Monolith'] = 'ramp';
    ROLES['Mind Stone'] = 'ramp';
  });

  it('fires on the Grim-shape case: expensive combo-boosted card vs a cheaper higher-inclusion same-role staple', () => {
    const grim = priced('Grim Monolith', '472.00');
    const mindStone = priced('Mind Stone', '2.00');
    const pool = edhrecData([edhrecCard('Grim Monolith', 22), edhrecCard('Mind Stone', 86)]);
    const poolCardMap = new Map([
      ['Grim Monolith', grim],
      ['Mind Stone', mindStone],
    ]);

    const notes = buildComboUpsideNotes(
      [grim],
      new Map([['Grim Monolith', 150]]),
      [combo()],
      pool,
      poolCardMap,
      'USD'
    );

    expect(notes).toEqual([
      {
        name: 'Grim Monolith',
        price: '$472',
        produces: 'Infinite colorless mana',
        missingCards: ['Rings of Brighthearth'],
        ownedPieces: 1,
        totalPieces: 2,
        comparedName: 'Mind Stone',
        comparedPrice: '$2',
      },
    ]);
  });

  it('is silent when the combo went on to complete', () => {
    const grim = priced('Grim Monolith', '472.00');
    const mindStone = priced('Mind Stone', '2.00');
    const pool = edhrecData([edhrecCard('Grim Monolith', 22), edhrecCard('Mind Stone', 86)]);
    const poolCardMap = new Map([
      ['Grim Monolith', grim],
      ['Mind Stone', mindStone],
    ]);
    const completed = combo({ isComplete: true, missingCards: [] });

    const notes = buildComboUpsideNotes(
      [grim],
      new Map([['Grim Monolith', 150]]),
      [completed],
      pool,
      poolCardMap,
      'USD'
    );
    expect(notes).toBeUndefined();
  });

  it('is silent on flat prices (goldens shape: every card priced $1)', () => {
    const grim = priced('Grim Monolith', '1.00');
    const mindStone = priced('Mind Stone', '1.00');
    const pool = edhrecData([edhrecCard('Grim Monolith', 22), edhrecCard('Mind Stone', 86)]);
    const poolCardMap = new Map([
      ['Grim Monolith', grim],
      ['Mind Stone', mindStone],
    ]);

    const notes = buildComboUpsideNotes(
      [grim],
      new Map([['Grim Monolith', 150]]),
      [combo()],
      pool,
      poolCardMap,
      'USD'
    );
    expect(notes).toBeUndefined();
  });

  it('is silent when no cheaper higher-inclusion same-role alternative exists', () => {
    const grim = priced('Grim Monolith', '472.00');
    // Only alternative is a DIFFERENT role — never a valid substitute.
    ROLES['Swords to Plowshares'] = 'removal';
    const removal = priced('Swords to Plowshares', '1.00');
    const pool = edhrecData([
      edhrecCard('Grim Monolith', 22),
      edhrecCard('Swords to Plowshares', 90),
    ]);
    const poolCardMap = new Map([
      ['Grim Monolith', grim],
      ['Swords to Plowshares', removal],
    ]);

    const notes = buildComboUpsideNotes(
      [grim],
      new Map([['Grim Monolith', 150]]),
      [combo()],
      pool,
      poolCardMap,
      'USD'
    );
    expect(notes).toBeUndefined();
  });

  it('does not disclose a card with no live combo boost, even if cheap alternatives exist', () => {
    const grim = priced('Grim Monolith', '472.00');
    const mindStone = priced('Mind Stone', '2.00');
    const pool = edhrecData([edhrecCard('Grim Monolith', 22), edhrecCard('Mind Stone', 86)]);
    const poolCardMap = new Map([
      ['Grim Monolith', grim],
      ['Mind Stone', mindStone],
    ]);

    const notes = buildComboUpsideNotes(
      [grim],
      new Map(), // no static combo boost recorded for this card
      [combo()],
      pool,
      poolCardMap,
      'USD'
    );
    expect(notes).toBeUndefined();
  });
});

describe('buildComboCompletionNote (emergent combo-completion disclosure)', () => {
  function completedCombo(overrides: Partial<DetectedCombo> = {}): DetectedCombo {
    return {
      comboId: 'combo-1',
      cards: ['Grim Monolith', 'Rings of Brighthearth'],
      results: ['Infinite colorless mana'],
      isComplete: true,
      missingCards: [],
      deckCount: 500,
      bracket: 3,
      cardCount: 2,
      ...overrides,
    };
  }

  it('returns undefined when nothing newly completed', () => {
    expect(buildComboCompletionNote([])).toBeUndefined();
  });

  it('returns one row naming the cards and result for a single newly-completed combo', () => {
    const notes = buildComboCompletionNote([completedCombo()]);
    expect(notes).toEqual([
      'Grim Monolith + Rings of Brighthearth: produces Infinite colorless mana',
    ]);
  });

  it('returns one row per combo when multiple newly completed', () => {
    const second = completedCombo({
      comboId: 'combo-2',
      cards: ['Basalt Monolith', 'Rings of Brighthearth'],
      results: ['Infinite colorless mana'],
    });
    const notes = buildComboCompletionNote([completedCombo(), second]);
    expect(notes).toEqual([
      'Grim Monolith + Rings of Brighthearth: produces Infinite colorless mana',
      'Basalt Monolith + Rings of Brighthearth: produces Infinite colorless mana',
    ]);
  });

  it('falls back to generic wording when results is empty', () => {
    const notes = buildComboCompletionNote([completedCombo({ results: [] })]);
    expect(notes).toEqual(['Grim Monolith + Rings of Brighthearth: produces a combo finish']);
  });

  it('the baseline diff excludes combos already complete at generation start', () => {
    // Mirrors the caller's diff logic in deckGenerator.ts: a combo complete
    // in the baseline snapshot (state.baselineDetectedCombos) is NOT newly
    // completed even if it's still complete in the final detectedCombos —
    // credit goes only to combos the algorithm's own picks completed.
    const baseline = [completedCombo({ comboId: 'combo-1', isComplete: true })];
    const final = [
      completedCombo({ comboId: 'combo-1', isComplete: true }), // already complete at baseline
      completedCombo({
        comboId: 'combo-2',
        cards: ['Basalt Monolith', 'Rings of Brighthearth'],
        isComplete: true,
      }), // newly completed
    ];
    const baselineCompleteIds = new Set(
      baseline.filter((dc) => dc.isComplete).map((dc) => dc.comboId)
    );
    const newlyComplete = final.filter(
      (dc) => dc.isComplete && !baselineCompleteIds.has(dc.comboId)
    );
    expect(newlyComplete.map((dc) => dc.comboId)).toEqual(['combo-2']);
    const notes = buildComboCompletionNote(newlyComplete);
    expect(notes).toEqual([
      'Basalt Monolith + Rings of Brighthearth: produces Infinite colorless mana',
    ]);
  });
});

describe('hasReusableTapAbility', () => {
  // E89 (iter-7 Slice E) — the commander-side "wants untap" signal for
  // commanders whose own text never untaps anything (Urianger Augurelt has
  // no untap wording at all; his repeatable {T} abilities are the payoff).
  it('matches a non-mana {T} activated ability (Urianger Augurelt-shaped)', () => {
    expect(
      hasReusableTapAbility({
        ...sc('Urianger Augurelt'),
        oracle_text:
          'Whenever you play a land from exile or cast a spell from exile, you gain 2 life.\nDraw Arcanum — {T}: Look at the top card of your library. You may exile it face down.\nPlay Arcanum — {T}: Until end of turn, you may play cards exiled with Urianger Augurelt. Spells you cast this way cost {2} less to cast.',
      })
    ).toBe(true);
  });

  it('matches any non-mana {T} ability, not just Urianger (Krenko, Mob Boss)', () => {
    expect(
      hasReusableTapAbility({
        ...sc('Krenko, Mob Boss'),
        oracle_text:
          '{T}: Create X 1/1 red Goblin creature tokens, where X is the number of Goblins you control.',
      })
    ).toBe(true);
  });

  it('does NOT match a bare mana ability (Sol Ring)', () => {
    expect(hasReusableTapAbility({ ...sc('Sol Ring'), oracle_text: '{T}: Add {C}{C}.' })).toBe(
      false
    );
  });

  it("does NOT match a commander with no {T} ability at all (Atraxa, Praetors' Voice)", () => {
    expect(
      hasReusableTapAbility({
        ...sc("Atraxa, Praetors' Voice"),
        oracle_text:
          'Flying, vigilance, deathtouch, lifelink\nAt the beginning of your end step, proliferate.',
      })
    ).toBe(false);
  });

  it('returns false for a text-less card', () => {
    expect(hasReusableTapAbility(sc('No-Text Card'))).toBe(false);
  });
});

describe('hasExilePayoffIdentity', () => {
  // iter-8 Slice B — the exile-matters commander-gate signal for commanders
  // whose own text never matches isExileProducer (Urianger Augurelt's Draw/
  // Play Arcanum split never produces the "exile the top ... library" shape,
  // but his top-line ability is a genuine cast-from-exile payoff identity).
  it("matches a cast-from-exile payoff (Prosper, Tome-Bound's Pact Boon)", () => {
    expect(
      hasExilePayoffIdentity({
        ...sc('Prosper, Tome-Bound'),
        oracle_text: 'Pact Boon — Whenever you play a card from exile, create a Treasure token.',
      })
    ).toBe(true);
  });

  it("matches a cast-from-exile payoff (Urianger Augurelt's top-line text)", () => {
    expect(
      hasExilePayoffIdentity({
        ...sc('Urianger Augurelt'),
        oracle_text:
          'Whenever you play a land from exile or cast a spell from exile, you gain 2 life.\nDraw Arcanum — {T}: Look at the top card of your library. You may exile it face down.\nPlay Arcanum — {T}: Until end of turn, you may play cards exiled with Urianger Augurelt. Spells you cast this way cost {2} less to cast.',
      })
    ).toBe(true);
  });

  it('does NOT match a plain vanilla card', () => {
    expect(
      hasExilePayoffIdentity({
        ...sc('Isamaru, Hound of Konda'),
        oracle_text: '',
      })
    ).toBe(false);
  });

  it('returns false for a text-less card', () => {
    expect(hasExilePayoffIdentity(sc('No-Text Card'))).toBe(false);
  });
});

// ── assembleCardProvenance (S2 — per-card "why is this here") ──────────────

describe('assembleCardProvenance', () => {
  it('records a must-include reason, highest priority over every other signal', () => {
    const card = { ...sc('Forced Pick'), isMustInclude: true, isStapleRock: true };
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: { 'Forced Pick': 40 },
      boostProvenance: new Map(),
      wildcardsKept: [],
      comboFloorAdd: null,
      themeNames: [],
    });
    expect(result['Forced Pick']).toBe('You required this card');
  });

  it('records a distinct reason for the combo-floor add, overriding EDHREC signal', () => {
    const card = sc('Gravecrawler');
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: { Gravecrawler: 15 },
      boostProvenance: new Map(),
      wildcardsKept: [],
      comboFloorAdd: { name: 'Gravecrawler', reason: 'Completes the Gravecrawler + Altar combo' },
      themeNames: [],
    });
    expect(result['Gravecrawler']).toBe('Completes the Gravecrawler + Altar combo');
  });

  it('records the staple-rock reason', () => {
    const card = { ...sc('Sol Ring'), isStapleRock: true };
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: undefined,
      boostProvenance: new Map(),
      wildcardsKept: [],
      comboFloorAdd: null,
      themeNames: [],
    });
    expect(result['Sol Ring']).toBe('Auto-included staple mana rock');
  });

  // E532 gate (Muldrotha, the Gravetide): a type pass seats Sol Ring and
  // Arcane Signet first as staples, before the auto-include flags them, and
  // they read as "Cluster-lift pick".
  it('names Sol Ring and Arcane Signet as staple rocks when a type pass seated them', () => {
    const result = assembleCardProvenance({
      nonLandCards: [sc('Sol Ring'), sc('Arcane Signet')],
      cardInclusionMap: { 'Sol Ring': 86.2, 'Arcane Signet': 70.5 },
      boostProvenance: new Map([
        ['Sol Ring', 'Cluster-lift pick'],
        ['Arcane Signet', 'Cluster-lift pick'],
      ]),
      wildcardsKept: [],
      comboFloorAdd: null,
      themeNames: [],
    });
    expect(result['Sol Ring']).toBe('Auto-included staple mana rock');
    expect(result['Arcane Signet']).toBe('Auto-included staple mana rock');
  });

  it('records the wildcard flex-slot reason', () => {
    const card = sc('Leftover Gem');
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: undefined,
      boostProvenance: new Map(),
      wildcardsKept: ['Leftover Gem'],
      comboFloorAdd: null,
      themeNames: [],
    });
    expect(result['Leftover Gem']).toBe('A wildcard pick for its overall power');
  });

  it('names the selected theme for a theme-synergy card', () => {
    const card = { ...sc('Theme Payoff'), isThemeSynergyCard: true };
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: undefined,
      boostProvenance: new Map(),
      wildcardsKept: [],
      comboFloorAdd: null,
      themeNames: ['+1/+1 Counters'],
    });
    expect(result['Theme Payoff']).toBe('From your +1/+1 Counters theme');
  });

  it('falls back to a generic high-synergy label for a theme-synergy card with no selected theme', () => {
    const card = { ...sc('Gamechanger Pick'), isThemeSynergyCard: true };
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: undefined,
      boostProvenance: new Map(),
      wildcardsKept: [],
      comboFloorAdd: null,
      themeNames: [],
    });
    expect(result['Gamechanger Pick']).toBe('High-synergy pick for this commander');
  });

  it('records a boost-driven reason when the card carries a live package/lift/visibility boost', () => {
    const card = sc('Boosted Pick');
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: { 'Boosted Pick': 5 },
      boostProvenance: new Map([['Boosted Pick', 'Cluster-lift pick']]),
      wildcardsKept: [],
      comboFloorAdd: null,
      themeNames: [],
    });
    expect(result['Boosted Pick']).toBe('Cluster-lift pick');
  });

  it('falls back to plain EDHREC staple when the card has inclusion signal but no boost', () => {
    const card = sc('Plain Staple');
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: { 'Plain Staple': 62 },
      boostProvenance: new Map(),
      wildcardsKept: [],
      comboFloorAdd: null,
      themeNames: [],
    });
    expect(result['Plain Staple']).toBe('EDHREC staple for this commander');
  });

  it('falls back to the Scryfall-fill reason when there is no EDHREC signal at all', () => {
    const card = sc('Filler Card');
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: { 'Filler Card': 0 },
      boostProvenance: new Map(),
      wildcardsKept: [],
      comboFloorAdd: null,
      themeNames: [],
    });
    expect(result['Filler Card']).toBe('Filled by a broader card search');
  });

  it('falls back to the Scryfall-fill reason when cardInclusionMap is entirely absent (alt-generator modes)', () => {
    const card = sc('Oracle Role Pick');
    const result = assembleCardProvenance({
      nonLandCards: [card],
      cardInclusionMap: undefined,
      boostProvenance: new Map(),
      wildcardsKept: [],
      comboFloorAdd: null,
      themeNames: [],
    });
    expect(result['Oracle Role Pick']).toBe('Filled by a broader card search');
  });
});

// LIVE (stress sweep 2026-09-24): La'An Noonien-Singh, Security, a spoiled
// commander, has an EDHREC page with zero decks. The deck fell back to generic
// function/popularity picks and the report never said so.
describe('buildEdhrecCoverageNote', () => {
  it('says so when EDHREC has a page but no decks', () => {
    const note = buildEdhrecCoverageNote("La'An Noonien-Singh, Security", 0);
    expect(note).toContain("EDHREC has no decks for La'An Noonien-Singh, Security yet");
    expect(note).toContain('Built from card function and overall Commander play instead.');
  });

  it('says so when no EDHREC data could be loaded at all', () => {
    expect(buildEdhrecCoverageNote('Krenko, Mob Boss', null)).toMatch(
      /^Couldn't load EDHREC data for Krenko, Mob Boss/
    );
  });

  it('stays silent when there are real decks behind the build', () => {
    expect(buildEdhrecCoverageNote('Krenko, Mob Boss', 4418)).toBeUndefined();
  });
});
