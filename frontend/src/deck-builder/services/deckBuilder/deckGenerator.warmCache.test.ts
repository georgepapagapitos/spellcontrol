// E1142 item 1: the in-process generation cache holds only what was fetched,
// and every derived step (the owned-only wideners, the alternate-mode
// constraint, the combo and substitute notes) runs on every build, so a warm
// build is the deck a cold build of the same settings gives. Each case builds
// A, then B warm, and compares B with a cold B.
import './__fixtures__/settings-mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customization, EDHRECCombo, GeneratedDeck, ThemeResult } from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';
import {
  COMMANDER,
  KIN_CARDS,
  POOL,
  THIN_CARDS,
  THIN_COMMANDER,
  commanderPage,
  customization,
} from './__fixtures__/settings-universe';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { comboSeedSliceCount } from './deckGeneration/comboSeeding';
import { disclosureText } from './deckInvariants';
import { defaultCustomization } from '@/deck-builder/store';
import {
  fetchCommanderCombosRaw,
  fetchCommanderData,
  fetchCommanderThemeData,
} from '@/deck-builder/services/edhrec/client';
import {
  getGameChangerNames,
  prefetchBasicLands,
  searchCards,
} from '@/deck-builder/services/scryfall/client';

const THIN_OWNED = [
  ...THIN_CARDS.filter((_, i) => i % 2 === 0).map((c) => c.card.name),
  ...KIN_CARDS.map((c) => c.card.name),
];

function thin(patch: Partial<Customization> = {}): GenerationContext {
  return {
    commander: THIN_COMMANDER,
    partnerCommander: null,
    colorIdentity: ['G'],
    customization: customization({
      landCount: defaultCustomization.landCount,
      nonBasicLandCount: defaultCustomization.nonBasicLandCount,
      ...patch,
    }),
    selectedThemes: [],
  };
}

const ownedOnly = (): GenerationContext => ({
  ...thin({ collectionMode: true, collectionStrategy: 'full' }),
  collectionNames: new Set(THIN_OWNED),
});

/** Each bucket's names, every disclosure, and the mode descriptor. */
function fingerprint(deck: GeneratedDeck): string {
  const buckets = Object.entries(deck.categories)
    .map(
      ([k, cards]) =>
        `${k}: ${cards
          .map((c) => c.name)
          .sort()
          .join(', ')}`
    )
    .sort();
  return [...buckets, disclosureText(deck), `mode: ${deck.generationModeDetail ?? ''}`].join('\n');
}

const names = (deck: GeneratedDeck) =>
  Object.values(deck.categories).flatMap((cs) => cs.map((c) => c.name));

/** B cold, then A, then B warm. */
async function coldAndWarm(
  a: () => GenerationContext,
  b: () => GenerationContext
): Promise<{ cold: GeneratedDeck; first: GeneratedDeck; warm: GeneratedDeck }> {
  clearGenerationCache();
  const cold = await generateDeck(b());
  clearGenerationCache();
  const first = await generateDeck(a());
  const warm = await generateDeck(b());
  return { cold, first, warm };
}

beforeEach(() => clearGenerationCache());
afterEach(() => {
  vi.mocked(fetchCommanderThemeData).mockImplementation(async (name: string) =>
    commanderPage(name)
  );
  vi.mocked(fetchCommanderCombosRaw).mockImplementation(async () => []);
  vi.mocked(searchCards).mockImplementation(async () => ({ data: [] }) as never);
  clearGenerationCache();
});

describe('generation cache: a warm build is the cold build', () => {
  it('an owned-only build widened from a similar commander leaves the next any-card build alone', async () => {
    const { cold, first, warm } = await coldAndWarm(ownedOnly, () => thin());
    // Precondition: the owned-only build really widened its pool.
    expect(names(first).some((n) => n.startsWith('Kin_'))).toBe(true);
    expect(fingerprint(warm)).toBe(fingerprint(cold));
  }, 120_000);

  it('an any-card build leaves the next owned-only build its own widening and notes', async () => {
    const { cold, warm } = await coldAndWarm(() => thin(), ownedOnly);
    expect(fingerprint(warm)).toBe(fingerprint(cold));
  }, 120_000);

  it('theme order is part of the key: [a, b] then [b, a] builds what a cold [b, a] does', async () => {
    const theme = (slug: string): ThemeResult => ({
      name: slug,
      slug,
      source: 'edhrec',
      isSelected: true,
    });
    // The merged page takes the first theme's stats (themePages.ts).
    vi.mocked(fetchCommanderThemeData).mockImplementation(async (name: string, slug: string) => {
      const page = commanderPage(name);
      const [creature, enchantment] = slug === 'theme-a' ? [45, 2] : [12, 15];
      const typeDistribution = { ...page.stats.typeDistribution, creature, enchantment };
      return { ...page, stats: { ...page.stats, typeDistribution } };
    });
    const ctx = (order: string[]) => (): GenerationContext => ({
      commander: COMMANDER,
      partnerCommander: null,
      colorIdentity: ['G'],
      customization: customization(),
      selectedThemes: order.map(theme),
    });
    const { cold, warm } = await coldAndWarm(
      ctx(['theme-a', 'theme-b']),
      ctx(['theme-b', 'theme-a'])
    );
    expect(fingerprint(warm)).toBe(fingerprint(cold));
  }, 120_000);

  it('a failed combo fetch is not cached: the next build asks again and says so', async () => {
    vi.mocked(fetchCommanderCombosRaw).mockRejectedValue(new Error('offline'));
    const { cold, first, warm } = await coldAndWarm(
      () => thin({ comboCount: 0 }),
      () => thin({ comboCount: 2 })
    );
    expect(first.integrityNotes ?? []).not.toContain('Combo detection was skipped.');
    expect(cold.integrityNotes).toContain('Combo detection was skipped.');
    expect(fingerprint(warm)).toBe(fingerprint(cold));
    const calls = vi.mocked(fetchCommanderCombosRaw).mock.calls.length;
    await generateDeck(thin({ comboCount: 2 }));
    expect(vi.mocked(fetchCommanderCombosRaw).mock.calls.length).toBeGreaterThan(calls);
  }, 120_000);

  it('Many combos ranks combos by the commander page on a cold build as on a warm one', async () => {
    // The best-ranked combos are built from the page's least-played cards, the
    // rest from its mid-table: read against the page, the choice flips.
    const byInclusion = [...POOL.cardlists.allNonLand].sort((a, b) => a.inclusion - b.inclusion);
    const mid = Math.floor(byInclusion.length / 2);
    const combo = (i: number, a: string, b: string, rank: number): EDHRECCombo => ({
      comboId: `c${i}`,
      cards: [a, b].map((name) => ({ name, id: name })),
      results: ['Infinite mana'],
      deckCount: 100,
      rank,
      bracket: null,
      bracketTag: null,
      prereqCount: 0,
      cardCount: 2,
      href: null,
    });
    const combos = Array.from({ length: 12 }, (_, i) =>
      i < 6
        ? combo(i, byInclusion[2 * i].name, byInclusion[2 * i + 1].name, i + 1)
        : combo(i, byInclusion[mid + 2 * i].name, byInclusion[mid + 2 * i + 1].name, 14 + i)
    );
    expect(combos.length).toBeGreaterThan(comboSeedSliceCount(3, 99));
    vi.mocked(fetchCommanderCombosRaw).mockResolvedValue(combos);
    const many = (patch: Partial<Customization>) => (): GenerationContext => ({
      commander: COMMANDER,
      partnerCommander: null,
      colorIdentity: ['G'],
      customization: customization({ comboCount: 3, ...patch }),
      selectedThemes: [],
    });
    const { cold, warm } = await coldAndWarm(many({ deckBudget: 500 }), many({}));
    expect(fingerprint(warm)).toBe(fingerprint(cold));
  }, 120_000);

  it('the chosen color is part of the key: an art-theme build in red after one in blue', async () => {
    // A "choose a color" commander keeps its name; only its identity changes.
    const recolor = (color: string) =>
      [...POOL.scMap.values()]
        .filter((c) => c.color_identity.join() === 'G' && !c.type_line.includes('Land'))
        .slice(0, 60)
        .map((c) => {
          const card = {
            ...c,
            name: `${color} ${c.name}`,
            color_identity: [color],
            colors: [color],
          };
          POOL.scMap.set(card.name, card);
          return card;
        });
    const byColor: Record<string, ReturnType<typeof recolor>> = {
      U: recolor('U'),
      R: recolor('R'),
    };
    vi.mocked(searchCards).mockImplementation(async (_q: string, identity: string[]) => {
      const data = identity.flatMap((c) => byColor[c] ?? []);
      return { object: 'list', total_cards: data.length, has_more: false, data } as never;
    });
    const chosen = (color: string) => (): GenerationContext => ({
      commander: { ...COMMANDER, color_identity: [color] },
      partnerCommander: null,
      colorIdentity: [color],
      customization: customization({ generationMode: 'art-theme', artThemeTag: 'dragon' }),
      selectedThemes: [],
    });
    const { cold, warm } = await coldAndWarm(chosen('U'), chosen('R'));
    expect(names(cold).some((n) => n.startsWith('R '))).toBe(true);
    expect(fingerprint(warm)).toBe(fingerprint(cold));
  }, 120_000);

  it('a warm build loads the basics for its own Arena setting', async () => {
    await generateDeck(thin({ arenaOnly: false }));
    vi.mocked(prefetchBasicLands).mockClear();
    await generateDeck(thin({ arenaOnly: true }));
    expect(vi.mocked(prefetchBasicLands)).toHaveBeenCalledWith(true);
  }, 120_000);

  it('an art-theme build from cache keeps its pool constraint, descriptor and notes', async () => {
    const green = [...POOL.scMap.values()].filter(
      (c) => c.color_identity.every((x) => x === 'G') && !c.type_line.includes('Land')
    );
    const queries: string[] = [];
    vi.mocked(searchCards).mockImplementation(async (q: string) => {
      queries.push(q);
      return { object: 'list', total_cards: green.length, has_more: false, data: green } as never;
    });
    const art = () => thin({ generationMode: 'art-theme', artThemeTag: 'dragon' });
    clearGenerationCache();
    const cold = await generateDeck(art());
    const coldQueries = new Set(queries);
    queries.length = 0;
    const warm = await generateDeck(art());
    expect(cold.generationModeDetail).toBeTruthy();
    expect(fingerprint(warm)).toBe(fingerprint(cold));
    // Every search the warm build runs, the cold build ran too: the fills
    // still carry the pool's art: constraint.
    expect(queries.filter((q) => !coldQueries.has(q))).toEqual([]);
  }, 120_000);

  it('a warm regenerate asks the network for nothing new', async () => {
    // The fetches the generation cache owns.
    const owned = [fetchCommanderThemeData, fetchCommanderCombosRaw, getGameChangerNames];
    const ownedCalls = () => owned.reduce((n, f) => n + vi.mocked(f).mock.calls.length, 0);
    // An EDHREC page, as the EDHREC client keys its own page cache
    // (fetchCommanderData: name, budget, bracket).
    const pages = (from: number) =>
      vi
        .mocked(fetchCommanderData)
        .mock.calls.slice(from)
        .map(([name, budget, bracket]) => `${name}|${budget ?? ''}|${bracket ?? ''}`);
    for (const ctx of [() => thin(), ownedOnly]) {
      clearGenerationCache();
      const start = vi.mocked(fetchCommanderData).mock.calls.length;
      await generateDeck(ctx());
      const coldPages = new Set(pages(start));
      const mark = vi.mocked(fetchCommanderData).mock.calls.length;
      const before = ownedCalls();
      await generateDeck(ctx());
      expect(ownedCalls() - before).toBe(0);
      // Every page a warm build reads (the similar commander's, the budget
      // deck's) the cold build already loaded: the client serves it from cache.
      expect(pages(mark).filter((p) => !coldPages.has(p))).toEqual([]);
    }
  }, 120_000);
});
