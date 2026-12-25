import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DetectedCombo, RoleKey, TagLookup } from './index';
import { estimateBracket, SOFT_SCORE } from './index';

// Tag membership is a parameter, so the suite supplies it directly rather than
// mocking a module — estimator behavior stays deterministic without touching any
// cached tag data. (This suite lived in the frontend and mocked the tagger
// client before the estimator moved into this package.)

const mockHasTag = vi.fn<(name: string, tag: string) => boolean>();
const mockIsMLD = vi.fn<(name: string) => boolean>();
const mockIsExtraTurn = vi.fn<(name: string) => boolean>();
const mockGetRole = vi.fn<(name: string) => RoleKey | null>();

const tags: TagLookup = {
  hasTag: mockHasTag,
  getCardRole: mockGetRole,
  isMassLandDenial: mockIsMLD,
  isExtraTurn: mockIsExtraTurn,
};

beforeEach(() => {
  mockHasTag.mockReset().mockReturnValue(false);
  mockIsMLD.mockReset().mockReturnValue(false);
  mockIsExtraTurn.mockReset().mockReturnValue(false);
  mockGetRole.mockReset().mockReturnValue(null);
});

// Each call gets its own pieces: combos sharing a piece collapse toward one line
// for redundancy, so identical fixtures would stop testing combo density.
let comboSeq = 0;
function combo(
  bracketNum: number | null = null,
  isComplete = true,
  cardCount = 2,
  bracketTag?: string
): DetectedCombo {
  const n = ++comboSeq;
  return {
    comboId: `c-${bracketNum}`,
    cards: cardCount <= 2 ? [`A${n}`, `B${n}`] : [`A${n}`, `B${n}`, `C${n}`],
    results: ['Win'],
    isComplete,
    missingCards: [],
    deckCount: 1,
    bracket: bracketNum,
    bracketTag: bracketTag ?? null,
    cardCount,
  };
}

describe('estimateBracket — output shape', () => {
  it('clamps to 1–5, includes label and breakdown', () => {
    const r = estimateBracket(
      ['Forest', 'Plains'],
      undefined,
      3.5,
      undefined,
      { removal: 0, boardwipe: 0 },
      new Set(),
      tags
    );
    expect(r.bracket).toBeGreaterThanOrEqual(1);
    expect(r.bracket).toBeLessThanOrEqual(5);
    expect(r.label).toBeTypeOf('string');
    expect(r.breakdown.averageCmc).toBe(3.5);
    expect(r.softScore).toBeGreaterThanOrEqual(0);
    expect(r.softScore).toBeLessThanOrEqual(100);
  });

  it('returns Battlecruiser (bracket 2) for an empty / vanilla deck — Exhibition is never auto-assigned', () => {
    const r = estimateBracket([], undefined, 4, undefined, undefined, new Set(), tags);
    expect(r.bracket).toBe(2);
    expect(r.label).toBe('Battlecruiser');
    expect(r.hardFloors).toHaveLength(0);
  });
});

describe('estimateBracket — hard floors', () => {
  it('1–3 game changers → bracket 3 floor', () => {
    const r = estimateBracket(
      ['Cyclonic Rift', 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(['Cyclonic Rift']),
      tags
    );
    expect(r.bracket).toBeGreaterThanOrEqual(3);
    expect(r.hardFloors.some((f) => f.bracket === 3)).toBe(true);
    expect(r.breakdown.gameChangerCount).toBe(1);
  });

  it('4-6 game changers → bracket 4 floor (Bracket 4 allows up to six)', () => {
    for (const gc of [
      ['A', 'B', 'C', 'D'],
      ['A', 'B', 'C', 'D', 'E', 'F'],
    ]) {
      const r = estimateBracket(gc, undefined, 4, undefined, undefined, new Set(gc), tags);
      expect(r.bracket).toBe(4);
      expect(r.hardFloors.map((f) => f.bracket)).toEqual([4]);
      expect(r.breakdown.gameChangerCount).toBe(gc.length);
    }
  });

  it('7+ game changers → bracket 5 floor', () => {
    const gc = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const r = estimateBracket(gc, undefined, 4, undefined, undefined, new Set(gc), tags);
    expect(r.bracket).toBe(5);
    expect(r.hardFloors.map((f) => f.bracket)).toEqual([5]);
  });

  it('a Permanent Fast Mana Game Changer floors at 4, four of them at 5', () => {
    const one = estimateBracket(
      ['Mana Vault', 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(['Mana Vault']),
      tags
    );
    expect(one.bracket).toBe(4);
    expect(one.breakdown.fastManaGameChangerNames).toEqual(['Mana Vault']);
    expect(one.hardFloors.find((f) => f.bracket === 4)?.reason).toBe(
      'A fast mana Game Changer (Mana Vault)'
    );
    const three = ['Mana Vault', 'Chrome Mox', 'Mox Diamond'];
    expect(
      estimateBracket(three, undefined, 4, undefined, undefined, new Set(three), tags).bracket
    ).toBe(4);
    const four = [...three, 'Grim Monolith'];
    const r = estimateBracket(four, undefined, 4, undefined, undefined, new Set(four), tags);
    expect(r.bracket).toBe(5);
    expect(r.breakdown.fastManaGameChangerCount).toBe(4);
    // Not on the Game Changer list the caller passed: not counted.
    expect(
      estimateBracket(['Mana Vault'], undefined, 4, undefined, undefined, new Set(), tags).breakdown
        .fastManaGameChangerCount
    ).toBe(0);
  });

  it('Sol Ring is not a fast mana Game Changer', () => {
    const r = estimateBracket(
      ['Sol Ring'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(['Sol Ring']),
      tags
    );
    expect(r.breakdown.fastManaGameChangerCount).toBe(0);
  });

  it('mass land denial → bracket 5 floor', () => {
    mockIsMLD.mockImplementation((name: string) => name === 'Armageddon');
    const r = estimateBracket(
      ['Armageddon', 'Forest'],
      undefined,
      3,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.bracket).toBe(5);
    expect(r.breakdown.massLandDenialCount).toBe(1);
  });

  // ── Root P0 bug regression ────────────────────────────────────────────────

  it('P0 REGRESSION: complete 2-card combo with null bracket → B4 floor (was B2)', () => {
    // Untagged: Spellbook can't vouch for it as an Exhibition/Core loop, so it counts.
    const r = estimateBracket(['Forest'], [combo(null)], 4, undefined, undefined, new Set(), tags);
    expect(r.bracket).toBe(4);
    expect(r.breakdown.twoCardComboCount).toBe(1);
    expect(r.hardFloors.some((f) => f.bracket === 4)).toBe(true);
  });

  it('2-card combo with low acceleration → B4 floor (Brackets 1-3 allow no two-card combos)', () => {
    const r = estimateBracket(['Forest'], [combo(3)], 4, undefined, undefined, new Set(), tags);
    expect(r.bracket).toBe(4);
    expect(r.breakdown.twoCardComboCount).toBe(1);
    expect(r.hardFloors[0].detail).toBe(
      "Brackets 1 to 3 allow no two-card combos you built for. The estimate can't tell intent, so it counts every one in the list."
    );
  });

  it('2-card combo with accel score >= 4 (5 fast mana + 4 tutors) → B4 floor', () => {
    // accelerationScore: fastMana>=5 → +3, tutors>=4 → +1 = 4 (hits the B4 threshold).
    const fastManaCards = [
      'Mana Crypt',
      'Chrome Mox',
      'Mox Diamond',
      "Lion's Eye Diamond",
      'Grim Monolith',
    ];
    const tutorCards = ['Demonic Tutor', 'Vampiric Tutor', 'Imperial Seal', 'Mystical Tutor'];
    const tutorSet = new Set(tutorCards);
    mockHasTag.mockImplementation((n: string, tag: string) => tag === 'tutor' && tutorSet.has(n));
    mockGetRole.mockImplementation((n: string) => (tutorSet.has(n) ? 'cardDraw' : null));
    const r = estimateBracket(
      [...fastManaCards, ...tutorCards, 'Forest'],
      [combo(3)],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.fastManaCount).toBe(5);
    expect(r.breakdown.tutorCount).toBe(4);
    expect(r.bracket).toBeGreaterThanOrEqual(4);
    expect(r.breakdown.twoCardComboCount).toBe(1);
  });

  it('2-card combo with bracketTag R → B4 floor regardless of acceleration', () => {
    const r = estimateBracket(
      ['Forest'],
      [combo(4, true, 2, 'R')],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.bracket).toBeGreaterThanOrEqual(4);
  });

  it('2-card combo with bracketTag S and low acceleration → B4 (the late-game carve-out is gone)', () => {
    // Under the October 2025 scheme a slow Spicy two-card combo sat at Bracket 3.
    // The December 2026 update bars every two-card combo below Bracket 4.
    const r = estimateBracket(
      ['Forest'],
      [combo(4, true, 2, 'S')],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.bracket).toBe(4);
    expect(r.hardFloors.some((f) => f.bracket === 3)).toBe(false);
  });

  it('a single 3+-card combo stays below the E97 floor gate — no escalation', () => {
    // MULTI_CARD_COMBO_WEIGHT (0.5) means one multi-card combo contributes 0.5
    // toward effectiveComboCount, below the >=1 gate — an isolated 3+-card
    // value line shouldn't blow a casual deck into a higher bracket.
    const r = estimateBracket(
      ['Forest'],
      [combo(4, true, 3)],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.twoCardComboCount).toBe(0);
    expect(r.breakdown.multiCardComboCount).toBe(1);
    expect(r.hardFloors.filter((f) => f.reason.includes('combo'))).toHaveLength(0);
    expect(r.bracket).toBe(2);
  });

  // ── E97: multi-card completed combos now count toward the floor (discounted) ──

  it('E97: 2 independent multi-card combos floor at 3 (ruling D3)', () => {
    const r = estimateBracket(
      ['Forest'],
      [combo(null, true, 3), combo(null, true, 3)],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.twoCardComboCount).toBe(0);
    expect(r.breakdown.multiCardComboCount).toBe(2);
    expect(r.bracket).toBe(3);
    const comboFloor = r.hardFloors.find((f) => f.reason.includes('multi-card'));
    expect(comboFloor?.bracket).toBe(3);
    // Zero two-card combos must never print a "0 two-card +" prefix (matches
    // the krenko-mob-boss-budget50 panel deck: 0 two-card + 4 multi-card).
    expect(comboFloor?.reason).toBe('2 multi-card combos');
    expect(comboFloor?.reason).not.toContain('0 two-card');
  });

  it('E97: 3 complete multi-card combos escalate to a B3 floor', () => {
    const r = estimateBracket(
      ['Forest'],
      [combo(null, true, 3), combo(null, true, 3), combo(null, true, 3)],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.multiCardComboCount).toBe(3);
    expect(r.bracket).toBe(3);
    expect(r.hardFloors.some((f) => f.bracket === 3 && f.reason.includes('multi-card'))).toBe(true);
  });

  it('E97: many complete multi-card combos alone escalate to B4 by redundancy', () => {
    // 8 * 0.5 = 4.0, clearing COMBO_REDUNDANCY_THRESHOLD on its own.
    const combos = Array.from({ length: 8 }, () => combo(null, true, 3));
    const r = estimateBracket(['Forest'], combos, 4, undefined, undefined, new Set(), tags);
    expect(r.breakdown.multiCardComboCount).toBe(8);
    expect(r.bracket).toBe(4);
    const comboFloor = r.hardFloors.find((f) => f.reason.includes('multi-card'));
    expect(comboFloor?.bracket).toBe(4);
    expect(comboFloor?.reason).toContain('redundant');
  });

  it('E97: two-card combos + multi-card combos read as one Bracket 4 floor', () => {
    // A deck with a couple two-card combos AND several complete multi-card
    // lines: the two-card combos alone floor at 4, and the reason names both.
    const twoCard = [combo(null), combo(null)];
    const multiCard = Array.from({ length: 6 }, () => combo(null, true, 3));
    const r = estimateBracket(
      ['Forest'],
      [...twoCard, ...multiCard],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.twoCardComboCount).toBe(2);
    expect(r.breakdown.multiCardComboCount).toBe(6);
    expect(r.bracket).toBe(4);
    expect(r.hardFloors.find((f) => f.reason.includes('combo'))?.reason).toBe(
      '2 two-card + 6 multi-card combos'
    );
  });

  it('E97: a two-card-only deck names only its two-card combos (multiCardComboCount = 0)', () => {
    const r = estimateBracket(
      ['Forest'],
      [combo(null), combo(null)],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.multiCardComboCount).toBe(0);
    expect(r.bracket).toBe(4);
    const floor = r.hardFloors.find((f) => f.reason.includes('combo'));
    expect(floor?.reason).toBe('2 two-card combos');
  });

  it('incomplete combos still ignored', () => {
    const r = estimateBracket(
      ['Forest'],
      [combo(4, false), combo(null, false)],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.twoCardComboCount).toBe(0);
    expect(r.bracket).toBe(2);
  });

  it('2+ slow two-card combos with low acceleration → one B4 floor', () => {
    const r = estimateBracket(
      ['Forest'],
      [combo(3), combo(null)],
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    // Speed no longer matters for a two-card combo: any of them is Bracket 4.
    expect(r.bracket).toBe(4);
    expect(r.breakdown.twoCardComboCount).toBe(2);
    expect(r.hardFloors.map((f) => f.bracket)).toEqual([4]);
  });

  it('three or four untagged two-card combos are one B4 floor, not a redundancy story', () => {
    for (const n of [3, 4]) {
      const r = estimateBracket(
        ['Forest'],
        Array.from({ length: n }, () => combo(null)),
        4,
        undefined,
        undefined,
        new Set(),
        tags
      );
      expect(r.breakdown.twoCardComboCount).toBe(n);
      expect(r.bracket).toBe(4);
      expect(r.hardFloors.map((f) => f.reason)).toEqual([`${n} two-card combos`]);
    }
  });

  it('one extra turn spell sets no floor ("a single Time Warp is still fine")', () => {
    mockIsExtraTurn.mockImplementation((name: string) => name === 'Time Warp');
    const r = estimateBracket(
      ['Time Warp', 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.extraTurnCount).toBe(1);
    expect(r.hardFloors.find((f) => f.reason.includes('extra turn'))).toBeUndefined();
    // No hard floor → Battlecruiser (2) baseline (not Exhibition).
    expect(r.bracket).toBe(2);
  });

  it('2+ extra turn spells trigger a bracket-4 floor (no intent to take multiple below 4)', () => {
    const names = ['Time Warp', 'Temporal Mastery'];
    mockIsExtraTurn.mockImplementation((name: string) => names.includes(name));
    const r = estimateBracket(
      [...names, 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.extraTurnCount).toBe(2);
    expect(r.bracket).toBe(4);
    const floor = r.hardFloors.find((f) => f.reason.includes('extra turn'))!;
    expect(floor.bracket).toBe(4);
    // The panel copy owns up to the recursion gap (ruling D6).
    expect(floor.detail).toContain("doesn't check for recursion");
  });

  it('stacks multiple floors and uses the highest', () => {
    mockIsExtraTurn.mockImplementation((n: string) => n === 'Time Warp');
    mockIsMLD.mockImplementation((n: string) => n === 'Armageddon');
    const r = estimateBracket(
      ['Time Warp', 'Armageddon', 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    // MLD (4) wins
    expect(r.bracket).toBeGreaterThanOrEqual(4);
  });

  it('known mass-land-denial false positives do not floor B4 (tagger noise guard)', () => {
    // The upstream otag mislabels Dovin Baan (a -7 untap lock on every permanent,
    // not land-specific) as mass land denial; since MLD → B4 is the harshest floor,
    // one bad tag turns a B2 deck into B4. The denylist neutralizes it. (Gideon,
    // Champion of Justice used to be the example here; since 2026-09-23 it counts.)
    mockIsMLD.mockImplementation((n: string) => n === 'Dovin Baan');
    const r = estimateBracket(
      ['Dovin Baan', 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.massLandDenialCount).toBe(0);
    expect(r.hardFloors.some((f) => f.reason.includes('Mass land denial'))).toBe(false);
    expect(r.bracket).toBe(2);
  });

  it('Liliana, Dreadhorde General does not floor B4 (upstream otag mistag, not land denial)', () => {
    // Her -9 forces "sac all but one permanent of each type" — a whole-board wipe
    // that only incidentally touches lands, not dedicated land destruction. The
    // upstream mass-land-denial otag swept her in anyway (Meren eval).
    mockIsMLD.mockImplementation((n: string) => n === 'Liliana, Dreadhorde General');
    const r = estimateBracket(
      ['Liliana, Dreadhorde General', 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.massLandDenialCount).toBe(0);
    expect(r.bracket).toBe(2);
  });

  it('Liliana of the Veil does not floor B4 (same non-land-specific sacrifice overreach)', () => {
    // -6 lets the *target player* choose which pile (of their own permanents) to
    // sacrifice — not a dedicated land-denial effect either.
    mockIsMLD.mockImplementation((n: string) => n === 'Liliana of the Veil');
    const r = estimateBracket(
      ['Liliana of the Veil', 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.massLandDenialCount).toBe(0);
    expect(r.bracket).toBe(2);
  });

  it('counterspells count toward interaction density even when not tagged removal', () => {
    // getCardRole never emits a counterspell role, so pure counterspells were
    // invisible to the interaction soft signal (audit P2 #6). They now contribute.
    mockHasTag.mockImplementation((_n: string, tag: string) => tag === 'counterspell');
    mockGetRole.mockReturnValue(null); // pure counters: no removal/boardwipe role
    const counters = Array.from({ length: 12 }, (_, i) => `Counter ${i}`);
    const r = estimateBracket(counters, undefined, 3, undefined, {}, new Set(), tags);
    expect(r.breakdown.interactionCount).toBe(12);
  });

  // ── P1/P2 targeted regression tests ──────────────────────────────────────

  // b1: Tagger load race — when tagger data isn't loaded yet, all tag-based
  // lookups (isMassLandDenial, isExtraTurn, hasTag) return false. The estimator
  // must NOT erroneously set a hard floor based on those signals; that would
  // over-rate and cache a wrong answer. By contrast, once the tagger resolves
  // the correct signals fire. The fix (audit P1 #4) is in analyzeCommanderDeck
  // which awaits loadTaggerData() before calling estimateBracket. Here we assert
  // the estimator's own signal-counting logic: with tagger returning all-false
  // (simulating not-ready), MLD and extra-turn counts stay at 0.
  it('b1: MLD and extra-turn counts are 0 when tagger not loaded (all-false mocks)', () => {
    // Mocks default to false (see beforeEach) — exactly what hasTaggerData()=false produces.
    // A deck containing Armageddon + Time Warp should produce no MLD/extra-turn signals
    // when the tagger hasn't loaded; only after loadTaggerData resolves do they fire.
    const r = estimateBracket(
      ['Armageddon', 'Time Warp', 'Temporal Mastery', 'Walk the Aeons', 'Forest'],
      undefined,
      3.5,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.massLandDenialCount).toBe(0);
    expect(r.breakdown.extraTurnCount).toBe(0);
    // With no floors from either signal, deck stays at the Battlecruiser (2) baseline.
    expect(r.bracket).toBe(2);
    expect(
      r.hardFloors.filter((f) => f.reason.includes('land') || f.reason.includes('extra'))
    ).toHaveLength(0);
  });

  it('b1: MLD fires correctly once tagger is ready (mocks return true)', () => {
    // Contrast: when tagger IS ready (isMassLandDenial returns true), the B5 floor fires.
    mockIsMLD.mockImplementation((name: string) => name === 'Armageddon');
    const r = estimateBracket(
      ['Armageddon', 'Forest'],
      undefined,
      3.5,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.massLandDenialCount).toBe(1);
    expect(
      r.hardFloors.some((f) => f.bracket === 5 && f.reason.toLowerCase().includes('land'))
    ).toBe(true);
    expect(r.bracket).toBe(5);
  });

  it('b1: extra-turn floor fires correctly once tagger is ready (mocks return true)', () => {
    const etCards = ['Time Warp', 'Temporal Mastery', 'Walk the Aeons'];
    mockIsExtraTurn.mockImplementation((name: string) => etCards.includes(name));
    const r = estimateBracket(
      [...etCards, 'Forest'],
      undefined,
      3.5,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.extraTurnCount).toBe(3);
    // 2+ extra turns → bracket-4 floor
    expect(r.hardFloors.some((f) => f.bracket === 4 && f.reason.includes('extra turn'))).toBe(true);
    expect(r.bracket).toBe(4);
  });

  // b2: Counterspell undercount — counterspells whose primary role is not
  // 'removal' were invisible to interactionCount (audit P2 #6). The fix adds a
  // dedicated counterspells Set populated when hasTag(name, 'counterspell') &&
  // getCardRole(name) === null. Test with a realistic blue-control mix.
  it('b2: counterspells mixed with removal both count toward interactionCount signal', () => {
    const counters = ['Counterspell', 'Force of Will', 'Mana Drain'];
    const removal = ['Path to Exile', 'Swords to Plowshares'];
    const counterSet = new Set(counters);
    const removalSet = new Set(removal);
    // Counters: hasTag 'counterspell'=true, getCardRole=null (not tagged removal)
    // Removal: getCardRole='removal'
    mockHasTag.mockImplementation(
      (name: string, tag: string) => tag === 'counterspell' && counterSet.has(name)
    );
    mockGetRole.mockImplementation((name: string) => (removalSet.has(name) ? 'removal' : null));
    const r = estimateBracket(
      [...counters, ...removal, 'Forest'],
      undefined,
      3,
      undefined,
      { removal: removal.length, boardwipe: 0 }, // roleCounts from the tagger
      new Set(),
      tags
    );
    // interactionCount = roleCounts.removal (2) + roleCounts.boardwipe (0) + counterspells (3) = 5
    expect(r.breakdown.interactionCount).toBe(5);
  });

  it('b2: counterspells also tagged removal are not double-counted (getCardRole guard)', () => {
    // If a card is tagged 'counterspell' AND getCardRole(name)='removal' (e.g.
    // a hybrid instant that counters/burns/draws), getCardRole !== null so the
    // counterspells dedup guard skips it. It's already captured in roleCounts.removal.
    const hybridCard = 'Izzet Charm';
    const pureCounters = ['Counterspell', 'Force of Will'];
    const taggedCounterspell = new Set([...pureCounters, hybridCard]);
    // Only the explicitly named cards are tagged counterspell (not Forest etc.)
    mockHasTag.mockImplementation(
      (name: string, tag: string) => tag === 'counterspell' && taggedCounterspell.has(name)
    );
    mockGetRole.mockImplementation((name: string) => (name === hybridCard ? 'removal' : null));
    const r = estimateBracket(
      [...pureCounters, hybridCard, 'Forest'],
      undefined,
      3,
      undefined,
      { removal: 1, boardwipe: 0 }, // hybridCard already in roleCounts.removal
      new Set(),
      tags
    );
    // pureCounters (2) via counterspells Set + hybridCard in roleCounts.removal (1) = 3 total
    expect(r.breakdown.interactionCount).toBe(3);
  });

  // b3: STAX over-triggers on casual white — Thalia, Guardian of Thraben /
  // Esper Sentinel / Aven Mindcensor are common white hatebears that trip the
  // STAX/heavy signal in casual white decks (audit P2 #8). The fix excludes
  // single-bodied "spell-tax creatures" from STAX_PIECES. Even three of them
  // together should NOT trigger a bracket floor.
  it('b3: Thalia + Esper Sentinel + Aven Mindcensor are not stax pieces (casual white hatebears)', () => {
    const r = estimateBracket(
      ['Thalia, Guardian of Thraben', 'Esper Sentinel', 'Aven Mindcensor', 'Plains', 'Forest'],
      undefined,
      3,
      undefined,
      undefined,
      new Set(),
      tags
    );
    // None of these should appear in the stax signal — they are hatebears, not lock pieces.
    expect(r.breakdown.staxPieceCount).toBe(0);
    expect(r.breakdown.staxPieceNames).not.toContain('Thalia, Guardian of Thraben');
    expect(r.breakdown.staxPieceNames).not.toContain('Esper Sentinel');
    expect(r.breakdown.staxPieceNames).not.toContain('Aven Mindcensor');
    // Without a stax floor, a casual white deck stays at Core (2).
    expect(r.hardFloors.find((f) => f.reason.includes('stax'))).toBeUndefined();
    expect(r.bracket).toBe(2);
  });

  it('b3: casual white hatebears + 2 real stax pieces stay below the 3-piece floor', () => {
    // Only genuinely lock/resource-denial pieces count toward the stax threshold.
    // Even with Thalia + Esper Sentinel + Aven Mindcensor, only the real lock
    // pieces (Winter Orb, Static Orb) count — so total = 2, below the 3-piece floor.
    const r = estimateBracket(
      [
        'Thalia, Guardian of Thraben',
        'Esper Sentinel',
        'Aven Mindcensor',
        'Winter Orb',
        'Static Orb',
        'Plains',
      ],
      undefined,
      3,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.staxPieceCount).toBe(2); // only the 2 real lock pieces
    // 2 real stax pieces = below the 3-piece floor threshold
    expect(r.hardFloors.find((f) => f.reason.includes('stax'))).toBeUndefined();
    expect(r.bracket).toBe(2);
  });

  it('0–2 stax pieces do not trigger a bracket floor (toolbox use)', () => {
    const r = estimateBracket(
      ['Cursed Totem', 'Null Rod', 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.staxPieceCount).toBe(2);
    expect(r.hardFloors.find((f) => f.reason.includes('stax'))).toBeUndefined();
    // No hard floor → Core (2) baseline.
    expect(r.bracket).toBe(2);
  });

  it('3–4 stax pieces trigger the bracket-3 floor (deliberate plan)', () => {
    const r = estimateBracket(
      ['Cursed Totem', 'Null Rod', 'Stony Silence', 'Forest'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.staxPieceCount).toBe(3);
    expect(r.bracket).toBeGreaterThanOrEqual(3);
    expect(r.hardFloors.some((f) => f.bracket === 3 && f.reason.includes('stax'))).toBe(true);
  });

  it('5+ stax pieces trigger the bracket-4 floor (stax-focused strategy)', () => {
    const r = estimateBracket(
      [
        'Winter Orb',
        'Static Orb',
        'Smokestack',
        'Sphere of Resistance',
        'Thorn of Amethyst',
        'Forest',
      ],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.staxPieceCount).toBe(5);
    expect(r.bracket).toBeGreaterThanOrEqual(4);
    expect(r.hardFloors.some((f) => f.bracket === 4 && f.reason.includes('stax'))).toBe(true);
  });
});

describe('estimateBracket — soft score', () => {
  it('fast mana density contributes (capped at 40 points)', () => {
    // 5 fast mana cards × 8 = 40 (the cap). Sol Ring is intentionally excluded
    // from the FAST_MANA set (RC: allowed in brackets 1–2 as a precon staple).
    const names = ['Mana Crypt', 'Mana Vault', 'Mox Diamond', 'Chrome Mox', 'Lotus Petal'];
    const r = estimateBracket(names, undefined, 4, undefined, undefined, new Set(), tags);
    expect(r.breakdown.fastManaCount).toBe(5);
    expect(r.softScore).toBeGreaterThanOrEqual(40);
  });

  it('Sol Ring does not contribute to fast-mana density (precon staple)', () => {
    const r = estimateBracket(['Sol Ring'], undefined, 4, undefined, undefined, new Set(), tags);
    expect(r.breakdown.fastManaCount).toBe(0);
    expect(r.breakdown.fastManaNames).not.toContain('Sol Ring');
  });

  it('tutor count only counts cards whose primary role is cardDraw', () => {
    mockHasTag.mockImplementation((_: string, tag: string) => tag === 'tutor');
    mockGetRole.mockImplementation((name: string) =>
      name === 'Demonic Tutor' ? 'cardDraw' : 'ramp'
    );
    const r = estimateBracket(
      ['Demonic Tutor', 'Cultivate'],
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.breakdown.tutorCount).toBe(1);
    expect(r.breakdown.tutorNames).toEqual(['Demonic Tutor']);
  });

  it('low average CMC contributes to soft score', () => {
    const highCmc = estimateBracket(
      ['Forest'],
      undefined,
      5,
      undefined,
      undefined,
      new Set(),
      tags
    );
    const lowCmc = estimateBracket(
      ['Forest'],
      undefined,
      1.5,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(lowCmc.softScore).toBeGreaterThan(highCmc.softScore);
  });

  it('interaction percentage contributes per ScrollVault thresholds (10–22% non-land)', () => {
    // Use a Commander-sized deck so the non-land denominator is realistic.
    const deck = Array.from({ length: 99 }, (_, i) => `C${i}`);
    const low = estimateBracket(
      deck,
      undefined,
      4,
      undefined,
      { removal: 4, boardwipe: 2 }, // 6 / 62 = 9.7% — below 10% floor, no bonus
      new Set(),
      tags
    );
    const mid = estimateBracket(
      deck,
      undefined,
      4,
      undefined,
      { removal: 8, boardwipe: 2 }, // 10 / 62 = 16.1% — between floor and cap
      new Set(),
      tags
    );
    const high = estimateBracket(
      deck,
      undefined,
      4,
      undefined,
      { removal: 12, boardwipe: 3 }, // 15 / 62 = 24.2% — over the 22% cap
      new Set(),
      tags
    );
    expect(low.softScore).toBe(0);
    expect(mid.softScore).toBeGreaterThan(low.softScore);
    expect(high.softScore).toBeGreaterThan(mid.softScore);
    expect(low.breakdown.interactionCount).toBe(6);
    expect(high.breakdown.interactionCount).toBe(15);
  });
});

describe('estimateBracket — soft score promotion', () => {
  it('promotes floor < 4 by +1 when softScore ≥ 66', () => {
    // High fast-mana + low CMC + high interaction → very high soft score
    const r = estimateBracket(
      ['Sol Ring', 'Mana Crypt', 'Mana Vault', 'Mox Diamond', 'Chrome Mox', 'Lotus Petal'],
      undefined,
      1.5,
      undefined,
      { removal: 12, boardwipe: 5 },
      new Set(),
      tags
    );
    expect(r.softScore).toBeGreaterThanOrEqual(66);
    // No hard floor (no game changers, no MLD, no combos, no extra turns) → Battlecruiser
    // (2) baseline, promoted +1 to Clash (3) by the high soft score. A turbo low-curve
    // fast-mana shell genuinely plays above Bracket 2.
    expect(r.bracket).toBe(3);
  });

  it('promotes floor 4 to bracket 5 at unlimitedAt with 4+ Game Changers (the power route, ruling D5)', () => {
    const tutorList = ['Demonic Tutor', 'Vampiric Tutor', 'Imperial Seal', 'Mystical Tutor'];
    mockHasTag.mockImplementation(
      (n: string, tag: string) => tag === 'tutor' && tutorList.includes(n)
    );
    mockGetRole.mockImplementation((n: string) => (tutorList.includes(n) ? 'cardDraw' : null));
    // Mana acceleration that is not a fast mana Game Changer, so the floor stays 4.
    const accel = [
      'Mana Crypt',
      'Lotus Petal',
      'Dark Ritual',
      'Cabal Ritual',
      'Simian Spirit Guide',
    ];
    const r = estimateBracket(
      [...accel, ...tutorList],
      undefined,
      1.5,
      undefined,
      { removal: 12, boardwipe: 5 },
      new Set(tutorList),
      tags
    );
    expect(r.hardFloors.map((f) => f.bracket)).toEqual([4]);
    expect(r.softScore).toBeGreaterThanOrEqual(SOFT_SCORE.unlimitedAt);
    expect(r.bracket).toBe(5);
    // Three Game Changers: floor 3, bumped one step to 4, never to 5.
    const three = estimateBracket(
      [...accel, ...tutorList],
      undefined,
      1.5,
      undefined,
      { removal: 12, boardwipe: 5 },
      new Set(tutorList.slice(0, 3)),
      tags
    );
    expect(three.bracket).toBe(4);
  });

  it('caps soft-score promotion at bracket 4 when floor < 4', () => {
    // Floor 3 from a single game changer + high soft score → 4, not 5
    const r = estimateBracket(
      ['Cyclonic Rift', 'Sol Ring', 'Mana Crypt', 'Mana Vault', 'Mox Diamond', 'Chrome Mox'],
      undefined,
      1.5,
      undefined,
      { removal: 12, boardwipe: 5 },
      new Set(['Cyclonic Rift']),
      tags
    );
    expect(r.bracket).toBe(4);
  });

  it('does not promote when softScore is below 66', () => {
    const r = estimateBracket(
      ['Sol Ring', 'Mana Crypt'], // only 16 soft points
      undefined,
      4,
      undefined,
      undefined,
      new Set(),
      tags
    );
    expect(r.softScore).toBeLessThan(66);
    // Below the promotion threshold → stays at the Battlecruiser (2) baseline.
    expect(r.bracket).toBe(2);
  });
});
