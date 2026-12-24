// EDHREC's `highliftcards` (and `battles`) lists are read apart from the pool:
// Coach must see them, generation must not (E1052). The parser used to drop
// them, so a commander's signature cards scored 0% and were offered as cuts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { fetchPartnerCommanderData, parseEdhrecResponse } from './client';
import { withUnpooledCards, withUnpooledRows } from './unpooled';
import { mergeThemeCardlists } from '../deckBuilder/deckGeneration/themePages';
import { buildCardInclusionMap, buildInclusionIndex } from '../deckBuilder/playRates';

const row = (name: string, decks: number, extra: object = {}) => ({
  name,
  sanitized: name.toLowerCase().replace(/[^a-z]+/g, '-'),
  num_decks: decks,
  potential_decks: 100,
  lift: 3,
  ...extra,
});

// Grand Arbiter Augustin IV's shape: the high-lift list comes before the type
// lists and names cards none of them carry.
const page = (cardlists: Array<{ tag: string; cardviews: ReturnType<typeof row>[] }>) =>
  parseEdhrecResponse(
    { container: { json_dict: { cardlists } } } as never,
    `test-${JSON.stringify(cardlists).length}`
  );

const GAA = () =>
  page([
    {
      tag: 'highliftcards',
      cardviews: [
        row('Thalia, Guardian of Thraben', 43),
        row('Spelltithe Enforcer', 43),
        row('Petrified Field', 34),
        // Also typed below: the typed row must survive whatever the order.
        row('Grand Abolisher', 60),
      ],
    },
    { tag: 'creatures', cardviews: [row('Grand Abolisher', 60)] },
    { tag: 'battles', cardviews: [row('Invasion of New Phyrexia', 6)] },
    { tag: 'lands', cardviews: [row('Command Tower', 80)] },
  ]);

const full = (name: string, type_line: string) => ({ name, type_line }) as ScryfallCard;
const lookup = async () =>
  new Map(
    [
      full('Thalia, Guardian of Thraben', 'Legendary Creature — Human Soldier'),
      full('Petrified Field', 'Land'),
      full('Invasion of New Phyrexia', 'Battle — Siege'),
    ].map((c) => [c.name, c])
  );

const UNPOOLED = [
  'Thalia, Guardian of Thraben',
  'Spelltithe Enforcer',
  'Petrified Field',
  'Invasion of New Phyrexia',
];

describe('unpooled cardlists', () => {
  it('reads them apart, leaving the generator pool and its index as they were', () => {
    const data = GAA();
    expect(data.analysisOnly?.map((c) => c.name).sort()).toEqual([...UNPOOLED].sort());
    expect(data.cardlists.allNonLand.map((c) => c.name)).toEqual(['Grand Abolisher']);
    expect(data.cardlists.creatures[0]).toMatchObject({ primary_type: 'Creature', inclusion: 60 });
    expect(data.cardlists.lands.map((c) => c.name)).toEqual(['Command Tower']);
    for (const name of UNPOOLED) expect(buildInclusionIndex(data).has(name)).toBe(false);
  });

  it("gives every listed card its play rate in Coach's map", () => {
    const names = [...UNPOOLED, 'Grand Abolisher', 'Command Tower', 'Storm Crow'];
    expect(buildCardInclusionMap(GAA(), names)).toEqual({
      'Thalia, Guardian of Thraben': 43,
      'Spelltithe Enforcer': 43,
      'Petrified Field': 34,
      'Invasion of New Phyrexia': 6,
      'Grand Abolisher': 60,
      'Command Tower': 80,
      'Storm Crow': 0,
    });
  });

  it('types them for the suggestion pools, leaving out what it cannot type', async () => {
    const typed = await withUnpooledCards(GAA(), lookup);
    const nonLand = typed.cardlists.allNonLand.map((c) => [c.name, c.primary_type]);
    expect(nonLand).toContainEqual(['Thalia, Guardian of Thraben', 'Creature']);
    expect(nonLand).toContainEqual(['Invasion of New Phyrexia', 'Battle']);
    expect(nonLand.map(([n]) => n)).not.toContain('Petrified Field');
    expect(nonLand.map(([n]) => n)).not.toContain('Spelltithe Enforcer');
    expect(typed.cardlists.lands.map((c) => c.name)).toContain('Petrified Field');
    expect(withUnpooledRows(GAA()).cardlists.allNonLand).toHaveLength(5);
  });

  it('keeps them through a theme merge, outside the pool and its overlap counts', () => {
    const merged = mergeThemeCardlists([GAA(), GAA()]);
    expect(merged.analysisOnly.map((c) => c.name).sort()).toEqual([...UNPOOLED].sort());
    expect(merged.themeOverlapCounts.has('Spelltithe Enforcer')).toBe(false);
    expect(merged.cardlists.allNonLand.map((c) => c.name)).toEqual(['Grand Abolisher']);
  });
});

describe('a partner pair with no page of its own', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps both halves' unpooled cards, outside the merged pool", async () => {
    const half = (highlift: string, creature: string) => ({
      container: {
        json_dict: {
          cardlists: [
            { tag: 'highliftcards', cardviews: [row(highlift, 30), row('Shared Pick', 20)] },
            { tag: 'creatures', cardviews: [row(creature, 50)] },
          ],
        },
      },
    });
    const pages: Record<string, object> = {
      'first-half.json': half('First Highlift', 'First Creature'),
      // The second half pools one of the first half's high-lift cards.
      'second-half.json': half('Second Highlift', 'First Highlift'),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const page = pages[String(url).replace(/^.*\//, '')];
        return new Response(JSON.stringify(page ?? {}), {
          status: page ? 200 : 404,
          headers: { 'X-Edhrec-Cache': 'hit' },
        });
      })
    );
    const data = await fetchPartnerCommanderData('First Half', 'Second Half');
    expect(data.cardlists.allNonLand.map((c) => c.name).sort()).toEqual([
      'First Creature',
      'First Highlift',
    ]);
    expect(data.analysisOnly?.map((c) => c.name).sort()).toEqual([
      'Second Highlift',
      'Shared Pick',
    ]);
  });
});
