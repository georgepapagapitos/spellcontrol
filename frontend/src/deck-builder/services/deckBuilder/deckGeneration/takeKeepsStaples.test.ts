// E1116: the take keeps its staples, undoing only what the take caused, and its
// report line says what it moved.
import { describe, it, expect, vi } from 'vitest';
import type { CoherenceRepair, ScryfallCard } from '@/deck-builder/types';

const ROLES: Record<string, string> = { Counterspell: 'removal', 'Swords Again': 'removal' };
vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/tagger/client')>()),
  getCardRole: (name: string) => ROLES[name] ?? null,
  validateCardRole: (card: ScryfallCard) => ROLES[card.name] ?? null,
  isExtraTurn: (name: string) => name.startsWith('Extra Turn'),
}));

import {
  TAKE_FEW_PICKS,
  TAKE_NO_PAGE,
  takeKeepsStaples,
  takeResult,
  type TakeKeepOptions,
} from './takeKeepsStaples';
import type { GenerationState } from './state';
import { BracketGuard, type BracketCeilings } from '../bracketGuard';

const OPEN: BracketCeilings = {
  gameChangers: Infinity,
  massLandDenial: Infinity,
  extraTurns: Infinity,
  stax: Infinity,
};

function card(name: string, type: string, usd: string, over: Partial<ScryfallCard> = {}) {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    type_line: type,
    oracle_text: '',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: { usd },
    legalities: { commander: 'legal' },
    ...over,
  } as ScryfallCard;
}

// The original case: an 88% sorcery at $7.00 the budget pace priced out at $6.99.
const STAPLE = card('Sorcery_3', 'Sorcery', '7.00');
const POOL = new Map(
  [
    STAPLE,
    card('Staple Creature', 'Creature — Goblin', '2.00'),
    card('Old Cheap Sorcery', 'Sorcery', '0.50'),
    card('Old Creature', 'Creature — Goblin', '5.00'),
  ].map((c) => [c.name, c])
);

interface Setup {
  /** The take's deck, nonland. */
  deck: ScryfallCard[];
  /** The last build's nonland picks. */
  lastBuild?: string[];
  staples?: string[];
  demoted?: string[];
  budget?: number | null;
  roleCounts?: Record<string, number>;
  roleTargets?: Record<string, number>;
  combos?: { cards: { name: string }[] }[];
  must?: string[];
  cfg?: Record<string, unknown>;
}

function state({
  deck,
  lastBuild = ['Sorcery_3', 'Old Creature', 'Old Cheap Sorcery'],
  staples = ['Sorcery_3'],
  demoted = ['Old Cheap Sorcery'],
  budget = null,
  roleCounts = {},
  roleTargets,
  combos = [],
  must = [],
  cfg = {},
}: Setup): GenerationState {
  return {
    context: {
      commander: card('Krenko, Mob Boss', 'Legendary Creature — Goblin', '1.00'),
      partnerCommander: null,
      colorIdentity: ['R'],
      customization: {
        mustIncludeCards: must,
        tempMustIncludeCards: [],
        tempDemotedCards: lastBuild,
      },
    },
    cfg: {
      format: 99,
      mtgFormat: 'commander',
      maxCardPrice: null,
      maxRarity: null,
      maxCmc: null,
      arenaOnly: false,
      deckBudget: budget,
      currency: 'USD',
      ignoreOwnedBudget: false,
      ignoreOwnedRarity: false,
      collectionStrategy: 'full',
      maxGameChangers: 3,
      ...cfg,
    },
    edhrecData: { cardlists: { allNonLand: [] } },
    usedNames: new Set(deck.map((c) => c.name)),
    bannedCards: new Set<string>(),
    categories: {
      lands: [card('Mountain', 'Basic Land — Mountain', '0.10')],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: [...deck],
      utility: [],
    },
    currentRoleCounts: { ramp: 0, removal: 0, boardwipe: 0, cardDraw: 0, ...roleCounts },
    roleTargets: roleTargets ?? null,
    mustIncludeNames: [],
    mustIncludeSources: new Map(),
    comboCardNames: new Set<string>(),
    combos,
    gameChangerNames: new Set<string>(),
    gameChangerCount: { value: 0 },
    takeDemoted: new Set(demoted),
    takeOwn: demoted,
    takeStaples: staples,
    takeCauses: new Map(),
  } as unknown as GenerationState;
}

const opts = (over: Partial<TakeKeepOptions> = {}): TakeKeepOptions => ({
  cards: POOL,
  recorded: [],
  ...over,
});
const names = (s: GenerationState) =>
  Object.values(s.categories)
    .flat()
    .map((c) => c.name)
    .sort();
const lands = (s: GenerationState) => s.categories.lands.length;

describe('takeKeepsStaples (E1116)', () => {
  it('puts back a staple the budget pace priced out at pick time ($7.00 at $6.99)', async () => {
    const s = state({
      deck: [card('New Sorcery', 'Sorcery', '3.00'), card('Old Creature', 'Creature', '5.00')],
      budget: 20,
    });
    const repairs = await takeKeepsStaples(s, opts());
    expect(repairs).toEqual([
      {
        cut: 'New Sorcery',
        added: 'Sorcery_3',
        reason:
          "Kept Sorcery_3 from the last build: a staple of this commander's page. Another take only swaps flexible picks.",
      },
    ]);
    expect(names(s)).toContain('Sorcery_3');
    expect(lands(s)).toBe(1);
  });

  it('gives back a demoted card for a pricier replacement when the staple puts the deck over', async () => {
    const s = state({
      deck: [
        card('New Sorcery', 'Sorcery', '3.00'),
        card('New Pricey Sorcery', 'Sorcery', '6.00'),
        card('Old Creature', 'Creature', '5.00'),
      ],
      budget: 15,
    });
    const repairs = await takeKeepsStaples(s, opts());
    expect(repairs.map((r) => [r.cut, r.added])).toEqual([
      ['New Pricey Sorcery', 'Sorcery_3'],
      ['New Sorcery', 'Old Cheap Sorcery'],
    ]);
    expect(repairs[1].reason).toBe(
      'Brought Old Cheap Sorcery back from the last build to stay within your $15 budget.'
    );
    expect(names(s)).toEqual(['Mountain', 'Old Cheap Sorcery', 'Old Creature', 'Sorcery_3']);
  });

  it('rolls the restore back when the give-back cannot reach the budget, and says so', async () => {
    const deck = [card('New Sorcery', 'Sorcery', '3.00'), card('Old Creature', 'Creature', '5.00')];
    const s = state({ deck, budget: 9, demoted: [] });
    const before = names(s);
    expect(await takeKeepsStaples(s, opts())).toEqual([]);
    expect(names(s)).toEqual(before);
    expect([...s.usedNames].sort()).toEqual(['New Sorcery', 'Old Creature']);
    expect(s.takeNote).toContain('Sorcery_3 stayed out: no room for it in your $9 budget.');
  });

  it('never puts the deck over a budget it was within, nor further over one it was not', async () => {
    const deck = [card('New Sorcery', 'Sorcery', '3.00'), card('Old Creature', 'Creature', '5.00')];
    const within = state({ deck, budget: 8, demoted: [] });
    await takeKeepsStaples(within, opts());
    expect(names(within)).not.toContain('Sorcery_3');
    // Already $3 over a $5 budget: the restore would add $4 more.
    const over = state({ deck, budget: 5, demoted: [] });
    await takeKeepsStaples(over, opts());
    expect(names(over)).not.toContain('Sorcery_3');
  });

  it('leaves a staple a recorded pass cut: a lowered budget, then a take', async () => {
    // The last resort cut the staple to fit the lower budget, and its line says so.
    const recorded: CoherenceRepair[] = [
      { cut: 'Sorcery_3', added: 'Old Cheap Sorcery', reason: 'Saves $6.50: similar card type' },
    ];
    const s = state({
      deck: [card('New Sorcery', 'Sorcery', '3.00'), card('Old Cheap Sorcery', 'Sorcery', '0.50')],
      budget: 4,
    });
    expect(await takeKeepsStaples(s, opts({ recorded: [recorded] }))).toEqual([]);
    expect(names(s)).not.toContain('Sorcery_3');
    // The take's line does not claim the staple, and does not contradict the swap.
    expect(s.takeNote).not.toMatch(/Sorcery_3/);
  });

  it("never makes room with a card that holds a role floor: a creature staple won't cut the only counterspell", async () => {
    const s = state({
      deck: [card('Counterspell', 'Instant', '1.00'), card('Old Creature', 'Creature', '5.00')],
      lastBuild: ['Staple Creature', 'Old Creature'],
      staples: ['Staple Creature'],
      demoted: [],
      roleCounts: { removal: 1 },
      roleTargets: { ramp: 0, removal: 1, boardwipe: 0, cardDraw: 0 },
    });
    expect(await takeKeepsStaples(s, opts())).toEqual([]);
    expect(names(s)).toContain('Counterspell');
    expect(s.takeNote).toContain(
      'Staple Creature stayed out: no new pick could give up a slot for it.'
    );
  });

  it('crosses card types only when no replacement of its own type can make room', async () => {
    const deck = [
      card('New Enchantment', 'Enchantment', '9.00'),
      card('New Creature', 'Creature — Goblin', '1.00'),
      card('Old Creature', 'Creature', '5.00'),
    ];
    const s = state({
      deck,
      lastBuild: ['Staple Creature', 'Old Creature'],
      staples: ['Staple Creature'],
      demoted: [],
    });
    // Same type wins over the pricier enchantment.
    expect((await takeKeepsStaples(s, opts()))[0].cut).toBe('New Creature');
    const crossed = state({
      deck: [
        card('New Enchantment', 'Enchantment', '9.00'),
        card('Old Creature', 'Creature', '5.00'),
      ],
      lastBuild: ['Staple Creature', 'Old Creature'],
      staples: ['Staple Creature'],
      demoted: [],
    });
    expect((await takeKeepsStaples(crossed, opts()))[0].cut).toBe('New Enchantment');
  });

  it('never makes room with a last-build card, a must-include or a piece of a whole combo', async () => {
    const deck = [
      card('Old Creature', 'Creature', '5.00'),
      card('Locked Sorcery', 'Sorcery', '4.00'),
      card('Combo Sorcery', 'Sorcery', '4.00'),
      card('Combo Partner', 'Sorcery', '4.00'),
    ];
    const s = state({
      deck,
      lastBuild: ['Sorcery_3', 'Old Creature', 'Combo Partner'],
      must: ['Locked Sorcery'],
      combos: [{ cards: [{ name: 'Combo Sorcery' }, { name: 'Combo Partner' }] }],
      demoted: [],
    });
    expect(await takeKeepsStaples(s, opts())).toEqual([]);
    expect(s.takeNote).toContain('Sorcery_3 stayed out: no new pick could give up a slot for it.');
  });

  it.each<[string, Partial<Setup>, Partial<TakeKeepOptions>]>([
    ['missing from the picker lookup (query or preferred set)', {}, { cards: new Map() }],
    ['banned', {}, {}],
    [
      'off color',
      {},
      {
        cards: new Map([
          ['Sorcery_3', card('Sorcery_3', 'Sorcery', '7.00', { color_identity: ['U'] })],
        ]),
      },
    ],
    [
      'over the bracket ceiling',
      {},
      { bracketGuard: new BracketGuard({ ...OPEN, gameChangers: 0 }, new Set(['Sorcery_3'])) },
    ],
    ['held back by the synergy dependency gate', {}, { cardAllowed: () => false }],
    ['salt-blocked', {}, { isSaltBlocked: () => true }],
    ['over the card price cap', { cfg: { maxCardPrice: 5 } }, {}],
    ['not owned in an owned-only build', {}, {}],
  ])('refuses a staple that is %s', async (label, setup, over) => {
    const s = state({ deck: [card('New Sorcery', 'Sorcery', '3.00')], ...setup });
    if (label === 'banned') s.bannedCards.add('Sorcery_3');
    if (label.startsWith('not owned')) s.context.collectionNames = new Set(['New Sorcery']);
    expect(await takeKeepsStaples(s, opts(over))).toEqual([]);
    expect(names(s)).not.toContain('Sorcery_3');
    expect(s.takeNote).toContain('Sorcery_3 stayed out under these settings.');
  });

  it('refuses a Game Changer staple once the limit is reached', async () => {
    const s = state({
      deck: [card('New Sorcery', 'Sorcery', '3.00')],
      cfg: { maxGameChangers: 0 },
    });
    s.gameChangerNames.add('Sorcery_3');
    expect(await takeKeepsStaples(s, opts())).toEqual([]);
  });

  it('reports the swap count, the picks that gave up their slots and why, and few fresh picks', async () => {
    const s = state({
      deck: [card('Sorcery_3', 'Sorcery', '7.00'), card('New Sorcery', 'Sorcery', '3.00')],
      lastBuild: ['Sorcery_3', 'Old Creature', 'Old Cheap Sorcery'],
    });
    s.takeCauses.set('Old Creature', 'curve');
    await takeKeepsStaples(s, opts());
    expect(s.takeNote).toBe(
      "Another take swapped 2 of the last build's 3 picks. Old Creature gave up its slot: the new picks filled its mana value. Few fresh picks are left for this commander at these settings."
    );
    expect(TAKE_FEW_PICKS).toBe(15);
  });

  it('names each recorded cause, and never a pick that left with none', async () => {
    const old = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const s = state({ deck: [], lastBuild: old, staples: [], demoted: [] });
    s.takeCauses.set('A', 'curve');
    s.takeCauses.set('B', 'curve');
    s.takeCauses.set('C', 'role');
    s.takeCauses.set('D', 'full');
    s.takeCauses.set('E', 'budget');
    s.takeCauses.set('F', 'bracket');
    await takeKeepsStaples(s, opts());
    expect(s.takeNote).toBe(
      "Another take swapped 7 of the last build's 7 picks. " +
        'A and B gave up their slots: the new picks filled their mana values. ' +
        'C gave up its slot: the new picks filled its role. ' +
        'D gave up its slot: the new picks filled its card type. ' +
        'E gave up its slot: the new picks spent the budget it needed. ' +
        "F gave up its slot: the new picks reached your bracket's limits. " +
        'Few fresh picks are left for this commander at these settings.'
    );
  });

  it('says the budget held the take back when the give-back is what leaves few fresh picks', async () => {
    // 14 picks left and one card given back: without the budget, 15 would have moved.
    const old = Array.from({ length: 14 }, (_, i) => `Old ${i}`);
    const s = state({
      deck: [
        card('New Sorcery', 'Sorcery', '3.00'),
        card('New Pricey Sorcery', 'Sorcery', '6.00'),
        card('Old Creature', 'Creature', '5.00'),
      ],
      lastBuild: ['Sorcery_3', 'Old Creature', 'Old Cheap Sorcery', ...old],
      demoted: ['Old Cheap Sorcery', ...old],
      budget: 15,
    });
    await takeKeepsStaples(s, opts());
    expect(s.takeNote).toBe(
      "Another take swapped 14 of the last build's 17 picks. Your $15 budget held back 1 new pick."
    );
  });

  it('never says "stay within" a budget the deck was already over', async () => {
    // $1.10 over a $13 budget before the restore (the Mountain counts); the give-back keeps it from going further over.
    const s = state({
      deck: [
        card('New Sorcery', 'Sorcery', '3.00'),
        card('New Pricey Sorcery', 'Sorcery', '6.00'),
        card('Old Creature', 'Creature', '5.00'),
      ],
      budget: 13,
    });
    const repairs = await takeKeepsStaples(s, opts());
    expect(repairs[1].reason).toBe(
      'Brought Old Cheap Sorcery back from the last build to keep the deck from going further over your $13 budget.'
    );
    const stuck = state({
      deck: [card('New Sorcery', 'Sorcery', '3.00'), card('Old Creature', 'Creature', '5.00')],
      budget: 5,
      demoted: [],
    });
    await takeKeepsStaples(stuck, opts());
    expect(stuck.takeNote).toContain(
      'Sorcery_3 stayed out: the deck is already over your $5 budget.'
    );
  });

  it('says the take could not vary the picks when there is no commander page', async () => {
    const s = state({ deck: [card('New Sorcery', 'Sorcery', '3.00')] });
    (s as { edhrecData: null }).edhrecData = null;
    expect(await takeKeepsStaples(s, opts())).toEqual([]);
    expect(s.takeNote).toBe(TAKE_NO_PAGE);
    expect(TAKE_NO_PAGE).toBe(
      'Another take could not vary the picks: this commander has no EDHREC page to rank them against.'
    );
  });

  it('records each restore with the bracket guard: two extra-turn staples, room for one', async () => {
    const guard = new BracketGuard({ ...OPEN, extraTurns: 1 }, new Set());
    const pool = new Map(
      ['Extra Turn A', 'Extra Turn B'].map((n) => [n, card(n, 'Sorcery', '1.00')] as const)
    );
    const s = state({
      deck: [card('New Sorcery', 'Sorcery', '1.00'), card('New Sorcery 2', 'Sorcery', '1.00')],
      lastBuild: ['Extra Turn A', 'Extra Turn B'],
      staples: ['Extra Turn A', 'Extra Turn B'],
      demoted: [],
    });
    const repairs = await takeKeepsStaples(s, opts({ cards: pool, bracketGuard: guard }));
    expect(repairs.map((r) => r.added)).toEqual(['Extra Turn A']);
    expect(s.takeNote).toContain('Extra Turn B stayed out under these settings.');
    // Recorded as a pick is: the running count holds the restore.
    expect(guard.exceedsCeiling('Extra Turn C')).toBe(true);
  });

  it('refuses a staple whose lookup answers with another card', async () => {
    const s = state({ deck: [card('New Sorcery', 'Sorcery', '3.00')] });
    const forest = card('Forest', 'Basic Land — Forest', '0.10');
    expect(await takeKeepsStaples(s, opts({ cards: new Map([['Sorcery_3', forest]]) }))).toEqual(
      []
    );
    expect(s.takeNote).toContain('Sorcery_3 stayed out under these settings.');
  });

  it("leaves a staple the land squeeze cut: that pass's line names it", async () => {
    const s = state({ deck: [card('New Sorcery', 'Sorcery', '3.00')] });
    expect(await takeKeepsStaples(s, opts({ reportedCuts: ['Sorcery_3'] }))).toEqual([]);
    expect(s.takeNote).not.toMatch(/Sorcery_3/);
  });

  it("never takes a card type below its plan to cross types: a tribal deck's creatures", async () => {
    const deck = () => [
      card('New Creature', 'Creature — Goblin', '1.00'),
      card('Old Creature', 'Creature — Goblin', '5.00'),
    ];
    const at = state({ deck: deck(), demoted: [] });
    expect(await takeKeepsStaples(at, opts({ typeTargets: { creature: 2 } }))).toEqual([]);
    expect(at.takeNote).toContain('Sorcery_3 stayed out: no new pick could give up a slot for it.');
    const above = state({ deck: deck(), demoted: [] });
    const repairs = await takeKeepsStaples(above, opts({ typeTargets: { creature: 1 } }));
    expect(repairs.map((r) => r.cut)).toEqual(['New Creature']);
  });

  it('adds no take fields to a deck built without one', () => {
    const s = state({ deck: [], lastBuild: [] });
    (s as { takeOwn: string[] }).takeOwn = [];
    expect(Object.keys(takeResult(s))).toEqual([]);
    s.takeNote = 'x';
    expect(takeResult(s)).toEqual({ takeNote: 'x' });
  });

  it('drops the few-picks line from 15 swapped picks up', async () => {
    const old = Array.from({ length: 15 }, (_, i) => `Old ${i}`);
    const s = state({ deck: [], lastBuild: old, staples: [], demoted: old });
    await takeKeepsStaples(s, opts());
    expect(s.takeNote).toBe("Another take swapped 15 of the last build's 15 picks.");
  });

  describe('the land base', () => {
    const UTILITY = card('Utility Land 26', 'Land', '2.00', { color_identity: ['R'] });
    const getLand = async (name: string) => (name === UTILITY.name ? UTILITY : null);
    const withLands = (budget: number | null, basics = 2, lastLands = [UTILITY.name]) => {
      const s = state({
        deck: [card('Sorcery_3', 'Sorcery', '7.00'), card('New Sorcery', 'Sorcery', '3.00')],
        budget,
      });
      s.categories.lands = Array.from({ length: basics }, () =>
        card('Mountain', 'Basic Land — Mountain', '0.10')
      );
      (s.context.customization as { tempTakeLands?: string[] }).tempTakeLands = lastLands;
      return s;
    };
    const landNames = (s: GenerationState) => s.categories.lands.map((l) => l.name);

    it('puts back a nonbasic land the budget pace turned into a basic, for a basic', async () => {
      const s = withLands(20);
      const repairs = await takeKeepsStaples(s, opts({ getLand }));
      expect(repairs).toEqual([
        {
          cut: 'Mountain',
          added: 'Utility Land 26',
          reason: 'Kept Utility Land 26 from the last build: another take keeps the land base.',
        },
      ]);
      expect(s.categories.lands.map((l) => l.name)).toEqual(['Utility Land 26', 'Mountain']);
    });

    it('gives back a demoted card to fit the land, or leaves the basic and says so', async () => {
      // $10.20 now; the land adds $1.90 against a $11 budget: Old Cheap Sorcery
      // ($0.50) comes back for New Sorcery ($3.00).
      const fits = withLands(11);
      const repairs = await takeKeepsStaples(fits, opts({ getLand }));
      expect(repairs.map((r) => r.added)).toEqual(['Utility Land 26', 'Old Cheap Sorcery']);
      const tight = withLands(10.3);
      (tight as { takeDemoted: Set<string> }).takeDemoted = new Set();
      expect(await takeKeepsStaples(tight, opts({ getLand }))).toEqual([]);
      expect(tight.categories.lands.map((l) => l.name)).toEqual(['Mountain', 'Mountain']);
      expect(tight.takeNote).toContain(
        'Utility Land 26 stayed out: no room for it in your $10.30 budget.'
      );
    });

    it('leaves a land a recorded swap cut, and refuses one off color', async () => {
      const recorded: CoherenceRepair[] = [
        { cut: 'Utility Land 26', added: 'Mountain', reason: 'Saves $1.90: a basic' },
      ];
      const s = withLands(100);
      expect(await takeKeepsStaples(s, opts({ getLand, recorded: [recorded] }))).toEqual([]);
      const off = withLands(100);
      off.context.colorIdentity = ['U'];
      expect(await takeKeepsStaples(off, opts({ getLand }))).toEqual([]);
      expect(off.takeNote).toContain('Utility Land 26 stayed out under these settings.');
    });

    it('leaves a land swap the land base made: no budget, or no nonbasic short', async () => {
      // The take seated Other Land where the last build had Utility Land 26.
      const other = card('Other Land', 'Land', '1.00', { color_identity: ['R'] });
      for (const budget of [null, 100]) {
        const s = withLands(budget);
        s.categories.lands = [other, card('Mountain', 'Basic Land — Mountain', '0.10')];
        expect(await takeKeepsStaples(s, opts({ getLand }))).toEqual([]);
        expect(landNames(s)).toEqual(['Other Land', 'Mountain']);
        expect(s.takeNote).not.toMatch(/Utility Land 26/);
      }
      // With no budget the land base is never touched, short or not.
      const free = withLands(null);
      expect(await takeKeepsStaples(free, opts({ getLand }))).toEqual([]);
      expect(landNames(free)).toEqual(['Mountain', 'Mountain']);
    });

    it('restores only up to the nonbasics the take is short', async () => {
      const lands = ['A Land', 'B Land', 'C Land'].map((n) =>
        card(n, 'Land', '0.50', { color_identity: ['R'] })
      );
      const get = async (name: string) => lands.find((l) => l.name === name) ?? null;
      const s = withLands(100, 3, ['A Land', 'B Land', 'C Land']);
      s.categories.lands[0] = card('Other Land', 'Land', '1.00', { color_identity: ['R'] });
      await takeKeepsStaples(s, opts({ getLand: get }));
      // One nonbasic held, three in the last build: two come back.
      expect(landNames(s).sort()).toEqual(['A Land', 'B Land', 'Other Land']);
    });

    it('never restores a land that taps only for colorless next to another in two colors', async () => {
      const colorless = (n: string) =>
        card(n, 'Land', '0.50', { oracle_text: '{T}: Add {C}.', produced_mana: ['C'] });
      const s = withLands(100, 2, ['Colorless A', 'Colorless B']);
      s.context.colorIdentity = ['R', 'G'];
      s.categories.lands[0] = colorless('Colorless A');
      const get = async (n: string) => (n === 'Colorless B' ? colorless(n) : null);
      (s.context.customization as { tempTakeLands?: string[] }).tempTakeLands = [
        'Colorless A',
        'Colorless B',
        'Third Land',
      ];
      await takeKeepsStaples(s, opts({ getLand: get }));
      expect(landNames(s)).toEqual(['Colorless A', 'Mountain']);
      expect(s.takeNote).toContain(
        'Colorless B stayed out: the deck already holds a land that taps only for colorless mana.'
      );
    });

    it('counts a Game Changer land against the limit and the bracket guard', async () => {
      const gc = ['GC Land A', 'GC Land B'].map((n) =>
        card(n, 'Land', '0.50', { color_identity: ['R'] })
      );
      const get = async (name: string) => gc.find((l) => l.name === name) ?? null;
      // Limit 3 with 2 in the deck: one land fits, not both.
      const s = withLands(100, 3, ['GC Land A', 'GC Land B']);
      for (const l of gc) s.gameChangerNames.add(l.name);
      s.gameChangerCount.value = 2;
      await takeKeepsStaples(s, opts({ getLand: get }));
      expect(landNames(s).filter((n) => n.startsWith('GC'))).toEqual(['GC Land A']);
      expect(s.gameChangerCount.value).toBe(3);
      expect(s.takeNote).toContain('GC Land B stayed out under these settings.');
      // A bracket ceiling of one Game Changer: the guard counts the first restore.
      const guard = new BracketGuard({ ...OPEN, gameChangers: 1 }, new Set(gc.map((l) => l.name)));
      const b = withLands(100, 3, ['GC Land A', 'GC Land B']);
      for (const l of gc) b.gameChangerNames.add(l.name);
      await takeKeepsStaples(b, opts({ getLand: get, bracketGuard: guard }));
      expect(landNames(b).filter((n) => n.startsWith('GC'))).toEqual(['GC Land A']);
    });

    it('never takes the slot of a locked or must-include basic', async () => {
      const snow = (must = false) =>
        card('Snow-Covered Mountain', 'Basic Snow Land — Mountain', '0.20', {
          isMustInclude: must,
        });
      const s = withLands(100);
      s.categories.lands = [snow(), snow(), card('Mountain', 'Basic Land — Mountain', '0.10')];
      (s.context.customization as { lockedCards?: string[] }).lockedCards = [
        'Snow-Covered Mountain',
      ];
      await takeKeepsStaples(s, opts({ getLand }));
      expect(landNames(s)).toEqual([
        'Snow-Covered Mountain',
        'Snow-Covered Mountain',
        'Utility Land 26',
      ]);
      const only = withLands(100);
      only.categories.lands = [snow(true), snow(true)];
      expect(await takeKeepsStaples(only, opts({ getLand }))).toEqual([]);
      expect(only.takeNote).toContain(
        'Utility Land 26 stayed out: no new pick could give up a slot for it.'
      );
    });

    it('refuses a land whose lookup answers with another card', async () => {
      const s = withLands(100);
      const forest = card('Forest', 'Basic Land — Forest', '0.10');
      expect(await takeKeepsStaples(s, opts({ getLand: async () => forest }))).toEqual([]);
      expect(s.takeNote).toContain('Utility Land 26 stayed out under these settings.');
    });
  });

  it('does nothing with no take', async () => {
    const s = state({ deck: [card('New Sorcery', 'Sorcery', '3.00')], lastBuild: [] });
    expect(await takeKeepsStaples(s, opts())).toEqual([]);
    expect(s.takeNote).toBeUndefined();
  });
});
