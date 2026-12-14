// OFFLINE pairwise generation matrix: the settings matrix's fixture universe
// and mocks, but rows from a covering array (__fixtures__/pairwise-settings.ts)
// so every pair of setting values meets in some build, plus a seeded fuzz tail.
// Each build runs the committed invariant checker and the app's save gate; what
// fails on main today is pinned in __fixtures__/pairwise-known-failures.ts, by
// check and normalized detail (matrixSupport findingKey).
//
// Determinism, as metamorphic relations:
//   MR1  every row: the same input twice gives the same deck;
//   MR2  dedicated rows: build B right after build A, the generation cache
//        warm (same cache key, dataAcquisition.ts buildCacheKey; a setting
//        outside the key changed), gives the deck a cold build of B does;
//   MR3  per commander and strategy: with no collection passed, the
//        collection strategy, owned percent and the ignore-owned flags change
//        nothing.
// A deck compares by its buckets, every disclosure, and the report fields
// (buildAround, cardProvenance, bracketEstimation, targetMisses).
//
// Not covered by this matrix: bracket-signals, bracket-estimate and the role
// checks are vacuous here (the fixture cards carry no tagger tags and no stax
// or extra-turn names); they run on real cards in deckInvariantsSettings.test.ts
// and in the live harness. Not axes: generationMode and scryfallQuery (the
// alternative modes build from a live search the mocks answer empty), and
// currency (the fixture cards carry no EUR prices).
//
// Not a test file: deckGenerator.pairwise.part-{1..6}.test.ts each run a sixth
// of the rows and relations (PinnedPartSequencer pins part N to CI shard N).
//
// Env:
//   DECKGEN_FUZZ_SEED=<n>     a different fuzz tail (default below; the seed
//                             is in every fuzz row's name and failure message).
//                             Under another seed the fuzz rows are report-only
//                             for pinned finding classes and fail on a new one.
//   DECKGEN_FUZZ_ROWS=<n>     its length (default 6)
//   DECKGEN_MATRIX_RECORD=<file>  record each row's HARD findings and each
//                             relation as JSON lines instead of asserting (to
//                             refresh the pins)
import './__fixtures__/settings-mocks';
import { appendFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type {
  Customization,
  GeneratedDeck,
  ScryfallCard,
  ScryfallSearchResponse,
  ThemeResult,
} from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';
import {
  COLORLESS_COMMANDER,
  COMMANDER,
  GC_NAMES,
  KIN_CARDS,
  PARTNER,
  POOL,
  SIMIC_COMMANDER,
  THIN_CARDS,
  THIN_COMMANDER,
  commanderPage,
  customization,
  withPartner,
} from './__fixtures__/settings-universe';
import {
  DEFAULT_ROW,
  coveringArray,
  fuzzRows,
  rowName,
  type Row,
} from './__fixtures__/pairwise-settings';
import { KNOWN_MR, KNOWN_PAIRWISE } from './__fixtures__/pairwise-known-failures';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { disclosureText } from './deckInvariants';
import {
  expectDeckInvariants,
  knownClasses,
  orphanPins,
} from './deckGenerator.matrixSupport.test-matrix';
import {
  getCardByName,
  getGameChangerNames,
  searchCards,
} from '@/deck-builder/services/scryfall/client';
import { getDeckFormatConfig } from '@/deck-builder/lib/constants/archetypes';
import { defaultCustomization } from '@/deck-builder/store';

const DEFAULT_FUZZ_SEED = 20261213;
const FUZZ_SEED = Number(process.env.DECKGEN_FUZZ_SEED ?? DEFAULT_FUZZ_SEED);
const FUZZ_COUNT = Number(process.env.DECKGEN_FUZZ_ROWS ?? 6);
const RECORD = process.env.DECKGEN_MATRIX_RECORD;
/** A row builds twice (MR1), an MR2 relation three times. The slowest row took
 *  18 s locally and over the 60 s default under CI coverage. */
const ROW_TIMEOUT_MS = 240_000;
/** Another seed's rows have no pins of their own: report-only for known classes. */
const FUZZ_REPORT_ONLY = FUZZ_SEED !== DEFAULT_FUZZ_SEED ? knownClasses(KNOWN_PAIRWISE) : null;

interface NamedRow {
  name: string;
  row: Row;
  fuzz: boolean;
}
const ROWS: NamedRow[] = [
  ...coveringArray().map((row) => ({ name: rowName(row), row, fuzz: false })),
  ...fuzzRows(FUZZ_SEED, FUZZ_COUNT).map((row) => ({
    name: `fuzz(seed ${FUZZ_SEED}): ${rowName(row)}`,
    row,
    fuzz: true,
  })),
];

// ---- A row as a build ---------------------------------------------------------

const COMMANDERS: Record<Row['commander'], ScryfallCard> = {
  mono: COMMANDER,
  simic: SIMIC_COMMANDER,
  colorless: COLORLESS_COMMANDER,
};

const MUST = ['Creature_10', 'Relic_5', 'Offcolor Bolt'];
const BANS = ['Creature_13', 'Relic_7', 'Forest'];
const LOCKS = ['Creature_20', 'Relic_20', 'Gold_2'];
const ONE_SEED = ['Creature_6'];
const TWELVE_SEEDS = [
  ...[25, 26, 27, 28, 29, 30].map((i) => `Creature_${i}`),
  ...[25, 26, 27, 28, 29, 30].map((i) => `Relic_${i}`),
];
const TEMP_BANS = ['Creature_14', 'Relic_14'];
const TEMP_MUST = ['Creature_11', 'Relic_11'];
const PRESET_BANS = ['Creature_15', 'Relic_15', 'Blue_15'];
const THEMES: ThemeResult[] = [
  { name: 'Elves', slug: 'elves', source: 'edhrec', isSelected: true },
  { name: 'Tokens', slug: 'tokens', source: 'edhrec', isSelected: true },
];

function searchResult(data: ScryfallCard[]): ScryfallSearchResponse {
  return { object: 'list', total_cards: data.length, has_more: false, data };
}

/** Half the commander's page (every other card), lands included: what the player owns. */
function ownedNames(commander: ScryfallCard): string[] {
  const page = commanderPage(commander.name).cardlists;
  return [...page.allNonLand, ...page.lands].filter((_, i) => i % 2 === 0).map((c) => c.name);
}

function landCounts(row: Row, deckFormat: Customization['deckFormat']): Partial<Customization> {
  const config = getDeckFormatConfig(deckFormat);
  const [min, max] = config.landRange;
  if (row.lands === 'min') return { landCount: min, nonBasicLandCount: 0, landsExplicit: true };
  if (row.lands === 'max') return { landCount: max, nonBasicLandCount: max, landsExplicit: true };
  // The store's own defaults, untyped, so the auto-tune decides.
  return deckFormat === 99
    ? {
        landCount: defaultCustomization.landCount,
        nonBasicLandCount: defaultCustomization.nonBasicLandCount,
        landsExplicit: false,
      }
    : { landCount: config.defaultLands, nonBasicLandCount: 10 };
}

/** A card as the row's format wants it: Brawl-legal, or an uncommon for PDH (E530). */
function forFormat(card: ScryfallCard, format: Row['format']): ScryfallCard {
  if (format === 'brawl') return { ...card, legalities: { ...card.legalities, brawl: 'legal' } };
  if (format === 'paupercommander') return { ...card, rarity: 'uncommon' };
  return card;
}

export function rowContext(row: Row): GenerationContext {
  const format = row.format;
  const pair = row.partner === 'pair';
  const commander = forFormat(
    pair ? withPartner(COMMANDERS[row.commander]) : COMMANDERS[row.commander],
    format
  );
  const partner = pair ? forFormat(withPartner(PARTNER), format) : null;
  const deckFormat = format === 'brawl' ? 60 : 99;
  const owned = ownedNames(commander);
  const collected = row.collection !== 'none' && row.collection !== 'exclude';
  const num = (v: string) => (v === 'null' ? null : Number(v));
  const cz: Partial<Customization> = {
    mtgFormat: format,
    deckFormat,
    ...landCounts(row, deckFormat),
    collectionMode: row.collection !== 'none',
    collectionStrategy:
      row.collection === 'none' ? defaultCustomization.collectionStrategy : row.collection,
    collectionOwnedPercent: row.collection === 'partial' ? 50 : 75,
    ignoreOwnedBudget: row.ignoreOwned === 'budget',
    ignoreOwnedRarity: row.ignoreOwned === 'rarity',
    targetBracket: row.bracket === 'all' ? 'all' : (Number(row.bracket) as 1 | 2 | 3 | 4 | 5),
    deckBudget: num(row.budget),
    maxCardPrice: num(row.price),
    gameChangerLimit:
      row.gc === 'unlimited' || row.gc === 'none' ? row.gc : (Number(row.gc) as number),
    maxRarity: row.rarity === 'null' ? null : row.rarity,
    saltTolerance: Number(row.salt) as 0 | 1 | 2 | 3,
    comboCount: Number(row.combos),
    brewLevel: Number(row.brew),
    tempoAutoDetect: row.tempo === 'auto',
    tempoPacing: row.tempo === 'auto' ? 'balanced' : row.tempo,
    arenaOnly: row.arena === 'on',
    tinyLeaders: row.tiny === 'on',
    mustIncludeCards: row.must === 'some' ? MUST : [],
    bannedCards: row.bans === 'withBasic' ? BANS : [],
    lockedCards: row.locks === '3' ? LOCKS : [],
    buildAroundCards:
      row.buildAround === '1' ? ONE_SEED : row.buildAround === '12' ? TWELVE_SEEDS : [],
    manaPhilosophy:
      row.mana === 'on' ? { reliable: 0.4, greedy: 0.2, spelllands: 0.2, budget: 0.2 } : undefined,
    budgetOption: row.budgetOption,
    permanentsOnly: row.permanents === 'on',
    tempBannedCards: row.temp === 'some' ? TEMP_BANS : [],
    tempMustIncludeCards: row.temp === 'some' ? TEMP_MUST : [],
    banLists:
      row.banList === 'preset'
        ? [{ id: format, name: 'Format bans', cards: PRESET_BANS, isPreset: true, enabled: true }]
        : [],
    wholeDeckSearch: row.search === 'on',
  };
  return {
    commander,
    partnerCommander: partner,
    colorIdentity: [...new Set([...commander.color_identity, ...(partner?.color_identity ?? [])])],
    customization: customization(cz),
    selectedThemes: THEMES.slice(0, Number(row.themes)),
    collectionNames: collected ? new Set(owned) : undefined,
    collectionAvailableCounts:
      row.collection === 'available' ? new Map(owned.map((n) => [n, 2])) : undefined,
    excludedOwnedNames: row.collection === 'exclude' ? new Set([...owned, 'Forest']) : undefined,
    // The search stops at a swap count, not a wall clock, so a row is the
    // same deck on a loaded machine; two swaps keep a row inside the test
    // timeout under CI coverage (one row ran 60 s to the search's own stop).
    searchTimeBudgetMs: 600_000,
    searchMaxSwaps: 2,
  };
}

/** The mocks a build reads: Game Changers always, the PDH pool for PDH. */
export function setupMocks(format: Row['format'], ctx: GenerationContext): void {
  // A name outside the universe is a miss, as Scryfall answers it. The
  // settings matrix's Forest fallback would seat a Forest in the colorless
  // and Simic decks under another card's name.
  vi.mocked(getCardByName).mockImplementation(async (name: string) => {
    const card = POOL.scMap.get(name);
    if (!card) throw new Error(`No card named ${name}`);
    return card;
  });
  vi.mocked(getGameChangerNames).mockResolvedValue(new Set([...GC_NAMES, 'Relic_1', 'Relic_2']));
  const identity = new Set(ctx.colorIdentity);
  const pool =
    format === 'paupercommander'
      ? [...POOL.scMap.values()].filter(
          (c) =>
            c.legalities.paupercommander === 'legal' &&
            c.color_identity.every((x) => identity.has(x))
        )
      : [];
  vi.mocked(searchCards).mockImplementation(async () => searchResult(pool));
}

/** What MR1-MR3 compare: each bucket's names, every disclosure, the report fields. */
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
  const sorted = (o: Record<string, string> | undefined) =>
    o && Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  return [
    ...buckets,
    disclosureText(deck),
    `buildAround: ${JSON.stringify(deck.buildAround ?? null)}`,
    `cardProvenance: ${JSON.stringify(sorted(deck.cardProvenance) ?? null)}`,
    `bracketEstimation: ${JSON.stringify(deck.bracketEstimation ?? null)}`,
    `targetMisses: ${JSON.stringify(deck.targetMisses ?? null)}`,
  ].join('\n');
}

function firstDifference(a: string, b: string): string {
  const x = a.split('\n');
  const y = b.split('\n');
  const i = x.findIndex((line, k) => line !== y[k]);
  return i < 0 ? '(same)' : `${x[i]}\n${y[i] ?? '(missing)'}`;
}

/** `got` must equal `want`, or differ exactly as its KNOWN_MR pin says. */
function expectRelation(name: string, got: string, want: string): void {
  const diff = firstDifference(got, want);
  if (RECORD) {
    appendFileSync(RECORD, JSON.stringify({ relation: name, holds: got === want, diff }) + '\n');
    return;
  }
  const pin = KNOWN_MR[name];
  if (pin) {
    expect(diff, `${name}: pinned (${pin.why}); a different failure, or it now holds`).toBe(
      pin.diff
    );
    return;
  }
  expect(got, `${name} first difference:\n${diff}`).toBe(want);
}

async function build(ctx: GenerationContext): Promise<GeneratedDeck> {
  return generateDeck(ctx);
}

// ---- MR2: the warm-cache rows -------------------------------------------------
// Same cache key for A and B (commander, partner, themes, targetBracket,
// budgetOption, modeKey), a setting outside it changed. THIN_COMMANDER's page
// is thin and has a similar commander, so an owned-only build widens its pool.

const THIN_OWNED = [
  ...THIN_CARDS.filter((_, i) => i % 2 === 0).map((c) => c.card.name),
  ...KIN_CARDS.map((c) => c.card.name),
];

function thinContext(patch: Partial<Customization> = {}): GenerationContext {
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

interface CacheRow {
  name: string;
  a: () => GenerationContext;
  b: () => GenerationContext;
}

const CACHE_ROWS: CacheRow[] = [
  {
    name: 'owned-only (widened from a similar commander), then any card',
    a: () => ({
      ...thinContext({ collectionMode: true, collectionStrategy: 'full' }),
      collectionNames: new Set(THIN_OWNED),
    }),
    b: () => thinContext(),
  },
  {
    name: 'available only, then any card',
    a: () => ({
      ...thinContext({ collectionMode: true, collectionStrategy: 'available' }),
      collectionNames: new Set(THIN_OWNED),
      collectionAvailableCounts: new Map(THIN_OWNED.map((n) => [n, 1])),
    }),
    b: () => thinContext(),
  },
  {
    name: 'no budget, then a $25 budget',
    a: () => thinContext(),
    b: () => thinContext({ deckBudget: 25 }),
  },
  {
    name: 'no query, then a Scryfall query',
    a: () => thinContext(),
    b: () => thinContext({ scryfallQuery: 'cmc<=3' }),
  },
  {
    name: 'themes [elves, tokens], then [tokens, elves]',
    a: () => ({ ...thinContext(), selectedThemes: [...THEMES] }),
    b: () => ({ ...thinContext(), selectedThemes: [THEMES[1], THEMES[0]] }),
  },
];

// ---- The relations, spread across the parts -----------------------------------

interface Relation {
  name: string;
  run: () => Promise<void>;
}

const RELATIONS: Relation[] = [
  ...CACHE_ROWS.map((r): Relation => ({
    name: `MR2 ${r.name}`,
    run: async () => {
      setupMocks('commander', r.b());
      clearGenerationCache();
      const cold = fingerprint(await build(r.b()));
      clearGenerationCache();
      await build(r.a());
      const warm = fingerprint(await build(r.b()));
      clearGenerationCache();
      expectRelation(`MR2 ${r.name}`, warm, cold);
    },
  })),
  ...(['mono', 'simic', 'colorless'] as const).flatMap((commander) =>
    (['full', 'partial', 'available', 'prefer', 'exclude'] as const).map((strategy): Relation => ({
      name: `MR3 ${commander} strategy=${strategy}`,
      run: async () => {
        const base = { ...DEFAULT_ROW, commander };
        const baseCtx = rowContext(base);
        setupMocks(base.format, baseCtx);
        clearGenerationCache();
        const baseline = fingerprint(await build(baseCtx));
        clearGenerationCache();
        const ctx = rowContext(base);
        ctx.customization = {
          ...ctx.customization,
          collectionMode: true,
          collectionStrategy: strategy,
          collectionOwnedPercent: 30,
          ignoreOwnedBudget: true,
          ignoreOwnedRarity: true,
        };
        const deck = await build(ctx);
        clearGenerationCache();
        expectRelation(`MR3 ${commander} strategy=${strategy}`, fingerprint(deck), baseline);
      },
    }))
  ),
];

/** Every name a pin may use: the rows and every relation, MR1 included. */
export function matrixNames(): { rows: string[]; relations: string[] } {
  const rows = ROWS.filter((r) => !r.fuzz || !FUZZ_REPORT_ONLY).map((r) => r.name);
  return {
    rows,
    relations: [...rows.map((n) => `MR1 ${n}`), ...RELATIONS.map((r) => r.name)],
  };
}

// ---- The suite ---------------------------------------------------------------

export function runPairwiseMatrix(part: number, parts: number): void {
  const rows = ROWS.filter((_, i) => i % parts === part);
  const relations = RELATIONS.filter((_, i) => i % parts === part);
  describe(`generateDeck: pairwise settings matrix (${part + 1}/${parts})`, () => {
    it.each(rows.map((r): [string, NamedRow] => [r.name, r]))(
      '%s',
      async (name, nr) => {
        const ctx = rowContext(nr.row);
        setupMocks(nr.row.format, ctx);
        clearGenerationCache();
        let deck: GeneratedDeck | undefined;
        let error: string | undefined;
        try {
          deck = await build(ctx);
        } catch (e) {
          error = String(e);
        }
        clearGenerationCache();
        if (!deck) {
          if (RECORD) {
            appendFileSync(
              RECORD,
              JSON.stringify({ row: name, keys: [`errors: ${error}`] }) + '\n'
            );
            return;
          }
          expect.fail(`${name}: generation threw ${error}`);
        }
        expectDeckInvariants(
          name,
          deck,
          ctx,
          KNOWN_PAIRWISE,
          nr.fuzz ? (FUZZ_REPORT_ONLY ?? undefined) : undefined
        );
        // MR1: the same input again, cold.
        const again = await build(rowContext(nr.row));
        clearGenerationCache();
        expectRelation(`MR1 ${name}`, fingerprint(again), fingerprint(deck));
      },
      ROW_TIMEOUT_MS
    );

    for (const r of relations) it(r.name, r.run, ROW_TIMEOUT_MS);

    if (part !== 0 || RECORD) return;
    it('every pin names a row or a relation this matrix runs, and says why', () => {
      const { rows: rowNames, relations: relationNames } = matrixNames();
      const fuzzPin = (n: string) => !!FUZZ_REPORT_ONLY && n.startsWith('fuzz(');
      expect(orphanPins(KNOWN_PAIRWISE, rowNames).filter((n) => !fuzzPin(n))).toEqual([]);
      expect(orphanPins(KNOWN_MR, relationNames).filter((n) => !fuzzPin(n.slice(4)))).toEqual([]);
      const reasons = [...Object.values(KNOWN_PAIRWISE), ...Object.values(KNOWN_MR)];
      expect(reasons.filter((p) => p.why.includes('unclassified'))).toEqual([]);
    });
  });
}
