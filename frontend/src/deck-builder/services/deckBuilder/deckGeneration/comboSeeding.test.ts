// E1128: combo seeding against real EDHREC data (combo-seeding.fixture.json's
// _source): four commanders' full combo lists and the generator's parsed page
// rows for every piece they name.
import { describe, it, expect } from 'vitest';
import type { EDHRECCard, EDHRECCombo, EDHRECCommanderData } from '@/deck-builder/types';
import fixture from '../__fixtures__/combo-seeding.fixture.json';
import {
  scoreSeedCombos,
  selectSeedCombos,
  unseedUnseatableCombos,
  type ComboSeedInput,
} from './comboSeeding';

type FixtureCommander = {
  numDecks: number;
  page: Record<string, { inclusion: number; list: string }>;
  combos: EDHRECCombo[];
};
const COMMANDERS = fixture.commanders as unknown as Record<string, FixtureCommander>;
const ATRAXA = "Atraxa, Praetors' Voice";
const TALRAND = 'Talrand, Sky Summoner';
const YURIKO = "Yuriko, the Tiger's Shadow";
const KRENKO = 'Krenko, Mob Boss';

function page(commander: string): EDHRECCommanderData {
  const rows = Object.entries(COMMANDERS[commander].page).map(
    ([name, { inclusion, list }]): EDHRECCard & { list: string } => ({
      name,
      sanitized: name.toLowerCase(),
      primary_type: list,
      inclusion,
      num_decks: 0,
      list,
    })
  );
  const nonLand = rows.filter((r) => r.list !== 'lands');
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
      lands: rows.filter((r) => r.list === 'lands'),
      allNonLand: nonLand,
    },
    similarCommanders: [],
  };
}

function input(commander: string, over: Partial<ComboSeedInput> = {}): ComboSeedInput {
  return {
    combos: COMMANDERS[commander].combos,
    edhrecData: page(commander),
    commanderNames: [commander],
    comboCount: 1,
    targetBracket: 'all',
    deckSize: 99,
    bannedCards: new Set(),
    ...over,
  };
}

const names = (combos: { combo: EDHRECCombo }[]) =>
  combos.map((s) => s.combo.cards.map((c) => c.name).join(' + '));
const hasPair = (combos: { combo: EDHRECCombo }[], a: string, b: string) =>
  combos.some(({ combo }) => {
    const n = combo.cards.map((c) => c.name);
    return n.includes(a) && n.includes(b);
  });

describe('scoreSeedCombos: a staple never carries a combo (E1128)', () => {
  it('does not seed Hullbreaker Horror + Sol Ring for Atraxa, whose decks do not play Hullbreaker', () => {
    const atraxa = COMMANDERS[ATRAXA];
    const pair = atraxa.combos.find(
      (c) => c.cards.some((p) => p.name === 'Hullbreaker Horror') && c.cards.length === 2
    )!;
    expect(pair.cards.map((c) => c.name)).toContain('Sol Ring');
    // The old rule averaged the pieces: Sol Ring alone clears the 25% floor.
    const avg =
      pair.cards.reduce((s, c) => s + (atraxa.page[c.name]?.inclusion ?? 0), 0) / pair.cards.length;
    expect(avg).toBeGreaterThanOrEqual(25);
    expect(atraxa.page['Hullbreaker Horror']).toBeUndefined();

    for (const comboCount of [1, 2]) {
      expect(
        hasPair(scoreSeedCombos(input(ATRAXA, { comboCount })), 'Hullbreaker Horror', 'Sol Ring')
      ).toBe(false);
    }
  });

  it('seeds it for Talrand, where a third of the decks run Hullbreaker Horror', () => {
    expect(COMMANDERS[TALRAND].page['Hullbreaker Horror'].inclusion).toBeGreaterThan(25);
    const seeded = selectSeedCombos(input(TALRAND));
    expect(hasPair(seeded, 'Hullbreaker Horror', 'Sol Ring')).toBe(true);
  });

  it('reads the weakest non-staple piece, so every piece of a seeded combo clears the floor', () => {
    for (const commander of [ATRAXA, TALRAND, YURIKO, KRENKO]) {
      for (const [comboCount, floor] of [
        [1, 25],
        [2, 10],
      ]) {
        for (const { combo, evidence } of scoreSeedCombos(input(commander, { comboCount }))) {
          expect(evidence).toBeGreaterThanOrEqual(floor);
          for (const piece of combo.cards) {
            if (piece.name === commander) continue;
            // On the page, at the floor or above.
            expect(COMMANDERS[commander].page[piece.name]?.inclusion).toBeGreaterThanOrEqual(floor);
          }
        }
      }
    }
  });
});

describe('scoreSeedCombos: the combo setting (E1128)', () => {
  it('seeds nothing at None, and never fewer combos at a higher setting', () => {
    for (const commander of [ATRAXA, TALRAND, YURIKO, KRENKO]) {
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
    expect(names(seeded).some((n) => n.includes("Thassa's Oracle"))).toBe(false);
  });
});

describe('scoreSeedCombos: the target bracket (E1128)', () => {
  // Spellbook's tags for these two, per deck-metrics' LOW_POWER_COMBO_TAGS doc and
  // the RC: Hullbreaker Horror + Sol Ring is Exhibition, Thassa's Oracle +
  // Demonic Consultation is Ruthless. The fixture's EDHREC feed carries no tags.
  const tag = (combos: EDHRECCombo[]): EDHRECCombo[] =>
    combos.map((c) => {
      const n = c.cards.map((p) => p.name);
      if (n.includes('Hullbreaker Horror') && n.includes('Sol Ring'))
        return { ...c, bracketTag: 'E' };
      if (n.includes("Thassa's Oracle") && n.includes('Demonic Consultation'))
        return { ...c, bracketTag: 'R' };
      return c;
    });

  it('at Bracket 2 seeds only a combo that never counts toward the combo floor', () => {
    const talrand = scoreSeedCombos(
      input(TALRAND, { combos: tag(COMMANDERS[TALRAND].combos), targetBracket: 2 })
    );
    expect(hasPair(talrand, 'Hullbreaker Horror', 'Sol Ring')).toBe(true);
    for (const { combo } of talrand) expect(['E', 'C']).toContain(combo.bracketTag);
    // Untagged combos count toward the floor (the estimator's conservative read).
    expect(scoreSeedCombos(input(YURIKO, { targetBracket: 2 }))).toEqual([]);
  });

  it('at Bracket 3 skips a Ruthless two-card combo and a commander combo', () => {
    const yuriko = scoreSeedCombos(
      input(YURIKO, { combos: tag(COMMANDERS[YURIKO].combos), targetBracket: 3 })
    );
    expect(hasPair(yuriko, "Thassa's Oracle", 'Demonic Consultation')).toBe(false);
    const yurikoOpen = scoreSeedCombos(input(YURIKO, { combos: tag(COMMANDERS[YURIKO].combos) }));
    expect(hasPair(yurikoOpen, "Thassa's Oracle", 'Demonic Consultation')).toBe(true);

    // Krenko + Thornbite Staff + Goblin Trashmaster: the commander plus two cards.
    const krenko3 = scoreSeedCombos(input(KRENKO, { targetBracket: 3 }));
    expect(krenko3.some(({ combo }) => combo.cards.some((c) => c.name === KRENKO))).toBe(false);
    const krenkoOpen = scoreSeedCombos(input(KRENKO));
    expect(hasPair(krenkoOpen, 'Thornbite Staff', 'Goblin Trashmaster')).toBe(true);
  });
});

describe('unseedUnseatableCombos (E1128)', () => {
  function seededState(commander: string) {
    const state = {
      comboCards: new Map<string, Set<string>>(),
      comboCardNames: new Set<string>(),
      staticComboBoosts: new Map<string, number>(),
    };
    for (const { combo } of selectSeedCombos(input(commander, { comboCount: 2 }))) {
      state.comboCards.set(combo.comboId, new Set(combo.cards.map((c) => c.name)));
      for (const c of combo.cards) {
        state.comboCardNames.add(c.name);
        state.staticComboBoosts.set(c.name, (state.staticComboBoosts.get(c.name) ?? 0) + 150);
      }
    }
    return state;
  }

  it('unseeds every combo a piece of which the deck cannot take, and only those', () => {
    const state = seededState(YURIKO);
    const before = [...state.comboCards.keys()];
    expect(before.length).toBeGreaterThan(1);
    // Thassa's Oracle is in every Yuriko combo seeded at "A few extra".
    const dropped = unseedUnseatableCombos(
      state,
      150,
      [YURIKO],
      (n) => n !== 'Demonic Consultation'
    );
    expect(dropped).toHaveLength(1);
    expect(state.comboCardNames.has('Demonic Consultation')).toBe(false);
    expect(state.staticComboBoosts.has('Demonic Consultation')).toBe(false);
    // Thassa's Oracle keeps the boost of the combos still seeded.
    expect(state.comboCardNames.has("Thassa's Oracle")).toBe(true);
    expect(state.staticComboBoosts.get("Thassa's Oracle")).toBe(150 * (before.length - 1));
  });

  it('never asks about the commander', () => {
    const state = seededState(KRENKO);
    const asked: string[] = [];
    unseedUnseatableCombos(state, 150, [KRENKO], (n) => {
      asked.push(n);
      return true;
    });
    expect(asked).not.toContain(KRENKO);
    expect(state.comboCards.size).toBeGreaterThan(0);
  });
});
