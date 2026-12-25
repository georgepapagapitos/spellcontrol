import { describe, expect, it } from 'vitest';
import { buildNextBestMoves, type NextBestMoveInput } from './nextBestMove';
import type { ComboMatch } from '@/types/combos';

function base(overrides: Partial<NextBestMoveInput> = {}): NextBestMoveInput {
  return {
    cardCount: 99,
    deckTarget: 99,
    ...overrides,
  };
}

describe('buildNextBestMoves', () => {
  it('names a color nothing produces', () => {
    const [move] = buildNextBestMoves(base({ unsourcedColor: 'blue' }));
    expect(move).toMatchObject({
      id: 'mana-colors',
      title: 'Add blue sources',
      detail: 'Nothing in the deck makes blue mana.',
    });
  });

  it('returns [] for a healthy, correctly-sized deck with no combos', () => {
    const moves = buildNextBestMoves(base({ cardCount: 99, deckTarget: 99 }));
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

  // Counts only: no "target" and no verdict on which cards are weak.
  it('states the deck size as a count', () => {
    const detail = (cardCount: number) =>
      buildNextBestMoves(base({ cardCount, deckTarget: 100 }))[0].detail;
    expect(detail(103)).toBe('Your deck has 103 cards, 3 over the limit of 100.');
    expect(detail(45)).toBe('Your deck has 45 cards, 55 short of 100.');
  });

  it('flags under-target size as a tier-1 add move', () => {
    const moves = buildNextBestMoves(base({ cardCount: 97, deckTarget: 99 }));
    expect(moves[0].id).toBe('size-under');
    expect(moves[0].title).toBe('Add 2 cards');
    expect(moves[0].navigateTo).toBe('deck');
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
    expect(moves[0].detail).toBe(
      'Commander Spellbook lists a combo with Missing Piece + Have. Add Missing Piece.'
    );
    expect(moves[0].navigateTo).toBe('power');
  });

  it('names every piece of a longer combo and claims no result', () => {
    const cards = ['Gary', 'Yawgmoth', 'Mikaeus', 'Fourth'].map((n) => ({
      oracleId: n,
      cardName: n,
      quantity: 1,
    }));
    const moves = buildNextBestMoves(
      base({
        oneAwayCombos: [
          {
            combo: { id: 'c3', produces: ['Infinite lifeloss'], cards },
            missingOracleIds: ['Yawgmoth'],
          } as unknown as ComboMatch,
        ],
        ownedNames: new Set(['Yawgmoth']),
      })
    );
    expect(moves[0].detail).toBe(
      'Commander Spellbook lists a combo with Yawgmoth + Gary + Mikaeus + Fourth. Add Yawgmoth.'
    );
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

  // ── Win-condition coaching move ──────────────────────────────────────────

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
});

describe('one-card deck wording', () => {
  it('says "1 card", not "1 cards"', () => {
    const moves = buildNextBestMoves(base({ cardCount: 1, deckTarget: 99 }));
    expect(moves.find((m) => m.id === 'size-under')!.detail).toMatch(/^Your deck has 1 card,/);
  });
});
