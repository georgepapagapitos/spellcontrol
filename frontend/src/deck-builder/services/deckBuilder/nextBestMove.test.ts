import { describe, expect, it } from 'vitest';
import { buildNextBestMoves, type NextBestMoveInput } from './nextBestMove';
import type { PlanScore, SubScore } from './planScore';
import type { ComboMatch } from '@/types/combos';

function sub(value: number, partial = false): SubScore {
  return { value, surface: `surface ${value}`, bandLabel: 'x', partial };
}

function plan(overrides: Partial<PlanScore['subscores']>, limitedData = false): PlanScore {
  return {
    overall: 70,
    bandLabel: 'Solid',
    headline: 'h',
    byline: 'b',
    limitedData,
    subscores: {
      strategy: sub(90),
      roles: sub(90),
      curve: sub(90),
      cardFit: sub(90),
      ...overrides,
    },
  };
}

function base(overrides: Partial<NextBestMoveInput> = {}): NextBestMoveInput {
  return {
    roleCounts: {},
    roleTargets: {},
    cardCount: 99,
    deckTarget: 99,
    ...overrides,
  };
}

describe('buildNextBestMoves', () => {
  it('returns [] for a healthy, correctly-sized deck with no combos', () => {
    const moves = buildNextBestMoves(base({ planScore: plan({}), cardCount: 99, deckTarget: 99 }));
    expect(moves).toEqual([]);
  });

  it('flags over-target size as a tier-1 trim move', () => {
    const moves = buildNextBestMoves(base({ cardCount: 101, deckTarget: 99 }));
    expect(moves[0].tier).toBe(1);
    expect(moves[0].id).toBe('size-over');
    expect(moves[0].title).toBe('Trim 2 cards');
    expect(moves[0].detail).toContain('101');
    expect(moves[0].navigateTo).toBe('deck');
  });

  it('flags under-target size as a tier-1 add move', () => {
    const moves = buildNextBestMoves(base({ cardCount: 97, deckTarget: 99 }));
    expect(moves[0].id).toBe('size-under');
    expect(moves[0].title).toBe('Add 2 cards');
    expect(moves[0].navigateTo).toBe('deck');
  });

  it('orders tiers ascending: structural (1) before weak sub-score (2)', () => {
    const moves = buildNextBestMoves(
      base({
        cardCount: 100,
        deckTarget: 99,
        planScore: plan({ curve: sub(40) }),
      })
    );
    expect(moves.map((m) => m.tier)).toEqual([1, 2]);
    expect(moves[1].id).toBe('curve');
  });

  it('picks the weakest sub-score first among multiple weak ones', () => {
    const moves = buildNextBestMoves(
      base({
        planScore: plan({ curve: sub(70), cardFit: sub(40) }),
      })
    );
    expect(moves[0].id).toBe('cardfit');
    expect(moves[0].focus).toBe('upgrade');
    expect(moves[1].id).toBe('curve');
    expect(moves[1].focus).toBeUndefined(); // curve routes to Stats, not a Tune lane
  });

  it('skips partial sub-scores even when below threshold', () => {
    const moves = buildNextBestMoves(
      base({
        planScore: plan({ strategy: sub(10, true), curve: sub(60) }),
      })
    );
    expect(moves.map((m) => m.id)).toEqual(['curve']);
  });

  it('names a role gap, never a card for it', () => {
    const [move] = buildNextBestMoves(
      base({ roleCounts: { removal: 2 }, roleTargets: { removal: 10 } })
    );
    expect(move).toMatchObject({
      id: 'roles-removal',
      title: 'Add removal',
      detail: 'Light on removal (2 of 10). Add more removal to hit the target.',
      focus: 'fill-gaps',
    });
    expect(move.cardName).toBeUndefined();
  });

  it('stays quiet about a role that is not far short', () => {
    const moves = buildNextBestMoves(
      base({
        roleCounts: { removal: 6, boardwipe: 0 },
        roleTargets: { removal: 8, boardwipe: 3 },
        planScore: plan({ roles: sub(40), strategy: sub(40) }),
      })
    );
    expect(moves).toEqual([]);
  });

  it('picks the lowest-ratio role when several have deficits', () => {
    const moves = buildNextBestMoves(
      base({
        roleCounts: { ramp: 8, removal: 1 },
        roleTargets: { ramp: 10, removal: 10 },
        planScore: plan({ roles: sub(40) }),
      })
    );
    expect(moves.find((m) => m.tier === 2)?.id).toBe('roles-removal');
  });

  it('surfaces a near-miss combo with exactly one missing card as tier 3', () => {
    const oneAway: ComboMatch[] = [
      {
        combo: {
          id: 'c1',
          identity: 'UB',
          produces: ['Win the game'],
          prerequisites: null,
          description: null,
          manaNeeded: null,
          popularity: 100,
          cardCount: 2,
          bracket: 3,
          cards: [
            { oracleId: 'o-have', cardName: 'Have', quantity: 1 },
            { oracleId: 'o-miss', cardName: 'Missing Piece', quantity: 1 },
          ],
        },
        presentOracleIds: ['o-have'],
        missingOracleIds: ['o-miss'],
      },
    ];
    const moves = buildNextBestMoves(base({ oneAwayCombos: oneAway }));
    expect(moves).toHaveLength(1);
    expect(moves[0].tier).toBe(3);
    expect(moves[0].cardName).toBe('Missing Piece');
    expect(moves[0].detail).toContain('Win the game');
    expect(moves[0].navigateTo).toBe('power');
  });

  it('ignores combos missing more than one card', () => {
    const oneAway: ComboMatch[] = [
      {
        combo: {
          id: 'c2',
          identity: 'R',
          produces: ['Win'],
          prerequisites: null,
          description: null,
          manaNeeded: null,
          popularity: 1,
          cardCount: 3,
          bracket: null,
          cards: [],
        },
        presentOracleIds: [],
        missingOracleIds: ['a', 'b'],
      },
    ];
    const moves = buildNextBestMoves(base({ oneAwayCombos: oneAway }));
    expect(moves).toEqual([]);
  });

  it('emits a limited-data info note when flagged', () => {
    const moves = buildNextBestMoves(base({ planScore: plan({}, true) }));
    expect(moves.map((m) => m.id)).toEqual(['limited-data']);
    expect(moves[0].tier).toBe(3);
    expect(moves[0].navigateTo).toBeUndefined();
  });

  it('caps output at the top 3 moves', () => {
    const moves = buildNextBestMoves(
      base({
        cardCount: 101,
        deckTarget: 99,
        roleCounts: { ramp: 1, removal: 1 },
        roleTargets: { ramp: 10, removal: 10 },
        planScore: plan(
          { roles: sub(30), curve: sub(40), cardFit: sub(50), strategy: sub(60) },
          true
        ),
      })
    );
    expect(moves).toHaveLength(3);
    // Tier 1 first, then the two weakest sub-scores.
    expect(moves[0].tier).toBe(1);
    expect(moves.map((m) => m.tier)).toEqual([1, 2, 2]);
  });

  // ── Win-condition coaching move ──────────────────────────────────────────

  it('emits a tier-1 no-win-condition move when noClearWinCondition is true', () => {
    const moves = buildNextBestMoves(
      base({
        winConditions: { primary: null, secondary: [], noClearWinCondition: true },
      })
    );
    expect(moves).toHaveLength(1);
    expect(moves[0].id).toBe('no-win-condition');
    expect(moves[0].tier).toBe(1);
    expect(moves[0].navigateTo).toBe('power');
    expect(moves[0].focus).toBeUndefined();
  });

  it('does NOT emit the no-win-condition move when noClearWinCondition is false', () => {
    const moves = buildNextBestMoves(
      base({
        winConditions: {
          primary: {
            category: 'combat',
            label: 'Combat',
            summary: 'Wins via combat',
            evidence: [],
            score: 5,
          },
          secondary: [],
          noClearWinCondition: false,
        },
      })
    );
    expect(moves.find((m) => m.id === 'no-win-condition')).toBeUndefined();
  });

  it('does NOT emit the no-win-condition move when winConditions is absent', () => {
    const moves = buildNextBestMoves(base());
    expect(moves.find((m) => m.id === 'no-win-condition')).toBeUndefined();
  });

  // ── "Owned only" filter (mirrors the Coach feed toggle) ──────────────────

  it('ownedOnly: skips an unowned combo completion but keeps an owned one', () => {
    const combo = (id: string, missName: string): ComboMatch => ({
      combo: {
        id,
        identity: 'U',
        produces: ['Win the game'],
        prerequisites: null,
        description: null,
        manaNeeded: null,
        popularity: 100,
        cardCount: 2,
        bracket: 3,
        cards: [
          { oracleId: `${id}-have`, cardName: 'Have', quantity: 1 },
          { oracleId: `${id}-miss`, cardName: missName, quantity: 1 },
        ],
      },
      presentOracleIds: [`${id}-have`],
      missingOracleIds: [`${id}-miss`],
    });
    const moves = buildNextBestMoves(
      base({
        oneAwayCombos: [combo('c1', 'Unowned Piece'), combo('c2', 'Owned Piece')],
        ownedNames: new Set(['Owned Piece']),
        ownedOnly: true,
      })
    );
    const comboMoves = moves.filter((m) => m.id.startsWith('combo-'));
    expect(comboMoves).toHaveLength(1);
    expect(comboMoves[0].cardName).toBe('Owned Piece');
  });

  it('no-win-condition is the first move and counts against the MAX_MOVES cap', () => {
    // 3 other tier-1/tier-2 moves + win-condition — cap should still give us 3 total,
    // with the win-condition move appearing first (it's tier 1, inserted first).
    const moves = buildNextBestMoves(
      base({
        cardCount: 101,
        deckTarget: 99,
        roleCounts: { ramp: 1, removal: 1 },
        roleTargets: { ramp: 10, removal: 10 },
        planScore: plan({ roles: sub(30), curve: sub(40), cardFit: sub(50), strategy: sub(60) }),
        winConditions: { primary: null, secondary: [], noClearWinCondition: true },
      })
    );
    expect(moves).toHaveLength(3);
    expect(moves[0].id).toBe('no-win-condition');
    expect(moves[0].tier).toBe(1);
  });

  describe('land-count move (curve-derived advice)', () => {
    it('suggests adding lands when a deck with room is 2+ under the Karsten suggestion', () => {
      const moves = buildNextBestMoves(
        base({ cardCount: 90, landAdvice: { count: 33, suggested: 37 } })
      );
      const land = moves.find((m) => m.id === 'land-count');
      expect(land?.tier).toBe(2);
      expect(land?.title).toBe('Add 4 lands');
      expect(land?.detail).toContain('~37');
      expect(land?.navigateTo).toBe('stats');
    });

    it('words a full deck as a swap, naming the land shortfall', () => {
      const moves = buildNextBestMoves(
        base({ cardCount: 100, deckTarget: 100, landAdvice: { count: 30, suggested: 37 } })
      );
      expect(moves).toHaveLength(1);
      expect(moves[0].id).toBe('land-count');
      expect(moves[0].title).toBe('Swap 7 spells for lands');
      expect(moves[0].detail).toContain('full at 100/100');
      expect(moves[0].detail).toContain('7 lands short of ~37');
    });

    it('suggests trimming lands when 2+ over the suggestion', () => {
      const moves = buildNextBestMoves(base({ landAdvice: { count: 40, suggested: 37 } }));
      expect(moves).toHaveLength(1);
      expect(moves[0].title).toBe('Trim 3 lands');
      expect(moves[0].detail).toContain('Swap them for spells');
    });

    it('stays quiet within ±1 of the suggestion and when advice is absent', () => {
      expect(buildNextBestMoves(base({ landAdvice: { count: 36, suggested: 37 } }))).toEqual([]);
      expect(buildNextBestMoves(base({ landAdvice: { count: 38, suggested: 37 } }))).toEqual([]);
      expect(buildNextBestMoves(base())).toEqual([]);
    });

    it('sorts after tier-1 structural moves', () => {
      const moves = buildNextBestMoves(
        base({ cardCount: 101, deckTarget: 99, landAdvice: { count: 40, suggested: 37 } })
      );
      expect(moves[0].id).toBe('size-over');
      expect(moves[1].id).toBe('land-count');
    });
  });
});

describe('one-card deck wording', () => {
  it('says "1 card", not "1 cards"', () => {
    const moves = buildNextBestMoves(base({ cardCount: 1, deckTarget: 99 }));
    expect(moves.find((m) => m.id === 'size-under')!.detail).toMatch(/^Your deck has 1 card,/);
  });
});

describe('mana the deck checks fail', () => {
  it('names the short color and the tapped lands', () => {
    const moves = buildNextBestMoves(
      base({
        offColor: { average: 0.9, color: 'blue', starved: true },
        taplands: { tapped: 15, lands: 37 },
      })
    );
    expect(moves.map((m) => [m.id, m.title])).toEqual([
      ['mana-colors', 'Add blue sources'],
      ['mana-tapped', 'Swap tapped lands'],
    ]);
  });
});
