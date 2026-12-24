/**
 * Combo relevance, hub-aware redundancy and the commander-as-piece signal.
 *
 * The fixtures are real Spellbook combos with the tags the dataset carries,
 * taken from a run of the estimator over all 197 MTGJSON Commander precons
 * (2026-09-23). Before these rules, 8 precons read as Bracket 4 and 36 as
 * Bracket 3; each case below is one of the false floors that run found.
 */
import { describe, it, expect } from 'vitest';
import type { BracketEstimation, DetectedCombo, TagLookup } from './index';
import {
  bracketReasons,
  bracketBorderline,
  bracketSource,
  countsTowardComboFloor,
  floorsAtFourAlone,
  needsUnnamedCard,
  ratingOnlyComboFloor,
  estimateBracket,
  floorOf,
  softScorePoints,
  SOFT_SCORE,
} from './index';

const noTags: TagLookup = {
  hasTag: () => false,
  getCardRole: () => null,
  isMassLandDenial: () => false,
  isExtraTurn: () => false,
};

function sb(cards: string[], bracketTag: string | null): DetectedCombo {
  return {
    comboId: cards.join('+'),
    cards,
    results: [],
    isComplete: true,
    missingCards: [],
    deckCount: 0,
    bracket: null,
    bracketTag,
    cardCount: cards.length,
  };
}

function estimate(
  combos: DetectedCombo[],
  opts: { commanders?: string[]; tutors?: number } = {}
): BracketEstimation {
  const tutorNames = Array.from({ length: opts.tutors ?? 0 }, (_, i) => `Tutor ${i}`);
  const tags: TagLookup = {
    ...noTags,
    hasTag: (name, tag) => tag === 'tutor' && tutorNames.includes(name),
    getCardRole: (name) => (tutorNames.includes(name) ? 'cardDraw' : null),
  };
  const names = [...new Set([...combos.flatMap((c) => c.cards), ...tutorNames])];
  return estimateBracket(names, combos, 3.4, undefined, {}, new Set(), tags, opts.commanders);
}

describe('Spellbook-tagged combo relevance', () => {
  it('an Exhibition loop sets no floor (Hullbreaker Horror + Sol Ring, Fae Dominion)', () => {
    const r = estimate([sb(['Hullbreaker Horror', 'Sol Ring'], 'E')]);
    expect(r.bracket).toBe(2);
    expect(r.hardFloors).toEqual([]);
    expect(r.breakdown.twoCardComboCount).toBe(0);
    expect(r.breakdown.lowPowerComboCount).toBe(1);
  });

  it('seven Exhibition/Core combos stay at Bracket 2 (Everyone’s Invited! read as Bracket 4)', () => {
    const r = estimate([
      sb(['The World Tree', 'Maskwood Nexus'], 'C'),
      sb(['The World Tree', 'Arcane Adaptation'], 'C'),
      sb(['The World Tree', 'Rukarumel, Biologist'], 'C'),
      sb(['Realmbreaker, the Invasion Tree', 'Maskwood Nexus'], 'E'),
      sb(['Realmbreaker, the Invasion Tree', 'Arcane Adaptation'], 'E'),
      sb(['Realmbreaker, the Invasion Tree', 'Rukarumel, Biologist'], 'E'),
      sb(['Moritte of the Frost'], 'E'),
    ]);
    expect(r.bracket).toBe(2);
    expect(r.breakdown.lowPowerComboCount).toBe(7);
  });

  it('a Spicy two-card combo floors at 4 (Lightning Runner + Aetherwind Basker)', () => {
    // Bracket 3 allowed it as a late-game combo until the December 2026 update.
    const r = estimate([sb(['Lightning Runner', 'Aetherwind Basker'], 'S')]);
    expect(r.bracket).toBe(4);
    expect(r.breakdown.comboPieceNames).toEqual(['Lightning Runner', 'Aetherwind Basker']);
  });

  it('an untagged combo counts, so a stale dataset never under-rates', () => {
    expect(countsTowardComboFloor(sb(['A', 'B'], null))).toBe(true);
    expect(countsTowardComboFloor(sb(['A', 'B'], 'C'))).toBe(false);
    expect(countsTowardComboFloor({ ...sb(['A', 'B'], 'R'), isComplete: false })).toBe(false);
  });

  it('a variant that also needs an unnamed template card sets no floor (Quick Draw)', () => {
    // 5534--28: Stella Lee, Wild Card + "an instant or sorcery that untaps a creature".
    const stella = { ...sb(['Stella Lee, Wild Card'], 'S'), comboId: '5534--28' };
    expect(needsUnnamedCard(stella)).toBe(true);
    expect(needsUnnamedCard(sb(['A', 'B'], 'S'))).toBe(false);
    const r = estimate([stella]);
    expect(r.bracket).toBe(2);
    expect(r.breakdown.twoCardComboCount).toBe(0);
  });

  it('templatesSatisfied resolves the requirement — the combo then counts like any other', () => {
    // Same variant as above, but the caller resolved its template against the
    // deck's cards and found a match: the `--` suffix no longer means unverified.
    const stella = { ...sb(['Stella Lee, Wild Card'], 'S'), comboId: '5534--28' };
    expect(needsUnnamedCard({ ...stella, templatesSatisfied: true })).toBe(false);
    expect(needsUnnamedCard({ ...stella, templatesSatisfied: false })).toBe(true);
    const r = estimate([{ ...stella, templatesSatisfied: true }]);
    expect(r.breakdown.twoCardComboCount).toBe(1);
  });
});

describe('hub-aware combo redundancy', () => {
  // Since the December 2026 update a two-card combo floors at 4 by itself, so
  // hubs only decide how many independent three-card lines a deck has.
  const gorma = [
    sb(['Gorma, the Gullet', 'Yahenni, Undying Partisan', 'Ashnod’s Altar'], 'O'),
    sb(['Umbral Collar Zealot', 'Gorma, the Gullet', 'Ashnod’s Altar'], 'S'),
    sb(['Viscera Seer', 'Gorma, the Gullet', 'Phyrexian Altar'], 'O'),
    sb(['Woe Strider', 'Gorma, the Gullet', 'Phyrexian Altar'], 'O'),
  ];

  it('four three-card combos through one non-commander card are one line: no floor', () => {
    const r = estimate(gorma, { commanders: ['Dina, Essence Brewer'] });
    expect(r.bracket).toBe(2);
    expect(r.hardFloors).toEqual([]);
    expect(r.breakdown.multiCardComboCount).toBe(4);
  });

  it('the same four through the COMMANDER are commander combos: always there, Bracket 4', () => {
    const r = estimate(gorma, { commanders: ['Gorma, the Gullet'] });
    expect(r.bracket).toBe(4);
    expect(r.hardFloors[0].reason).toBe('4 multi-card combos with your commander');
  });

  it('two three-card combos with distinct pieces are two lines: Bracket 3', () => {
    const r = estimate([sb(['A1', 'B1', 'C1'], null), sb(['A2', 'B2', 'C2'], null)]);
    expect(r.bracket).toBe(3);
  });

  it('eight independent three-card lines are redundant: Bracket 4', () => {
    const r = estimate(Array.from({ length: 8 }, (_, i) => sb([`A${i}`, `B${i}`, `C${i}`], null)));
    expect(r.bracket).toBe(4);
    expect(r.hardFloors[0].detail).toContain('independent combo lines');
  });

  it('four two-card combos with distinct pieces are Bracket 4', () => {
    const r = estimate([
      sb(['A1', 'B1'], null),
      sb(['A2', 'B2'], null),
      sb(['A3', 'B3'], null),
      sb(['A4', 'B4'], null),
    ]);
    expect(r.bracket).toBe(4);
  });
});

// Ruling of 2026-09-23: match Commander Spellbook, which rates every combo of
// the commander plus up to two more cards Ruthless (Creative Energy, Jump Scare!).
describe('commander as a combo piece', () => {
  const satya = sb(['Satya, Aetherflux Genius', 'Lightning Runner'], 'S');

  it('commander + one card floors at 4 with no tutors (Creative Energy)', () => {
    // A two-card combo, so Bracket 4 whether or not the commander is a piece.
    const r = estimate([satya], { commanders: ['Satya, Aetherflux Genius'] });
    expect(r.bracket).toBe(4);
    expect(r.hardFloors[0].reason).toBe('1 two-card combo');
  });

  it('commander + two cards floors at 4 on its own (one Jump Scare! line)', () => {
    const zimone = sb(
      ['Zimone, Mystery Unraveler', 'Yedora, Grave Gardener', 'Sakura-Tribe Elder'],
      'S'
    );
    expect(estimate([zimone], { commanders: ['Zimone, Mystery Unraveler'] }).bracket).toBe(4);
    // The same three cards without the commander are a lone multi-card combo: no floor.
    expect(estimate([zimone]).bracket).toBe(2);
  });

  it('commander + three cards is not a commander combo', () => {
    const r = estimate([sb(['Cmdr', 'A', 'B', 'C'], 'S')], { commanders: ['Cmdr'] });
    expect(r.bracket).toBe(2);
  });

  it('the same combo without the commander in it is still Bracket 4 (two cards)', () => {
    expect(estimate([satya]).bracket).toBe(4);
  });

  it('commander + two cards names the commander as the evidence', () => {
    const r = estimate([sb(['Cmdr', 'A', 'B'], 'S')], { commanders: ['Cmdr'] });
    expect(r.hardFloors[0].reason).toBe('1 multi-card combo with your commander');
    expect(r.hardFloors[0].detail).toBe(
      "Wizards' rules name only two-card combos. Bracket 4 here is SpellControl's own reading, since early assembly is likely: your commander is a combo piece, so the deck only has to draw the rest."
    );
  });
});

// Ruling of 2026-09-23: count what Commander Spellbook's land-denial list counts.
describe('mass land denial matches Spellbook', () => {
  it.each(['Whims of the Fates', 'Gideon, Champion of Justice'])('%s floors at 5', (card) => {
    const r = estimateBracket([card], [], 3, undefined, {}, new Set(), {
      ...noTags,
      isMassLandDenial: () => true,
    });
    expect(r.breakdown.massLandDenialNames).toEqual([card]);
    expect(r.bracket).toBe(5);
  });
});

describe('explainability helpers', () => {
  it('floorOf is the strongest floor, or the Bracket 2 baseline with none', () => {
    expect(floorOf([])).toBe(2);
    expect(
      floorOf([
        { bracket: 3, reason: '' },
        { bracket: 4, reason: '' },
      ])
    ).toBe(4);
  });

  it('bracketReasons lists floors strongest first, then a power-signal lift', () => {
    const est = {
      bracket: 4,
      label: 'High-Power',
      softScore: 70,
      hardFloors: [
        { bracket: 3, reason: '1 Game Changer card' },
        { bracket: 3, reason: '1 two-card combo' },
      ],
    } as BracketEstimation;
    expect(bracketReasons(est)).toEqual([
      '1 Game Changer card',
      '1 two-card combo',
      'power signal 70/100',
    ]);
    const mld = {
      ...est,
      hardFloors: [...est.hardFloors, { bracket: 4, reason: 'Mass land denial (Armageddon)' }],
    } as BracketEstimation;
    expect(bracketReasons(mld)[0]).toBe('Mass land denial (Armageddon)');
    expect(bracketReasons(mld)).not.toContain('power signal 70/100');
  });

  it('softScorePoints matches the estimator’s own total', () => {
    const r = estimateBracket(
      ['Mana Vault', 'Chrome Mox'],
      [],
      2.5,
      undefined,
      {},
      new Set(),
      noTags
    );
    expect(softScorePoints(r.breakdown)).toEqual({
      fastMana: 16,
      tutors: 0,
      curve: 15,
      engines: 0,
    });
    expect(r.softScore).toBe(31);
  });
});

/** Minimal BracketEstimation fixture — only the fields these two pure
 *  functions read (hardFloors, softScore, breakdown.gameChangerCount). */
function makeEst(overrides: {
  hardFloors?: BracketEstimation['hardFloors'];
  softScore: number;
  gameChangerCount?: number;
}): BracketEstimation {
  return {
    bracket: 2,
    label: 'Battlecruiser',
    hardFloors: overrides.hardFloors ?? [],
    softScore: overrides.softScore,
    breakdown: { gameChangerCount: overrides.gameChangerCount ?? 0 },
  } as unknown as BracketEstimation;
}

describe('bracketSource', () => {
  it('reads "baseline" when no floors fired and the power signal did not lift it', () => {
    expect(bracketSource(makeEst({ softScore: 10 }))).toBe('baseline');
  });

  it('reads "contents" when a hard floor set the bracket', () => {
    const est = makeEst({
      softScore: 20,
      hardFloors: [{ bracket: 3, reason: '1 Game Changer card' }],
    });
    expect(bracketSource(est)).toBe('contents');
  });

  it('reads "power" when the soft score bumped the deck above its floor', () => {
    const est = makeEst({ softScore: 70, hardFloors: [{ bracket: 2, reason: '' }] });
    // The estimator itself would report bracket 3 here (floor 2 + bump); this
    // fixture only needs hardFloors + softScore, which bracketSource reads.
    expect(bracketSource({ ...est, bracket: 3 } as BracketEstimation)).toBe('power');
  });

  it('reads "power" for the power route to 5 (floor 4, power signal lifts to 5)', () => {
    const est = makeEst({ softScore: 85, hardFloors: [{ bracket: 4, reason: '' }] });
    expect(bracketSource({ ...est, bracket: 5 } as BracketEstimation)).toBe('power');
  });
});

describe('bracketBorderline', () => {
  it('is null when the power signal is nowhere near the bump threshold', () => {
    expect(bracketBorderline(makeEst({ softScore: 30 }))).toBeNull();
  });

  it('flags the bump target just below the threshold (floor < 4, not yet bumped)', () => {
    // bumpAt 66, borderlineWithin 6 → [60, 72] reads borderline.
    expect(bracketBorderline(makeEst({ softScore: 60 }))).toBe(3);
  });

  it('flags the floor as the neighbor just above the threshold (already bumped)', () => {
    expect(bracketBorderline(makeEst({ softScore: 70 }))).toBe(2);
  });

  it('is inclusive exactly at the threshold', () => {
    expect(bracketBorderline(makeEst({ softScore: SOFT_SCORE.bumpAt }))).toBe(2);
  });

  it('caps the bump target at 4 when the floor is already 3', () => {
    const est = makeEst({ softScore: 60, hardFloors: [{ bracket: 3, reason: '' }] });
    expect(bracketBorderline(est)).toBe(4);
  });

  it('is null at floor 4 without enough Game Changers for the power route to 5', () => {
    const est = makeEst({
      softScore: SOFT_SCORE.unlimitedAt,
      hardFloors: [{ bracket: 4, reason: '' }],
      gameChangerCount: 1,
    });
    expect(bracketBorderline(est)).toBeNull();
  });

  it('flags the Bracket 5 neighbor at floor 4 with enough Game Changers', () => {
    const est = makeEst({
      softScore: SOFT_SCORE.unlimitedAt - 5,
      hardFloors: [{ bracket: 4, reason: '' }],
      gameChangerCount: SOFT_SCORE.unlimitedMinGameChangers,
    });
    expect(bracketBorderline(est)).toBe(5);
  });

  it('is null at floor 5: the contents set it, so no score moves it', () => {
    const est = makeEst({
      softScore: SOFT_SCORE.unlimitedAt,
      hardFloors: [{ bracket: 5, reason: 'Mass land denial (Armageddon)' }],
      gameChangerCount: 7,
    });
    expect(bracketBorderline(est)).toBeNull();
  });
});

// A loop Spellbook rates fine at Bracket 2 (E/C) sets no floor, but a deck that
// can draw its library is stronger than one that can't. The Ulamog deck that
// raised this ran all three of these (Spellbook: E, "Infinite card draw").
// E382, measured 2026-09-24: the brackets limit intended two-card combos, not
// only ones that end the game, and Spellbook's per-combo tag is the
// classification. So the floor follows the tag, never the produces[] labels: an
// S-tagged loop that only draws cards floors like any other two-card combo, and
// the floor's explanation quotes the rule instead of "ends the game".
describe('the combo floor follows the tag, not what the combo produces', () => {
  it('floors an S-tagged two-card draw loop at 4 and states the rule as written', () => {
    const drawLoop: DetectedCombo = {
      ...sb(['Draw Loop A', 'Draw Loop B'], 'S'),
      results: ['Infinite card draw', 'Infinite draw triggers', 'Near-infinite storm count'],
    };
    const r = estimate([drawLoop]);
    expect(r.bracket).toBe(4);
    expect(r.hardFloors[0].detail).toBe(
      "Brackets 1 to 3 allow no two-card combos you built for. The estimate can't tell intent, so it counts every one in the list."
    );
    expect(r.hardFloors[0].detail).not.toMatch(/ends? the game/);
  });
});

describe('loop combos add to the power signal as combo engines', () => {
  const top = "Sensei's Divining Top";
  const ulamogLoops = [
    sb([top, 'Foundry Inspector', 'Mystic Forge'], 'E'),
    sb([top, 'Mystic Forge', 'Ugin, the Ineffable'], 'E'),
    sb([top, 'Echoes of Eternity', 'Foundry Inspector'], 'E'),
  ];

  it('three loops through the Top are one engine: 10 points, no floor', () => {
    const without = estimate([]);
    const r = estimate(ulamogLoops);
    expect(r.hardFloors).toEqual([]);
    expect(r.bracket).toBe(2);
    expect(r.breakdown.loopEngineCount).toBe(1);
    expect(r.breakdown.loopCombos).toEqual(ulamogLoops.map((c) => c.cards));
    expect(r.softScore - without.softScore).toBe(10);
  });

  it('independent loops add up, capped at 20', () => {
    const r = estimate([
      sb(['A1', 'B1', 'C1'], 'E'),
      sb(['A2', 'B2', 'C2'], 'C'),
      sb(['A3', 'B3', 'C3'], 'E'),
    ]);
    expect(r.breakdown.loopEngineCount).toBe(3);
    expect(softScorePoints(r.breakdown).engines).toBe(20);
  });

  it('a template variant is neither a floor nor an engine', () => {
    const r = estimate([
      { ...sb(['Hullbreaker Horror', 'Sol Ring'], 'E'), comboId: '513-5034--46' },
    ]);
    expect(r.breakdown.loopEngineCount).toBe(0);
    expect(r.breakdown.lowPowerComboCount).toBe(0);
  });

  it('a combo that sets a floor is not also an engine', () => {
    const r = estimate([sb(['Lightning Runner', 'Aetherwind Basker'], 'S')]);
    expect(r.bracket).toBe(4);
    expect(r.breakdown.loopEngineCount).toBe(0);
  });
});

describe('floorsAtFourAlone', () => {
  it('is any counted two-card combo or a commander combo', () => {
    expect(floorsAtFourAlone(sb(['A', 'B'], 'R'))).toBe(true);
    expect(floorsAtFourAlone(sb(['A', 'B'], 'S'))).toBe(true);
    expect(floorsAtFourAlone(sb(['A', 'B'], null))).toBe(true);
    expect(floorsAtFourAlone(sb(['A', 'B'], 'C'))).toBe(false);
    expect(floorsAtFourAlone(sb(['A', 'B', 'C'], 'R'))).toBe(false);
    expect(floorsAtFourAlone(sb(['Cmdr', 'B', 'C'], 'P'), ['Cmdr'])).toBe(true);
    expect(floorsAtFourAlone(sb(['Cmdr', 'B', 'C', 'D'], 'P'), ['Cmdr'])).toBe(false);
    // An Exhibition loop sets no floor at all, commander or not.
    expect(floorsAtFourAlone(sb(['Cmdr', 'B'], 'E'), ['Cmdr'])).toBe(false);
  });
});

describe('interaction density on a half-built deck', () => {
  it('divides by at least a full deck of non-lands, so one removal spell is not 100%', () => {
    // Ten cards, one removal spell. The old denominator was max(1, 10 - 37) = 1.
    const names = ['Swords to Plowshares', ...Array.from({ length: 9 }, (_, i) => `Filler ${i}`)];
    const r = estimateBracket(names, [], 4, undefined, { removal: 1 }, new Set(), noTags);
    expect(r.breakdown.interactionCount).toBe(1);
    expect(r.softScore).toBe(0);
  });
});

describe('stress-test fixes (2026-09-23)', () => {
  it('a search that only finds lands is not a tutor (Expedition Map, Urza’s Cave)', () => {
    const tags: TagLookup = {
      ...noTags,
      hasTag: (name, tag) =>
        (tag === 'tutor' && ['Expedition Map', 'Demonic Tutor'].includes(name)) ||
        (tag === 'land-tutor' && name === 'Expedition Map'),
      getCardRole: () => 'cardDraw',
    };
    const r = estimateBracket(
      ['Expedition Map', 'Demonic Tutor'],
      [],
      4,
      undefined,
      {},
      new Set(),
      tags
    );
    expect(r.breakdown.tutorNames).toEqual(['Demonic Tutor']);
  });

  it('two separate three-card combo packages are two lines, not eight', () => {
    const hubA = ['A1', 'A2', 'A3', 'A4'].map((p) => sb(['HubA', 'Ax', p], 'S'));
    const hubB = ['B1', 'B2', 'B3', 'B4'].map((p) => sb(['HubB', 'Bx', p], 'S'));
    const r = estimate([...hubA, ...hubB]);
    expect(r.bracket).toBe(3);
    expect(r.hardFloors[0].reason).toBe('8 multi-card combos');
  });

  it('a name listed twice is still one Game Changer', () => {
    const gc = new Set(['Rhystic Study', 'Smothering Tithe', 'Cyclonic Rift']);
    const names = ['Rhystic Study', 'Smothering Tithe', 'Cyclonic Rift', 'Cyclonic Rift'];
    const r = estimateBracket(names, [], 3, undefined, {}, gc, noTags);
    expect(r.breakdown.gameChangerCount).toBe(3);
    expect(r.bracket).toBe(3);
  });

  it('an unknown average mana value adds no curve points instead of NaN', () => {
    const r = estimateBracket(['Forest'], [], Number.NaN, undefined, {}, new Set(), noTags);
    expect(r.softScore).toBe(0);
  });

  it('a lone winning three-card combo under the floor gate adds power instead of nothing', () => {
    const r = estimate([sb(['A', 'B', 'C'], 'S')]);
    expect(r.hardFloors).toEqual([]);
    expect(r.breakdown.loopEngineCount).toBe(1);
    expect(r.breakdown.loopCombos).toEqual([['A', 'B', 'C']]);
  });
});

describe('the power route to Bracket 5 needs Game Changers as well as a high power signal', () => {
  const fast = ['Mana Vault', 'Chrome Mox', 'Mox Diamond', 'Grim Monolith', "Lion's Eye Diamond"];
  const tutors = ['T1', 'T2', 'T3', 'T4', 'T5'];
  const tags: TagLookup = {
    ...noTags,
    hasTag: (name, tag) => tag === 'tutor' && tutors.includes(name),
    getCardRole: (name) => (tutors.includes(name) ? 'cardDraw' : null),
  };
  const combo = sb(['A', 'B'], 'R');

  it('reads Bracket 5 at unlimitedAt+ with 4 or more Game Changers', () => {
    const gc = new Set(['GC1', 'GC2', 'GC3', 'GC4']);
    const names = [...fast, ...tutors, 'A', 'B', ...gc];
    const r = estimateBracket(names, [combo], 1.5, undefined, {}, gc, tags);
    expect(r.softScore).toBeGreaterThanOrEqual(SOFT_SCORE.unlimitedAt);
    expect(r.bracket).toBe(5);
  });

  it('stays Bracket 4 with the same power but only 2 Game Changers (Fire Lord Azula)', () => {
    const gc = new Set(['GC1', 'GC2']);
    const names = [...fast, ...tutors, 'A', 'B', ...gc];
    const r = estimateBracket(names, [combo], 1.5, undefined, {}, gc, tags);
    expect(r.softScore).toBeGreaterThanOrEqual(SOFT_SCORE.unlimitedAt);
    expect(r.bracket).toBe(4);
  });
});

// The Atraxa list four calculators split 2–2 on (2026-09-25): Ruthless and
// Spicy two-card combos, 2 tutors, 1 fast mana. Tags as the dataset carries them.
// Under the October 2025 scheme its Bracket 4 rested on the Ruthless rating
// alone and read borderline 3. Since December 2026 any two-card combo is
// Bracket 4, so the rating decides nothing and nothing is borderline.
describe('a Ruthless rating no longer decides a two-card combo', () => {
  const atraxa = [
    sb(["Magistrate's Scepter", 'Ichormoon Gauntlet'], 'R'),
    sb(["Magistrate's Scepter", 'Viral Drake'], 'R'),
    sb(['Teferi, Temporal Archmage', 'The Chain Veil'], 'S'),
    sb(['Teferi, Who Slows the Sunset', 'The Chain Veil'], 'S'),
  ];

  it('reads Bracket 4 on the combos alone, not borderline', () => {
    const r = estimate(atraxa, { tutors: 2 });
    expect(r.bracket).toBe(4);
    const floor = r.hardFloors.find((f) => f.bracket === 4)!;
    expect(floor.reason).toBe('4 two-card combos');
    expect(floor.ruthlessCombos).toBeUndefined();
    expect(ratingOnlyComboFloor(r)).toBeNull();
    expect(bracketBorderline(r)).toBeNull();
  });

  it('still reads an estimate persisted before the update as borderline 3', () => {
    const legacy: BracketEstimation = {
      ...estimate(atraxa, { tutors: 2 }),
      hardFloors: [
        {
          bracket: 4,
          reason:
            "Commander Spellbook rates the Magistrate's Scepter + Ichormoon Gauntlet combo Ruthless",
          ruthlessCombos: [["Magistrate's Scepter", 'Ichormoon Gauntlet']],
        },
      ],
    };
    expect(ratingOnlyComboFloor(legacy)).toBe(legacy.hardFloors[0]);
    expect(bracketBorderline(legacy)).toBe(3);
  });
});
