// OFFLINE pairwise generation matrix: the settings matrix's fixture universe
// and mocks, but rows from a covering array (__fixtures__/pairwise-settings.ts)
// so every pair of setting values meets in some build, plus a seeded fuzz tail.
// Each build runs the committed invariant checker and the app's save gate; what
// fails on main today is pinned in __fixtures__/pairwise-known-failures.ts.
//
// Determinism, as metamorphic relations on the same builds:
//   MR1  the same input twice gives the same deck;
//   MR2  a build right after another one, the generation cache left warm,
//        gives the deck a cold build does;
//   MR3  with no collection passed, the collection strategy, owned percent
//        and the ignore-owned flags change nothing.
//
// Not a test file: deckGenerator.pairwise.part-{1..6}.test.ts each run a sixth
// of the rows (PinnedPartSequencer pins part N to CI shard N). The whole array
// runs in CI: all six parts took 10s on two workers on a dev Mac.
//
// Env:
//   DECKGEN_FUZZ_SEED=<n>     a different fuzz tail (default below; the seed
//                             is in every fuzz row's name and failure message)
//   DECKGEN_FUZZ_ROWS=<n>     its length (default 6)
//   DECKGEN_MATRIX_RECORD=<file>  record each row's HARD checks as JSON lines
//                             instead of asserting (to refresh the pins)
import './__fixtures__/settings-mocks';
import { appendFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Customization, ScryfallCard, ScryfallSearchResponse } from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';
import {
  COLORLESS_COMMANDER,
  COMMANDER,
  GC_NAMES,
  POOL,
  SIMIC_COMMANDER,
  commanderPage,
  customization,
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
import { checkDeckInvariants, disclosureText, hardViolations } from './deckInvariants';
import { appGateViolations, expectDeckInvariants } from './deckGenerator.matrixSupport.test-matrix';
import {
  getCardByName,
  getGameChangerNames,
  searchCards,
} from '@/deck-builder/services/scryfall/client';
import { getDeckFormatConfig } from '@/deck-builder/lib/constants/archetypes';
import { defaultCustomization } from '@/deck-builder/store';

const FUZZ_SEED = Number(process.env.DECKGEN_FUZZ_SEED ?? 20261213);
const FUZZ_COUNT = Number(process.env.DECKGEN_FUZZ_ROWS ?? 6);
const RECORD = process.env.DECKGEN_MATRIX_RECORD;

const PAIRWISE = coveringArray();
const ROWS: Array<{ name: string; row: Row }> = [
  ...PAIRWISE.map((row) => ({
    name: rowName(row),
    row,
  })),
  ...fuzzRows(FUZZ_SEED, FUZZ_COUNT).map((row) => ({
    name: `fuzz(seed ${FUZZ_SEED}): ${rowName(row)}`,
    row,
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
  return deckFormat === 99 ? {} : { landCount: config.defaultLands, nonBasicLandCount: 10 };
}

export function rowContext(row: Row): GenerationContext {
  let commander = COMMANDERS[row.commander];
  const format = row.format;
  if (format === 'brawl') {
    commander = { ...commander, legalities: { ...commander.legalities, brawl: 'legal' } };
  }
  // Pauper Commander builds around an uncommon creature (E530).
  if (format === 'paupercommander') commander = { ...commander, rarity: 'uncommon' };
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
  };
  return {
    commander,
    partnerCommander: null,
    colorIdentity: [...commander.color_identity],
    customization: customization(cz),
    selectedThemes: [],
    collectionNames: collected ? new Set(owned) : undefined,
    collectionAvailableCounts:
      row.collection === 'available' ? new Map(owned.map((n) => [n, 2])) : undefined,
    excludedOwnedNames: row.collection === 'exclude' ? new Set([...owned, 'Forest']) : undefined,
  };
}

/** The mocks a row's build reads: Game Changers always, the PDH pool for PDH. */
function setupRow(row: Row, ctx: GenerationContext): void {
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
    row.format === 'paupercommander'
      ? [...POOL.scMap.values()].filter(
          (c) =>
            c.legalities.paupercommander === 'legal' &&
            c.color_identity.every((x) => identity.has(x))
        )
      : [];
  vi.mocked(searchCards).mockImplementation(async () => searchResult(pool));
}

/** What MR1-MR3 compare: each bucket's names, sorted, and every disclosure. */
function fingerprint(deck: Awaited<ReturnType<typeof generateDeck>>): string {
  const buckets = Object.entries(deck.categories)
    .map(
      ([k, cards]) =>
        `${k}: ${cards
          .map((c) => c.name)
          .sort()
          .join(', ')}`
    )
    .sort();
  return [...buckets, disclosureText(deck)].join('\n');
}

function firstDifference(a: string, b: string): string {
  const x = a.split('\n');
  const y = b.split('\n');
  const i = x.findIndex((line, k) => line !== y[k]);
  return i < 0 ? '(same)' : `first difference:\n  ${x[i]}\n  ${y[i] ?? '(missing)'}`;
}

function expectRelation(name: string, a: string, b: string): void {
  const holds = a === b;
  if (RECORD) {
    appendFileSync(RECORD, JSON.stringify({ relation: name, holds }) + '\n');
    return;
  }
  if (KNOWN_MR[name]) {
    expect(holds, `${name}: pinned relation now holds; delete its KNOWN_MR entry`).toBe(false);
    return;
  }
  expect(a, `${name} ${firstDifference(a, b)}`).toBe(b);
}

// ---- The suite ---------------------------------------------------------------

export function runPairwiseMatrix(part: number, parts: number): void {
  const rows = ROWS.filter((_, i) => i % parts === part);
  describe(`generateDeck: pairwise settings matrix (${part + 1}/${parts})`, () => {
    let previous: string | undefined;
    it.each(rows.map((r): [string, Row] => [r.name, r.row]))('%s', async (name, row) => {
      const ctx = rowContext(row);
      setupRow(row, ctx);
      // MR2: built right after the previous row, the generation cache warm.
      const warm = previous ? await generateDeck(rowContext(row)).catch(String) : undefined;
      clearGenerationCache();
      let deck: Awaited<ReturnType<typeof generateDeck>> | undefined;
      let error: string | undefined;
      try {
        deck = await generateDeck(ctx);
      } catch (e) {
        error = String(e);
      }
      previous = name;
      if (RECORD) {
        const hard = deck
          ? hardViolations([
              ...checkDeckInvariants(deck, ctx),
              ...appGateViolations(deck, ctx.customization),
            ])
          : [{ level: 'HARD', check: 'errors', detail: error }];
        appendFileSync(
          RECORD,
          JSON.stringify({
            row: name,
            hard,
            notes: deck ? disclosureText(deck) : undefined,
          }) + '\n'
        );
      } else if (!deck) {
        expect(KNOWN_PAIRWISE[name]?.checks ?? [], `${name}: generation threw ${error}`).toContain(
          'errors'
        );
        return;
      } else {
        expectDeckInvariants(name, deck, ctx, KNOWN_PAIRWISE);
      }
      if (!deck) return;
      const cold = fingerprint(deck);
      // MR1: the same input again, cold. Its cache stays warm for the next
      // row's MR2 build.
      clearGenerationCache();
      const again = await generateDeck(rowContext(row));
      expectRelation(`MR1 ${name}`, fingerprint(again), cold);
      if (warm !== undefined) {
        expectRelation(
          `MR2 ${name} after ${rows[rows.findIndex((r) => r.name === name) - 1]?.name}`,
          typeof warm === 'string' ? warm : fingerprint(warm),
          cold
        );
      }
    });

    // MR3, once per commander: no collection passed, so the collection knobs
    // must not move the deck.
    if (part < 3) {
      const commander = (['mono', 'simic', 'colorless'] as const)[part];
      it(`MR3 ${commander}: collection knobs without a collection change nothing`, async () => {
        const base = { ...DEFAULT_ROW, commander };
        const baseCtx = rowContext(base);
        setupRow(base, baseCtx);
        clearGenerationCache();
        const baseline = fingerprint(await generateDeck(baseCtx));
        for (const strategy of ['full', 'partial', 'available', 'prefer', 'exclude'] as const) {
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
          const deck = await generateDeck(ctx);
          expectRelation(`MR3 ${commander} strategy=${strategy}`, fingerprint(deck), baseline);
        }
        clearGenerationCache();
      });
    }
  });
}
