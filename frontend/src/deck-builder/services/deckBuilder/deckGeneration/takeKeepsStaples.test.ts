// E1116: the take keeps its staples, undoing only what the take caused, and its
// report line says what it moved.
import { describe, it, expect, vi } from 'vitest';
import type { CoherenceRepair, ScryfallCard } from '@/deck-builder/types';

const ROLES: Record<string, string> = { Counterspell: 'removal', 'Swords Again': 'removal' };
vi.mock('@/deck-builder/services/tagger/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/tagger/client')>()),
  getCardRole: (name: string) => ROLES[name] ?? null,
  validateCardRole: (card: ScryfallCard) => ROLES[card.name] ?? null,
}));

import { TAKE_FEW_PICKS, takeKeepsStaples, type TakeKeepOptions } from './takeKeepsStaples';
import type { GenerationState } from './state';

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
      budget: 14,
    });
    const repairs = await takeKeepsStaples(s, opts());
    expect(repairs.map((r) => [r.cut, r.added])).toEqual([
      ['New Pricey Sorcery', 'Sorcery_3'],
      ['New Sorcery', 'Old Cheap Sorcery'],
    ]);
    expect(repairs[1].reason).toBe(
      'Brought Old Cheap Sorcery back from the last build to stay within your $14 budget.'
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
    ['over the bracket ceiling', {}, { bracketGuard: { exceedsCeiling: () => true } }],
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

  it('reports the swap count, the picks that gave up their slots, and few fresh picks', async () => {
    const s = state({
      deck: [card('Sorcery_3', 'Sorcery', '7.00'), card('New Sorcery', 'Sorcery', '3.00')],
      lastBuild: ['Sorcery_3', 'Old Creature', 'Old Cheap Sorcery'],
    });
    await takeKeepsStaples(s, opts());
    expect(s.takeNote).toBe(
      "Another take swapped 2 of the last build's 3 picks. Old Creature gave up its slot to the new picks. Few fresh picks are left for this commander at these settings."
    );
    expect(TAKE_FEW_PICKS).toBe(15);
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
    const withLands = (budget: number | null, basics = 2) => {
      const s = state({
        deck: [card('Sorcery_3', 'Sorcery', '7.00'), card('New Sorcery', 'Sorcery', '3.00')],
        budget,
      });
      s.categories.lands = Array.from({ length: basics }, () =>
        card('Mountain', 'Basic Land — Mountain', '0.10')
      );
      (s.context.customization as { tempTakeLands?: string[] }).tempTakeLands = [UTILITY.name];
      return s;
    };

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
        'Utility Land 26 stayed out: no room for it in your $10.3 budget.'
      );
    });

    it('leaves a land a recorded swap cut, and refuses one off color', async () => {
      const recorded: CoherenceRepair[] = [
        { cut: 'Utility Land 26', added: 'Mountain', reason: 'Saves $1.90: a basic' },
      ];
      const s = withLands(null);
      expect(await takeKeepsStaples(s, opts({ getLand, recorded: [recorded] }))).toEqual([]);
      const off = withLands(null);
      off.context.colorIdentity = ['U'];
      expect(await takeKeepsStaples(off, opts({ getLand }))).toEqual([]);
      expect(off.takeNote).toContain('Utility Land 26 stayed out under these settings.');
    });
  });

  it('does nothing with no take', async () => {
    const s = state({ deck: [card('New Sorcery', 'Sorcery', '3.00')], lastBuild: [] });
    expect(await takeKeepsStaples(s, opts())).toEqual([]);
    expect(s.takeNote).toBeUndefined();
  });
});
