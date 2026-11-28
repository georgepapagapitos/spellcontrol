import { describe, it, expect } from 'vitest';
import { rankRoleSeats, type RoleSeatInput } from './roleSeats';
import type { EDHRECCard } from '@/deck-builder/types';
import type { RoleKey } from '@/deck-builder/services/tagger/client';

function ec(name: string, inclusion: number): EDHRECCard {
  return {
    name,
    sanitized: name.toLowerCase(),
    primary_type: 'Instant',
    inclusion,
    synergy: 0,
    num_decks: 100,
  };
}

const NONE: Record<RoleKey, number> = { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0 };

function seats(
  pools: [EDHRECCard[], number][],
  roles: Record<string, RoleKey>,
  targets: Partial<Record<RoleKey, number>>,
  extra: Partial<RoleSeatInput> = {}
): string[] {
  return [
    ...rankRoleSeats({
      passes: pools.map(([pool, target]) => ({
        pool,
        target,
        pickable: () => true,
        leads: () => false,
      })),
      cardRoleMap: new Map(Object.entries(roles)),
      roleTargets: { ...NONE, ...targets },
      currentRoleCounts: NONE,
      priorityOf: (card) => card.inclusion,
      ...extra,
    }).keys(),
  ].sort();
}

describe('rankRoleSeats (E1061/E1063)', () => {
  const roles: Record<string, RoleKey> = {
    'Early Weak': 'removal',
    'Early Mid': 'removal',
    'Late Best': 'removal',
    'Late Good': 'removal',
    Rock: 'ramp',
  };
  const early = [ec('Early Weak', 5), ec('Early Mid', 20), ec('Roleless', 60)];
  const late = [ec('Late Best', 35), ec('Late Good', 25), ec('Rock', 30)];

  it("gives a role's seats to its best candidates, whichever pass they sit in", () => {
    expect(
      seats(
        [
          [early, 3],
          [late, 3],
        ],
        roles,
        { removal: 2 }
      )
    ).toEqual(['Late Best', 'Late Good']);
    expect(
      seats(
        [
          [early, 3],
          [late, 3],
        ],
        roles,
        { removal: 3, ramp: 1 }
      )
    ).toEqual(['Early Mid', 'Late Best', 'Late Good', 'Rock']);
  });

  it('a target one lower drops the weakest holder and nobody else', () => {
    const pools: [EDHRECCard[], number][] = [
      [early, 3],
      [late, 3],
    ];
    const four = seats(pools, roles, { removal: 4 });
    const three = seats(pools, roles, { removal: 3 });
    expect(four.filter((n) => !three.includes(n))).toEqual(['Early Weak']);
    expect(three.every((n) => four.includes(n))).toBe(true);
  });

  it('counts the cards already holding the role', () => {
    const held = rankRoleSeats({
      passes: [{ pool: late, target: 3, pickable: () => true, leads: () => false }],
      cardRoleMap: new Map(Object.entries(roles)),
      roleTargets: { ...NONE, removal: 2 },
      currentRoleCounts: { ...NONE, removal: 1 },
      priorityOf: (card) => card.inclusion,
    });
    expect([...held.keys()]).toEqual(['Late Best']);
    const full = rankRoleSeats({
      passes: [{ pool: late, target: 3, pickable: () => true, leads: () => false }],
      cardRoleMap: new Map(Object.entries(roles)),
      roleTargets: { ...NONE, removal: 2 },
      currentRoleCounts: { ...NONE, removal: 5 },
      priorityOf: (card) => card.inclusion,
    });
    expect(full.size).toBe(0);
  });

  it('a pass holds no more seats than it has slots, and the seat goes elsewhere', () => {
    // The late pass seats one card, so only its best candidate can hold a seat.
    expect(
      seats(
        [
          [early, 3],
          [late, 1],
        ],
        roles,
        { removal: 2 }
      )
    ).toEqual(['Early Mid', 'Late Best']);
    // A pass that seats nothing holds nothing.
    expect(
      seats(
        [
          [early, 3],
          [late, 0],
        ],
        roles,
        { removal: 2 }
      )
    ).toEqual(['Early Mid', 'Early Weak']);
  });

  it('a card in several pools belongs to the first pass that can pick it', () => {
    const everywhere = ec('Late Best', 35);
    const picked = rankRoleSeats({
      passes: [
        {
          pool: [everywhere, ...early],
          target: 1,
          pickable: (c) => c.name !== 'Late Best',
          leads: () => false,
        },
        { pool: [everywhere], target: 1, pickable: () => true, leads: () => false },
      ],
      cardRoleMap: new Map(Object.entries(roles)),
      roleTargets: { ...NONE, removal: 2 },
      currentRoleCounts: NONE,
      priorityOf: (card) => card.inclusion,
    });
    expect([...picked.keys()].sort()).toEqual(['Early Mid', 'Late Best']);
    // Each holder comes with the pass it sits in.
    expect(picked.get('Early Mid')).toBe(0);
    expect(picked.get('Late Best')).toBe(1);
  });

  it('skips a candidate no pass can pick', () => {
    const picked = rankRoleSeats({
      passes: [
        { pool: late, target: 3, pickable: (c) => c.name !== 'Late Best', leads: () => false },
      ],
      cardRoleMap: new Map(Object.entries(roles)),
      roleTargets: { ...NONE, removal: 1 },
      currentRoleCounts: NONE,
      priorityOf: (card) => card.inclusion,
    });
    expect([...picked.keys()]).toEqual(['Late Good']);
  });

  it('breaks a tie in value by the tie-break, then by name, never by pool order', () => {
    const a = ec('Alpha', 20);
    const b = ec('Bravo', 20);
    const tied = { Alpha: 'removal', Bravo: 'removal' } as Record<string, RoleKey>;
    expect(seats([[[a, b], 2]], tied, { removal: 1 })).toEqual(['Alpha']);
    expect(seats([[[b, a], 2]], tied, { removal: 1 })).toEqual(['Alpha']);
    expect(
      seats([[[a, b], 2]], tied, { removal: 1 }, { tieBreak: (c) => (c.name === 'Bravo' ? 9 : 0) })
    ).toEqual(['Bravo']);
  });

  it('a regular candidate holds a seat only in the slots its pass has left after its leading cards', () => {
    // The enchantment pass seats 2 cards and has 2 high-synergy ones that go
    // first, so its 26% card-draw enchantment cannot be seated there: the seat
    // goes to the 24% creature instead of sitting unused.
    const roleOf = { Study: 'cardDraw', Singer: 'cardDraw', Engine: 'cardDraw' } as Record<
      string,
      RoleKey
    >;
    const creatures = [ec('Singer', 24)];
    const enchantments = [ec('Theme A', 50), ec('Engine', 45), ec('Study', 26)];
    const run = (enchantmentSlots: number) =>
      [
        ...rankRoleSeats({
          passes: [
            { pool: creatures, target: 5, pickable: () => true, leads: () => false },
            {
              pool: enchantments,
              target: enchantmentSlots,
              pickable: () => true,
              leads: (c) => c.inclusion >= 40,
            },
          ],
          cardRoleMap: new Map(Object.entries(roleOf)),
          roleTargets: { ...NONE, cardDraw: 2 },
          currentRoleCounts: NONE,
          priorityOf: (card) => card.inclusion,
        }).keys(),
      ].sort();
    expect(run(2)).toEqual(['Engine', 'Singer']);
    // With a third slot the regular enchantment fits and outranks the creature.
    expect(run(3)).toEqual(['Engine', 'Study']);
  });

  it('fills as many seats as the passes can hold before it ranks them', () => {
    // The sorcery pass seats 3 cards. Card draw has three sorceries better
    // than the only board wipe, and one instant; the wipes are all sorceries.
    // Dealt by priority alone, card draw takes the whole pass and the deck
    // holds no wipe. Dealt to fill the roles, the wipe sits among the
    // sorceries and card draw takes its instant.
    const roleOf = {
      'Draw A': 'cardDraw',
      'Draw B': 'cardDraw',
      'Draw C': 'cardDraw',
      'Draw Instant': 'cardDraw',
      Wrath: 'boardwipe',
    } as Record<string, RoleKey>;
    const sorceries = [ec('Draw A', 40), ec('Draw B', 35), ec('Draw C', 30), ec('Wrath', 10)];
    const instants = [ec('Draw Instant', 20)];
    expect(
      seats(
        [
          [instants, 5],
          [sorceries, 3],
        ],
        roleOf,
        { cardDraw: 3, boardwipe: 1 }
      )
    ).toEqual(['Draw A', 'Draw B', 'Draw Instant', 'Wrath']);
    // With nowhere else to go a seat stays open: the least valuable one.
    expect(seats([[sorceries, 3]], roleOf, { cardDraw: 3, boardwipe: 1 })).toEqual([
      'Draw A',
      'Draw B',
      'Draw C',
    ]);
    // With room for everyone, nothing changes hands.
    expect(seats([[sorceries, 4]], roleOf, { cardDraw: 3, boardwipe: 1 })).toEqual([
      'Draw A',
      'Draw B',
      'Draw C',
      'Wrath',
    ]);
  });

  it("lets a role's own preference outrank value, inside that role only", () => {
    const wipes = { Wrath: 'boardwipe', 'One Sided': 'boardwipe', Rock: 'ramp' } as Record<
      string,
      RoleKey
    >;
    const pool = [ec('Wrath', 50), ec('One Sided', 8), ec('Rock', 30)];
    const prefer = (x: EDHRECCard, y: EDHRECCard) =>
      x.name === 'One Sided' ? -1 : y.name === 'One Sided' ? 1 : 0;
    expect(seats([[pool, 3]], wipes, { boardwipe: 1, ramp: 1 })).toEqual(['Rock', 'Wrath']);
    expect(seats([[pool, 3]], wipes, { boardwipe: 1, ramp: 1 }, { prefer })).toEqual([
      'One Sided',
      'Rock',
    ]);
  });
});
