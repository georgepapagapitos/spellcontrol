import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EDHRECCard, ScryfallCard } from '@/deck-builder/types';

function card(name: string): ScryfallCard {
  return {
    id: `id-${name}`,
    oracle_id: `oracle-${name}`,
    name,
    cmc: 0,
    type_line: 'Basic Land',
    oracle_text: '',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
  };
}

function sc(overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: 'id',
    oracle_id: 'oracle',
    name: 'Card',
    cmc: 3,
    type_line: 'Creature',
    oracle_text: '',
    color_identity: [],
    keywords: [],
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
    ...overrides,
  };
}

vi.mock('@/deck-builder/services/scryfall/client', () => ({
  CHANNEL_LANDS: {},
  getCardsByNames: vi.fn(async () => new Map()),
  upgradeCardPrintings: vi.fn(async () => {}),
  isChannelLand: vi.fn(() => false),
  isMdfcLand: vi.fn(() => false),
  getCardByName: vi.fn(async (name: string) => card(name)),
  getCachedCard: vi.fn((name: string) => card(name)),
  getCardPrice: vi.fn(() => null),
  getFrontFaceTypeLine: vi.fn((c: ScryfallCard) => c.card_faces?.[0]?.type_line ?? c.type_line),
  searchCards: vi.fn(async () => ({ data: [] })),
  // Without it the merit widen threw inside its try and never ran here.
  commanderSearchIdentity: vi.fn((identity: string[]) => identity),
}));

vi.mock('@/deck-builder/services/tagger/client', () => ({
  isTapland: vi.fn(() => false),
  // The Scryfall fallback reads it (synergy fingerprint) and threw without it.
  getCardTags: vi.fn(() => []),
}));

import { countColorPips, generateLands } from './landGenerator';
import {
  getCardsByNames,
  getCachedCard,
  getCardByName,
  getCardPrice,
  searchCards,
  isMdfcLand,
} from '@/deck-builder/services/scryfall/client';
import { isTapland } from '@/deck-builder/services/tagger/client';

const REAL = new Map<string, ScryfallCard>(
  (
    JSON.parse(
      readFileSync(
        resolve(
          dirname(fileURLToPath(import.meta.url)),
          '__fixtures__',
          'invariant-cards.fixture.json'
        ),
        'utf8'
      )
    ) as { cards: ScryfallCard[] }
  ).cards.map((c) => [c.name, c])
);
const real = (name: string): ScryfallCard => structuredClone(REAL.get(name)!);

/** generateLands with everything past `maxCardPrice` at its default. */
function landsFor(
  edhrecLands: EDHRECCard[],
  colorIdentity: string[],
  count: number,
  basicCount: number,
  maxCardPrice: number | null
) {
  return generateLands(
    edhrecLands,
    colorIdentity,
    count,
    new Set(),
    basicCount,
    99,
    [],
    undefined,
    new Set(),
    maxCardPrice
  );
}

describe('countColorPips', () => {
  it('counts colored mana symbols, ignoring generic', () => {
    const pips = countColorPips([sc({ mana_cost: '{2}{G}{G}{U}' })]);
    expect(pips).toEqual({ G: 2, U: 1 });
  });

  it('counts every color in a hybrid symbol', () => {
    const pips = countColorPips([sc({ mana_cost: '{W/U}{2/R}{G/P}' })]);
    expect(pips).toEqual({ W: 1, U: 1, R: 1, G: 1 });
  });

  it('aggregates across both faces of a double-faced card', () => {
    const dfc = sc({
      mana_cost: undefined,
      card_faces: [
        { name: 'Front', type_line: 'Creature', mana_cost: '{B}{B}' },
        { name: 'Back', type_line: 'Creature', mana_cost: '{R}' },
      ],
    });
    expect(countColorPips([dfc])).toEqual({ B: 2, R: 1 });
  });

  it('returns an empty record for cards with no mana cost', () => {
    expect(countColorPips([sc({ mana_cost: undefined })])).toEqual({});
  });

  it('sums pips across the whole card list', () => {
    const pips = countColorPips([sc({ mana_cost: '{G}' }), sc({ mana_cost: '{G}{W}' })]);
    expect(pips).toEqual({ G: 2, W: 1 });
  });
});

describe('generateLands', () => {
  it('enforces the game-changer cap on lands and flags a picked GC land', async () => {
    const fotd = sc({ name: 'Field of the Dead', type_line: 'Land', cmc: 0 });
    const edhrecLands = [
      {
        name: 'Field of the Dead',
        sanitized: 'field-of-the-dead',
        primary_type: 'Land',
        inclusion: 60,
        num_decks: 1000,
      },
    ];

    // Cap already spent → the GC land must NOT slip in through the land phase.
    vi.mocked(getCardsByNames).mockResolvedValueOnce(new Map([['Field of the Dead', fotd]]));
    const gatesBlocked = {
      gameChangerNames: new Set(['Field of the Dead']),
      gameChangerCount: { value: 0 },
      maxGameChangers: 0,
    };
    const blocked = await generateLands(
      edhrecLands,
      ['W'],
      3,
      new Set(),
      2,
      99,
      [],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      undefined,
      undefined,
      'USD',
      false,
      '',
      undefined,
      'full',
      100,
      false,
      false,
      'balanced',
      undefined,
      undefined,
      gatesBlocked
    );
    expect(blocked.map((c) => c.name)).not.toContain('Field of the Dead');
    expect(gatesBlocked.gameChangerCount.value).toBe(0);

    // Cap open → picked, FLAGGED, and counted against the shared running total.
    vi.mocked(getCardsByNames).mockResolvedValueOnce(new Map([['Field of the Dead', fotd]]));
    const gatesOpen = {
      gameChangerNames: new Set(['Field of the Dead']),
      gameChangerCount: { value: 0 },
      maxGameChangers: 2,
    };
    const allowed = await generateLands(
      edhrecLands,
      ['W'],
      3,
      new Set(),
      2,
      99,
      [],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      undefined,
      undefined,
      'USD',
      false,
      '',
      undefined,
      'full',
      100,
      false,
      false,
      'balanced',
      undefined,
      undefined,
      gatesOpen
    );
    const picked = allowed.find((c) => c.name === 'Field of the Dead');
    expect(picked?.isGameChanger).toBe(true);
    expect(gatesOpen.gameChangerCount.value).toBe(1);
  });

  // E-arena-leak: nonbasic utility/storage lands (e.g. Dreadship Reef) come
  // straight from the EDHREC per-commander cardlist — LIVE-CONFIRMED shipping
  // under arenaOnly with games: ['paper', 'mtgo']. The higher-inclusion
  // off-Arena land must be skipped in favor of the on-Arena one.
  it('skips a nonbasic land not available on Arena under arenaOnly', async () => {
    const offArena = sc({
      name: 'Dreadship Reef',
      type_line: 'Land',
      cmc: 0,
      games: ['paper', 'mtgo'],
    });
    const onArena = sc({
      name: 'Reliquary Tower',
      type_line: 'Land',
      cmc: 0,
      games: ['paper', 'arena'],
    });
    const edhrecLands = [
      {
        name: 'Dreadship Reef',
        sanitized: 'dreadship-reef',
        primary_type: 'Land',
        inclusion: 80,
        num_decks: 1000,
      },
      {
        name: 'Reliquary Tower',
        sanitized: 'reliquary-tower',
        primary_type: 'Land',
        inclusion: 40,
        num_decks: 1000,
      },
    ];
    vi.mocked(getCardsByNames).mockResolvedValueOnce(
      new Map([
        ['Dreadship Reef', offArena],
        ['Reliquary Tower', onArena],
      ])
    );
    const lands = await generateLands(
      edhrecLands,
      ['W'],
      1,
      new Set(),
      0,
      99,
      [],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      undefined,
      undefined,
      'USD',
      true // arenaOnly
    );
    const names = lands.map((c) => c.name);
    expect(names).not.toContain('Dreadship Reef');
    expect(names).toContain('Reliquary Tower');
  });

  it('boosts lands covering the deck’s weighted color demand over off-color utility', async () => {
    // Equal inclusion; the colorless utility land is listed FIRST (wins any tie).
    const wLand = sc({ name: 'Rustvale Bridge', type_line: 'Land', produced_mana: ['W'] });
    const utility = sc({ name: 'Detection Tower', type_line: 'Land', produced_mana: ['C'] });
    vi.mocked(getCardsByNames).mockResolvedValueOnce(
      new Map([
        ['Detection Tower', utility],
        ['Rustvale Bridge', wLand],
      ])
    );
    const edhrecLands = ['Detection Tower', 'Rustvale Bridge'].map((name) => ({
      name,
      sanitized: name.toLowerCase(),
      primary_type: 'Land',
      inclusion: 50,
      num_decks: 1000,
    }));
    const lands = await generateLands(
      edhrecLands,
      ['W'],
      2,
      new Set(),
      1,
      99,
      [sc({ name: 'Adanto Vanguard', mana_cost: '{W}{W}', cmc: 2 })],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      undefined,
      undefined,
      'USD',
      false,
      '',
      undefined,
      'full'
    );
    // One nonbasic slot: the W-producing land must beat the off-color utility.
    expect(lands.map((c) => c.name)).toContain('Rustvale Bridge');
    expect(lands.map((c) => c.name)).not.toContain('Detection Tower');
  });

  it('E118: withholds merit fixing credit when the deck has no unmet color need', async () => {
    // Equal inclusion; the tapped 2-color gate is listed FIRST (wins any tie),
    // so only the merit boost can decide the single nonbasic slot.
    const bgGate = sc({
      name: 'Golgari Guildgate',
      type_line: 'Land — Gate',
      produced_mana: ['B', 'G'],
      oracle_text: 'Golgari Guildgate enters the battlefield tapped.\n{T}: Add {B} or {G}.',
    });
    const utility = sc({
      name: 'Grim Backwoods',
      type_line: 'Land',
      produced_mana: ['C'],
      oracle_text: '{T}: Add {C}.\n{2}, {T}, Sacrifice a creature: Draw a card.',
    });
    const edhrecLands = ['Golgari Guildgate', 'Grim Backwoods'].map((name) => ({
      name,
      sanitized: name.toLowerCase(),
      primary_type: 'Land',
      inclusion: 50,
      num_decks: 1000,
    }));
    const asMap = () =>
      new Map([
        ['Golgari Guildgate', bgGate],
        ['Grim Backwoods', utility],
      ]);

    // Zero colored pips (rocks only) → no color still needs sources → the
    // gate's 2-color fixing merit is withheld and the utility land's
    // colorless+upside merit wins the slot.
    const rocks = Array.from({ length: 3 }, (_, i) =>
      sc({
        name: `Rock ${i}`,
        type_line: 'Artifact',
        mana_cost: '{2}',
        cmc: 2,
        produced_mana: ['B', 'G'],
        oracle_text: '{T}: Add {B} or {G}.',
      })
    );
    vi.mocked(getCardsByNames).mockResolvedValueOnce(asMap());
    const covered = await generateLands(edhrecLands, ['B', 'G'], 2, new Set(), 1, 99, rocks);
    expect(covered.map((c) => c.name)).toContain('Grim Backwoods');
    expect(covered.map((c) => c.name)).not.toContain('Golgari Guildgate');

    // Control: real B/G pip demand with no assured sources → both colors still
    // need fixing → the gate's full fixing merit (+ color-demand boost) wins.
    const pipCards = Array.from({ length: 10 }, (_, i) =>
      sc({ name: `Creature ${i}`, mana_cost: '{B}{G}', cmc: 3 })
    );
    vi.mocked(getCardsByNames).mockResolvedValueOnce(asMap());
    const needed = await generateLands(edhrecLands, ['B', 'G'], 2, new Set(), 1, 99, pipCards);
    expect(needed.map((c) => c.name)).toContain('Golgari Guildgate');
    expect(needed.map((c) => c.name)).not.toContain('Grim Backwoods');
  });

  // E1118: the app's default strategy is 'available' with collection mode off,
  // where no collection reaches the generator. That is not "zero free copies".
  it("seats basics under 'available' when no collection was passed", async () => {
    const lands = await generateLands(
      [],
      ['W'],
      5,
      new Set(),
      5,
      99,
      [],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      undefined,
      undefined,
      'USD',
      false,
      '',
      undefined,
      'available'
    );

    expect(lands.map((c) => c.name)).toEqual(Array(5).fill('Plains'));
  });

  it('caps basic lands to available free copies in available-only mode', async () => {
    const lands = await generateLands(
      [],
      ['W'],
      5,
      new Set(),
      5,
      99,
      [],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      new Set(['Plains']),
      new Map([['Plains', 1]]),
      'USD',
      false,
      '',
      undefined,
      'available'
    );

    expect(lands.map((c) => c.name)).toEqual(['Plains']);
  });

  it('splits basics by weighted residual demand — early double-pips pull sources, splash keeps a floor', async () => {
    // W: two {W}{W} two-drops (weighted 6.5) · U: one {4}{U} five-drop (1.0).
    const nonland = [
      sc({ name: 'Knight of the White Orchid', mana_cost: '{W}{W}', cmc: 2 }),
      sc({ name: 'Adanto Vanguard', mana_cost: '{W}{W}', cmc: 2 }),
      sc({ name: 'Late Blue', mana_cost: '{4}{U}', cmc: 5 }),
    ];
    // One nonbasic slot (basicCount 5 of 6) is what lets the Tower seat.
    const lands = await generateLands([], ['W', 'U'], 6, new Set(), 5, 99, nonland);
    const names = lands.map((c) => c.name);
    // Command Tower auto-adds for 2+ colors, leaving 5 basic slots: W-heavy
    // early demand takes 3, but the U splash keeps its 2-source floor (the old
    // raw-pip split would have given U a single Island).
    expect(names.filter((n) => n === 'Plains')).toHaveLength(3);
    expect(names.filter((n) => n === 'Island')).toHaveLength(2);
    expect(names).toContain('Command Tower');
  });

  // E-arena-leak: Command Tower is auto-added with NO legality check at all —
  // LIVE-CONFIRMED a brawl (60-card) build could ship a not-legal-in-brawl
  // named staple. mtgFormat must thread through to this pick.
  it('skips Command Tower when it is not legal in the active format', async () => {
    vi.mocked(getCardByName).mockImplementationOnce(async (name: string) => ({
      ...card(name),
      legalities: { commander: 'legal', brawl: 'not_legal' },
    }));
    const lands = await generateLands(
      [],
      ['W', 'U'],
      2,
      new Set(),
      0,
      99,
      [],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      undefined,
      undefined,
      'USD',
      false,
      '',
      undefined,
      'full',
      100,
      false,
      false,
      'balanced',
      undefined,
      undefined,
      undefined,
      null,
      'brawl'
    );
    expect(lands.map((c) => c.name)).not.toContain('Command Tower');
  });

  it('splits basics across owned printings by available count (largest group first)', async () => {
    const lands = await generateLands(
      [],
      ['G'],
      5,
      new Set(),
      5,
      99,
      [], // no non-land cards → even split, single color gets all 5
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      undefined,
      undefined,
      'USD',
      false,
      '',
      undefined,
      'full',
      100,
      false,
      false,
      'balanced',
      undefined,
      new Map([
        [
          'Forest',
          [
            { scryfallId: 'sf-A', set: 'A', collectorNumber: '1', setName: 'A', count: 3 },
            { scryfallId: 'sf-B', set: 'B', collectorNumber: '2', setName: 'B', count: 2 },
          ],
        ],
      ])
    );

    expect(lands.map((c) => c.id)).toEqual(['sf-A', 'sf-A', 'sf-A', 'sf-B', 'sf-B']);
    // set/collector_number track the stamped printing so the deck view groups them.
    expect(lands.map((c) => c.set)).toEqual(['A', 'A', 'A', 'B', 'B']);
  });

  it('reallocates a color whose basic fetch fails twice to an already-fetched basic, still hitting count exactly', async () => {
    // Island is never cached and always throws — simulates the fetch failure
    // that used to silently drop that color's whole allocation (Fix 1
    // hardening, iter-6 Slice B).
    vi.mocked(getCachedCard).mockImplementation((name: string) =>
      name === 'Island' ? undefined : card(name)
    );
    vi.mocked(getCardByName).mockImplementation(async (name: string) => {
      if (name === 'Island') throw new Error('scryfall down');
      return card(name);
    });

    try {
      // Command Tower auto-adds (2+ colors, format 99), leaving 3 basic
      // slots split W=2/U=1 with no pip demand (even split, W first).
      // The last parameter records the failure for the shortfall report.
      const failed = new Set<string>();
      const args: unknown[] = [[], ['W', 'U'], 4, new Set(), 3, 99, []];
      args[32] = failed;
      const lands = await generateLands(...(args as Parameters<typeof generateLands>));

      expect([...failed]).toEqual(['Island']);
      expect(lands).toHaveLength(4); // full count delivered despite Island failing both attempts
      expect(lands.filter((c) => c.name === 'Island')).toHaveLength(0);
      expect(lands.filter((c) => c.name === 'Command Tower')).toHaveLength(1);
      // U's would-be Island count (1) reallocates onto Plains, the first
      // basic that fetched successfully: 2 (own) + 1 (reallocated) = 3.
      expect(lands.filter((c) => c.name === 'Plains')).toHaveLength(3);
    } finally {
      vi.mocked(getCachedCard).mockImplementation((name: string) => card(name));
      vi.mocked(getCardByName).mockImplementation(async (name: string) => card(name));
    }
  });
});

describe('generateLands hard gates on real cards', () => {
  const realPrices = (c: ScryfallCard, currency?: 'USD' | 'EUR') =>
    (currency === 'EUR' ? c.prices?.eur : c.prices?.usd) ?? null;

  // E526: the stress row "atraxa impossible" (maxCardPrice 0.5, arenaOnly)
  // shipped Command Tower at $0.56. Its named pick checked legality alone.
  it('holds Command Tower to the max card price', async () => {
    vi.mocked(getCardPrice).mockImplementation(realPrices);
    vi.mocked(getCardByName).mockImplementation(async (name: string) =>
      name === 'Command Tower' ? real('Command Tower') : card(name)
    );
    try {
      const capped = await landsFor([], ['W', 'U', 'B', 'G'], 4, 0, 0.5);
      expect(capped.map((c) => c.name)).not.toContain('Command Tower');
      const roomy = await landsFor([], ['W', 'U', 'B', 'G'], 4, 0, 0.6);
      expect(roomy.map((c) => c.name)).toContain('Command Tower');
    } finally {
      vi.mocked(getCardPrice).mockImplementation(() => null);
      vi.mocked(getCardByName).mockImplementation(async (name: string) => card(name));
    }
  });

  // E1005: 'nonBasicLandCount: 0' is the user's call. The Tower was a named
  // pick outside the nonbasic target, so a zero still got one.
  it('adds no Command Tower when the player asked for zero nonbasic lands', async () => {
    const none = await landsFor([], ['W', 'U'], 4, 4, null);
    expect(none.map((c) => c.name)).not.toContain('Command Tower');
    expect(none.every((c) => c.name === 'Plains' || c.name === 'Island')).toBe(true);
    const some = await landsFor([], ['W', 'U'], 4, 2, null);
    expect(some.map((c) => c.name)).toContain('Command Tower');
  });

  // E525: the merit widen's `t:land (o:{W} ...)` query matches Legion's
  // Landing, whose back face is a white-producing land. The front face is an
  // enchantment, so it is not a land drop.
  it('never seats a card from the merit widen whose front face is not a land', async () => {
    vi.mocked(getCardsByNames).mockResolvedValueOnce(
      new Map([['Seat of the Synod', real('Seat of the Synod')]])
    );
    vi.mocked(searchCards).mockResolvedValueOnce({
      data: [real("Legion's Landing // Adanto, the First Fort"), real('Seat of the Synod')],
    } as Awaited<ReturnType<typeof searchCards>>);
    const edhrecLands: EDHRECCard[] = [
      {
        name: 'Seat of the Synod',
        sanitized: 'seat-of-the-synod',
        primary_type: 'Land',
        inclusion: 40,
        num_decks: 1000,
      },
    ];
    const lands = await landsFor(edhrecLands, ['W', 'U'], 3, 1, null);
    const names = lands.map((c) => c.name);
    expect(names).toContain('Seat of the Synod');
    expect(names).not.toContain("Legion's Landing // Adanto, the First Fort");
  });
});

describe('E585: a 40%+ staple keeps its slot when its paid color no longer counts', () => {
  it('seats Phyrexian Tower (41.8% on Meren) over Exotic Orchard (22.7%)', async () => {
    const fx = JSON.parse(
      readFileSync(
        resolve(
          dirname(fileURLToPath(import.meta.url)),
          'deckObjective',
          '__fixtures__',
          'objective.fixture.json'
        ),
        'utf8'
      )
    ) as {
      cards: ScryfallCard[];
      merenPage: Record<string, { inclusion: number; num_decks: number }>;
    };
    const byName = new Map(fx.cards.map((c) => [c.name, c]));
    const names = ['Exotic Orchard', 'Phyrexian Tower'];
    vi.mocked(getCardsByNames).mockResolvedValueOnce(
      new Map(names.map((n) => [n, structuredClone(byName.get(n)!)]))
    );
    const edhrecLands = names.map((name) => ({
      name,
      sanitized: name.toLowerCase(),
      primary_type: 'Land',
      inclusion: fx.merenPage[name].inclusion,
      num_decks: fx.merenPage[name].num_decks,
    }));
    const lands = await generateLands(
      edhrecLands,
      ['B', 'G'],
      2,
      new Set(),
      1,
      99,
      [sc({ name: 'Costly Plunder', mana_cost: '{B}{B}{B}{B}{G}', cmc: 5 })],
      undefined,
      new Set(),
      null
    );
    expect(lands.map((c) => c.name)).toContain('Phyrexian Tower');
    expect(lands.map((c) => c.name)).not.toContain('Exotic Orchard');
  });
});

describe('E631: a scaling one-color burst land keeps its color in a mono-color deck', () => {
  // Real oracle text (Three Tree City from Scryfall, the rest from the card cache).
  const land = (name: string, oracle_text: string, produced_mana: string[]): ScryfallCard => ({
    ...card(name),
    type_line: name === 'Three Tree City' ? 'Legendary Land' : 'Land',
    oracle_text,
    produced_mana,
  });
  const THREE_TREE = land(
    'Three Tree City',
    'As Three Tree City enters, choose a creature type.\n{T}: Add {C}.\n{2}, {T}: Choose a color. Add an amount of mana of that color equal to the number of creatures you control of the chosen type.',
    ['B', 'C', 'G', 'R', 'U', 'W']
  );
  const PATH = land(
    'Path of Ancestry',
    "This land enters tapped.\n{T}: Add one mana of any color in your commander's color identity. When that mana is spent to cast a creature spell that shares a creature type with your commander, scry 1. (Look at the top card of your library. You may put that card on the bottom.)",
    ['B', 'G', 'R', 'U', 'W']
  );
  const TAINTED_WOOD = land(
    'Tainted Wood',
    '{T}: Add {C}.\n{T}: Add {B} or {G}. Activate only if you control a Swamp.',
    ['B', 'C', 'G']
  );
  const pick = async (
    candidates: [ScryfallCard, number][],
    identity: string[],
    spell: ScryfallCard
  ) => {
    vi.mocked(getCardsByNames).mockResolvedValueOnce(
      new Map(candidates.map(([c]) => [c.name, structuredClone(c)]))
    );
    const lands = await generateLands(
      candidates.map(([c, inclusion]) => ({
        name: c.name,
        sanitized: c.name.toLowerCase(),
        primary_type: 'Land',
        inclusion,
        num_decks: 1000,
      })),
      identity,
      // One basic and one contested slot.
      2,
      new Set(),
      1,
      99,
      [spell],
      undefined,
      new Set(),
      null
    );
    return lands.map((c) => c.name);
  };

  // The E631 ship gate's regression: Krenko lost Three Tree City for Path of Ancestry.
  it('Krenko (mono-red) seats Three Tree City (29.5%) over Path of Ancestry (29.2%)', async () => {
    const names = await pick(
      [
        [THREE_TREE, 29.5],
        [PATH, 29.2],
      ],
      ['R'],
      sc({ name: 'Goblin Rally', mana_cost: '{3}{R}{R}', cmc: 5 })
    );
    expect(names).toContain('Three Tree City');
    expect(names).not.toContain('Path of Ancestry');
  });

  it('a two-color deck reads it as colorless: Tainted Wood takes the slot', async () => {
    const names = await pick(
      [
        [THREE_TREE, 26.5],
        [TAINTED_WOOD, 25.3],
      ],
      ['B', 'G'],
      sc({ name: 'Costly Plunder', mana_cost: '{B}{B}{G}{G}', cmc: 4 })
    );
    expect(names).toContain('Tainted Wood');
    expect(names).not.toContain('Three Tree City');
  });
});

// Zo-Zu, 2026-10-12: asked for 32 lands with 26 basics, an owned-only build
// shipped 29 Mountains and 3 nonbasics.
describe('a nonbasic target the first pass can not fill', () => {
  const land = (name: string) =>
    sc({ id: `id-${name}`, oracle_id: `o-${name}`, name, cmc: 0, type_line: 'Land' });
  const row = (name: string, inclusion: number): EDHRECCard => ({
    name,
    sanitized: name,
    primary_type: 'Land',
    inclusion,
    num_decks: 100,
  });
  const nonbasicNames = (cards: ScryfallCard[]) =>
    cards.filter((c) => !c.type_line.includes('Basic')).map((c) => c.name);

  it('Command Tower takes only a free nonbasic slot, never a basic one', async () => {
    vi.mocked(getCardsByNames).mockImplementationOnce(
      async (names: string[]) => new Map(names.map((n) => [n, land(n)]))
    );
    // One nonbasic asked for (basicCount 5 of 6) and the page fills it.
    const lands = await generateLands(
      [row('Spire of Industry', 50)],
      ['W', 'U'],
      6,
      new Set(),
      5,
      99,
      []
    );
    // By name: this file's getCardByName mock types every fetched card a basic.
    const names = lands.map((c) => c.name);
    expect(names).toContain('Spire of Industry');
    expect(names).not.toContain('Command Tower');
    expect(lands).toHaveLength(6);
  });

  it('owned-only: an owned land past the first 2x candidates is still seen', async () => {
    const page = Array.from({ length: 14 }, (_, i) => row(`Land ${i + 1}`, 60 - i));
    vi.mocked(getCardsByNames).mockImplementationOnce(
      async (names: string[]) => new Map(names.map((n) => [n, land(n)]))
    );
    const lands = await generateLands(
      page,
      ['R'],
      6,
      new Set(),
      4,
      99,
      [],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      new Set(['Land 13', 'Land 14', 'Mountain']),
      undefined,
      'USD',
      false,
      '',
      undefined,
      'full'
    );
    expect(nonbasicNames(lands).sort()).toEqual(['Land 13', 'Land 14']);
    expect(lands).toHaveLength(6);
  });

  it('mono-color: the fallback reaches lands that tap for {C}', async () => {
    const page = (data: ScryfallCard[]) => ({
      object: 'list' as const,
      total_cards: data.length,
      has_more: false,
      data,
    });
    vi.mocked(searchCards).mockImplementation(async (query: string) =>
      page(query.includes('o:{R}') ? [] : [land("Rogue's Passage"), land('Reliquary Tower')])
    );
    try {
      const lands = await landsFor([], ['R'], 6, 4, null);
      expect(nonbasicNames(lands)).toEqual(["Rogue's Passage", 'Reliquary Tower']);
      expect(lands).toHaveLength(6);
    } finally {
      vi.mocked(searchCards).mockImplementation(async () => page([]));
    }
  });
});

// E1004: oracle-role has no EDHREC land list, so every nonbasic came from the
// raw Scryfall fallback in Scryfall's own order.
describe('a build with no EDHREC land list', () => {
  const page = (data: ScryfallCard[]) => ({
    object: 'list' as const,
    total_cards: data.length,
    has_more: false,
    data,
  });
  const land = (name: string, oracle: string, produced: string[]) =>
    sc({
      id: `id-${name}`,
      oracle_id: `o-${name}`,
      name,
      cmc: 0,
      type_line: 'Land',
      oracle_text: oracle,
      produced_mana: produced,
      color_identity: produced.filter((c) => c !== 'C'),
    });
  const BARREN_MOOR = land(
    'Barren Moor',
    'Barren Moor enters tapped.\n{T}: Add {B}.\nCycling {B} ({B}, Discard this card: Draw a card.)',
    ['B']
  );
  const LLANOWAR_WASTES = land(
    'Llanowar Wastes',
    '{T}: Add {C}.\n{T}: Add {B} or {G}. Llanowar Wastes deals 1 damage to you.',
    ['B', 'C', 'G']
  );

  const build = (landAllowed?: (c: ScryfallCard) => boolean) =>
    generateLands(
      [],
      ['U', 'B', 'G'],
      4,
      new Set(),
      3,
      99,
      [],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      undefined,
      undefined,
      'USD',
      false,
      '',
      undefined,
      'full',
      100,
      false,
      false,
      'balanced',
      undefined,
      undefined,
      undefined,
      null,
      undefined,
      landAllowed
    );

  it('ranks the Scryfall candidates like the EDHREC path: the untapped fixer beats the tapped cycler listed first', async () => {
    vi.mocked(searchCards).mockImplementation(async () => page([BARREN_MOOR, LLANOWAR_WASTES]));
    vi.mocked(isTapland).mockImplementation((name: string) => name === 'Barren Moor');
    try {
      const names = (await build()).map((c) => c.name);
      expect(names).toContain('Llanowar Wastes');
      expect(names).not.toContain('Barren Moor');
    } finally {
      vi.mocked(searchCards).mockImplementation(async () => page([]));
      vi.mocked(isTapland).mockImplementation(() => false);
    }
  });

  it('seeds the typed fixers a symbol query cannot see: Blood Crypt names no mana symbol', async () => {
    const crypt = structuredClone(
      JSON.parse(
        readFileSync(
          resolve(
            dirname(fileURLToPath(import.meta.url)),
            '__fixtures__',
            'edgar-lands.fixture.json'
          ),
          'utf8'
        )
      ).cards.find((c: ScryfallCard) => c.name === 'Blood Crypt')
    ) as ScryfallCard;
    vi.mocked(searchCards).mockImplementation(async (q: string) =>
      page(q.includes('t:swamp') ? [crypt] : [])
    );
    try {
      const lands = await generateLands([], ['B', 'R'], 1, new Set(), 0, 99, []);
      expect(lands.map((c) => c.name)).toEqual(['Blood Crypt']);
    } finally {
      vi.mocked(searchCards).mockImplementation(async () => page([]));
    }
  });

  it('permanents-only: a sorcery // land MDFC does not take a land slot', async () => {
    const emeria = real('Sink into Stupor // Soporific Springs');
    vi.mocked(searchCards).mockImplementation(async () => page([emeria]));
    vi.mocked(isMdfcLand).mockImplementation((c: ScryfallCard) => c.name === emeria.name);
    const permanentFront = (c: ScryfallCard) =>
      !/(Instant|Sorcery)/.test(c.type_line.split(' // ')[0]);
    try {
      expect((await build()).map((c) => c.name)).toContain(emeria.name);
      const names = (await build(permanentFront)).map((c) => c.name);
      expect(names).not.toContain(emeria.name);
    } finally {
      vi.mocked(searchCards).mockImplementation(async () => page([]));
      vi.mocked(isMdfcLand).mockImplementation(() => false);
    }
  });
});

describe('E1004: a multicolor deck seats fixers before colorless tribal lands', () => {
  const EDGAR = new Map<string, ScryfallCard>(
    (
      JSON.parse(
        readFileSync(
          resolve(
            dirname(fileURLToPath(import.meta.url)),
            '__fixtures__',
            'edgar-lands.fixture.json'
          ),
          'utf8'
        )
      ) as { cards: ScryfallCard[] }
    ).cards.map((c) => [c.name, c])
  );
  // Inclusion order on Edgar Markov's page, the colorless tribal lands leading and
  // below the 40% staple bar (a staple keeps its slot, E585).
  const PAGE: [string, number][] = [
    ['Voldaren Estate', 38],
    ['Unclaimed Territory', 35],
    ['Secluded Courtyard', 30],
    ['Blood Crypt', 25],
    ['Dragonskull Summit', 20],
    ['Caves of Koilos', 15],
    ['Takenuma, Abandoned Mire', 10],
  ];
  const run = async (
    count = 4,
    spares?: ScryfallCard[],
    tribal = false,
    owned?: { names: Set<string>; strategy: 'full' | 'available' }
  ) => {
    vi.mocked(getCardsByNames).mockImplementation(
      async () => new Map(PAGE.map(([n]) => [n, structuredClone(EDGAR.get(n)!)]))
    );
    // Positions 13 (collectionNames), 14 (available counts) and 19 (strategy).
    const middle = Array<unknown>(20).fill(undefined);
    if (owned) {
      middle[3] = owned.names;
      middle[4] = new Map([...owned.names].map((n) => [n, 1]));
      middle[9] = owned.strategy;
    }
    try {
      return (
        await (generateLands as (...args: unknown[]) => Promise<ScryfallCard[]>)(
          PAGE.map(([name, inclusion]) => ({
            name,
            sanitized: name.toLowerCase(),
            primary_type: 'Land',
            inclusion,
            num_decks: inclusion * 100,
          })),
          ['W', 'B', 'R'],
          count,
          new Set(),
          0,
          99,
          [],
          undefined,
          new Set(),
          null,
          ...middle,
          spares,
          tribal
        )
      ).map((c) => c.name);
    } finally {
      vi.mocked(getCardsByNames).mockImplementation(async () => new Map());
    }
  };

  it('keeps one colorless tribal land and fills the rest with the on-color duals', async () => {
    const names = await run();
    const colorless = names.filter((n) =>
      ['Voldaren Estate', 'Unclaimed Territory', 'Secluded Courtyard'].includes(n)
    );
    expect(colorless).toEqual(['Voldaren Estate']);
    expect(names).toEqual(
      expect.arrayContaining(['Blood Crypt', 'Dragonskull Summit', 'Caves of Koilos'])
    );
  });

  it('keeps all three creature-restricted rainbow lands when the commander is tribal', async () => {
    const names = await run(4, undefined, true);
    expect(names).toEqual(
      expect.arrayContaining(['Voldaren Estate', 'Unclaimed Territory', 'Secluded Courtyard'])
    );
  });

  it('hands the unpicked fixers on as spares, never a colorless land', async () => {
    const spares: ScryfallCard[] = [];
    await run(3, spares);
    const names = spares.map((c) => c.name);
    expect(names).toContain('Takenuma, Abandoned Mire');
    expect(names).not.toContain('Unclaimed Territory');
    expect(names).not.toContain('Secluded Courtyard');
  });

  // The coherence repair seats a spare, so an owned-only build's spares are owned:
  // an "available only" Zo-Zu build got Sokenzan and Memorial to War, neither owned.
  it.each(['full', 'available'] as const)(
    'an owned-only (%s) build hands on owned spares only',
    async (strategy) => {
      const ownedNames = new Set(['Blood Crypt', 'Dragonskull Summit', 'Caves of Koilos']);
      const spares: ScryfallCard[] = [];
      const picked = await run(1, spares, false, { names: ownedNames, strategy });
      for (const n of picked) expect(ownedNames.has(n)).toBe(true);
      const names = spares.map((c) => c.name);
      expect(names.length).toBeGreaterThan(0);
      expect(names).not.toContain('Takenuma, Abandoned Mire');
      for (const n of names) expect(ownedNames.has(n)).toBe(true);
    }
  );
});

// E1003: the candidate cut ran before the price cap. A tight cap that failed the
// top of the page left the pool empty while cheap lands sat just past the cut.
describe('E1003: the caps run before the 2x candidate cut (partial / prefer)', () => {
  const FIXTURE = JSON.parse(
    readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'land-budget.fixture.json'),
      'utf8'
    )
  ) as {
    lands: {
      name: string;
      type_line: string;
      color_identity: string[];
      rarity: string;
      set: string;
      oracle_text: string;
      price_usd: string;
      edhrec_inclusion: number;
    }[];
  };
  const byName = new Map(FIXTURE.lands.map((l) => [l.name, l]));
  const asCard = (name: string): ScryfallCard => {
    const l = byName.get(name)!;
    return sc({
      id: `id-${name}`,
      oracle_id: `o-${name}`,
      name,
      cmc: 0,
      type_line: l.type_line,
      oracle_text: l.oracle_text,
      color_identity: l.color_identity,
      rarity: l.rarity as ScryfallCard['rarity'],
      set: l.set,
      prices: { usd: l.price_usd },
    });
  };
  // Recorded EDHREC order, priciest first: the 2x cut of a 2-nonbasic target is
  // the first four rows, all over the $0.50 cap.
  const PAGE = [
    'Breeding Pool',
    'Overgrown Tomb',
    'Eiganjo, Seat of the Empire',
    'Den of the Bugbear',
    'Castle Embereth',
    'Forgotten Cave',
    'Smoldering Crater',
    'Looming Spires',
  ];
  const row = (name: string): EDHRECCard => ({
    name,
    sanitized: name,
    primary_type: 'Land',
    inclusion: byName.get(name)!.edhrec_inclusion,
    num_decks: 100,
  });

  it('seats the cheap lands that sit past the old cut', async () => {
    vi.mocked(getCardPrice).mockImplementation(
      (c: ScryfallCard, currency?: 'USD' | 'EUR') =>
        (currency === 'EUR' ? c.prices?.eur : c.prices?.usd) ?? null
    );
    vi.mocked(getCardsByNames).mockImplementation(
      async (names: string[]) =>
        new Map(names.filter((n) => byName.has(n)).map((n) => [n, asCard(n)]))
    );
    try {
      const lands = await generateLands(
        PAGE.map(row),
        ['R', 'G'],
        6,
        new Set(),
        4,
        99,
        [],
        undefined,
        new Set(),
        0.5,
        null,
        null,
        null,
        new Set(),
        undefined,
        'USD',
        false,
        '',
        undefined,
        'prefer'
      );
      const nonbasic = lands.filter((c) => !c.type_line.includes('Basic')).map((c) => c.name);
      expect(nonbasic).toHaveLength(2);
      for (const n of nonbasic) expect(Number(byName.get(n)!.price_usd)).toBeLessThanOrEqual(0.5);
    } finally {
      vi.mocked(getCardPrice).mockImplementation(() => null);
      vi.mocked(getCardsByNames).mockImplementation(async () => new Map());
    }
  });
});

// Ulamog, the Ceaseless Hunger, "available only", 2026-10-13: 6 free Wastes,
// so 28 lands of 36 shipped and the gap went to spells, with 85 free colorless
// lands unplayed. A basic held to its free copies hands its slots on.
describe('basic slots the free copies can not fill', () => {
  const ZOZU = new Map<string, ScryfallCard>(
    (
      JSON.parse(
        readFileSync(
          resolve(
            dirname(fileURLToPath(import.meta.url)),
            '__fixtures__',
            'zozu-lands.fixture.json'
          ),
          'utf8'
        )
      ) as { cards: ScryfallCard[] }
    ).cards.map((c) => [c.name, c])
  );
  const COLORLESS = ['Tectonic Edge', 'Ghost Quarter', 'Field of Ruin', 'Wasteland'];
  const row = (name: string, inclusion: number): EDHRECCard => ({
    name,
    sanitized: name,
    primary_type: 'Land',
    inclusion,
    num_decks: 100,
  });
  const available = (
    identity: string[],
    count: number,
    basicCount: number,
    free: Record<string, number>,
    page: string[] = []
  ) => {
    vi.mocked(getCardsByNames).mockImplementationOnce(
      async (names: string[]) =>
        new Map(
          names.flatMap((n) => (ZOZU.has(n) ? [[n, structuredClone(ZOZU.get(n)!)] as const] : []))
        )
    );
    return generateLands(
      page.map((n, i) => row(n, 60 - i)),
      identity,
      count,
      new Set(),
      basicCount,
      99,
      [],
      undefined,
      new Set(),
      null,
      null,
      null,
      null,
      new Set(Object.keys(free)),
      new Map(Object.entries(free)),
      'USD',
      false,
      '',
      undefined,
      'available'
    );
  };

  it('a colorless deck with one free Wastes seats more owned colorless lands, not fewer lands', async () => {
    const free = { Wastes: 1, ...Object.fromEntries(COLORLESS.map((n) => [n, 1])) };
    const lands = await available([], 5, 3, free, COLORLESS);
    expect(lands).toHaveLength(5);
    expect(lands.filter((c) => c.name === 'Wastes')).toHaveLength(1);
    expect(lands.filter((c) => COLORLESS.includes(c.name))).toHaveLength(4);
  });

  it("a short color's basics go to another color with free copies", async () => {
    const lands = await available(['R', 'G'], 4, 4, { Mountain: 1, Forest: 10 });
    expect(lands).toHaveLength(4);
    expect(lands.filter((c) => c.name === 'Mountain')).toHaveLength(1);
    expect(lands.filter((c) => c.name === 'Forest')).toHaveLength(3);
  });

  it("'No nonbasics' stays the user's call: no nonbasic fills a basic slot", async () => {
    const lands = await available([], 3, 3, { Wastes: 1, 'Tectonic Edge': 1 }, ['Tectonic Edge']);
    expect(lands.map((c) => c.name)).toEqual(['Wastes']);
  });
});

// E1030, owner report 2026-10-17: a Zo-Zu land-destruction build seated Great
// Furnace, Cori Mountain Monastery and Lindblum (none on the commander's page)
// over the Tectonic Edge and Volatile Fault it had. Inclusion is the share of
// Zo-Zu's 2,818 EDHREC decks (2026-10-17); oracle text is Scryfall's.
describe('a land that does the deck job outranks one that only adds color (E1030)', () => {
  const fx = JSON.parse(
    readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'zozu-deck.fixture.json'),
      'utf8'
    )
  ) as { decklist: string[]; seated: string[]; controlPackage: string[]; cards: ScryfallCard[] };
  const zozu = (n: string) => structuredClone(fx.cards.find((c) => c.name === n)!);
  const PAGE: Record<string, number> = {
    'Volatile Fault': (589 / 2818) * 100,
    'Tectonic Edge': (265 / 2818) * 100,
  };
  const candidates = ['Tectonic Edge', 'Volatile Fault', ...fx.seated];
  const spells = fx.decklist.map(zozu).filter((c) => !/\bland\b/i.test(c.type_line));
  const pick = async (deckSpells: ScryfallCard[], identity = ['R']) => {
    // An earlier test in this file can leave a queued value behind.
    vi.mocked(getCardsByNames)
      .mockReset()
      .mockImplementation(async () => new Map())
      .mockResolvedValueOnce(new Map(candidates.map((n) => [n, zozu(n)])));
    const lands = await generateLands(
      candidates.map((name) => ({
        name,
        sanitized: name.toLowerCase(),
        primary_type: 'Land',
        inclusion: PAGE[name] ?? 0,
        num_decks: Math.round(((PAGE[name] ?? 0) / 100) * 2818),
      })),
      identity,
      3,
      new Set(),
      1,
      99,
      deckSpells,
      undefined,
      new Set(),
      null
    );
    return lands.map((c) => c.name).filter((n) => n !== 'Mountain');
  };

  it('seats Tectonic Edge and Volatile Fault in the deck that destroys lands', async () => {
    expect(await pick(spells)).toEqual(['Volatile Fault', 'Tectonic Edge']);
  });

  // E1033: in two colors fixing comes first, so a plan land that makes no deck
  // color keeps its page rank instead of the boost.
  it('in two colors keeps the color lands, as fixing comes first', async () => {
    expect(await pick(spells, ['B', 'R'])).toEqual(['Cori Mountain Monastery', 'Great Furnace']);
  });

  it('leaves a red deck without the plan to its color lands, as before', async () => {
    const { attacksLands } = await import('./landPlan');
    const names = await pick([
      ...spells.filter((c) => !attacksLands(c)),
      ...fx.controlPackage.map(zozu),
    ]);
    expect(names).toEqual(['Cori Mountain Monastery', 'Great Furnace']);
  });
});

// E1142: an exclusion holds for a basic like any card, and a basic that cannot
// be seated (excluded, not found, no free copy) hands its slots on: to the other
// colors' basics in proportion, else to nonbasic lands that fit, and in a
// colorless deck only to lands that make {C}, as the Wastes would have.
describe('generateLands: excluded and missing basics', () => {
  const land = (name: string, mana: string[], identity: string[] = []) =>
    sc({
      name,
      type_line: 'Land',
      cmc: 0,
      rarity: 'common',
      oracle_text: mana.length > 0 ? `{T}: Add {${mana[0]}}.` : 'Cycling {2}',
      produced_mana: mana,
      color_identity: identity,
    });
  const SEARCHED = [
    land('Colorless Rock', ['C']),
    land('No Mana Land', []),
    land('Blue Land', ['U'], ['U']),
  ];
  const names = (lands: ScryfallCard[]) => lands.map((c) => c.name);
  // generateLands(edhrec, identity, count, used, basicCount, format, spells, progress, banned, …)
  const build = (
    identity: string[],
    count: number,
    banned: string[] = [],
    owned?: { names: string[]; counts: [string, number][] }
  ) =>
    generateLands(
      [],
      identity,
      count,
      new Set(),
      count,
      60,
      [],
      undefined,
      new Set(banned),
      null,
      null,
      null,
      null,
      owned ? new Set(owned.names) : undefined,
      owned ? new Map(owned.counts) : undefined,
      'USD',
      false,
      '',
      undefined,
      owned ? 'available' : 'full'
    );
  const withSearch = async <T>(run: () => Promise<T>): Promise<T> => {
    vi.mocked(searchCards).mockImplementation(async () => ({ data: SEARCHED }) as never);
    try {
      return await run();
    } finally {
      vi.mocked(searchCards).mockImplementation(async () => ({ data: [] }) as never);
    }
  };

  it("gives an excluded basic's slots to the other colors' basics", async () => {
    expect(names(await build(['W', 'U'], 6, ['Island']))).toEqual(Array(6).fill('Plains'));
  });

  it('seats no excluded basic in a mono-color deck; nonbasics that fit take the slots', async () => {
    const out = names(await withSearch(() => build(['U'], 4, ['Island'])));
    expect(out).not.toContain('Island');
    expect(out).toContain('Blue Land');
  });

  it('fills a colorless deck with excluded Wastes from lands that make {C}', async () => {
    expect(names(await withSearch(() => build([], 4, ['Wastes'])))).toEqual(['Colorless Rock']);
  });

  it('fills a colorless deck whose Wastes lookup fails the same way', async () => {
    vi.mocked(getCachedCard).mockImplementation((name: string) =>
      name === 'Wastes' ? undefined : card(name)
    );
    vi.mocked(getCardByName).mockImplementation(async (name: string) => {
      if (name === 'Wastes') throw new Error('scryfall down');
      return card(name);
    });
    try {
      expect(names(await withSearch(() => build([], 4)))).toEqual(['Colorless Rock']);
    } finally {
      vi.mocked(getCachedCard).mockImplementation((name: string) => card(name));
      vi.mocked(getCardByName).mockImplementation(async (name: string) => card(name));
    }
  });

  // One meaning with the land top-up (freeBasicCopies): a collection that lists
  // no basic does not track basics; one that lists any is taken at its word.
  // Untracked, generateLands seats what main seated (owned nonbasics, no
  // basics) and leaves the basics to the land top-up (D2, recorded from main).
  it('reads a collection that lists no basic as basics not tracked', async () => {
    const owned = {
      names: ['Colorless Rock'],
      counts: [['Colorless Rock', 1]] as [string, number][],
    };
    expect(names(await withSearch(() => build([], 4, [], owned)))).toEqual([]);
  });

  it('holds a collection that lists basics to its counts: no Wastes listed, none seated', async () => {
    const owned = {
      names: ['Forest', 'Colorless Rock'],
      counts: [
        ['Forest', 20],
        ['Colorless Rock', 1],
      ] as [string, number][],
    };
    const out = names(await withSearch(() => build([], 4, [], owned)));
    expect(out).not.toContain('Wastes');
    expect(out).toContain('Colorless Rock');
  });
});
