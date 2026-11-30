// E1128: combo seeding against real data. combo-seeding.fixture.json holds four
// commanders' full EDHREC combo lists and the generator's parsed page rows for
// every piece they name; live-bracket-tags.fixture.json holds Spellbook's bracket
// tag for each combo id, as production's /api/combos/bracket-tags returns it.
import { describe, it, expect } from 'vitest';
import type {
  DetectedCombo,
  EDHRECCard,
  EDHRECCombo,
  EDHRECCommanderData,
  ScryfallCard,
} from '@/deck-builder/types';
import fixture from '../__fixtures__/combo-seeding.fixture.json';
import tagFixture from '../__fixtures__/live-bracket-tags.fixture.json';
import { estimateBracket } from '../bracketEstimator';
import {
  applySeeds,
  canSeatPiece,
  comboSeedSliceCount,
  releaseStalledSeeds,
  scoreSeedCombos,
  selectSeedCombos,
  unseedUnseatableCombos,
  type ComboSeedInput,
  type ScoredSeedCombo,
} from './comboSeeding';

type FixtureCommander = {
  numDecks: number;
  page: Record<string, { inclusion: number; list: string }>;
  combos: EDHRECCombo[];
};
const COMMANDERS = fixture.commanders as unknown as Record<string, FixtureCommander>;
const TAGS = tagFixture.tags as Record<string, string | null>;
const ATRAXA = "Atraxa, Praetors' Voice";
const TALRAND = 'Talrand, Sky Summoner';
const YURIKO = "Yuriko, the Tiger's Shadow";
const KRENKO = 'Krenko, Mob Boss';
const ALL = [ATRAXA, TALRAND, YURIKO, KRENKO];

function page(
  commander: string,
  edit: (row: EDHRECCard) => EDHRECCard = (r) => r
): EDHRECCommanderData {
  const rows = Object.entries(COMMANDERS[commander].page).map(([name, { inclusion, list }]) =>
    edit({ name, sanitized: name.toLowerCase(), primary_type: list, inclusion, num_decks: 0 })
  );
  return {
    themes: [],
    stats: { numDecks: COMMANDERS[commander].numDecks } as EDHRECCommanderData['stats'],
    cardlists: {
      creatures: [],
      instants: [],
      sorceries: [],
      artifacts: [],
      enchantments: [],
      planeswalkers: [],
      lands: rows.filter((r) => r.primary_type === 'lands'),
      allNonLand: rows.filter((r) => r.primary_type !== 'lands'),
    },
    similarCommanders: [],
  };
}

/** The commander's combos, untagged (the EDHREC feed) or with Spellbook's tags. */
const combosOf = (commander: string, tagged = false): EDHRECCombo[] =>
  COMMANDERS[commander].combos.map((c) =>
    tagged ? { ...c, bracketTag: TAGS[c.comboId] ?? null } : c
  );

function input(commander: string, over: Partial<ComboSeedInput> = {}): ComboSeedInput {
  return {
    combos: combosOf(commander),
    edhrecData: page(commander),
    dataSource: 'base',
    commanderNames: [commander],
    seatedNames: new Set([commander]),
    comboCount: 1,
    targetBracket: 'all',
    deckSize: 99,
    bannedCards: new Set(),
    gameChangerNames: new Set(),
    ...over,
  };
}

const namesOf = (combo: EDHRECCombo) => combo.cards.map((c) => c.name);
const hasPair = (combos: { combo: EDHRECCombo }[], a: string, b: string) =>
  combos.some(({ combo }) => namesOf(combo).includes(a) && namesOf(combo).includes(b));

describe('scoreSeedCombos: a staple never carries a combo', () => {
  it('does not seed Hullbreaker Horror + Sol Ring for Atraxa, whose decks do not play Hullbreaker', () => {
    const atraxa = COMMANDERS[ATRAXA];
    const pair = atraxa.combos.find(
      (c) => namesOf(c).includes('Hullbreaker Horror') && c.cards.length === 2
    )!;
    expect(namesOf(pair)).toContain('Sol Ring');
    // The old rule averaged the pieces: Sol Ring alone clears the 25% floor.
    const avg =
      pair.cards.reduce((s, c) => s + (atraxa.page[c.name]?.inclusion ?? 0), 0) / pair.cards.length;
    expect(avg).toBeGreaterThanOrEqual(25);
    expect(atraxa.page['Hullbreaker Horror']).toBeUndefined();
    for (const comboCount of [1, 2]) {
      const scored = scoreSeedCombos(input(ATRAXA, { comboCount }));
      expect(hasPair(scored, 'Hullbreaker Horror', 'Sol Ring')).toBe(false);
    }
  });

  it('seeds it for Talrand, where a third of the decks run Hullbreaker Horror', () => {
    expect(COMMANDERS[TALRAND].page['Hullbreaker Horror'].inclusion).toBeGreaterThan(25);
    expect(hasPair(selectSeedCombos(input(TALRAND)), 'Hullbreaker Horror', 'Sol Ring')).toBe(true);
  });

  it('reads the weakest piece: every piece of a seeded combo clears the floor', () => {
    for (const commander of ALL) {
      for (const [comboCount, floor] of [
        [1, 25],
        [2, 10],
      ]) {
        for (const { combo, evidence } of scoreSeedCombos(input(commander, { comboCount }))) {
          expect(evidence).toBeGreaterThanOrEqual(floor);
          for (const piece of combo.cards) {
            if (piece.name === commander) continue;
            expect(COMMANDERS[commander].page[piece.name]?.inclusion).toBeGreaterThanOrEqual(floor);
          }
        }
      }
    }
  });

  it('at Normal seeds only above the combo audit orphan bar (25%), never at it', () => {
    // Talrand's High Tide + Archaeomancer + Snap rests on Archaeomancer.
    const at = (pct: number) =>
      input(TALRAND, {
        edhrecData: page(TALRAND, (r) =>
          r.name === 'Archaeomancer' ? { ...r, inclusion: pct } : r
        ),
      });
    const line = (s: { combo: EDHRECCombo }[]) =>
      s.some(({ combo }) => namesOf(combo).join() === 'High Tide,Archaeomancer,Snap');
    expect(line(scoreSeedCombos(at(25.5)))).toBe(true);
    expect(line(scoreSeedCombos(at(25)))).toBe(false);
  });
});

describe('scoreSeedCombos: what counts as evidence', () => {
  it('a card already in the deck is neither evidence nor a reason to reject', () => {
    // A must-included Hullbreaker in Atraxa: Sol Ring is the piece left to seat.
    const seated = new Set([ATRAXA, 'Hullbreaker Horror']);
    const scored = scoreSeedCombos(input(ATRAXA, { seatedNames: seated }));
    const pair = scored.find((s) => hasPair([s], 'Hullbreaker Horror', 'Sol Ring'));
    expect(pair?.evidence).toBe(COMMANDERS[ATRAXA].page['Sol Ring'].inclusion);
  });

  it('seeds nothing from a Scryfall-built pool, whose rates are global rank', () => {
    for (const dataSource of [
      'scryfall',
      'oracle-role',
      'art-theme',
      'historical',
      'paupercommander',
    ] as const)
      expect(scoreSeedCombos(input(TALRAND, { dataSource }))).toEqual([]);
    expect(scoreSeedCombos(input(TALRAND, { dataSource: undefined }))).toEqual([]);
  });

  it('a row blended in from a tag page or similar commander is not on the page', () => {
    const blended = page(TALRAND, (r) =>
      r.name === 'Hullbreaker Horror' ? { ...r, blendSource: 'archetype-blend' } : r
    );
    const scored = scoreSeedCombos(input(TALRAND, { edhrecData: blended }));
    expect(scored.some(({ combo }) => namesOf(combo).includes('Hullbreaker Horror'))).toBe(false);
  });

  it('seeds no combo with a land piece, at any setting', () => {
    for (const commander of [ATRAXA, TALRAND]) {
      const lands = Object.entries(COMMANDERS[commander].page)
        .filter(([, r]) => r.list === 'lands')
        .map(([n]) => n);
      expect(lands.length).toBeGreaterThan(0);
      const withLand = COMMANDERS[commander].combos.filter((c) =>
        namesOf(c).some((n) => lands.includes(n))
      );
      expect(withLand.length).toBeGreaterThan(0);
      for (const comboCount of [1, 2, 3])
        for (const { combo } of scoreSeedCombos(input(commander, { comboCount })))
          expect(namesOf(combo).some((n) => lands.includes(n))).toBe(false);
    }
  });
});

describe('scoreSeedCombos: the combo setting', () => {
  it('seeds nothing at None, and never fewer combos at a higher setting', () => {
    for (const commander of ALL) {
      expect(scoreSeedCombos(input(commander, { comboCount: 0 }))).toEqual([]);
      const counts = [1, 2, 3].map(
        (comboCount) => selectSeedCombos(input(commander, { comboCount })).length
      );
      expect(counts[0]).toBeLessThanOrEqual(counts[1]);
      expect(counts[1]).toBeLessThanOrEqual(counts[2]);
    }
  });

  it('seeds nothing without a loaded page: the bug was scoring before the page arrived', () => {
    expect(scoreSeedCombos(input(TALRAND, { edhrecData: null }))).toEqual([]);
  });

  it('skips a combo with a banned piece', () => {
    const seeded = selectSeedCombos(input(YURIKO, { bannedCards: new Set(["Thassa's Oracle"]) }));
    expect(seeded.some(({ combo }) => namesOf(combo).includes("Thassa's Oracle"))).toBe(false);
  });
});

describe('selectSeedCombos: the target bracket', () => {
  it('seeds nothing at Bracket 1 or 2, Exhibition loops included', () => {
    for (const targetBracket of [1, 2] as const)
      for (const commander of ALL)
        for (const comboCount of [1, 2, 3])
          expect(
            selectSeedCombos(
              input(commander, { combos: combosOf(commander, true), targetBracket, comboCount })
            )
          ).toEqual([]);
    // Talrand's Hullbreaker + Sol Ring is Exhibition (E): fine at "all", not at 2.
    expect(TAGS['513-5034--46']).toBe('E');
  });

  it('at Bracket 3 skips a Ruthless two-card combo, an untagged one and a commander combo', () => {
    const tagged = selectSeedCombos(
      input(YURIKO, { combos: combosOf(YURIKO, true), targetBracket: 3, comboCount: 2 })
    );
    expect(hasPair(tagged, "Thassa's Oracle", 'Demonic Consultation')).toBe(false);
    expect(TAGS['742-1295']).toBe('R');
    // No tag: Ruthless can't be ruled out, so no two-card combo seeds at all.
    const untagged = scoreSeedCombos(input(YURIKO, { targetBracket: 3, comboCount: 3 }));
    expect(untagged.every(({ combo }) => combo.cardCount > 2)).toBe(true);
    // Open target: the same Ruthless pair seeds.
    expect(
      hasPair(selectSeedCombos(input(YURIKO)), "Thassa's Oracle", 'Demonic Consultation')
    ).toBe(true);
    // Krenko + Thornbite Staff + Goblin Trashmaster (Spicy): the commander plus two
    // cards floors at 4. An Exhibition loop through Krenko never counts, so it may seed.
    const krenko3 = scoreSeedCombos(
      input(KRENKO, { combos: combosOf(KRENKO, true), targetBracket: 3 })
    );
    expect(hasPair(krenko3, 'Thornbite Staff', 'Goblin Trashmaster')).toBe(false);
    for (const { combo } of krenko3)
      if (namesOf(combo).includes(KRENKO)) expect(['E', 'C']).toContain(combo.bracketTag);
    expect(hasPair(scoreSeedCombos(input(KRENKO)), 'Thornbite Staff', 'Goblin Trashmaster')).toBe(
      true
    );
  });

  it('keeps the seeded combos together inside the target (redundancy counts)', () => {
    const verdict = (set: ScoredSeedCombo[], commander: string) =>
      estimateBracket(
        [commander, ...set.flatMap((s) => namesOf(s.combo))],
        set.map((s): DetectedCombo => ({
          comboId: s.combo.comboId,
          cards: namesOf(s.combo),
          results: s.combo.results,
          isComplete: true,
          missingCards: [],
          deckCount: s.combo.deckCount,
          bracket: s.combo.bracket,
          bracketTag: s.combo.bracketTag,
          cardCount: s.combo.cardCount,
          templatesSatisfied: true,
        })),
        NaN,
        undefined,
        undefined,
        new Set(),
        [commander]
      ).bracket;
    let wouldExceed = 0;
    for (const commander of ALL) {
      const args = input(commander, {
        combos: combosOf(commander, true),
        targetBracket: 3,
        comboCount: 3,
      });
      const naive = scoreSeedCombos(args).slice(0, comboSeedSliceCount(3, 99));
      if (verdict(naive, commander) > 3) wouldExceed++;
      const chosen = selectSeedCombos(args);
      expect(chosen.length).toBeGreaterThan(0);
      expect(verdict(chosen, commander)).toBeLessThanOrEqual(3);
    }
    // The real data has commanders where the best seven alone would read Bracket 4.
    expect(wouldExceed).toBeGreaterThan(0);
  });
});

function seededState(commander: string, comboCount = 2) {
  const state = {
    comboCards: new Map<string, Set<string>>(),
    comboCardNames: new Set<string>(),
    staticComboBoosts: new Map<string, number>(),
    usedNames: new Set<string>([commander]),
  };
  applySeeds(state, selectSeedCombos(input(commander, { comboCount })), 75 * comboCount);
  return state;
}

describe('unseedUnseatableCombos', () => {
  it('unseeds every combo a piece of which the deck cannot take, and only those', () => {
    const state = seededState(YURIKO);
    const before = [...state.comboCards.keys()];
    expect(before.length).toBeGreaterThan(1);
    // Thassa's Oracle is in every Yuriko combo seeded at "A few extra".
    const dropped = unseedUnseatableCombos(
      state,
      150,
      state.usedNames,
      (n) => n !== 'Demonic Consultation'
    );
    expect(dropped).toHaveLength(1);
    expect(state.comboCardNames.has('Demonic Consultation')).toBe(false);
    expect(state.staticComboBoosts.has('Demonic Consultation')).toBe(false);
    expect(state.comboCardNames.has("Thassa's Oracle")).toBe(true);
    expect(state.staticComboBoosts.get("Thassa's Oracle")).toBe(150 * (before.length - 1));
  });

  it('never rejects a piece already in the deck (a must-include over the price cap)', () => {
    const state = seededState(YURIKO);
    const asked: string[] = [];
    const dropped = unseedUnseatableCombos(
      state,
      150,
      new Set([YURIKO, "Thassa's Oracle"]),
      (n) => {
        asked.push(n);
        return n !== "Thassa's Oracle";
      }
    );
    expect(dropped).toEqual([]);
    expect(asked).not.toContain("Thassa's Oracle");
    expect(asked).not.toContain(YURIKO);
  });
});

describe('canSeatPiece', () => {
  const card = (name: string, type_line: string) => ({ name, type_line }) as ScryfallCard;
  const map = new Map([
    ['Riptide Laboratory', card('Riptide Laboratory', 'Land')],
    ['Isochron Scepter', card('Isochron Scepter', 'Artifact')],
  ]);
  it('never seats a land, a card it has no data for, or a rejected card', () => {
    expect(canSeatPiece(map, () => false, 'Riptide Laboratory')).toBe(false);
    expect(canSeatPiece(map, () => false, 'Dramatic Reversal')).toBe(false);
    expect(canSeatPiece(map, () => true, 'Isochron Scepter')).toBe(false);
    expect(canSeatPiece(map, () => false, 'Isochron Scepter')).toBe(true);
  });
});

describe('releaseStalledSeeds', () => {
  it('a seed still missing a piece after the audit lets go of its protection', () => {
    const state = seededState(TALRAND, 1);
    const ids = [...state.comboCards.keys()];
    expect(ids.length).toBe(2); // Hullbreaker + Sol Ring, High Tide + Archaeomancer + Snap
    for (const n of ['Hullbreaker Horror', 'Sol Ring', 'High Tide', 'Snap']) state.usedNames.add(n);
    const released = releaseStalledSeeds(state, [], [TALRAND]);
    expect(released).toHaveLength(1);
    expect(state.comboCardNames.has('Archaeomancer')).toBe(false);
    expect(state.comboCardNames.has('High Tide')).toBe(false);
    expect(state.comboCardNames.has('Hullbreaker Horror')).toBe(true);
  });

  it('keeps protection on a name in a combo the deck holds whole', () => {
    const state = seededState(TALRAND, 1);
    for (const n of ['High Tide', 'Snap']) state.usedNames.add(n);
    const whole = [
      {
        comboId: 'x',
        cards: ['High Tide', 'Snap', 'Rapid Hybridization'],
        isComplete: true,
      } as DetectedCombo,
    ];
    releaseStalledSeeds(state, whole, [TALRAND]);
    expect(state.comboCardNames.has('High Tide')).toBe(true);
    expect(state.comboCardNames.has('Archaeomancer')).toBe(false);
  });
});
