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
} from '@/deck-builder/types';
import fixture from '../__fixtures__/combo-seeding.fixture.json';
import tagFixture from '../__fixtures__/live-bracket-tags.fixture.json';
import { estimateBracket } from '../bracketEstimator';
import {
  comboSeedSliceCount,
  scoreSeedCombos,
  seedsHeldForBracket,
  selectSeedCombos,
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

describe('scoreSeedCombos: a combo of staples alone is not seeded', () => {
  // The build seats a 40%+ card on its own; seeding a combo of them only reorders
  // the later passes (Krenko $50 on the 2026-11-30 gate: Skirk Prospector 86% +
  // Goblin Chieftain 77% cost Hobgoblin Bandit Lord and Rundvelt Hordemaster).
  const allStaple = (commander: string) =>
    COMMANDERS[commander].combos.filter((c) => {
      const pieces = c.cards.filter((p) => p.name !== commander);
      return pieces.every((p) => (COMMANDERS[commander].page[p.name]?.inclusion ?? 0) >= 40);
    });

  it('the real pages have such combos, and none of them is ever seeded', () => {
    const krenko = allStaple(KRENKO).map(namesOf);
    expect(krenko).toContainEqual(['Skirk Prospector', 'Goblin Chieftain', KRENKO]);
    expect(allStaple(ATRAXA).map(namesOf)).toContainEqual([
      "Vraska, Betrayal's Sting",
      'Vorinclex, Monstrous Raider',
    ]);
    for (const commander of ALL) {
      const ids = new Set(allStaple(commander).map((c) => c.comboId));
      for (const comboCount of [1, 2])
        for (const { combo } of scoreSeedCombos(input(commander, { comboCount })))
          expect(ids.has(combo.comboId)).toBe(false);
    }
  });

  it('a staple never counts as the weakest piece', () => {
    for (const commander of ALL)
      for (const { evidence } of scoreSeedCombos(input(commander, { comboCount: 2 })))
        expect(evidence).toBeLessThan(40);
    // Talrand's Hullbreaker Horror + Sol Ring rests on Hullbreaker, not Sol Ring.
    const pair = scoreSeedCombos(input(TALRAND)).find((s) =>
      hasPair([s], 'Hullbreaker Horror', 'Sol Ring')
    )!;
    expect(pair.evidence).toBe(COMMANDERS[TALRAND].page['Hullbreaker Horror'].inclusion);
  });
});

describe('scoreSeedCombos: what counts as evidence', () => {
  it('a card already in the deck is neither evidence nor a reason to reject', () => {
    // An Atraxa combo with one off-page piece: seated (a must-include), the combo
    // rests on its other pieces; unseated, the off-page piece rules it out.
    const page = COMMANDERS[ATRAXA].page;
    const combo = COMMANDERS[ATRAXA].combos.find((c) => {
      const off = c.cards.filter((p) => !page[p.name]);
      const rest = c.cards.filter((p) => page[p.name]).map((p) => page[p.name].inclusion);
      return off.length === 1 && rest.some((i) => i < 40) && Math.min(...rest) >= 10;
    })!;
    const off = combo.cards.find((p) => !page[p.name])!.name;
    const rest = combo.cards.filter((p) => p.name !== off).map((p) => page[p.name].inclusion);
    const has = (seated: Set<string>) =>
      scoreSeedCombos(input(ATRAXA, { comboCount: 2, seatedNames: seated })).find(
        (s) => s.combo.comboId === combo.comboId
      );
    expect(has(new Set([ATRAXA]))).toBeUndefined();
    expect(has(new Set([ATRAXA, off]))?.evidence).toBe(Math.min(...rest.filter((i) => i < 40)));
  });

  it('a seated piece leaves a combo of staples alone unseeded: the build seats those', () => {
    // A must-included Hullbreaker in Atraxa leaves only Sol Ring (85%) to seat.
    const seated = new Set([ATRAXA, 'Hullbreaker Horror']);
    const scored = scoreSeedCombos(input(ATRAXA, { seatedNames: seated }));
    expect(hasPair(scored, 'Hullbreaker Horror', 'Sol Ring')).toBe(false);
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
      for (const comboCount of [1, 2])
        for (const { combo } of scoreSeedCombos(input(commander, { comboCount })))
          expect(namesOf(combo).some((n) => lands.includes(n))).toBe(false);
    }
  });

  it('a land EDHREC first listed under top cards is still a land', () => {
    // EDHREC lists a card once, under the first list it appears in, so a land can
    // sit in allNonLand. Its row type rules it out; so does its fetched card.
    const combo: EDHRECCombo = {
      ...combosOf(TALRAND)[0],
      comboId: 'land-in-top-cards',
      cards: [
        { name: 'Archaeomancer', id: 'a' },
        { name: 'Top Card Land', id: 'l' },
      ],
      cardCount: 2,
      rank: 0,
    };
    const edhrecData = page(TALRAND);
    const row = (primary_type: string): EDHRECCard => ({
      name: 'Top Card Land',
      sanitized: 'top-card-land',
      primary_type,
      inclusion: 60,
      num_decks: 0,
    });
    const seeds = (primary_type: string, pieceFeasible?: (n: string) => boolean) =>
      scoreSeedCombos(
        input(TALRAND, {
          combos: [combo],
          edhrecData: {
            ...edhrecData,
            cardlists: {
              ...edhrecData.cardlists,
              allNonLand: [...edhrecData.cardlists.allNonLand, row(primary_type)],
            },
          },
          pieceFeasible,
        })
      );
    expect(seeds('Unknown')).toHaveLength(1);
    expect(seeds('Land')).toEqual([]);
    expect(seeds('Unknown', (n) => n !== 'Top Card Land')).toEqual([]);
  });
});

describe('scoreSeedCombos: the combo setting', () => {
  it('seeds nothing at None or Many, and never fewer at A few extra than at Normal', () => {
    // "Many" keeps its pre-pick boost (comboManyBoost.ts), not seeding.
    for (const commander of ALL) {
      expect(scoreSeedCombos(input(commander, { comboCount: 0 }))).toEqual([]);
      expect(scoreSeedCombos(input(commander, { comboCount: 3 }))).toEqual([]);
      const counts = [1, 2].map(
        (comboCount) => selectSeedCombos(input(commander, { comboCount })).length
      );
      expect(counts[0]).toBeLessThanOrEqual(counts[1]);
    }
  });

  it('seeds nothing without a loaded page: the bug was scoring before the page arrived', () => {
    expect(scoreSeedCombos(input(TALRAND, { edhrecData: null }))).toEqual([]);
  });

  it('a combo the deck can never take gives its slot to the next one', () => {
    const slice = comboSeedSliceCount(2, 99);
    const commander = ALL.find(
      (c) => scoreSeedCombos(input(c, { comboCount: 2 })).length > slice + 1
    )!;
    const best = selectSeedCombos(input(commander, { comboCount: 2 }));
    expect(best.length).toBe(slice);
    const out = namesOf(best[0].combo).find((n) => n !== commander)!;
    const next = selectSeedCombos(
      input(commander, { comboCount: 2, pieceFeasible: (n) => n !== out })
    );
    expect(next.length).toBe(best.length);
    expect(next.some(({ combo }) => namesOf(combo).includes(out))).toBe(false);
  });

  it('skips a combo with more Game Changers than the limit leaves room for', () => {
    const yuriko = (over: Partial<ComboSeedInput>) =>
      hasPair(
        selectSeedCombos(
          input(YURIKO, { gameChangerNames: new Set(["Thassa's Oracle"]), ...over })
        ),
        "Thassa's Oracle",
        'Demonic Consultation'
      );
    expect(yuriko({})).toBe(true);
    expect(yuriko({ maxGameChangers: 1 })).toBe(true);
    expect(yuriko({ maxGameChangers: 0 })).toBe(false);
    // A seated Game Changer fills the one slot.
    const seated = new Set([YURIKO, 'Seated Changer']);
    const gc = new Set(["Thassa's Oracle", 'Seated Changer']);
    expect(yuriko({ maxGameChangers: 1, seatedNames: seated, gameChangerNames: gc })).toBe(false);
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
        for (const comboCount of [1, 2])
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
    const untagged = scoreSeedCombos(input(YURIKO, { targetBracket: 3, comboCount: 2 }));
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
    // Every piece read as a Game Changer: one combo fits Bracket 3's three, the
    // best five together do not, so the set is what's judged, not each combo.
    const verdict = (set: ScoredSeedCombo[], commander: string, gc: Set<string>) =>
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
        gc,
        [commander]
      ).bracket;
    let wouldExceed = 0;
    for (const commander of ALL) {
      const combos = combosOf(commander, true);
      const gc = new Set(combos.flatMap(namesOf).filter((n) => n !== commander));
      const args = input(commander, {
        combos,
        targetBracket: 3,
        comboCount: 2,
        gameChangerNames: gc,
      });
      const naive = scoreSeedCombos(args).slice(0, comboSeedSliceCount(2, 99));
      if (verdict(naive, commander, gc) > 3) wouldExceed++;
      const chosen = selectSeedCombos(args);
      if (naive.length > 0) expect(chosen.length).toBeGreaterThan(0);
      expect(verdict(chosen, commander, gc)).toBeLessThanOrEqual(3);
    }
    expect(wouldExceed).toBeGreaterThan(0);
  });
});

// E1142 suspect 9: the report says when the target bracket held the combo
// setting back, so a Bracket 2 ask with combos on is not left guessing.
describe('seedsHeldForBracket', () => {
  it('counts the seeds Bracket 1-2 kept out, and none with no target', () => {
    for (const commander of ALL) {
      const combos = combosOf(commander, true);
      const open = selectSeedCombos(input(commander, { combos })).length;
      expect(seedsHeldForBracket(input(commander, { combos }))).toBe(0);
      for (const targetBracket of [1, 2] as const)
        expect(seedsHeldForBracket(input(commander, { combos, targetBracket }))).toBe(open);
    }
  });

  it('at Bracket 3 counts only the combos the bracket refused', () => {
    const combos = combosOf(YURIKO, true);
    const args = input(YURIKO, { combos, targetBracket: 3, comboCount: 2 });
    const open = selectSeedCombos({ ...args, targetBracket: 'all' });
    expect(hasPair(open, "Thassa's Oracle", 'Demonic Consultation')).toBe(true);
    const kept = new Set(selectSeedCombos(args).map((s) => s.combo.comboId));
    const refused = open.filter((s) => !kept.has(s.combo.comboId)).length;
    expect(refused).toBeGreaterThan(0);
    expect(seedsHeldForBracket(args)).toBe(refused);
    expect(seedsHeldForBracket({ ...args, targetBracket: 4 })).toBe(0);
  });
});
