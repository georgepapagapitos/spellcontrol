import { describe, it, expect } from 'vitest';
import { materializeBinders } from './materialize.js';
import { printingFinishKey, printingKey } from './sorting.js';
import type {
  EnrichedCard,
  BinderDef,
  BinderFilter,
  BinderFilterGroup,
  SortField,
} from './types.js';

function makeCard(overrides: Partial<EnrichedCard> = {}): EnrichedCard {
  return {
    copyId: crypto.randomUUID(),
    name: 'Test Card',
    setCode: 'TST',
    setName: 'Test Set',
    collectorNumber: '1',
    rarity: 'common',
    scryfallId: `id-${Math.random()}`,
    purchasePrice: 1,
    sourceCategory: '',
    sourceFormat: 'plain',
    foil: false,
    finish: 'nonfoil',
    cmc: 2,
    typeLine: 'Instant',
    colorIdentity: ['R'],
    ...overrides,
  };
}

/**
 * Test helper: accepts either `filter` (legacy single-filter shorthand, wrapped
 * into a one-element `filterGroups`) or `filterGroups` directly.
 */
type BinderOverrides = Omit<Partial<BinderDef>, 'filterGroups'> & {
  filter?: BinderFilter;
  filterGroups?: BinderFilterGroup[];
};

function makeBinder(overrides: BinderOverrides = {}): BinderDef {
  const { filter, filterGroups, ...rest } = overrides;
  const groups: BinderFilterGroup[] =
    filterGroups ?? (filter !== undefined ? [{ filter }] : [{ filter: {} }]);
  return {
    id: `binder-${Math.random()}`,
    name: 'Test Binder',
    position: 0,
    filterGroups: groups,
    sorts: [
      { field: 'color', dir: 'asc' },
      { field: 'cmc', dir: 'asc' },
      { field: 'name', dir: 'asc' },
    ],
    pocketSize: null,
    doubleSided: false,
    fixedCapacity: null,
    color: '#fff',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...rest,
  };
}

const defaultOpts = { search: '' };

describe('materializeBinders', () => {
  it('puts all cards in uncategorized when no binders are defined', () => {
    const cards = [makeCard(), makeCard()];
    const { binders, uncategorized } = materializeBinders(cards, [], defaultOpts);
    expect(binders).toHaveLength(0);
    expect(uncategorized.totalCards).toBe(2);
  });

  it('does not crash on a group-mode binder with empty filterGroups (F11)', () => {
    const cards = [makeCard(), makeCard()];
    const binder = makeBinder({ sectionMode: 'group', filterGroups: [] });
    let result!: ReturnType<typeof materializeBinders>;
    expect(() => {
      result = materializeBinders(cards, [binder], defaultOpts);
    }).not.toThrow();
    // No groups → no sections; the empty ruleset matches nothing, so the cards
    // fall through to uncategorized rather than crashing the whole view.
    expect(result.binders[0]?.sections ?? []).toHaveLength(0);
    expect(result.uncategorized.totalCards).toBe(2);
  });

  it('routes cards matching a binder rule into that binder', () => {
    const rareCard = makeCard({ rarity: 'rare' });
    const commonCard = makeCard({ rarity: 'common' });
    const binder = makeBinder({
      filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
      position: 0,
    });

    const { binders, uncategorized } = materializeBinders(
      [rareCard, commonCard],
      [binder],
      defaultOpts
    );
    expect(binders[0].totalCards).toBe(1);
    expect(uncategorized.totalCards).toBe(1);
  });

  it('routes card to the first matching binder (priority order)', () => {
    const card = makeCard({ rarity: 'rare', purchasePrice: 10 });
    const highValueBinder = makeBinder({ id: 'high', position: 0, filter: { priceMin: 5 } });
    const rareBinder = makeBinder({
      id: 'rare',
      position: 1,
      filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
    });

    const { binders } = materializeBinders([card], [highValueBinder, rareBinder], defaultOpts);
    const highBinder = binders.find((b) => b.def.id === 'high')!;
    const rarB = binders.find((b) => b.def.id === 'rare')!;
    expect(highBinder.totalCards).toBe(1);
    expect(rarB.totalCards).toBe(0);
  });

  it('respects binder position order regardless of array order', () => {
    const card = makeCard({ rarity: 'rare', purchasePrice: 10 });
    const rareBinder = makeBinder({
      id: 'rare',
      position: 0,
      filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
    });
    const highValueBinder = makeBinder({ id: 'high', position: 1, filter: { priceMin: 5 } });

    // Pass binders in reverse position order
    const { binders } = materializeBinders([card], [highValueBinder, rareBinder], defaultOpts);
    const rarB = binders.find((b) => b.def.id === 'rare')!;
    const highB = binders.find((b) => b.def.id === 'high')!;
    expect(rarB.totalCards).toBe(1);
    expect(highB.totalCards).toBe(0);
  });

  it('places cards in uncategorized when they match no binder', () => {
    const card = makeCard({ rarity: 'common' });
    const binder = makeBinder({
      filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
    });

    const { uncategorized } = materializeBinders([card], [binder], defaultOpts);
    expect(uncategorized.totalCards).toBe(1);
  });

  it('groups cards into pages using the pocket size', () => {
    // 10 cards into a 9-pocket binder = 2 pages (9 + 1)
    const cards = Array.from({ length: 10 }, () => makeCard({ colorIdentity: [] }));
    const binder = makeBinder({ filter: {}, sorts: [{ field: 'none', dir: 'asc' }] });

    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    const totalPages = binders[0].sections.reduce((s, sec) => s + sec.pages.length, 0);
    expect(totalPages).toBe(2);
  });

  it('uses binder pocketSize when set instead of the default 9', () => {
    const cards = Array.from({ length: 5 }, () => makeCard({ colorIdentity: [] }));
    const binder = makeBinder({
      filter: {},
      sorts: [{ field: 'none', dir: 'asc' }],
      pocketSize: 4,
    });

    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    expect(binders[0].effectivePocketSize).toBe(4);
    const totalPages = binders[0].sections.reduce((s, sec) => s + sec.pages.length, 0);
    expect(totalPages).toBe(2); // 4+1
  });

  it('chunks into pages of 12 for 12-pocket binders', () => {
    const cards = Array.from({ length: 25 }, () => makeCard({ colorIdentity: [] }));
    const binder = makeBinder({
      filter: {},
      sorts: [{ field: 'none', dir: 'asc' }],
      pocketSize: 12,
    });
    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    expect(binders[0].effectivePocketSize).toBe(12);
    expect(binders[0].totalPages).toBe(3); // ceil(25 / 12)
  });

  it('treats double-sided sheets as twice as many pages', () => {
    // 9-pocket double-sided binder: each sheet has 2 pages (front + back).
    // For chunking purposes that means cards still divide by pocketSize (9),
    // but one sheet of "real" capacity = 18 cards.
    const cards = Array.from({ length: 50 }, () => makeCard({ colorIdentity: [] }));
    const binder = makeBinder({
      filter: {},
      sorts: [{ field: 'none', dir: 'asc' }],
      pocketSize: 9,
      doubleSided: true,
    });
    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    expect(binders[0].effectivePocketSize).toBe(9);
    expect(binders[0].totalPages).toBe(6); // ceil(50 / 9)
    expect(binders[0].sections[0].pages[0].slots).toHaveLength(9);
  });

  describe('search filtering', () => {
    it('filters cards by name search — non-matching slots become null, page is kept', () => {
      const bolt = makeCard({ name: 'Lightning Bolt', colorIdentity: [], typeLine: 'Instant' });
      const ring = makeCard({ name: 'Sol Ring', colorIdentity: [], typeLine: 'Artifact' });
      const binder = makeBinder({ filter: {}, sorts: [{ field: 'none', dir: 'asc' }] });

      const { binders } = materializeBinders([bolt, ring], [binder], {
        ...defaultOpts,
        search: 'bolt',
      });
      const section = binders[0].sections[0];
      expect(section.cards).toHaveLength(1);
      expect(section.cards[0].name).toBe('Lightning Bolt');
    });

    it('drops pages with zero search matches', () => {
      // 10 cards, only one matches — the non-matching page should be dropped
      const matching = makeCard({ name: 'Lightning Bolt', colorIdentity: [] });
      const nonMatching = Array.from({ length: 9 }, () =>
        makeCard({ name: 'Sol Ring', colorIdentity: [] })
      );
      const binder = makeBinder({ filter: {}, sorts: [{ field: 'none', dir: 'asc' }] });

      const { binders } = materializeBinders([matching, ...nonMatching], [binder], {
        ...defaultOpts,
        search: 'bolt',
      });
      const pages = binders[0].sections.flatMap((s) => s.pages);
      expect(pages).toHaveLength(1);
    });

    it('preserves original page number when filtering', () => {
      // Put matching card on page 2 (index 9 in a 9-pocket binder)
      const filler = Array.from({ length: 9 }, () =>
        makeCard({ name: 'Filler', colorIdentity: [] })
      );
      const target = makeCard({ name: 'Target Card', colorIdentity: [] });
      const binder = makeBinder({ filter: {}, sorts: [{ field: 'none', dir: 'asc' }] });

      const { binders } = materializeBinders([...filler, target], [binder], {
        ...defaultOpts,
        search: 'target',
      });
      const pages = binders[0].sections.flatMap((s) => s.pages);
      expect(pages).toHaveLength(1);
      expect(pages[0].pageNum).toBe(2);
    });
  });

  it('groups by color when primary sort is "color"', () => {
    const redCard = makeCard({ name: 'Red', colorIdentity: ['R'], typeLine: 'Instant', cmc: 1 });
    const blueCard = makeCard({ name: 'Blue', colorIdentity: ['U'], typeLine: 'Instant', cmc: 1 });
    const binder = makeBinder({ filter: {}, sorts: [{ field: 'color', dir: 'asc' }] });

    const { binders } = materializeBinders([redCard, blueCard], [binder], defaultOpts);
    const keys = binders[0].sections.map((s) => s.key);
    expect(keys).toContain('U');
    expect(keys).toContain('R');
    expect(keys.indexOf('U')).toBeLessThan(keys.indexOf('R'));
  });

  it('groups by type when primary sort is "type"', () => {
    const cards = [
      makeCard({ name: 'Bolt', typeLine: 'Instant', colorIdentity: ['R'] }),
      makeCard({ name: 'Bear', typeLine: 'Creature — Bear', colorIdentity: ['G'] }),
    ];
    const binder = makeBinder({ filter: {}, sorts: [{ field: 'type', dir: 'asc' }] });

    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    const keys = binders[0].sections.map((s) => s.key);
    expect(keys).toEqual(['creature', 'instant']);
    expect(binders[0].sections[0].label).toBe('Creature');
  });

  it('groups by cmc when primary sort is "cmc"', () => {
    const cards = [
      makeCard({ name: 'Three', cmc: 3, typeLine: 'Instant' }),
      makeCard({ name: 'One', cmc: 1, typeLine: 'Instant' }),
      makeCard({ name: 'Big', cmc: 9, typeLine: 'Sorcery' }),
    ];
    const binder = makeBinder({ filter: {}, sorts: [{ field: 'cmc', dir: 'asc' }] });

    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    expect(binders[0].sections.map((s) => s.key)).toEqual(['cmc-1', 'cmc-3', 'cmc-7+']);
    expect(binders[0].sections[2].label).toBe('CMC 7+');
  });

  it('honors a primary sort that has no section grouping, in both directions', () => {
    // Regression: fields with no section bucket (collectorNumber, quantity,
    // treatment, finish, date*) all land in the single "All cards" group, and
    // the leaf sort used to drop the primary entry — so asc and desc produced
    // byte-identical orders.
    const cards = ['10', '2', '33'].map((collectorNumber) =>
      makeCard({ name: `Card ${collectorNumber}`, collectorNumber })
    );
    const numbersFor = (dir: 'asc' | 'desc') => {
      const binder = makeBinder({ filter: {}, sorts: [{ field: 'collectorNumber', dir }] });
      const { binders } = materializeBinders(cards, [binder], defaultOpts);
      return binders[0].sections.flatMap((s) => s.cards.map((c) => c.collectorNumber));
    };

    expect(numbersFor('asc')).toEqual(['2', '10', '33']);
    expect(numbersFor('desc')).toEqual(['33', '10', '2']);
  });

  it('sorts within a bucketed section by the primary field (cmc 7+)', () => {
    const cards = [9, 7, 12].map((cmc) => makeCard({ name: `C${cmc}`, cmc, typeLine: 'Sorcery' }));
    const binder = makeBinder({ filter: {}, sorts: [{ field: 'cmc', dir: 'asc' }] });

    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    const bucket = binders[0].sections.find((s) => s.key === 'cmc-7+')!;
    expect(bucket.cards.map((c) => c.cmc)).toEqual([7, 9, 12]);
  });

  it('produces one "ALL" section when primary sort is "none"', () => {
    const cards = [makeCard({ colorIdentity: ['R'] }), makeCard({ colorIdentity: ['U'] })];
    const binder = makeBinder({ filter: {}, sorts: [{ field: 'none', dir: 'asc' }] });

    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    expect(binders[0].sections).toHaveLength(1);
    expect(binders[0].sections[0].key).toBe('ALL');
    expect(binders[0].sections[0].label).toBe('All cards');
  });

  describe('OR-groups (filterGroups)', () => {
    it('matches a card if it satisfies ANY group', () => {
      // Group A: commons/uncommons priced ≥ $0.70
      // Group B: top-100 EDH regardless of price
      const cheapCommon = makeCard({ rarity: 'common', purchasePrice: 0.05 }); // matches neither
      const dollarUncommon = makeCard({ rarity: 'uncommon', purchasePrice: 1.5 }); // matches A
      const popularRare = makeCard({ rarity: 'rare', purchasePrice: 0.1, edhrecRank: 42 }); // matches B
      const both = makeCard({ rarity: 'common', purchasePrice: 5, edhrecRank: 50 }); // matches A and B

      const binder = makeBinder({
        sorts: [{ field: 'none', dir: 'asc' }],
        filterGroups: [
          {
            name: 'Commons over $0.70',
            filter: {
              rarities: {
                chips: [
                  { value: 'common', negate: false },
                  { value: 'uncommon', negate: false },
                ],
                joiners: ['OR'],
              },
              priceMin: 0.7,
            },
          },
          {
            name: 'Top 100 EDH',
            filter: { edhrecRankMax: 100 },
          },
        ],
      });

      const { binders, uncategorized } = materializeBinders(
        [cheapCommon, dollarUncommon, popularRare, both],
        [binder],
        defaultOpts
      );
      // Three cards match at least one group; deduplicated.
      expect(binders[0].totalCards).toBe(3);
      expect(uncategorized.totalCards).toBe(1);
    });

    it('a single empty group still matches every card', () => {
      const binder = makeBinder({
        sorts: [{ field: 'none', dir: 'asc' }],
        filterGroups: [{ filter: {} }],
      });
      const { binders } = materializeBinders([makeCard(), makeCard()], [binder], defaultOpts);
      expect(binders[0].totalCards).toBe(2);
    });
  });

  describe('manual mode', () => {
    it('manual binder only shows pinned cards', () => {
      const rareCard = makeCard({ rarity: 'rare', name: 'Pinned Rare' });
      const commonCard = makeCard({ rarity: 'rare', name: 'Unpinned Rare' });
      const binder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        mode: 'manual',
        pinnedCopyIds: [rareCard.copyId],
      });
      const { binders, uncategorized } = materializeBinders(
        [rareCard, commonCard],
        [binder],
        defaultOpts
      );
      expect(binders[0].totalCards).toBe(1);
      expect(uncategorized.totalCards).toBe(1);
    });

    it('manual binder does not steal rule matches from downstream binders', () => {
      const card = makeCard({ rarity: 'rare' });
      const manualBinder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        mode: 'manual',
        position: 0,
      });
      const rulesBinder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        position: 1,
      });
      const { binders } = materializeBinders([card], [manualBinder, rulesBinder], defaultOpts);
      expect(binders[0].totalCards).toBe(0);
      expect(binders[1].totalCards).toBe(1);
    });

    it('a pin wins over an exclusion on the same binder (pins are the stronger signal)', () => {
      // Previously this contradictory state (pinned AND excluded on the same
      // binder) silently vanished the card into limbo — visible in NO binder
      // and not in uncategorized either, because the post-hoc exclusion filter
      // applied to every bucket entry regardless of how it got claimed. Pins
      // bypass rule routing and are documented (next-match.ts) as the
      // strongest, explicit signal, so a pin now wins outright — matching
      // nextBinderMatch's own pin-before-exclusion precedence.
      const card = makeCard({ name: 'Excluded Pin' });
      const binder = makeBinder({
        mode: 'manual',
        pinnedCopyIds: [card.copyId],
        excludedCopyIds: [card.copyId],
      });
      const { binders, uncategorized } = materializeBinders([card], [binder], defaultOpts);
      expect(binders[0].totalCards).toBe(1);
      expect(uncategorized.totalCards).toBe(0);
    });

    it('switching back to rules restores normal routing', () => {
      const card = makeCard({ rarity: 'rare' });
      const binder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        mode: 'rules',
      });
      const { binders } = materializeBinders([card], [binder], defaultOpts);
      expect(binders[0].totalCards).toBe(1);
    });

    it('undefined mode defaults to rules behavior', () => {
      const card = makeCard({ rarity: 'rare' });
      const binder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
      });
      expect(binder.mode).toBeUndefined();
      const { binders } = materializeBinders([card], [binder], defaultOpts);
      expect(binders[0].totalCards).toBe(1);
    });
  });

  describe('exclusion fall-through (E88)', () => {
    it('a copy excluded from the first matching binder falls through to the next matching binder', () => {
      const card = makeCard({ rarity: 'rare' });
      const first = makeBinder({
        id: 'first',
        position: 0,
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        excludedCopyIds: [card.copyId],
      });
      const second = makeBinder({
        id: 'second',
        position: 1,
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
      });
      const { binders, uncategorized } = materializeBinders([card], [first, second], defaultOpts);
      const byId = Object.fromEntries(binders.map((b) => [b.def.id, b.totalCards]));
      expect(byId.first).toBe(0);
      expect(byId.second).toBe(1);
      expect(uncategorized.totalCards).toBe(0);
    });

    it('a copy excluded from the only matching binder lands in uncategorized, not limbo', () => {
      const card = makeCard({ rarity: 'rare' });
      const binder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        excludedCopyIds: [card.copyId],
      });
      const { binders, uncategorized } = materializeBinders([card], [binder], defaultOpts);
      expect(binders[0].totalCards).toBe(0);
      expect(uncategorized.totalCards).toBe(1);
      expect(uncategorized.sections.flatMap((s) => s.cards.map((c) => c.copyId))).toEqual([
        card.copyId,
      ]);
    });

    it('keepPrintingsTogether does not promote a sibling copy the binder excludes', () => {
      const pricey = makeCard({
        copyId: 'pricey',
        name: 'Atraxa',
        oracleId: 'atx',
        scryfallId: 'atx-set1',
        purchasePrice: 3,
      });
      const bulk = makeCard({
        copyId: 'bulk',
        name: 'Atraxa',
        oracleId: 'atx',
        scryfallId: 'atx-set2',
        purchasePrice: 0.1,
      });
      const binder = makeBinder({
        filter: { priceMin: 0.5 },
        keepPrintingsTogether: true,
        excludedCopyIds: ['bulk'],
      });
      const { binders, uncategorized } = materializeBinders([pricey, bulk], [binder], defaultOpts);
      expect(binders[0].sections.flatMap((s) => s.cards.map((c) => c.copyId))).toEqual(['pricey']);
      // The excluded sibling stays out of this binder. It has nowhere else to
      // match, so it lands in uncategorized rather than being force-promoted.
      expect(uncategorized.sections.flatMap((s) => s.cards.map((c) => c.copyId))).toEqual(['bulk']);
    });
  });

  describe('hideDeckAllocated', () => {
    it('keeps allocated cards visible when hideDeckAllocated is undefined (default)', () => {
      const card = makeCard({ rarity: 'rare' });
      const binder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
      });
      const { binders, uncategorized } = materializeBinders([card], [binder], {
        ...defaultOpts,
        allocatedCopyIds: new Set([card.copyId]),
      });
      expect(binders[0].totalCards).toBe(1);
      expect(uncategorized.totalCards).toBe(0);
    });

    it('drops allocated rule-matched cards entirely when hideDeckAllocated is false', () => {
      const card = makeCard({ rarity: 'rare' });
      const binder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        hideDeckAllocated: false,
      });
      const { binders, uncategorized } = materializeBinders([card], [binder], {
        ...defaultOpts,
        allocatedCopyIds: new Set([card.copyId]),
      });
      expect(binders[0].totalCards).toBe(0);
      expect(uncategorized.totalCards).toBe(0);
    });

    it('drops allocated pinned cards but preserves pin metadata', () => {
      const card = makeCard({ rarity: 'common' });
      const binder = makeBinder({
        filter: {},
        mode: 'manual',
        pinnedCopyIds: [card.copyId],
        hideDeckAllocated: false,
      });
      const { binders, uncategorized } = materializeBinders([card], [binder], {
        ...defaultOpts,
        allocatedCopyIds: new Set([card.copyId]),
      });
      expect(binders[0].totalCards).toBe(0);
      expect(uncategorized.totalCards).toBe(0);
      expect(binders[0].def.pinnedCopyIds).toEqual([card.copyId]);
    });

    it('allocated card returns once un-allocated', () => {
      const card = makeCard({ rarity: 'rare' });
      const binder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        hideDeckAllocated: false,
      });
      const { binders } = materializeBinders([card], [binder], {
        ...defaultOpts,
        allocatedCopyIds: new Set(),
      });
      expect(binders[0].totalCards).toBe(1);
    });

    it('hide-mode binder swallows the card even if a later binder would match', () => {
      const card = makeCard({ rarity: 'rare' });
      const hideBinder = makeBinder({
        id: 'hide',
        position: 0,
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        hideDeckAllocated: false,
      });
      const fallback = makeBinder({
        id: 'fallback',
        position: 1,
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
      });
      const { binders, uncategorized } = materializeBinders([card], [hideBinder, fallback], {
        ...defaultOpts,
        allocatedCopyIds: new Set([card.copyId]),
      });
      expect(binders.find((b) => b.def.id === 'hide')!.totalCards).toBe(0);
      expect(binders.find((b) => b.def.id === 'fallback')!.totalCards).toBe(0);
      expect(uncategorized.totalCards).toBe(0);
    });

    it('does not affect non-allocated cards in a hide-mode binder', () => {
      const allocatedCard = makeCard({ rarity: 'rare' });
      const freeCard = makeCard({ rarity: 'rare' });
      const binder = makeBinder({
        filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        hideDeckAllocated: false,
      });
      const { binders } = materializeBinders([allocatedCard, freeCard], [binder], {
        ...defaultOpts,
        allocatedCopyIds: new Set([allocatedCard.copyId]),
      });
      expect(binders[0].totalCards).toBe(1);
    });
  });
});

describe('keepPrintingsTogether', () => {
  const copyIds = (b: { sections: { cards: EnrichedCard[] }[] }) =>
    b.sections.flatMap((s) => s.cards.map((c) => c.copyId)).sort();

  // A legendary creature owned in two printings: a pricey one and a bulk one.
  const pricey = () =>
    makeCard({
      copyId: 'pricey',
      name: 'Atraxa',
      oracleId: 'atx',
      scryfallId: 'atx-set1',
      purchasePrice: 3,
    });
  const bulk = () =>
    makeCard({
      copyId: 'bulk',
      name: 'Atraxa',
      oracleId: 'atx',
      scryfallId: 'atx-set2',
      purchasePrice: 0.1,
    });

  it('flag off: only the matching printing lands in the binder (unchanged)', () => {
    const binder = makeBinder({ filter: { priceMin: 0.5 } });
    const { binders, uncategorized } = materializeBinders(
      [pricey(), bulk()],
      [binder],
      defaultOpts
    );
    expect(copyIds(binders[0])).toEqual(['pricey']);
    expect(uncategorized.sections.flatMap((s) => s.cards.map((c) => c.copyId))).toEqual(['bulk']);
  });

  it('flag on: a matching printing pulls in all owned copies; none left uncategorized', () => {
    const binder = makeBinder({ filter: { priceMin: 0.5 }, keepPrintingsTogether: true });
    const { binders, uncategorized } = materializeBinders(
      [pricey(), bulk()],
      [binder],
      defaultOpts
    );
    expect(copyIds(binders[0])).toEqual(['bulk', 'pricey']);
    expect(uncategorized.totalCards).toBe(0);
  });

  it('does not steal a copy already routed to an earlier binder (no duplication)', () => {
    const cheapBinder = makeBinder({ id: 'cheap', position: 0, filter: { priceMax: 0.5 } });
    const cmdrBinder = makeBinder({
      id: 'cmdr',
      position: 1,
      filter: { priceMin: 0.5 },
      keepPrintingsTogether: true,
    });
    const { binders } = materializeBinders(
      [pricey(), bulk()],
      [cheapBinder, cmdrBinder],
      defaultOpts
    );
    const byId = Object.fromEntries(binders.map((b) => [b.def.id, copyIds(b)]));
    expect(byId.cheap).toEqual(['bulk']); // bulk stays where it first matched
    expect(byId.cmdr).toEqual(['pricey']); // not promoted — precedence preserved
  });

  it('does not promote copies that lack an oracleId', () => {
    const a = makeCard({ copyId: 'a', name: 'X', purchasePrice: 3 }); // no oracleId
    const b = makeCard({ copyId: 'b', name: 'X', purchasePrice: 0.1 }); // no oracleId
    const binder = makeBinder({ filter: { priceMin: 0.5 }, keepPrintingsTogether: true });
    const { binders, uncategorized } = materializeBinders([a, b], [binder], defaultOpts);
    expect(copyIds(binders[0])).toEqual(['a']);
    expect(uncategorized.sections.flatMap((s) => s.cards.map((c) => c.copyId))).toEqual(['b']);
  });

  it('swallows a promoted copy that is deck-allocated when hideDeckAllocated=false', () => {
    const binder = makeBinder({
      filter: { priceMin: 0.5 },
      keepPrintingsTogether: true,
      hideDeckAllocated: false,
    });
    const { binders, uncategorized } = materializeBinders([pricey(), bulk()], [binder], {
      ...defaultOpts,
      allocatedCopyIds: new Set(['bulk']),
    });
    expect(copyIds(binders[0])).toEqual(['pricey']); // bulk not shown
    expect(uncategorized.totalCards).toBe(0); // bulk swallowed, not dumped to uncategorized
  });

  it('two flagged binders: earlier (by position) reclaims; later does not double-claim', () => {
    const b1 = makeBinder({
      id: 'b1',
      position: 0,
      filter: { priceMin: 0.5 },
      keepPrintingsTogether: true,
    });
    const b2 = makeBinder({
      id: 'b2',
      position: 1,
      filter: { priceMin: 0.5 },
      keepPrintingsTogether: true,
    });
    const { binders } = materializeBinders([pricey(), bulk()], [b1, b2], defaultOpts);
    const byId = Object.fromEntries(binders.map((b) => [b.def.id, copyIds(b)]));
    expect(byId.b1).toEqual(['bulk', 'pricey']);
    expect(byId.b2).toEqual([]);
  });

  it('manual-mode binders do not promote (no rules)', () => {
    const binder = makeBinder({
      mode: 'manual',
      keepPrintingsTogether: true,
      pinnedCopyIds: ['pricey'],
    });
    const { binders, uncategorized } = materializeBinders(
      [pricey(), bulk()],
      [binder],
      defaultOpts
    );
    expect(copyIds(binders[0])).toEqual(['pricey']); // only the pin
    expect(uncategorized.sections.flatMap((s) => s.cards.map((c) => c.copyId))).toEqual(['bulk']);
  });

  it('lists are inert: list associations on cards/opts never change binder membership', () => {
    const rareFilter = {
      filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
    };
    const rareBinder = makeBinder(rareFilter);

    // Baseline: pure rule routing with no list data anywhere.
    const baseline = materializeBinders(
      [makeCard({ rarity: 'rare' }), makeCard({ rarity: 'rare' })],
      [rareBinder],
      defaultOpts
    );
    expect(baseline.binders[0].totalCards).toBe(2);

    // Same two rare cards, but now each carries list-like associations a future
    // list↔card link could plausibly attach, and opts carries list-shaped extra
    // keys. Cast through unknown because none of these fields exist on the public
    // types today — that absence is exactly the contract under guard.
    const linkedRare = makeCard({
      rarity: 'rare',
      ...({ listIds: ['wishlist-1', 'buylist-2'], listEntryId: 'entry-9' } as object),
    } as Partial<EnrichedCard>);
    const unlinkedRare = makeCard({ rarity: 'rare' });
    const optsWithListData = {
      ...defaultOpts,
      ...({
        lists: [
          {
            id: 'wishlist-1',
            name: 'Wants',
            entries: [{ id: 'entry-9', name: linkedRare.name, scryfallId: linkedRare.scryfallId }],
          },
        ],
      } as object),
    } as typeof defaultOpts;

    const withListData = materializeBinders(
      [linkedRare, unlinkedRare],
      [rareBinder],
      optsWithListData
    );

    // Membership is identical to the baseline: both rares are still routed purely
    // by the rarity rule. The list link on a card and the list payload in opts
    // changed nothing — neither suppressed nor re-routed a card.
    expect(withListData.binders[0].totalCards).toBe(baseline.binders[0].totalCards);
    expect(withListData.binders[0].totalCards).toBe(2);
    expect(withListData.uncategorized.totalCards).toBe(0);
  });
});
describe('sectionMode: group', () => {
  it('produces one labeled section per filterGroup', () => {
    const red = makeCard({ colorIdentity: ['R'], rarity: 'rare' });
    const blue = makeCard({ colorIdentity: ['U'], rarity: 'uncommon' });
    const binder = makeBinder({
      filterGroups: [
        {
          name: 'Rares',
          filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        },
        {
          name: 'Uncommons',
          filter: { rarities: { chips: [{ value: 'uncommon', negate: false }], joiners: [] } },
        },
      ],
      sectionMode: 'group',
    });
    const { binders } = materializeBinders([red, blue], [binder], defaultOpts);
    const sections = binders[0].sections;
    expect(sections).toHaveLength(2);
    expect(sections[0].label).toBe('Rares');
    expect(sections[0].cards).toHaveLength(1);
    expect(sections[0].cards[0].copyId).toBe(red.copyId);
    expect(sections[1].label).toBe('Uncommons');
    expect(sections[1].cards[0].copyId).toBe(blue.copyId);
  });

  it('assigns a card to the FIRST matching group (first-match-wins)', () => {
    const card = makeCard({ rarity: 'rare', colorIdentity: ['R'] });
    const binder = makeBinder({
      filterGroups: [
        {
          name: 'Group A',
          filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        },
        {
          name: 'Group B',
          filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        },
      ],
      sectionMode: 'group',
    });
    const { binders } = materializeBinders([card], [binder], defaultOpts);
    const sections = binders[0].sections;
    // Only Group A should have a section (Group B is empty -> hidden)
    expect(sections).toHaveLength(1);
    expect(sections[0].label).toBe('Group A');
  });

  it('hides empty groups', () => {
    const card = makeCard({ rarity: 'rare' });
    const binder = makeBinder({
      filterGroups: [
        {
          name: 'Rares',
          filter: { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } },
        },
        {
          name: 'Commons',
          filter: { rarities: { chips: [{ value: 'common', negate: false }], joiners: [] } },
        },
      ],
      sectionMode: 'group',
    });
    const { binders } = materializeBinders([card], [binder], defaultOpts);
    const sections = binders[0].sections;
    expect(sections).toHaveLength(1);
    expect(sections[0].label).toBe('Rares');
  });

  it('falls back to "Rule N" for unnamed rules', () => {
    const card = makeCard({ rarity: 'common' });
    const binder = makeBinder({
      filterGroups: [
        { filter: { rarities: { chips: [{ value: 'common', negate: false }], joiners: [] } } },
      ],
      sectionMode: 'group',
    });
    const { binders } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].sections[0].label).toBe('Rule 1');
  });

  it('uses the group name when set', () => {
    const card = makeCard({ rarity: 'mythic' });
    const binder = makeBinder({
      filterGroups: [
        {
          name: 'Power Cards',
          filter: { rarities: { chips: [{ value: 'mythic', negate: false }], joiners: [] } },
        },
      ],
      sectionMode: 'group',
    });
    const { binders } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].sections[0].label).toBe('Power Cards');
  });
});

describe('pageBreakDepth', () => {
  const allSectionPageNums = (b: { sections: { pages: { pageNum: number }[] }[] }) =>
    b.sections.flatMap((sec) => sec.pages.map((p) => p.pageNum));
  const totalPagesOf = (b: { sections: { pages: unknown[] }[] }) =>
    b.sections.reduce((s: number, sec) => s + sec.pages.length, 0);

  it('N=1 (default): each primary-sort section starts its own page', () => {
    // 2 red + 2 blue, 9-pocket. depth=1 = existing behavior:
    // each color section starts a fresh page.
    const cards = [
      makeCard({ name: 'R1', colorIdentity: ['R'], cmc: 1, typeLine: 'Instant' }),
      makeCard({ name: 'R2', colorIdentity: ['R'], cmc: 2, typeLine: 'Instant' }),
      makeCard({ name: 'U1', colorIdentity: ['U'], cmc: 1, typeLine: 'Instant' }),
      makeCard({ name: 'U2', colorIdentity: ['U'], cmc: 2, typeLine: 'Instant' }),
    ];
    const binder = makeBinder({
      filter: {},
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pocketSize: 9,
      pageBreakDepth: 1,
    });
    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    const result = binders[0];
    // 2 sections (U then R in asc order), each on its own page
    expect(result.sections).toHaveLength(2);
    expect(totalPagesOf(result)).toBe(2);
    expect(result.sections[0].pages[0].pageNum).toBe(1);
    expect(result.sections[1].pages[0].pageNum).toBe(2);
  });

  it('N=1: page numbers run continuously across sections with no gaps', () => {
    // 10 red + 10 blue, 9-pocket.
    // Blue: ceil(10/9)=2 pages (1,2). Red: ceil(10/9)=2 pages (3,4).
    const reds = Array.from({ length: 10 }, (_, i) =>
      makeCard({ name: 'R' + i, colorIdentity: ['R'], cmc: (i % 5) + 1, typeLine: 'Instant' })
    );
    const blues = Array.from({ length: 10 }, (_, i) =>
      makeCard({ name: 'U' + i, colorIdentity: ['U'], cmc: (i % 5) + 1, typeLine: 'Instant' })
    );
    const binder = makeBinder({
      filter: {},
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pocketSize: 9,
      pageBreakDepth: 1,
    });
    const { binders } = materializeBinders([...reds, ...blues], [binder], defaultOpts);
    const result = binders[0];
    expect(result.sections).toHaveLength(2);
    // 20 cards: each section 10 cards → 2 pages each → 4 pages total
    expect(totalPagesOf(result)).toBe(4);
    const nums = allSectionPageNums(result).sort((a: number, b: number) => a - b);
    // Contiguous: no gaps between consecutive page numbers
    for (let i = 1; i < nums.length; i++) {
      expect(nums[i] - nums[i - 1]).toBeLessThanOrEqual(1);
    }
  });

  it('clamps a stored depth deeper than the user sort chain — never recurses into implicit tiebreakers', () => {
    // The user-visible failure this pins: a binder left with pageBreakDepth: 2
    // after its sort chain shrank to just [price]. effectiveSorts appends the
    // implicit tiebreakers (treatment/finish/name), so subSorts was non-empty
    // and materialize recursed into them — every price band grew a bogus
    // " · All cards" sub-level and packSections was silently ignored.
    const cards = [
      ...Array.from({ length: 3 }, (_, i) => makeCard({ name: 'Cheap' + i, purchasePrice: 0.5 })),
      ...Array.from({ length: 7 }, (_, i) => makeCard({ name: 'Mid' + i, purchasePrice: 3 })),
    ];
    const binder = makeBinder({
      filter: {},
      sorts: [{ field: 'price', dir: 'asc' }],
      pocketSize: 9,
      pageBreakDepth: 2, // stale — deeper than the 1-entry user chain
      packSections: 'continuous',
    });
    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    const result = binders[0];
    // Clean merged band labels, no " · All cards" recursion suffix…
    expect(result.sections.map((s) => s.label)).toEqual(['< $1 · $1 – $5']);
    // …and page filling applies again: the first page is completely full.
    expect(result.sections[0].pages[0].slots.every((c) => c !== null)).toBe(true);
    expect(totalPagesOf(result)).toBe(2);
  });

  it('N=2: secondary sort groups each start their own page', () => {
    // 9-pocket. Red CMC-1 = 5 cards, Red CMC-2 = 5 cards.
    // depth=1: 1 section (red), 10 cards → 2 pages packed together.
    // depth=2: 2 sub-sections (CMC-1 and CMC-2), each starting its own page.
    const redCmc1 = Array.from({ length: 5 }, (_, i) =>
      makeCard({ name: 'R1-' + i, colorIdentity: ['R'], cmc: 1, typeLine: 'Instant' })
    );
    const redCmc2 = Array.from({ length: 5 }, (_, i) =>
      makeCard({ name: 'R2-' + i, colorIdentity: ['R'], cmc: 2, typeLine: 'Instant' })
    );
    const binderD2 = makeBinder({
      filter: {},
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pocketSize: 9,
      pageBreakDepth: 2,
    });
    const binderD1 = makeBinder({
      filter: {},
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pocketSize: 9,
      pageBreakDepth: 1,
    });
    const cards = [...redCmc1, ...redCmc2];
    const { binders: d2 } = materializeBinders(cards, [binderD2], defaultOpts);
    const { binders: d1 } = materializeBinders(cards, [binderD1], defaultOpts);

    // depth=1: 1 red section, 10 cards packed into 2 pages
    expect(d1[0].sections).toHaveLength(1);
    expect(totalPagesOf(d1[0])).toBe(2);
    expect(d1[0].sections[0].pages[0].pageNum).toBe(1);
    expect(d1[0].sections[0].pages[1].pageNum).toBe(2);

    // depth=2: 2 sub-sections (cmc-1 and cmc-2), each starting its own page
    expect(d2[0].sections).toHaveLength(2);
    expect(totalPagesOf(d2[0])).toBe(2);
    expect(d2[0].sections[0].pages[0].pageNum).toBe(1);
    expect(d2[0].sections[1].pages[0].pageNum).toBe(2);
  });

  it('N=2: nested sub-sections carry the parent label and a unique key per parent', () => {
    // 2 colors × 2 CMCs, 1 card each → at depth 2 every (color, cmc) combo is
    // its own section. Labels must read "Parent · Leaf" and keys must be unique
    // across parents (two "cmc-1" sub-sections would otherwise collide).
    const cards = [
      makeCard({ name: 'R1', colorIdentity: ['R'], cmc: 1, typeLine: 'Instant' }),
      makeCard({ name: 'R2', colorIdentity: ['R'], cmc: 2, typeLine: 'Instant' }),
      makeCard({ name: 'U1', colorIdentity: ['U'], cmc: 1, typeLine: 'Instant' }),
      makeCard({ name: 'U2', colorIdentity: ['U'], cmc: 2, typeLine: 'Instant' }),
    ];
    const binder = makeBinder({
      filter: {},
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pocketSize: 9,
      pageBreakDepth: 2,
    });
    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    const sections = binders[0].sections;
    expect(sections).toHaveLength(4);
    // Every nested label carries the parent context via the " · " separator.
    for (const sec of sections) expect(sec.label).toContain(' · ');
    // Keys are unique across parent groups (no React-key collision).
    const keys = sections.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('leaf-never-breaks invariant: depth=2 with only 1 sort = same as depth=1', () => {
    // With only 1 sort, there is no secondary to break on — depth=2 behaves like depth=1.
    const cards = [
      makeCard({ name: 'R1', colorIdentity: ['R'], typeLine: 'Instant' }),
      makeCard({ name: 'R2', colorIdentity: ['R'], typeLine: 'Instant' }),
      makeCard({ name: 'U1', colorIdentity: ['U'], typeLine: 'Instant' }),
    ];
    const b1 = makeBinder({
      filter: {},
      sorts: [{ field: 'color', dir: 'asc' }],
      pocketSize: 9,
      pageBreakDepth: 1,
    });
    const b2 = makeBinder({
      filter: {},
      sorts: [{ field: 'color', dir: 'asc' }],
      pocketSize: 9,
      pageBreakDepth: 2,
    });

    const { binders: res1 } = materializeBinders(cards, [b1], defaultOpts);
    const { binders: res2 } = materializeBinders(cards, [b2], defaultOpts);

    expect(res1[0].sections).toHaveLength(res2[0].sections.length);
    expect(totalPagesOf(res1[0])).toBe(totalPagesOf(res2[0]));
    expect(allSectionPageNums(res1[0])).toEqual(allSectionPageNums(res2[0]));
  });

  it('undefined pageBreakDepth behaves like depth=1', () => {
    const cards = [
      makeCard({ name: 'R1', colorIdentity: ['R'], cmc: 1, typeLine: 'Instant' }),
      makeCard({ name: 'U1', colorIdentity: ['U'], cmc: 1, typeLine: 'Instant' }),
    ];
    const bUndef = makeBinder({
      filter: {},
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pocketSize: 9,
    });
    const b1 = makeBinder({
      filter: {},
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pocketSize: 9,
      pageBreakDepth: 1,
    });

    const { binders: rUndef } = materializeBinders(cards, [bUndef], defaultOpts);
    const { binders: r1 } = materializeBinders(cards, [b1], defaultOpts);

    expect(rUndef[0].sections).toHaveLength(r1[0].sections.length);
    expect(totalPagesOf(rUndef[0])).toBe(totalPagesOf(r1[0]));
    expect(allSectionPageNums(rUndef[0])).toEqual(allSectionPageNums(r1[0]));
  });

  it('pageBreakDepth=0 behaves like depth=1', () => {
    const cards = [
      makeCard({ name: 'R1', colorIdentity: ['R'], cmc: 1, typeLine: 'Instant' }),
      makeCard({ name: 'U1', colorIdentity: ['U'], cmc: 1, typeLine: 'Instant' }),
    ];
    const b0 = makeBinder({
      filter: {},
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pocketSize: 9,
      pageBreakDepth: 0,
    });
    const b1 = makeBinder({
      filter: {},
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pocketSize: 9,
      pageBreakDepth: 1,
    });

    const { binders: r0 } = materializeBinders(cards, [b0], defaultOpts);
    const { binders: r1 } = materializeBinders(cards, [b1], defaultOpts);

    expect(r0[0].sections).toHaveLength(r1[0].sections.length);
    expect(totalPagesOf(r0[0])).toBe(totalPagesOf(r1[0]));
    expect(allSectionPageNums(r0[0])).toEqual(allSectionPageNums(r1[0]));
  });
});

describe('sticky price retention', () => {
  const snapOf = (...cards: EnrichedCard[]) => ({
    at: 1,
    keys: cards.map((c) => printingFinishKey(c)),
    cardSnapshots: {},
  });

  it('keeps a reviewed card whose price fell within the margin of priceMin', () => {
    const card = makeCard({ purchasePrice: 9.6 });
    const binder = makeBinder({ filter: { priceMin: 10 }, lastReviewedSnapshot: snapOf(card) });
    const { binders, uncategorized } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].totalCards).toBe(1);
    expect(uncategorized.totalCards).toBe(0);
  });

  it('releases a reviewed card whose price moved decisively past the margin', () => {
    const card = makeCard({ purchasePrice: 9.4 });
    const binder = makeBinder({ filter: { priceMin: 10 }, lastReviewedSnapshot: snapOf(card) });
    const { binders, uncategorized } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].totalCards).toBe(0);
    expect(uncategorized.totalCards).toBe(1);
  });

  it('does not retain a card that was never reviewed into the binder', () => {
    const card = makeCard({ purchasePrice: 9.6 });
    const other = makeCard({ purchasePrice: 20 });
    const binder = makeBinder({ filter: { priceMin: 10 }, lastReviewedSnapshot: snapOf(other) });
    const { binders, uncategorized } = materializeBinders([card, other], [binder], defaultOpts);
    expect(binders[0].totalCards).toBe(1); // just `other`
    expect(uncategorized.totalCards).toBe(1);
  });

  it('sticky claim beats an earlier binder that now matches exactly (upward wobble)', () => {
    const card = makeCard({ purchasePrice: 10.2 });
    const high = makeBinder({ position: 0, filter: { priceMin: 10 } });
    const low = makeBinder({
      position: 1,
      filter: { priceMax: 10 },
      lastReviewedSnapshot: snapOf(card),
    });
    const { binders } = materializeBinders([card], [high, low], defaultOpts);
    expect(binders[0].totalCards).toBe(0);
    expect(binders[1].totalCards).toBe(1);
  });

  it('a snapshot binder that still matches exactly defers to first-match-wins (rule edits re-route)', () => {
    const card = makeCard({ purchasePrice: 5 });
    const catchAll = makeBinder({ position: 0 }); // empty filter matches everything
    const low = makeBinder({
      position: 1,
      filter: { priceMax: 10 },
      lastReviewedSnapshot: snapOf(card),
    });
    const { binders } = materializeBinders([card], [catchAll, low], defaultOpts);
    expect(binders[0].totalCards).toBe(1);
    expect(binders[1].totalCards).toBe(0);
  });

  it('an excluded copy is never sticky-retained', () => {
    const card = makeCard({ purchasePrice: 9.6 });
    const binder = makeBinder({
      filter: { priceMin: 10 },
      lastReviewedSnapshot: snapOf(card),
      excludedCopyIds: [card.copyId],
    });
    const { binders, uncategorized } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].totalCards).toBe(0);
    expect(uncategorized.totalCards).toBe(1);
  });

  it('a card with no price recorded is never sticky-retained', () => {
    const card = makeCard({ purchasePrice: 0 });
    const binder = makeBinder({ filter: { priceMin: 10 }, lastReviewedSnapshot: snapOf(card) });
    const { binders, uncategorized } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].totalCards).toBe(0);
    expect(uncategorized.totalCards).toBe(1);
  });

  it('a manual-mode binder never sticky-claims', () => {
    const card = makeCard({ purchasePrice: 9.6 });
    const binder = makeBinder({
      mode: 'manual',
      filter: { priceMin: 10 },
      lastReviewedSnapshot: snapOf(card),
    });
    const { binders, uncategorized } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].totalCards).toBe(0);
    expect(uncategorized.totalCards).toBe(1);
  });

  it('a sticky-claimed deck-allocated copy is swallowed by hideDeckAllocated=false', () => {
    const card = makeCard({ purchasePrice: 9.6 });
    const binder = makeBinder({
      filter: { priceMin: 10 },
      lastReviewedSnapshot: snapOf(card),
      hideDeckAllocated: false,
    });
    const { binders, uncategorized } = materializeBinders([card], [binder], {
      ...defaultOpts,
      allocatedCopyIds: new Set([card.copyId]),
    });
    expect(binders[0].totalCards).toBe(0);
    expect(uncategorized.totalCards).toBe(0); // swallowed, not uncategorized
  });
});

describe('Secret Lair drop sections + packSections', () => {
  /** `n` cards from one Secret Lair drop, released on `releasedAt`. */
  const drop = (name: string, n: number, releasedAt: string) =>
    Array.from({ length: n }, (_, i) =>
      makeCard({
        name: `${name} ${i}`,
        setCode: 'SLD',
        setName: 'Secret Lair Drop',
        sldDrop: name,
        sldDropReleasedAt: releasedAt,
      })
    );

  // The drop IS the set, so the plain set sorts section by drop — newest first
  // is `setReleaseDate` descending, which reads each drop's own release date.
  const sldBinder = (overrides: Partial<BinderDef> = {}) =>
    makeBinder({
      filter: {},
      sorts: [{ field: 'setReleaseDate', dir: 'desc' }],
      pocketSize: 12,
      ...overrides,
    });

  const twelve = { search: '' };

  // A rolling container set (The List, SLP, SLC, PRM) holds printings from
  // many dates. Each release day is its own section, so a 2026 printing can
  // never ride along with the set's 2021 one ahead of a 2023 set.
  it('splits a multi-date set by release day, whatever the array order', () => {
    const listCard = (name: string, releasedAt: string) =>
      makeCard({ name, setCode: 'PLST', setName: 'The List', releasedAt });
    const cmm = makeCard({ name: 'Cmm', setCode: 'CMM', setName: 'Commander Masters' });
    const setMap = {
      CMM: { code: 'CMM', name: 'Commander Masters', iconSvgUri: '', releasedAt: '2023-08-04' },
      PLST: { code: 'PLST', name: 'The List', iconSvgUri: '', releasedAt: '2020-09-26' },
    };
    const binder = makeBinder({
      filter: {},
      sorts: [{ field: 'setReleaseDate', dir: 'asc' }],
      pocketSize: 12,
    });
    for (const order of [
      [listCard('Late', '2026-01-01'), listCard('Early', '2021-01-01'), cmm],
      [listCard('Early', '2021-01-01'), listCard('Late', '2026-01-01'), cmm],
      [cmm, listCard('Late', '2026-01-01'), listCard('Early', '2021-01-01')],
    ]) {
      const { binders } = materializeBinders(order, [binder], { ...twelve, setMap });
      expect(binders[0].sections.map((s) => s.label)).toEqual([
        'The List · Jan 1, 2021',
        'Commander Masters',
        'The List · Jan 1, 2026',
      ]);
      expect(binders[0].sections.flatMap((s) => s.cards.map((c) => c.name))).toEqual([
        'Early',
        'Cmm',
        'Late',
      ]);
    }
  });

  // Real Scryfall printings (released_at as of 2026-09-26) with the drop the
  // shipped `sld-drops.json` gives them. Each row is a way the old per-set
  // sectioning put a card out of date order: SLD numbers with no MTGJSON drop
  // (one flat block pinned to 2019), SLP and SLC printings years after their
  // set date, and drop-map entries whose drop date isn't the printing's (Ral is
  // a 2019 War of the Spark bonus card MTGJSON files under a 2021 drop).
  it('never places an older printing after a newer one on real Secret Lair data', () => {
    const setName = {
      SLD: 'Secret Lair Drop',
      SLP: 'Secret Lair Promo',
      SLC: 'Secret Lair 30th Anniversary Countdown Kit',
    };
    const printings: Array<
      Partial<EnrichedCard> & { setCode: keyof typeof setName; releasedAt: string }
    > = [
      {
        setCode: 'SLD',
        collectorNumber: '12',
        name: 'Bitterblossom',
        releasedAt: '2019-12-03',
        sldDrop: 'Bitterblossom Dreams',
        sldDropReleasedAt: '2019-12-03',
      },
      {
        setCode: 'SLD',
        collectorNumber: '523',
        name: 'Ral, Storm Conduit',
        releasedAt: '2019-12-16',
        sldDrop: 'Culture Shocks Grixis',
        sldDropReleasedAt: '2021-08-25',
      },
      {
        setCode: 'SLD',
        collectorNumber: '215',
        name: 'Goblin Rabblemaster',
        releasedAt: '2021-02-12',
        sldDrop: 'Valentines Day 2021',
        sldDropReleasedAt: '2021-04-13',
      },
      {
        setCode: 'SLD',
        collectorNumber: '710',
        name: 'Command Tower',
        releasedAt: '2022-12-02',
        sldDrop: 'Transformers One Shall Stand One Shall Fall',
        sldDropReleasedAt: '2022-12-19',
      },
      { setCode: 'SLD', collectorNumber: '916', name: 'Arcane Signet', releasedAt: '2026-08-17' },
      { setCode: 'SLD', collectorNumber: '219', name: 'Goblin', releasedAt: '2021-02-12' },
      { setCode: 'SLD', collectorNumber: '752', name: 'Relentless Rats', releasedAt: '2024-06-24' },
      { setCode: 'SLP', collectorNumber: '1', name: 'Brainstorm', releasedAt: '2023-02-19' },
      { setCode: 'SLP', collectorNumber: '35', name: 'Forest', releasedAt: '2026-05-01' },
      { setCode: 'SLC', collectorNumber: '1993', name: 'Shivan Dragon', releasedAt: '2022-11-01' },
      {
        setCode: 'SLC',
        collectorNumber: '1',
        name: 'Altar of the Brood',
        releasedAt: '2025-11-03',
      },
    ];
    const cards = printings.map((p) => makeCard({ ...p, setName: setName[p.setCode] }));
    const setMap = {
      SLD: { code: 'SLD', name: setName.SLD, iconSvgUri: '', releasedAt: '2019-12-02' },
      SLP: { code: 'SLP', name: setName.SLP, iconSvgUri: '', releasedAt: '2023-02-17' },
      SLC: { code: 'SLC', name: setName.SLC, iconSvgUri: '', releasedAt: '2022-11-01' },
    };
    for (const dir of ['asc', 'desc'] as const) {
      for (const packSections of [false, true, 'continuous'] as const) {
        const binder = makeBinder({
          filter: {},
          sorts: [{ field: 'setReleaseDate', dir }],
          packSections,
        });
        const { binders } = materializeBinders(cards, [binder], { ...twelve, setMap });
        const dates = binders[0].sections.flatMap((s) => s.cards.map((c) => c.releasedAt!));
        const expected = [...dates].sort();
        expect(dates).toEqual(dir === 'asc' ? expected : expected.reverse());
        expect(dates).toHaveLength(cards.length);
      }
    }
  });

  // The user's report (2026-09-26): both printings are Scryfall-dated
  // 2024-06-24, in different drop sections. Same day, same set → printed order.
  it('orders same-day Secret Lair sections by collector number, either direction', () => {
    const cards = [
      makeCard({
        name: 'Soul Warden',
        setCode: 'SLD',
        setName: 'Secret Lair Drop',
        collectorNumber: '1708',
        releasedAt: '2024-06-24',
        sldDrop: 'Featuring Julie Bell',
        sldDropReleasedAt: '2024-07-10',
      }),
      makeCard({
        name: 'Frilled Mystic',
        setCode: 'SLD',
        setName: 'Secret Lair Drop',
        collectorNumber: '786',
        releasedAt: '2024-06-24',
      }),
    ];
    for (const dir of ['asc', 'desc'] as const) {
      for (const packSections of [false, 'continuous'] as const) {
        const binder = makeBinder({
          filter: {},
          sorts: [{ field: 'setReleaseDate', dir }],
          pocketSize: 12,
          packSections,
        });
        const { binders } = materializeBinders(cards, [binder], twelve);
        expect(binders[0].sections.flatMap((s) => s.cards.map((c) => c.name))).toEqual([
          'Frilled Mystic',
          'Soul Warden',
        ]);
      }
    }
  });

  it('makes one section per drop, newest drop first', () => {
    const cards = [
      ...drop('Cats of Chaos', 5, '2026-06-16'),
      ...drop('Bitterblossom Dreams', 7, '2019-12-03'),
      ...drop('Goblin Storm', 4, '2026-05-18'),
    ];
    const { binders } = materializeBinders(cards, [sldBinder()], defaultOpts);
    expect(binders[0].sections.map((s) => s.label)).toEqual([
      'Cats of Chaos',
      'Goblin Storm',
      'Bitterblossom Dreams',
    ]);
  });

  it('leaves cards with no known drop under their real set, always trailing', () => {
    const cards = [
      ...drop('Cats of Chaos', 3, '2026-06-16'),
      makeCard({ name: 'Unmapped SLD number', setCode: 'SLD', setName: 'Secret Lair Drop' }),
    ];
    const { binders } = materializeBinders(cards, [sldBinder()], defaultOpts);
    const sections = binders[0].sections;
    // No release date for the flat SLD set (no setMap here) — so it sorts last
    // even though the sort is descending, rather than leading the binder.
    expect(sections.map((s) => s.label)).toEqual(['Cats of Chaos', 'Secret Lair Drop']);
    expect(sections[1].cards).toHaveLength(1);
  });

  it('sorting by set name puts each drop under its own name, not one SLD lump', () => {
    const cards = [
      ...drop('Goblin Storm', 2, '2026-05-18'),
      ...drop('Cats of Chaos', 2, '2026-06-16'),
    ];
    const { binders } = materializeBinders(
      cards,
      [sldBinder({ sorts: [{ field: 'setName', dir: 'asc' }] })],
      defaultOpts
    );
    expect(binders[0].sections.map((s) => s.label)).toEqual(['Cats of Chaos', 'Goblin Storm']);
  });

  it('migrates a binder saved with the retired sldDrop sort field', () => {
    const cards = [
      ...drop('Cats of Chaos', 2, '2026-06-16'),
      ...drop('Goblin Storm', 2, '2026-05-18'),
    ];
    const legacy = sldBinder({ sorts: [{ field: 'sldDrop' as SortField, dir: 'asc' }] });
    const { binders } = materializeBinders(cards, [legacy], defaultOpts);
    // Reads as the set sort it became — NOT one dead "All cards" section.
    expect(binders[0].sections.map((s) => s.label)).toEqual(['Cats of Chaos', 'Goblin Storm']);
    expect(binders[0].displaySorts).toEqual([{ field: 'setName', dir: 'asc' }]);
  });

  it('gives every drop its own page by default — the wasteful mode', () => {
    const cards = [
      ...drop('A', 5, '2026-03-03'),
      ...drop('B', 6, '2026-02-02'),
      ...drop('C', 5, '2026-01-01'),
    ];
    const { binders } = materializeBinders(cards, [sldBinder()], twelve);
    expect(binders[0].sections).toHaveLength(3);
    expect(binders[0].totalPages).toBe(3); // 16 cards, 20 empty slots
  });

  it('packSections flows drops onto shared pages without splitting one', () => {
    const cards = [
      ...drop('A', 5, '2026-03-03'),
      ...drop('B', 6, '2026-02-02'),
      ...drop('C', 5, '2026-01-01'),
    ];
    const { binders } = materializeBinders(cards, [sldBinder({ packSections: true })], twelve);
    const sections = binders[0].sections;
    // A(5)+B(6)=11 fits one 12-slot page; C(5) would overflow it, so C starts a
    // fresh page rather than being cut in half.
    expect(sections).toHaveLength(2);
    expect(sections[0].label).toBe('A · B');
    expect(sections[0].labels).toEqual(['A', 'B']);
    // Each card names its own drop, not the joined run — a card's context line
    // in the preview carousel reads "A", never "A · B · …".
    expect(sections[0].cardLabels).toEqual([...Array(5).fill('A'), ...Array(6).fill('B')]);
    expect(sections[1].label).toBe('C');
    expect(sections[1].labels).toBeUndefined();
    expect(sections[1].cardLabels).toBeUndefined();
    expect(binders[0].totalPages).toBe(2);
  });

  it('never splits a drop across a page boundary', () => {
    const sizes = [38, 11, 7, 7, 6, 6, 5, 5, 5, 1, 1];
    const cards = sizes.flatMap((n, i) =>
      drop(`Drop${String(i).padStart(2, '0')}`, n, `2026-${String(12 - i).padStart(2, '0')}-01`)
    );
    const { binders } = materializeBinders(cards, [sldBinder({ packSections: true })], twelve);

    for (const page of binders[0].sections.flatMap((s) => s.pages)) {
      const filled = page.slots.filter((c): c is EnrichedCard => c !== null);
      for (const name of new Set(filled.map((c) => c.sldDrop!))) {
        const onThisPage = filled.filter((c) => c.sldDrop === name).length;
        const total = sizes[Number(name.slice(4))];
        // A drop either sits wholly on this page, or is bigger than a page and
        // legitimately spans several. It may never merely straddle a boundary.
        expect(onThisPage === total || total > 12).toBe(true);
      }
    }
  });

  it('packs a real-shaped Secret Lair binder into far fewer pages', () => {
    // The drop sizes of an actual 199-card SLD collection, "Other printings" last.
    const sizes = [38, 11, 7, 7, 7, 7, 7, 6, 6, 6, 6, 6, 6, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 17];
    const cards = sizes.flatMap((n, i) =>
      drop(`Drop${i}`, n, `2026-01-${String(sizes.length - i).padStart(2, '0')}`)
    );
    const loose = materializeBinders(cards, [sldBinder()], twelve).binders[0];
    const packed = materializeBinders(cards, [sldBinder({ packSections: true })], twelve)
      .binders[0];

    expect(packed.totalCards).toBe(loose.totalCards);
    expect(loose.totalPages).toBe(28);
    expect(packed.totalPages).toBe(20);
  });

  it("packSections: 'continuous' closes sections only at exact page boundaries", () => {
    const cards = [
      ...drop('A', 5, '2026-05-01'),
      ...drop('B', 7, '2026-04-01'),
      ...drop('C', 4, '2026-03-01'),
      ...drop('D', 4, '2026-02-01'),
      ...drop('E', 8, '2026-01-01'),
    ];
    const { binders } = materializeBinders(
      cards,
      [sldBinder({ packSections: 'continuous' })],
      twelve
    );
    const sections = binders[0].sections;
    // A(5)+B(7) land exactly on the 12-slot boundary → the section closes.
    // C+D+E (16) run on together; only the binder's final page has empties.
    expect(sections.map((s) => s.labels ?? [s.label])).toEqual([
      ['A', 'B'],
      ['C', 'D', 'E'],
    ]);
    expect(binders[0].totalPages).toBe(3);
  });

  it("'continuous' lets a drop span a page boundary and stamps per-page labels", () => {
    const cards = [
      ...drop('A', 5, '2026-04-01'),
      ...drop('B', 10, '2026-03-01'),
      ...drop('C', 9, '2026-02-01'),
    ];
    const { binders } = materializeBinders(
      cards,
      [sldBinder({ packSections: 'continuous' })],
      twelve
    );
    const sections = binders[0].sections;
    expect(sections).toHaveLength(1);
    expect(sections[0].labels).toEqual(['A', 'B', 'C']);
    // B straddles the boundary: page 1 holds A + 7×B, page 2 holds 3×B + C.
    expect(sections[0].pages.map((p) => p.labels)).toEqual([
      ['A', 'B'],
      ['B', 'C'],
    ]);
    expect(binders[0].totalPages).toBe(2);
  });

  it("'continuous' leaves no empty pocket anywhere but the binder's final page", () => {
    const sizes = [38, 11, 7, 7, 7, 7, 7, 6, 6, 6, 6, 6, 6, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 17];
    const cards = sizes.flatMap((n, i) =>
      drop(`Drop${i}`, n, `2026-01-${String(sizes.length - i).padStart(2, '0')}`)
    );
    const { binders } = materializeBinders(
      cards,
      [sldBinder({ packSections: 'continuous' })],
      twelve
    );
    const total = sizes.reduce((a, b) => a + b, 0);
    expect(binders[0].totalPages).toBe(Math.ceil(total / 12)); // the true minimum
    const pages = binders[0].sections.flatMap((s) => s.pages);
    for (const page of pages.slice(0, -1)) {
      expect(page.slots.every((c) => c !== null)).toBe(true);
    }
  });
});

describe('sparePockets ("leave room")', () => {
  const opts = { search: '' };
  const colorCard = (name: string, color: string) => makeCard({ name, colorIdentity: [color] });
  const colorBinder = (overrides: Partial<BinderDef> = {}) =>
    makeBinder({
      filter: {},
      sorts: [{ field: 'color', dir: 'asc' }],
      pocketSize: 4,
      ...overrides,
    });
  const blanks = (slots: (EnrichedCard | null)[]) => slots.filter((s) => s === null).length;

  it('is a no-op at 0 (identical to leaving the field out)', () => {
    const cards = ['W1', 'W2', 'W3'].map((n) => colorCard(n, 'W')).concat(colorCard('U1', 'U'));
    const withField = materializeBinders(cards, [colorBinder({ sparePockets: 0 })], opts);
    const without = materializeBinders(cards, [colorBinder({})], opts);
    expect(withField.binders[0].sections).toEqual(without.binders[0].sections);
  });

  it("counts a section's own unfilled pockets toward the room, so no extra page is needed", () => {
    // 3 white cards on 4-pocket pages already leave 1 blank pocket.
    const cards = ['W1', 'W2', 'W3'].map((n) => colorCard(n, 'W'));
    const { binders } = materializeBinders(cards, [colorBinder({ sparePockets: 1 })], opts);
    expect(binders[0].sections[0].pages).toHaveLength(1);
    expect(blanks(binders[0].sections[0].pages[0].slots)).toBe(1);
  });

  it('adds a wholly blank page when a section ends exactly on a page boundary', () => {
    const cards = ['W1', 'W2', 'W3', 'W4'].map((n) => colorCard(n, 'W'));
    cards.push(colorCard('U1', 'U'));
    const { binders } = materializeBinders(cards, [colorBinder({ sparePockets: 2 })], opts);
    const white = binders[0].sections.find((s) => s.label === 'White')!;
    expect(white.pages).toHaveLength(2);
    expect(blanks(white.pages[0].slots)).toBe(0);
    expect(blanks(white.pages[1].slots)).toBe(4);
    // Blue starts on the next physical page, never on White's reserved one.
    const blue = binders[0].sections.find((s) => s.label === 'Blue')!;
    expect(blue.pages[0].pageNum).toBe(white.pages[1].pageNum + 1);
    expect(binders[0].totalPages).toBe(3);
  });

  it('is inert under either kind of page sharing', () => {
    const cards = ['W1', 'W2', 'U1'].map((n) => colorCard(n, n[0]));
    for (const packSections of [true, 'continuous'] as const) {
      const shared = materializeBinders(cards, [colorBinder({ packSections })], opts);
      const withRoom = materializeBinders(
        cards,
        [colorBinder({ packSections, sparePockets: 4 })],
        opts
      );
      expect(withRoom.binders[0].sections).toEqual(shared.binders[0].sections);
    }
  });

  it('applies to each sub-section under a deeper page break', () => {
    const cards = [
      makeCard({ name: 'W-1', colorIdentity: ['W'], cmc: 1 }),
      makeCard({ name: 'W-2', colorIdentity: ['W'], cmc: 1 }),
      makeCard({ name: 'W-3', colorIdentity: ['W'], cmc: 1 }),
      makeCard({ name: 'W-hi', colorIdentity: ['W'], cmc: 5 }),
    ];
    const binder = colorBinder({
      sorts: [
        { field: 'color', dir: 'asc' },
        { field: 'cmc', dir: 'asc' },
      ],
      pageBreakDepth: 2,
      sparePockets: 2,
    });
    const { binders } = materializeBinders(cards, [binder], opts);
    // [1,1,1] has 1 natural blank and needs a reserved page; [5] has 3 already.
    const cmc1 = binders[0].sections.find((s) => s.cards[0]?.cmc === 1)!;
    const cmc5 = binders[0].sections.find((s) => s.cards[0]?.cmc === 5)!;
    expect(cmc1.pages).toHaveLength(2);
    expect(blanks(cmc1.pages[1].slots)).toBe(4);
    expect(cmc5.pages).toHaveLength(1);
  });

  it('applies to rule sections too (sectionMode: group)', () => {
    const rare = { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } };
    const common = { rarities: { chips: [{ value: 'common', negate: false }], joiners: [] } };
    const cards = [
      makeCard({ name: 'R1', rarity: 'rare' }),
      makeCard({ name: 'R2', rarity: 'rare' }),
      makeCard({ name: 'R3', rarity: 'rare' }),
      makeCard({ name: 'R4', rarity: 'rare' }),
      makeCard({ name: 'C1', rarity: 'common' }),
    ];
    const binder = colorBinder({
      sectionMode: 'group',
      filterGroups: [
        { name: 'Rares', filter: rare },
        { name: 'Commons', filter: common },
      ],
      sparePockets: 4,
    });
    const { binders } = materializeBinders(cards, [binder], opts);
    const [rares, commons] = binders[0].sections;
    expect(rares.label).toBe('Rares');
    expect(rares.pages.map((p) => blanks(p.slots))).toEqual([0, 4]);
    // One common leaves 3 natural blanks, so a full page of room adds one page.
    expect(commons.pages.map((p) => blanks(p.slots))).toEqual([3, 4]);
    expect(commons.pages[0].pageNum).toBe(3);
  });

  it('leaves reserved pages out of a search, but keeps every later page number', () => {
    const cards = ['W1', 'W2', 'W3', 'W4'].map((n) => colorCard(n, 'W'));
    cards.push(colorCard('U1', 'U'));
    const def = colorBinder({ sparePockets: 4 });
    const plain = materializeBinders(cards, [def], opts).binders[0];
    const searched = materializeBinders(cards, [def], { search: 'W1' }).binders[0];
    const white = searched.sections.find((s) => s.label === 'White')!;
    expect(white.pages).toHaveLength(1); // the reserved page has no match
    const blueSearch = materializeBinders(cards, [def], { search: 'U1' }).binders[0];
    const bluePlain = plain.sections.find((s) => s.label === 'Blue')!;
    expect(blueSearch.sections[0].pages[0].pageNum).toBe(bluePlain.pages[0].pageNum);
  });

  it('clamps an absurd value instead of allocating thousands of pages', () => {
    const cards = [colorCard('W1', 'W')];
    const { binders } = materializeBinders(cards, [colorBinder({ sparePockets: 1e9 })], opts);
    expect(binders[0].totalPages).toBeLessThanOrEqual(5);
    for (const bad of [-3, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = materializeBinders(cards, [colorBinder({ sparePockets: bad })], opts);
      expect(r.binders[0].totalPages).toBeLessThanOrEqual(5);
    }
  });

  // Page-integrity invariants, swept across every pocket size, every filling
  // mode, both section sources and several amounts of room. Section sizes hit
  // an exact page boundary, a near-full page, a lone card and a section longer
  // than a page.
  describe('invariants', () => {
    const colorSizes = (pocket: number): [string, number][] => [
      ['W', pocket * 2],
      ['U', 1],
      ['B', pocket - 1],
      ['R', pocket + 3],
    ];
    const deck = (pocket: number) =>
      colorSizes(pocket).flatMap(([color, n]) =>
        Array.from({ length: n }, (_, i) =>
          makeCard({
            name: `${color}${String(i).padStart(2, '0')}`,
            colorIdentity: [color],
            rarity: color === 'W' ? 'rare' : color === 'U' ? 'uncommon' : 'common',
          })
        )
      );
    const byRarity = (value: string) => ({
      rarities: { chips: [{ value, negate: false }], joiners: [] },
    });

    for (const pocket of [4, 9, 12] as const) {
      for (const packSections of [false, true, 'continuous'] as const) {
        for (const sectionMode of ['sort', 'group'] as const) {
          for (const spare of [0, 1, Math.round(pocket / 2), pocket, pocket + 1]) {
            const title = `${pocket}-pocket, pack ${String(packSections)}, ${sectionMode}, room ${spare}`;
            it(title, () => {
              const cards = deck(pocket);
              const def = makeBinder({
                sorts: [
                  { field: 'color', dir: 'asc' },
                  { field: 'name', dir: 'asc' },
                ],
                pocketSize: pocket,
                packSections,
                sparePockets: spare,
                sectionMode,
                filterGroups:
                  sectionMode === 'group'
                    ? [
                        { name: 'Rares', filter: byRarity('rare') },
                        { name: 'Uncommons', filter: byRarity('uncommon') },
                        { name: 'Commons', filter: byRarity('common') },
                      ]
                    : [{ filter: {} }],
              });
              const binder = materializeBinders(cards, [def], opts).binders[0];
              const pages = binder.sections.flatMap((s) => s.pages);

              // Every page is a full pocket grid, numbered 1..N with no gaps,
              // and no page belongs to two sections.
              expect(pages.every((p) => p.slots.length === pocket)).toBe(true);
              expect(pages.map((p) => p.pageNum)).toEqual(pages.map((_, i) => i + 1));
              expect(binder.totalPages).toBe(pages.length);

              // Every card sits in exactly one pocket, in section order.
              const placed = pages.flatMap((p) => p.slots.filter((c) => c !== null));
              expect(placed).toEqual(binder.sections.flatMap((s) => s.cards));
              expect(placed).toHaveLength(cards.length);

              // No page is wholly blank unless it is room left on purpose.
              const roomActive = spare > 0 && packSections === false;
              if (!roomActive) {
                expect(pages.some((p) => p.slots.every((c) => c === null))).toBe(false);
              }

              for (const section of binder.sections) {
                const slots = section.pages.flatMap((p) => p.slots);
                const lastCard = slots.map((c) => c !== null).lastIndexOf(true);
                const trailing = slots.length - 1 - lastCard;
                if (roomActive) {
                  // At least the room asked for, and never a page more than needed.
                  expect(trailing).toBeGreaterThanOrEqual(spare);
                  expect(trailing < spare + pocket).toBe(true);
                  expect(section.labels).toBeUndefined(); // room never merges sections
                } else {
                  expect(trailing).toBeLessThan(pocket);
                }
              }

              // Room is inert under sharing: identical to asking for none.
              if (packSections !== false && spare > 0) {
                const none = materializeBinders(cards, [{ ...def, sparePockets: 0 }], opts)
                  .binders[0];
                expect(binder.sections).toEqual(none.sections);
              }

              // A search keeps each surviving page's physical number.
              const target = cards[cards.length - 1];
              const searched = materializeBinders(cards, [def], { search: target.name }).binders[0];
              const hit = searched.sections.flatMap((s) => s.pages);
              expect(hit).toHaveLength(1);
              const home = pages.find((p) => p.slots.includes(target))!;
              expect(hit[0].pageNum).toBe(home.pageNum);
            });
          }
        }
      }
    }
  });
});

describe('rule sections honor page filling (sectionMode: group, E473)', () => {
  const byRarity = (value: string) => ({
    rarities: { chips: [{ value, negate: false }], joiners: [] },
  });
  const def = (packSections: BinderDef['packSections']) =>
    makeBinder({
      sectionMode: 'group',
      pocketSize: 9,
      sorts: [{ field: 'name', dir: 'asc' }],
      filterGroups: [
        { name: 'Mythics', filter: byRarity('mythic') },
        { name: 'Rares', filter: byRarity('rare') },
      ],
      packSections,
    });
  const cards = [
    ...['M2', 'M1'].map((name) => makeCard({ name, rarity: 'mythic' })),
    ...['R3', 'R1', 'R2'].map((name) => makeCard({ name, rarity: 'rare' })),
  ];

  it('starts each rule on a fresh page by default', () => {
    const b = materializeBinders(cards, [def(false)], defaultOpts).binders[0];
    expect(b.sections.map((s) => s.label)).toEqual(['Mythics', 'Rares']);
    expect(b.totalPages).toBe(2);
  });

  it('shares a page when both rules fit, in rule order, each page naming its rules', () => {
    const b = materializeBinders(cards, [def(true)], defaultOpts).binders[0];
    expect(b.totalPages).toBe(1);
    expect(b.sections).toHaveLength(1);
    const [section] = b.sections;
    expect(section.labels).toEqual(['Mythics', 'Rares']);
    expect(section.cards.map((c) => c.name)).toEqual(['M1', 'M2', 'R1', 'R2', 'R3']);
    expect(section.cardLabels).toEqual(['Mythics', 'Mythics', 'Rares', 'Rares', 'Rares']);
    expect(section.pages[0].labels).toEqual(['Mythics', 'Rares']);
  });

  it('flows edge to edge under "No gaps"', () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      makeCard({ name: `M${i}`, rarity: 'mythic' })
    ).concat(cards.slice(2));
    const b = materializeBinders(many, [def('continuous')], defaultOpts).binders[0];
    // 8 mythics + 3 rares = 11 cards on 9-pocket pages: two pages, no blank before the rares.
    expect(b.totalPages).toBe(2);
    expect(b.sections[0].pages[0].labels).toEqual(['Mythics', 'Rares']);
  });
});

describe('page-break depth sorts the leaf by the FULL chain', () => {
  it('depth 2 keeps cards inside a sub-section ordered by the parent field', () => {
    // Primary price (sections), secondary quantity (all in one "All cards"
    // sub-bucket). Before the fix the leaf sorted by [quantity, tiebreakers]
    // only, so a "$20+ · All cards" section came out unsorted by price.
    const cards = [25, 60, 40, 99, 31].map((p) =>
      makeCard({ name: `P${p}`, purchasePrice: p, scryfallId: `s${p}` })
    );
    const binder = makeBinder({
      filter: {},
      sorts: [
        { field: 'price', dir: 'desc' },
        { field: 'quantity', dir: 'desc' },
      ],
      pageBreakDepth: 2,
    });
    const { binders } = materializeBinders(cards, [binder], defaultOpts);
    expect(binders[0].sections).toHaveLength(1);
    expect(binders[0].sections[0].cards.map((c) => c.purchasePrice)).toEqual([99, 60, 40, 31, 25]);
  });
});

describe('same-day sets under a Release-date sort', () => {
  const day = '2026-02-16';
  const setMap = {
    AAA: { code: 'AAA', name: 'Alpha Drop', iconSvgUri: '', releasedAt: day },
    MMM: { code: 'MMM', name: 'Middle Drop', iconSvgUri: '', releasedAt: day },
    ZZZ: { code: 'ZZZ', name: 'Zeta Drop', iconSvgUri: '', releasedAt: day },
    OLD: { code: 'OLD', name: 'Older Set', iconSvgUri: '', releasedAt: '2020-01-01' },
  };
  const cards = [
    makeCard({ name: 'z1', setCode: 'ZZZ', setName: 'Zeta Drop' }),
    makeCard({ name: 'a1', setCode: 'AAA', setName: 'Alpha Drop' }),
    makeCard({ name: 'm1', setCode: 'MMM', setName: 'Middle Drop' }),
    makeCard({ name: 'o1', setCode: 'OLD', setName: 'Older Set' }),
    makeCard({ name: 'z0', setCode: 'ZZZ', setName: 'Zeta Drop' }),
    makeCard({ name: 'a0', setCode: 'AAA', setName: 'Alpha Drop' }),
  ];
  const opts = { ...defaultOpts, setMap };

  it('"Newest first" orders same-day sections A → Z, not Z → A', () => {
    const binder = makeBinder({ filter: {}, sorts: [{ field: 'setReleaseDate', dir: 'desc' }] });
    const { binders } = materializeBinders(cards, [binder], opts);
    expect(binders[0].sections.map((s) => s.label)).toEqual([
      'Alpha Drop',
      'Middle Drop',
      'Zeta Drop',
      'Older Set',
    ]);
  });

  it("follows the chain's own Set direction when it has one", () => {
    const binder = makeBinder({
      filter: {},
      sorts: [
        { field: 'setReleaseDate', dir: 'desc' },
        { field: 'setName', dir: 'desc' },
      ],
    });
    const { binders } = materializeBinders(cards, [binder], opts);
    expect(binders[0].sections.map((s) => s.label)).toEqual([
      'Zeta Drop',
      'Middle Drop',
      'Alpha Drop',
      'Older Set',
    ]);
  });

  it('page filling keeps same-day sets contiguous instead of interleaving them by name', () => {
    const binder = makeBinder({
      filter: {},
      sorts: [{ field: 'setReleaseDate', dir: 'desc' }],
      packSections: 'continuous',
      pocketSize: 9,
    });
    const { binders } = materializeBinders(cards, [binder], opts);
    const merged = binders[0].sections[0];
    expect(merged.cards.map((c) => c.name)).toEqual(['a0', 'a1', 'm1', 'z0', 'z1', 'o1']);
    expect(merged.cardLabels).toEqual([
      'Alpha Drop',
      'Alpha Drop',
      'Middle Drop',
      'Zeta Drop',
      'Zeta Drop',
      'Older Set',
    ]);
  });
});

describe('quantity sort with a caller-supplied per-printing count', () => {
  it('uses opts.qtyByPrintingKey instead of counting the (collapsed) input', () => {
    const one = makeCard({ name: 'One', scryfallId: 'one' });
    const many = makeCard({ name: 'Many', scryfallId: 'many' });
    const binder = makeBinder({ filter: {}, sorts: [{ field: 'quantity', dir: 'desc' }] });
    const qtyByPrintingKey = new Map([
      [printingKey(one), 1],
      [printingKey(many), 4],
    ]);
    const { binders } = materializeBinders([one, many], [binder], {
      ...defaultOpts,
      qtyByPrintingKey,
    });
    expect(binders[0].sections[0].cards.map((c) => c.name)).toEqual(['Many', 'One']);
  });
});

describe('placement reasons', () => {
  const rare = { rarities: { chips: [{ value: 'rare', negate: false }], joiners: [] } };
  const red = { colorIdentity: { colors: ['R'], mode: 'all' as const } };

  it('names the rule group that filed a card, not just the binder', () => {
    const card = makeCard({ rarity: 'rare', colorIdentity: ['R'] });
    const binder = makeBinder({
      filterGroups: [
        { name: 'Blue', filter: { colorIdentity: { colors: ['U'], mode: 'all' } } },
        { name: 'Rares', filter: rare },
      ],
    });
    const { binders } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].reasons?.get(card.copyId)).toEqual({ kind: 'rule', group: 1 });
  });

  it('says a pin is a pin, even when a rule would have matched too', () => {
    const card = makeCard({ rarity: 'rare' });
    const binder = makeBinder({ filter: rare, pinnedCopyIds: [card.copyId] });
    const { binders } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].reasons?.get(card.copyId)).toEqual({ kind: 'pinned' });
  });

  it('tells a price-margin keep apart from a rule match', () => {
    const card = makeCard({ purchasePrice: 9.6 });
    const binder = makeBinder({
      filter: { priceMin: 10 },
      lastReviewedSnapshot: { at: 1, keys: [printingFinishKey(card)], cardSnapshots: {} },
    });
    const { binders } = materializeBinders([card], [binder], defaultOpts);
    expect(binders[0].reasons?.get(card.copyId)).toEqual({ kind: 'price-margin' });
  });

  it('tells a printing pulled in with its sibling apart from a rule match', () => {
    const foil = makeCard({ oracleId: 'o-bolt', rarity: 'rare' });
    const plain = makeCard({ oracleId: 'o-bolt', rarity: 'common' });
    const binder = makeBinder({ filter: rare, keepPrintingsTogether: true });
    const { binders } = materializeBinders([foil, plain], [binder], defaultOpts);
    expect(binders[0].reasons?.get(foil.copyId)).toEqual({ kind: 'rule', group: 0 });
    expect(binders[0].reasons?.get(plain.copyId)).toEqual({ kind: 'printings' });
  });

  // Every placement path records its reason: a new path that forgets would
  // leave a card the preview cannot explain.
  it('explains every copy in every binder', () => {
    const cards = [
      makeCard({ rarity: 'rare' }),
      makeCard({ rarity: 'common', colorIdentity: ['R'] }),
      makeCard({ rarity: 'common', colorIdentity: ['G'] }),
      makeCard({ oracleId: 'o-x', rarity: 'rare', colorIdentity: ['U'] }),
      makeCard({ oracleId: 'o-x', rarity: 'common', colorIdentity: ['U'] }),
    ];
    const pinned = makeCard({ rarity: 'uncommon', colorIdentity: ['W'] });
    const defs = [
      makeBinder({ id: 'a', position: 0, filter: rare, keepPrintingsTogether: true }),
      makeBinder({ id: 'b', position: 1, filter: red, pinnedCopyIds: [pinned.copyId] }),
      makeBinder({ id: 'c', position: 2 }),
    ];
    const { binders } = materializeBinders([...cards, pinned], defs, defaultOpts);
    for (const b of binders) {
      for (const section of b.sections) {
        for (const c of section.cards) {
          expect(b.reasons?.has(c.copyId), `${b.def.id}: ${c.copyId}`).toBe(true);
        }
      }
    }
  });
});

describe('manualOrder with a repeated id', () => {
  it('places that copy once', () => {
    const cards = [makeCard({ copyId: 'a' }), makeCard({ copyId: 'b' })];
    const { binders } = materializeBinders(
      cards,
      [makeBinder({ manualOrder: ['b', 'b', 'a', 'b'] })],
      defaultOpts
    );
    expect(binders[0].totalCards).toBe(2);
    expect(binders[0].sections[0].cards.map((c) => c.copyId)).toEqual(['b', 'a']);
  });
});

// E1198: a set printed over many days has one section per day, and every one of
// them read just "The List", so the headers could not be told apart.
describe('release-date section headers', () => {
  const card = (name: string, setName: string, releasedAt: string) =>
    makeCard({ name, setCode: setName.slice(0, 3).toUpperCase(), setName, releasedAt });

  it('dates a header only when its set name repeats', () => {
    const cards = [
      card('A', 'The List', '2023-09-08'),
      card('B', 'The List', '2024-02-09'),
      card('C', 'Dominaria', '2018-04-27'),
    ];
    const binder = makeBinder({ filter: {}, sorts: [{ field: 'setReleaseDate', dir: 'asc' }] });
    const { binders } = materializeBinders(cards, [binder], { search: '' });
    expect(binders[0].sections.map((s) => s.label)).toEqual([
      'Dominaria',
      'The List · Sep 8, 2023',
      'The List · Feb 9, 2024',
    ]);
  });
});
