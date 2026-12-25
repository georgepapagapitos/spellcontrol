import { describe, it, expect } from 'vitest';
import { buildCoachChanges } from './coach-changes';
import { planUpgrades, type LandChange } from './upgrade-plan';
import { buildUpgradePlanTools } from './upgrade-plan-tools';
import {
  computeLandUpgrades,
  createLandWorth,
} from '@/deck-builder/services/deckBuilder/landUpgrades';
import type { ScryfallCard } from '@/deck-builder/types';

// The plan bought Mana Confluence ($40) for a Mountain: the land scale read it
// +56 over a basic whatever the deck was, and no cheaper land was looked at.
// Real oracle text throughout.

function card(name: string, type_line: string, oracle_text: string, extra = {}): ScryfallCard {
  return {
    name,
    type_line,
    oracle_text,
    color_identity: [],
    cmc: 0,
    ...extra,
  } as unknown as ScryfallCard;
}
const confluence = card('Mana Confluence', 'Land', '{T}, Pay 1 life: Add one mana of any color.', {
  produced_mana: ['W', 'U', 'B', 'R', 'G'],
});
const dragonskull = card(
  'Dragonskull Summit',
  'Land',
  'This land enters tapped unless you control a Swamp or a Mountain.\n{T}: Add {B} or {R}.',
  { produced_mana: ['B', 'R'], color_identity: ['B', 'R'] }
);
const mountain = card('Mountain', 'Basic Land — Mountain', '({T}: Add {R}.)', {
  produced_mana: ['R'],
  color_identity: ['R'],
});
const spell = (name: string, mana_cost: string) =>
  card(name, 'Instant', 'Draw a card.', { mana_cost, cmc: 2 });
const commander = (identity: string[]) =>
  card('Commander', 'Legendary Creature — Human', '', {
    color_identity: identity,
    mana_cost: identity.map((c) => `{${c}}`).join(''),
  });

const PRICES: Record<string, number> = { 'mana confluence': 40, 'dragonskull summit': 1 };

/** The path the deck page takes: land engine → Coach list → plan. */
function plan(identity: string[], pool: ScryfallCard[], budget: number, prices = PRICES) {
  const general = commander(identity);
  const deck = [
    ...identity.flatMap((c, i) => [spell(`A${i}`, `{1}{${c}}`), spell(`B${i}`, `{${c}}{${c}}`)]),
    mountain,
    mountain,
  ];
  const landUpgrades = computeLandUpgrades(deck, new Set(identity), pool);
  const moves = buildCoachChanges(
    { gaps: [], synergy: [], substitutes: [], landUpgrades },
    () => 'unowned',
    new Set(deck.map((c) => c.name.toLowerCase()))
  );
  const tools = buildUpgradePlanTools({
    deckCards: deck,
    commanderNames: [general.name],
    commanders: [general],
    combos: null,
    roleCounts: {},
    estimate: 2,
    stated: null,
  });
  const result = planUpgrades(
    {
      moves,
      cuts: tools.weakestCuts,
      roleCounts: {},
      roleTargets: {},
      openSlots: 0,
      priceOf: (n) => prices[n.toLowerCase()] ?? null,
      raisesBracket: () => false,
      isGameChanger: () => false,
      gameChangerRoom: Infinity,
      ceiling: 5,
      basics: tools.basics,
      fetchers: tools.fetchers,
      landWorth: tools.landWorth,
    },
    { budget, goal: 'any', ownedFree: true }
  );
  return { moves, result, picks: result.picks.map((p) => `${p.change.name} > ${p.cutName}`) };
}

describe('the plan weighs a dear land against a much cheaper one', () => {
  it('the engine still shows one land per cut, and carries the others unseen', () => {
    const { moves } = plan(['B', 'R'], [confluence, dragonskull], 50);
    const lands = moves.filter((m) => m.lane === 'lands') as LandChange[];
    expect(lands.map((m) => m.name)).toEqual(['Mana Confluence']);
    expect(lands[0].landOptions?.map((m) => m.name)).toEqual(['Dragonskull Summit']);
  });

  it.each([50, 200, 500])('two colors, $%i: the one-dollar dual, the rest unspent', (budget) => {
    const { picks, result } = plan(['B', 'R'], [confluence, dragonskull], budget);
    expect(picks).toEqual(['Dragonskull Summit > Mountain']);
    expect(result.spent).toBe(1);
  });

  it('five colors with a large budget still buys it', () => {
    const { picks } = plan(['W', 'U', 'B', 'R', 'G'], [confluence, dragonskull], 500);
    expect(picks).toEqual(['Mana Confluence > Mountain']);
  });

  it('five colors with a small budget takes the cheap dual', () => {
    const { picks } = plan(['W', 'U', 'B', 'R', 'G'], [confluence, dragonskull], 50);
    expect(picks).toEqual(['Dragonskull Summit > Mountain']);
  });

  it('buys a modestly priced land when nothing cheaper could take the slot', () => {
    const { picks } = plan(['B', 'R'], [dragonskull], 50, { 'dragonskull summit': 6 });
    expect(picks).toEqual(['Dragonskull Summit > Mountain']);
  });

  it('ends when the budget cannot reach either of two cheap lands', () => {
    const tainted = card(
      'Sulfurous Springs',
      'Land',
      '{T}: Add {C}.\n{T}: Add {B} or {R}. This land deals 1 damage to you.',
      {
        produced_mana: ['C', 'B', 'R'],
        color_identity: ['B', 'R'],
      }
    );
    const { picks } = plan(['B', 'R'], [tainted, dragonskull], 0, {
      'dragonskull summit': 1,
      'sulfurous springs': 1,
    });
    expect(picks).toEqual([]);
  });

  it('offers nothing in one color, where it is a Mountain that costs life', () => {
    expect(plan(['R'], [confluence], 500).picks).toEqual([]);
  });
});

describe('createLandWorth', () => {
  const br = new Set(['B', 'R']);
  const pips = [spell('X', '{B}'), spell('Y', '{R}')];

  it('does not judge a land whose value is not its mana', () => {
    const coffers = card('Cabal Coffers', 'Land', '{2}, {T}: Add {B} for each Swamp you control.');
    expect(createLandWorth(pips, br)(coffers)).toBeNull();
  });

  it('judges a pain trigger as a cost, not a second job', () => {
    const brass = card(
      'City of Brass',
      'Land',
      'Whenever City of Brass becomes tapped, it deals 1 damage to you.\n{T}: Add one mana of any color.',
      { produced_mana: ['W', 'U', 'B', 'R', 'G'] }
    );
    expect(createLandWorth(pips, br)(brass)).toBeGreaterThan(0);
  });

  it('a basic is worth more in a deck that counts its type', () => {
    const gauntlet = card(
      'Extraplanar Lens',
      'Artifact',
      'Add one mana for each Mountain you control.'
    );
    const plain = createLandWorth(pips, br)(mountain)!;
    expect(createLandWorth([...pips, gauntlet], br)(mountain)!).toBeGreaterThan(plain);
  });

  it('reads mana borrowed from your other lands as there half the time', () => {
    const pool = card(
      'Reflecting Pool',
      'Land',
      '{T}: Add one mana of any type that a land you control could produce.',
      { produced_mana: ['W', 'U', 'B', 'R', 'G'] }
    );
    const worth = createLandWorth(pips, br);
    expect(worth(pool)!).toBeLessThan(worth(dragonskull)!);
  });

  it("weighs the commander's pips three times over", () => {
    const general = card('General', 'Legendary Creature — Human', '', {
      color_identity: ['B', 'R'],
      mana_cost: '{R}{R}{R}',
    });
    // Pips: one each to start, one from each spell, nine from the commander.
    expect(createLandWorth(pips, br, [general])(mountain)).toBeCloseTo((60 * 11) / 13);
  });

  it('reads a fetch by the lands it can find in this deck', () => {
    const delta = card(
      'Polluted Delta',
      'Land',
      '{T}, Pay 1 life, Sacrifice this land: Search your library for an Island or Swamp card, put it onto the battlefield, then shuffle.'
    );
    const wub = new Set(['W', 'U', 'B']);
    const spells = [spell('W', '{W}'), spell('U', '{U}'), spell('B', '{B}')];
    const island = card('Island', 'Basic Land — Island', '({T}: Add {U}.)', {
      produced_mana: ['U'],
    });
    const swamp = card('Swamp', 'Basic Land — Swamp', '({T}: Add {B}.)', {
      produced_mana: ['B'],
    });
    const triome = card(
      "Raffine's Tower",
      'Land — Plains Island Swamp',
      'This land enters tapped.\n{T}: Add {W}, {U}, or {B}.',
      { produced_mana: ['W', 'U', 'B'] }
    );
    const shrine = card('Godless Shrine', 'Land — Plains Swamp', '{T}: Add {W} or {B}.', {
      produced_mana: ['W', 'B'],
    });
    const basics = createLandWorth([...spells, island, island, swamp, swamp], wub)(delta)!;
    const duals = createLandWorth([...spells, island, swamp, triome, shrine], wub)(delta)!;
    expect(duals).toBeGreaterThan(basics + 15);
    // One target is worth less than several.
    expect(createLandWorth([...spells, island], wub)(delta)!).toBeLessThan(
      createLandWorth([...spells, island, island, island, island], wub)(delta)!
    );
  });

  it('gives a nonbasic nothing beside Back to Basics, so no cheap one goes in', () => {
    const b2b = card(
      'Back to Basics',
      'Enchantment',
      "Nonbasic lands don't untap during their controllers' untap steps."
    );
    expect(createLandWorth([...pips, b2b], br)(dragonskull)).toBe(0);
    expect(createLandWorth([...pips, b2b], br)(mountain)!).toBeGreaterThan(0);
  });

  it("beside the deck's own Blood Moon a nonbasic is one red source", () => {
    const moon = card('Blood Moon', 'Enchantment', 'Nonbasic lands are Mountains.');
    const worth = createLandWorth([...pips, moon], br);
    expect(worth(confluence)!).toBeLessThanOrEqual(worth(mountain)!);
  });
});
