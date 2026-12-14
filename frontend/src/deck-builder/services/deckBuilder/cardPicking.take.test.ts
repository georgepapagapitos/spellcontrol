// E1116 Another take at pick time: a demoted card is tried after every other
// candidate of the pass, at every dial position, unless no other candidate
// shares its role. Ordering only: no score moves, so the gates read the same
// numbers with a take as without. Real cards; rates from Talrand, Sky
// Summoner's page (combo-seeding.fixture.json, 2026-11-29 LIVE_GEN cache).
import { describe, it, expect } from 'vitest';
import { pickFromPrefetchedWithCurve, type RoleCapConfig } from './cardPicking';
import type { EDHRECCard, ScryfallCard } from '@/deck-builder/types';
import type { RoleKey } from '@/deck-builder/services/tagger/client';
import comboFixture from './__fixtures__/combo-seeding.fixture.json';

const page = comboFixture.commanders['Talrand, Sky Summoner'].page as Record<
  string,
  { inclusion: number }
>;

function ec(name: string, synergy: number, inclusion = page[name].inclusion): EDHRECCard {
  return { name, sanitized: name, primary_type: 'Instant', inclusion, synergy, num_decks: 100 };
}
function sc(name: string, cmc: number, colors = ['U']): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc,
    type_line: 'Instant',
    oracle_text: '',
    color_identity: colors,
    keywords: [],
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
  };
}

function pass(
  pool: EDHRECCard[],
  count: number,
  roles: Record<string, RoleKey>,
  brewLevel: number,
  demoted?: ReadonlySet<string>,
  {
    drawn = 0,
    removed = 0,
    colors = {} as Record<string, string[]>,
    cmc = {} as Record<string, number>,
    strict = false,
  } = {}
): string[] {
  const cardMap = new Map(pool.map((c) => [c.name, sc(c.name, cmc[c.name] ?? 2, colors[c.name])]));
  const roleCap: RoleCapConfig = {
    cardRoleMap: new Map(Object.entries(roles)),
    roleTargets: { ramp: 10, removal: 10, boardwipe: 3, cardDraw: drawn ? 1 : 10 },
    currentRoleCounts: { ramp: 0, removal: removed, boardwipe: 0, cardDraw: drawn },
    overflowCounts: {},
  };
  // The live type pass's argument order (typePassPick.ts's pickEdhrecTypePass).
  return pickFromPrefetchedWithCurve(
    pool,
    cardMap,
    count,
    new Set(),
    ['U'],
    // Mana value 3 is full (5 of a target of 1); every card is 2 unless set.
    { 2: 20, 3: 1 },
    { 3: 5 },
    new Set(),
    'Instant',
    null,
    Infinity,
    { value: 0 },
    null,
    null,
    null,
    undefined,
    undefined,
    'USD',
    new Set(),
    false,
    strict,
    'full',
    100,
    false,
    false,
    undefined,
    undefined,
    undefined,
    roleCap,
    false,
    undefined,
    undefined,
    brewLevel,
    undefined,
    undefined,
    undefined,
    false,
    false,
    demoted
  ).map((c) => c.name);
}

// Mystical Tutor (a demoted flexible pick on Talrand's page) as a high-synergy
// theme card, against a plain card of the same role with no synergy at all
// (Impulse is not on that page; its 5% is a placeholder).
const TUTOR = ec('Mystical Tutor', 0.6);
const IMPULSE = ec('Impulse', 0, 5);
const ROLES = { 'Mystical Tutor': 'cardDraw', Impulse: 'cardDraw' } as Record<string, RoleKey>;

describe('a demoted card at pick time', () => {
  for (const [dial, level] of [
    ['Staples end', 0],
    ['middle', 0.5],
    ['Synergy end', 1],
  ] as const) {
    it(`ranks below every other candidate of its role, ${dial}`, () => {
      // Without a take the theme card leads its tier and wins the slot.
      expect(pass([TUTOR, IMPULSE], 1, ROLES, level)).toEqual(['Mystical Tutor']);
      // Demoted, it waits behind a 5% card with no synergy.
      expect(pass([TUTOR, IMPULSE], 1, ROLES, level, new Set(['Mystical Tutor']))).toEqual([
        'Impulse',
      ]);
      // And still takes a slot nothing else fills.
      expect(pass([TUTOR, IMPULSE], 2, ROLES, level, new Set(['Mystical Tutor']))).toEqual([
        'Impulse',
        'Mystical Tutor',
      ]);
    });
  }

  it('keeps its place when no other candidate shares its role', () => {
    // A real removal need with only the demoted card to meet it.
    const roles = { 'Mystical Tutor': 'removal', Impulse: 'cardDraw' } as Record<string, RoleKey>;
    const demoted = new Set(['Mystical Tutor']);
    expect(pass([TUTOR, IMPULSE], 1, roles, 0.5, demoted)).toEqual(
      pass([TUTOR, IMPULSE], 1, roles, 0.5)
    );
  });

  it('gets the role-cap hatch too, so a take never seats fewer cards than none', () => {
    // Card draw is over its cap (9 of a target of 1): both cards wait for the
    // hatch, and without a take it seats both.
    const over = { drawn: 9 };
    expect(pass([TUTOR, IMPULSE], 2, ROLES, 0.5, undefined, over)).toHaveLength(2);
    expect(pass([TUTOR, IMPULSE], 2, ROLES, 0.5, new Set(['Mystical Tutor']), over)).toEqual([
      'Impulse',
      'Mystical Tutor',
    ]);
  });

  it('counts only an alternative this pass can seat', () => {
    // The only other removal card is off-color: it can't fill the role, so the
    // demoted removal card keeps its place ahead of a card-draw card.
    const roles = {
      'Mystical Tutor': 'removal',
      Snap: 'removal',
      Impulse: 'cardDraw',
    } as Record<string, RoleKey>;
    const snap = ec('Snap', 0.3);
    const offColor = { colors: { Snap: ['R'] } };
    const demoted = new Set(['Mystical Tutor']);
    expect(pass([TUTOR, snap, IMPULSE], 1, roles, 0.5, demoted, offColor)).toEqual([
      'Mystical Tutor',
    ]);
    // On color, Snap fills removal and the demoted card waits.
    expect(pass([TUTOR, snap, IMPULSE], 1, roles, 0.5, demoted)).toEqual(['Snap']);
  });

  it('an untagged card shares no role: an untagged demoted card always waits', () => {
    // The demoted card has no role, so there is no role floor to keep: it waits
    // even with no other untagged candidate. And an untagged candidate is no
    // alternative for a tagged role.
    const demoted = new Set(['Mystical Tutor']);
    const drawOnly = { Impulse: 'cardDraw' } as Record<string, RoleKey>;
    expect(pass([TUTOR, IMPULSE], 1, drawOnly, 0.5, demoted)).toEqual(['Impulse']);
    const tagged = { 'Mystical Tutor': 'removal' } as Record<string, RoleKey>;
    expect(pass([TUTOR, IMPULSE], 1, tagged, 0.5, demoted)).toEqual(['Mystical Tutor']);
  });

  it('keeps only as many in place as its role is short of its target, best first', () => {
    // Yuriko $100's third take: removal one card short, two demoted removal cards,
    // and both kept their place, so a cheaper new card of another role never came in.
    const roles = {
      'Mystical Tutor': 'removal',
      Snap: 'removal',
      Impulse: 'cardDraw',
    } as Record<string, RoleKey>;
    const pool = [TUTOR, ec('Snap', 0.3), IMPULSE];
    const demoted = new Set(['Mystical Tutor', 'Snap']);
    // Best first: the one the pass ranks first with no take.
    const best = pass([TUTOR, ec('Snap', 0.3)], 1, roles, 0.5)[0];
    expect(pass(pool, 2, roles, 0.5, demoted, { removed: 9 })).toEqual([best, 'Impulse']);
    // At its target, the role needs neither: both wait.
    expect(pass(pool, 1, roles, 0.5, demoted, { removed: 10 })).toEqual(['Impulse']);
    // Further short, both keep their place.
    expect(pass(pool, 2, roles, 0.5, demoted, { removed: 8 }).sort()).toEqual([
      'Mystical Tutor',
      'Snap',
    ]);
  });

  it('gives a place a later gate turned away to the next demoted card of its role', () => {
    // Removal one card short, two demoted removal cards and no other removal
    // candidate. The first is turned away by the strict curve; the second takes
    // its place ahead of the card-draw card, so removal is not left short.
    const roles = {
      'Mystical Tutor': 'removal',
      Snap: 'removal',
      Impulse: 'cardDraw',
    } as Record<string, RoleKey>;
    const pool = [TUTOR, ec('Snap', 0.3), IMPULSE];
    const demoted = new Set(['Mystical Tutor', 'Snap']);
    const curve = { removed: 9, cmc: { 'Mystical Tutor': 3 }, strict: true };
    expect(pass(pool, 1, roles, 0.5, demoted, curve)).toEqual(['Snap']);
  });

  it('changes nothing with no take: an empty set picks as no set', () => {
    const pool = [TUTOR, IMPULSE, ec('Snap', 0.2), ec('Frantic Search', 0.1)];
    expect(pass(pool, 3, ROLES, 0.5, new Set())).toEqual(pass(pool, 3, ROLES, 0.5));
  });
});
