// The upgrade plan cut by play rate alone: Sylvan Library, a cEDH list's Mystic
// Remora, all four of Grand Arbiter's high-lift cards. It reads the Coach's one
// protection set now, and a card with no play rate is unknown, not weak.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { buildUpgradePlanTools, type UpgradePlanToolsInput } from './upgrade-plan-tools';

// Gap and optimizer adds carry no card: the tools read it from the Scryfall
// cache, stood in for here.
const cached = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/deck-builder/services/scryfall/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/scryfall/client')>()),
  getCachedCard: (name: string) => cached.get(name),
}));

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

describe('the upgrade plan over a held card with a like-for-like exit', () => {
  const tools = (over: Partial<UpgradePlanToolsInput> = {}) =>
    buildUpgradePlanTools({
      deckCards: deck,
      commanders: commanders.slice(0, 1),
      commanderNames: [commanders[0].name],
      combos: null,
      roleCounts: {},
      estimate: 2,
      stated: null,
      ...over,
    });
  // Held, but only until a card doing the same job comes in.
  const soft = () => {
    const hold = createCoachProtections({
      commanders: commanders.slice(0, 1),
      invested: analyzeDeckSynergy(deck).invested,
      inclusionOf: () => undefined,
    });
    const found = deck.filter((c) => !isLand(c) && !commanders.includes(c) && hold(c)?.exempt);
    expect(found.length).toBeGreaterThan(0);
    return found;
  };
  const bare = (name: string): Change => ({
    id: `add:${name}`,
    type: 'add',
    lane: 'fill-gaps',
    name,
    ownership: 'owned',
    inclusion: 90,
  });

  it('lets it leave for an add that does its job, when the add carries no card', () => {
    for (const cut of soft()) {
      const twin = `Twin of ${cut.name}`;
      cached.set(twin, { ...cut, id: twin, name: twin });
      expect(tools().protects(bare(twin), cut.name), cut.name).toBe(false);
      const plan = planUpgrades(
        {
          moves: [bare(twin)],
          cuts: [{ id: 'c', type: 'cut', lane: 'upgrade', name: cut.name, inclusion: 3 }],
          protects: tools().protects,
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
      expect(plan.picks.map((p) => p.cutName)).toEqual([cut.name]);
    }
  });

  it('never lets the like-for-like exit open a locked or must-include card', () => {
    for (const cut of soft()) {
      const twin = `Twin of ${cut.name}`;
      cached.set(twin, { ...cut, id: twin, name: twin });
      const locked = tools({ kept: new Set([cut.name]), cardInclusionMap: { [cut.name]: 3 } });
      expect(locked.protects(bare(twin), cut.name), cut.name).toBe(true);
      expect(locked.weakestCuts).toEqual([]);
      // Offered by every list: a paired swap, and the plan's own cut pool.
      const plan = planUpgrades(
        {
          moves: [{ ...bare(twin), type: 'swap', inName: cut.name }],
          cuts: [{ id: 'c', type: 'cut', lane: 'upgrade', name: cut.name, inclusion: 3 }],
          protects: locked.protects,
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
      expect(plan.picks).toEqual([]);
    }
  });

  it('keeps it against an add that does another job, or one not in the cache', () => {
    cached.set('Blank', { id: 'b', name: 'Blank', type_line: 'Artifact', oracle_text: '' });
    for (const cut of soft()) {
      expect(tools().protects(bare('Blank'), cut.name), cut.name).toBe(true);
      expect(tools().protects(bare('Never Looked Up'), cut.name), cut.name).toBe(true);
    }
  });

  it('does not hold a card Coach already flags under the missing-staple floor', () => {
    const held = deck.find(
      (c) =>
        !isLand(c) &&
        tools({
          gaps: [{ name: 'Missing', inclusion: 10 }],
          cardInclusionMap: { [c.name]: 20 },
        }).protects(bare('Blank'), c.name) &&
        !tools({ cardInclusionMap: { [c.name]: 20 } }).protects(bare('Blank'), c.name)
    )!;
    expect(held).toBeDefined();
    const flagged = tools({
      gaps: [{ name: 'Missing', inclusion: 10 }],
      cardInclusionMap: { [held.name]: 20 },
      flagged: [{ name: held.name }],
    });
    expect(flagged.protects(bare('Blank'), held.name)).toBe(false);
  });
});
