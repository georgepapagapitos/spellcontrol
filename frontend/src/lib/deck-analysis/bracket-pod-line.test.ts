import { describe, it, expect } from 'vitest';
import type { BracketEstimation } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { bracketPodLine, bracketPodParts } from './bracket-pod-line';

const scepter = ["Magistrate's Scepter", 'Ichormoon Gauntlet'];

const combo = (cards: string[], ...produces: string[]) => ({ cards, produces });
const loops = (n: number) => Array.from({ length: n }, (_, i) => combo([`A${i}`], 'Infinite mana'));

function est(
  over: Partial<BracketEstimation['breakdown']>,
  floors = [] as BracketEstimation['hardFloors'],
  bracket: BracketEstimation['bracket'] = 3
): BracketEstimation {
  return {
    bracket,
    label: '',
    hardFloors: floors,
    softScore: 20,
    breakdown: {
      gameChangerCount: 0,
      gameChangerNames: [],
      massLandDenialCount: 0,
      massLandDenialNames: [],
      extraTurnCount: 0,
      extraTurnNames: [],
      twoCardComboCount: 0,
      multiCardComboCount: 0,
      fastManaCount: 0,
      fastManaNames: [],
      tutorCount: 0,
      tutorNames: [],
      staxPieceCount: 0,
      staxPieceNames: [],
      averageCmc: 3,
      interactionCount: 0,
      ...over,
    },
  };
}

const atraxa = est(
  {
    gameChangerCount: 2,
    gameChangerNames: ['Farewell', 'Narset, Parter of Veils'],
    twoCardComboCount: 4,
    multiCardComboCount: 2,
    extraTurnCount: 3,
  },
  [
    {
      bracket: 4,
      reason: 'rated',
      ruthlessCombos: [scepter, ["Magistrate's Scepter", 'Viral Drake']],
    },
    { bracket: 3, reason: '2 Game Changer cards' },
  ],
  4
);

// E1153: tier names in these pins follow the December 2026 update (bracketLabel).
describe('bracketPodLine', () => {
  it('names the borderline, the Game Changers and the deciding combo', () => {
    const list = [combo(scepter, 'Infinite turns'), ...loops(5)];
    expect(bracketPodLine(atraxa, null, 3, list)).toBe(
      "Bracket 4 (High-Power), borderline 3. 2 Game Changers: Farewell, Narset, Parter of Veils. Infinite combos: Magistrate's Scepter + Ichormoon Gauntlet and 5 more. 3 extra turn cards. No mass land denial."
    );
  });

  it("speaks in the owner's voice when their bracket differs from the estimate", () => {
    expect(bracketPodLine(atraxa, 3, 3)).toMatch(/^I play this at Bracket 3\. Estimate: 4\. /);
  });

  it('reads the stated bracket plainly when it matches the estimate', () => {
    expect(bracketPodLine(atraxa, 4, null)).toMatch(/^Bracket 4 \(High-Power\)\. /);
  });

  it('counts a complete loop that set no floor: the page lists it', () => {
    const line = bracketPodLine(est({}), null, null, loops(1));
    expect(line).toContain('1 infinite combo.');
    expect(line).not.toMatch(/no infinite combos/i);
  });

  it.each(['Draw your library', 'Lock', 'Exile all opposing lands'])(
    'calls a combo that produces "%s" a combo, not an infinite one',
    (result) => {
      const line = bracketPodLine(est({ twoCardComboCount: 1 }), null, null, [
        combo(['A', 'B'], result),
      ]);
      expect(line).toContain('1 combo.');
      // A pod hearing "no infinite combos" beside a winning combo would relax.
      expect(line).not.toMatch(/no infinite combos/i);
    }
  );

  it('says how many of a mixed list are infinite', () => {
    const line = bracketPodLine(est({}), null, null, [...loops(1), combo(['B'], 'Lock')]);
    expect(line).toContain('2 combos, 1 infinite.');
    expect(line).not.toMatch(/no infinite combos/i);
  });

  it('claims nothing about infinite combos while the list is unknown', () => {
    expect(bracketPodLine(est({}), null, null)).not.toContain('combo');
    expect(bracketPodLine(est({ twoCardComboCount: 2 }), null, null)).toContain('2 combos.');
  });

  it('says what a clean deck does not run', () => {
    const clean = est({ gameChangerCount: 1, gameChangerNames: ['Rhystic Study'] }, [
      { bracket: 3, reason: '1 Game Changer card' },
    ]);
    expect(bracketPodLine(clean, null, null, [])).toBe(
      'Bracket 3 (Clash). 1 Game Changer: Rhystic Study. No infinite combos, no mass land denial, no extra turns.'
    );
  });

  it('counts combos without naming one when no single rating decides it', () => {
    const line = bracketPodLine(est({ twoCardComboCount: 1 }), null, null, loops(1));
    expect(line).toContain('1 infinite combo.');
    expect(line).toContain('No Game Changers, no mass land denial, no extra turns.');
  });

  it('mentions stax only when stax sets a floor', () => {
    const stax = est({ staxPieceCount: 3 }, [{ bracket: 3, reason: '3 stax / lock pieces' }]);
    expect(bracketPodLine(stax, null, null)).toContain('3 stax pieces.');
    expect(bracketPodLine(est({ staxPieceCount: 1 }), null, null)).not.toContain('stax');
  });
});

describe('bracketPodParts', () => {
  it('puts what decides the bracket first', () => {
    const moon = est(
      {
        gameChangerCount: 1,
        gameChangerNames: ['Rhystic Study'],
        massLandDenialCount: 1,
        massLandDenialNames: ['Blood Moon'],
      },
      [
        { bracket: 3, reason: '1 Game Changer card' },
        { bracket: 5, reason: 'Mass land denial (Blood Moon)' },
      ],
      5
    );
    expect(bracketPodParts(moon, []).facts.map((f) => f.kind)).toEqual([
      'landDenial',
      'gameChangers',
    ]);
  });

  it('names the two cards of a single combo, and claims nothing absent beside it', () => {
    const { facts, absent } = bracketPodParts(
      est({}),
      [combo(["Thassa's Oracle", 'Demonic Consultation'], 'Win the game')],
      true
    );
    expect(facts.map((f) => f.lead)).toEqual(["Combo: Thassa's Oracle + Demonic Consultation"]);
    expect(absent).not.toMatch(/combo/);
  });
});

describe('a pod line made without the combo check', () => {
  const clean = est({}, [], 2);

  it('says a floor, and nothing about combos', () => {
    const line = bracketPodLine(clean, null, null, undefined, true);
    expect(line).toMatch(/^At least Bracket 2 \(Battlecruiser\)\. /);
    expect(line).not.toMatch(/combo/i);
  });

  it('never says "at least" of Bracket 5', () => {
    const line = bracketPodLine(est({ twoCardComboCount: 1 }, [], 5), null, null, undefined, true);
    expect(line).toMatch(/^Bracket 5 /);
    expect(line).not.toMatch(/at least|combo/i);
  });
});

describe('a fast mana rule', () => {
  const floor = (bracket: 4 | 5, reason: string) => ({ bracket, reason });

  it('names its cards with the count, once where they are the only Game Changers', () => {
    const only = est(
      {
        gameChangerCount: 1,
        gameChangerNames: ['Mana Vault'],
        fastManaGameChangerNames: ['Mana Vault'],
      },
      [floor(4, 'A fast mana Game Changer (Mana Vault)')],
      4
    );
    expect(bracketPodParts(only, []).facts.map((f) => f.lead + f.names.join(', '))).toEqual([
      '1 fast mana Game Changer: Mana Vault',
    ]);
  });

  it('puts them first, beside the other Game Changers', () => {
    const fast = ['Chrome Mox', 'Grim Monolith', 'Mana Vault', 'Mox Diamond'];
    const more = est(
      {
        gameChangerCount: 5,
        gameChangerNames: [...fast, 'Rhystic Study'],
        fastManaGameChangerNames: fast,
      },
      [
        floor(5, `4 fast mana Game Changers (${fast.join(', ')})`),
        floor(4, '5 Game Changer cards'),
      ],
      5
    );
    expect(bracketPodParts(more, []).facts.map((f) => f.lead)).toEqual([
      '4 fast mana Game Changers: ',
      '5 Game Changers: ',
    ]);
  });

  it('lists them once when the Game Changer rule is the one said', () => {
    const both = est(
      {
        gameChangerCount: 7,
        gameChangerNames: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
        fastManaGameChangerNames: ['A', 'B', 'C', 'D'],
      },
      [floor(5, '7 Game Changer cards'), floor(5, '4 fast mana Game Changers (A, B, C, D)')],
      5
    );
    expect(bracketPodParts(both, []).facts.map((f) => f.lead)).toEqual(['7 Game Changers: ']);
  });
});
