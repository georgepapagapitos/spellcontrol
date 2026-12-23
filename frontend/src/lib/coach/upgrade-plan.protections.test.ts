// The upgrade plan cut by play rate alone: Sylvan Library, a cEDH list's Mystic
// Remora, all four of Grand Arbiter's high-lift cards. It reads the Coach's one
// protection set now, and a card with no play rate is unknown, not weak.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { setCardFactsSnapshot } from '@/deck-builder/services/cardFacts';
import {
  COACH_CARDS,
  coachCardFactsSnapshot,
} from '@/deck-builder/services/deckBuilder/__fixtures__/coach-cards.fixtures';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';
import { createCoachProtections } from './coach-protections';
import type { Change } from './deck-change';
import { planUpgrades } from './upgrade-plan';
import { buildUpgradePlanTools } from './upgrade-plan-tools';

beforeAll(() => setCardFactsSnapshot(coachCardFactsSnapshot()));
afterAll(() => setCardFactsSnapshot(null));

const deck = Object.values(COACH_CARDS) as unknown as ScryfallCard[];
const commanders = deck.filter((c) => /Legendary Creature/.test(c.type_line ?? ''));
const isLand = (c: ScryfallCard) => /\bLand\b/.test(c.type_line ?? '');

/** Play-rate readings of the same deck: all weak, all unknown, and a spread. */
const RATES: Record<string, (i: number) => number | undefined> = {
  'every card barely played': () => 3,
  'nothing on the page': () => 0,
  'nothing read yet': () => undefined,
  'a spread': (i) => [0, 2, 12, 34, 41, 80][i % 6],
};

const incoming = deck.map((_, i): Change => ({
  id: `add:${i}`,
  type: 'add',
  lane: 'fill-gaps',
  name: `Incoming ${i}`,
  ownership: 'owned',
  inclusion: 90,
  typeLine: i % 3 === 0 ? 'Land' : 'Creature',
}));

describe('the upgrade plan over the Coach protections', () => {
  for (const [reading, rate] of Object.entries(RATES)) {
    for (const commander of [...commanders.slice(0, 3), undefined]) {
      it(`takes no protected card and no unknown one: ${reading}, ${commander?.name ?? 'no commander'}`, () => {
        const cardInclusionMap = Object.fromEntries(
          deck.flatMap((c, i) => (rate(i) === undefined ? [] : [[c.name, rate(i)!]]))
        );
        const tools = buildUpgradePlanTools({
          deckCards: deck,
          commanders: commander ? [commander] : [],
          commanderNames: commander ? [commander.name] : [],
          combos: null,
          roleCounts: {},
          estimate: 2,
          stated: null,
          cardInclusionMap,
        });
        const plan = planUpgrades(
          {
            moves: incoming,
            cuts: tools.weakestCuts,
            protects: tools.protects,
            roleCounts: {},
            roleTargets: {},
            openSlots: 0,
            priceOf: () => 0,
            raisesBracket: () => false,
            isGameChanger: () => false,
            gameChangerRoom: 0,
            ceiling: 5,
          },
          { budget: 0, goal: 'any', ownedFree: true }
        );

        // Read the set here, not through `tools`: the invariant is the point.
        const hold = createCoachProtections({
          commanders: commander ? [commander] : [],
          invested: analyzeDeckSynergy(deck).invested,
          inclusionOf: (n) => cardInclusionMap[n],
        });
        const byName = new Map(deck.map((c) => [c.name, c]));
        for (const p of plan.picks) expect(hold(byName.get(p.cutName!)!), p.cutName!).toBeNull();
        for (const c of tools.weakestCuts) {
          const held = hold(byName.get(c.name)!);
          expect(!held || !!held.exempt, c.name).toBe(true);
          expect(cardInclusionMap[c.name], c.name).toBeGreaterThan(0);
        }
        // Premium cards stay whatever this page says of them.
        const cuts = new Set(plan.picks.map((p) => p.cutName));
        for (const name of ['Path to Exile', 'Demonic Tutor', 'The One Ring', 'Sol Ring']) {
          expect(cuts.has(name), name).toBe(false);
        }
        if (reading === 'every card barely played') {
          expect(plan.picks.length).toBeGreaterThan(5);
          expect(plan.picks.some((p) => isLand(byName.get(p.cutName!)!))).toBe(true);
        }
        if (reading.startsWith('nothing')) expect(tools.weakestCuts).toEqual([]);
      });
    }
  }
});
