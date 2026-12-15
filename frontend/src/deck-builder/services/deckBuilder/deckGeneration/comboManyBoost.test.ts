// E1142 suspect 9: "Many" combos boosted the commander's top combos whatever
// the target bracket, so a Bracket 2 build assembled combos that bracket
// convergence then cut. Real data: four commanders' EDHREC combo lists and
// Spellbook's bracket tags (the comboSeeding.test.ts fixtures).
import { describe, it, expect } from 'vitest';
import type { DetectedCombo, EDHRECCombo, TargetBracket } from '@/deck-builder/types';
import fixture from '../__fixtures__/combo-seeding.fixture.json';
import tagFixture from '../__fixtures__/live-bracket-tags.fixture.json';
import { estimateBracket } from '../bracketEstimator';
import { boostManyCombos, MANY_COMBOS } from './comboManyBoost';
import { comboSeedSliceCount } from './comboSeeding';
import { comboFloorOf } from './comboBracketRule';
import type { GenerationState } from './state';

type FixtureCommander = { combos: EDHRECCombo[] };
const COMMANDERS = fixture.commanders as unknown as Record<string, FixtureCommander>;
const TAGS = tagFixture.tags as Record<string, string | null>;
const ALL = Object.keys(COMMANDERS);

function boost(commander: string, targetBracket: TargetBracket | undefined) {
  const combos = COMMANDERS[commander].combos.map((c) => ({
    ...c,
    bracketTag: TAGS[c.comboId] ?? null,
  }));
  const state = {
    context: { commander: { name: commander }, partnerCommander: null },
    cfg: { comboCountSetting: MANY_COMBOS, targetBracket },
    combos,
    edhrecData: null,
    usedNames: new Set<string>(),
    gameChangerNames: new Set<string>(),
    comboCards: new Map<string, Set<string>>(),
    comboCardNames: new Set<string>(),
    staticComboBoosts: new Map<string, number>(),
  } as unknown as GenerationState;
  const held = boostManyCombos(state, 99, new Set());
  const boosted = combos.filter((c) => state.comboCards.has(c.comboId));
  return { held, boosted, state };
}

const asDetected = (c: EDHRECCombo): DetectedCombo => ({
  comboId: c.comboId,
  cards: c.cards.map((p) => p.name),
  results: c.results,
  isComplete: true,
  missingCards: [],
  deckCount: c.deckCount,
  bracket: c.bracket,
  bracketTag: c.bracketTag,
  cardCount: c.cardCount,
  templatesSatisfied: true,
});

describe('boostManyCombos: the target bracket', () => {
  const slice = comboSeedSliceCount(MANY_COMBOS, 99);

  it('boosts the top combos with no target, and holds none back', () => {
    for (const commander of ALL) {
      const { held, boosted } = boost(commander, undefined);
      expect(held).toEqual([]);
      expect(boosted.length).toBe(Math.min(slice, COMMANDERS[commander].combos.length));
    }
  });

  it('at Bracket 1-2 boosts only combos that add no floor together, and names the rest as held', () => {
    for (const commander of ALL)
      for (const target of [1, 2] as const) {
        const { held, boosted } = boost(commander, target);
        const deck = {
          deckNames: [commander],
          gameChangerNames: new Set<string>(),
          commanderNames: [commander],
        };
        expect(comboFloorOf(deck, boosted)).toBe(0);
        for (const c of boosted) if (c.cardCount <= 2) expect(['E', 'C']).toContain(c.bracketTag);
        const open = boost(commander, undefined).boosted.map((c) => c.comboId);
        const ids = new Set(boosted.map((c) => c.comboId));
        expect(new Set(held)).toEqual(new Set(open.filter((id) => !ids.has(id))));
        expect(held.length).toBeGreaterThan(0);
      }
  });

  it('at Bracket 3 boosts only combos that keep the deck at 3 together', () => {
    let heldSomewhere = 0;
    for (const commander of ALL) {
      const { held, boosted } = boost(commander, 3);
      heldSomewhere += held.length;
      const verdict = estimateBracket(
        [commander, ...boosted.flatMap((c) => c.cards.map((p) => p.name))],
        boosted.map(asDetected),
        NaN,
        undefined,
        undefined,
        new Set(),
        [commander]
      ).bracket;
      expect(verdict).toBeLessThanOrEqual(3);
      for (const c of boosted) expect(c.cardCount <= 2 && c.bracketTag === 'R').toBe(false);
    }
    expect(heldSomewhere).toBeGreaterThan(0);
  });
});
