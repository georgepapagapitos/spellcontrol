// What the mocked generation matrices share (deckGenerator.settings and
// deckGenerator.pairwise): the hand-written per-setting assertions, the
// committed invariant checker with its known-failure pins, and the app's own
// save gate. The live harness takes the gate from here too.
//
// Not a test file itself (see the *.test-matrix.ts note in vitest.config.ts).
// Import it AFTER __fixtures__/settings-mocks in a matrix, so the Scryfall
// client it reads prices through is the mocked one.
import { appendFileSync } from 'node:fs';
import { expect } from 'vitest';
import type { Customization, GeneratedDeck, ScryfallCard } from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';
import { checkDeckInvariants, hardViolations, type InvariantViolation } from './deckInvariants';
import { findingKey } from './__fixtures__/finding-key';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import { checkGenerationGate } from '@/lib/deck/use-deck-generation';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';

/**
 * The gate use-deck-generation runs on every build before it saves the deck,
 * with the same format config. A deck the generator returns but the app would
 * refuse is a HARD finding: the user sees an error instead of a deck. The
 * generator's own refusal (deck.buildRefusal, E1142: the player's settings
 * leave no way to fill the deck, and it says which to change) is the build's
 * answer, not a defect: SOFT, so the matrices keep exercising it without
 * blocking on it. The invariant checker's build-refusal check holds that
 * refusal to the deck.
 */
export function appGateViolations(deck: GeneratedDeck, cz: Customization): InvariantViolation[] {
  const gate = checkGenerationGate(deck, DECK_FORMAT_CONFIGS[cz.mtgFormat ?? 'commander']);
  if (gate.ok) return [];
  const level = deck.buildRefusal && gate.message === deck.buildRefusal ? 'SOFT' : 'HARD';
  return [{ level, check: 'app-gate', detail: gate.message }];
}

/**
 * Findings pinned per case, by key (findingKey). Each pinned key must STILL
 * fire (a fix that clears one fails until it is deleted), and no other HARD
 * finding may fire, a new one under a pinned check included.
 */
export type KnownFailures = Record<string, { keys: string[]; why: string }>;

/** The HARD findings of a deck, the app's save gate included, as pin keys. */
export function hardKeys(deck: GeneratedDeck, ctx: GenerationContext): string[] {
  const hard = hardViolations([
    ...checkDeckInvariants(deck, ctx),
    ...appGateViolations(deck, ctx.customization),
  ]);
  return [...new Set(hard.map(findingKey))].sort();
}

export function expectDeckInvariants(
  caseName: string,
  deck: GeneratedDeck,
  ctx: GenerationContext,
  known: KnownFailures,
  /** Report-only: any of these classes may fire (and is logged), nothing must. */
  reportOnly?: ReadonlySet<string>
): void {
  const keys = hardKeys(deck, ctx);
  // DECKGEN_MATRIX_RECORD=<file>: write each case's keys as a JSON line
  // instead of asserting, to refresh the pins.
  const record = process.env.DECKGEN_MATRIX_RECORD;
  if (record) {
    appendFileSync(record, JSON.stringify({ row: caseName, keys }) + '\n');
    return;
  }
  if (reportOnly) {
    const seen = keys.filter((k) => reportOnly.has(k));
    if (seen.length > 0)
      process.stdout.write(`[matrix] ${caseName}: known classes\n  ${seen.join('\n  ')}\n`);
    expect(
      keys.filter((k) => !reportOnly.has(k)),
      `${caseName}: a finding no pin knows`
    ).toEqual([]);
    return;
  }
  const pinned = new Set(known[caseName]?.keys ?? []);
  expect(
    keys.filter((k) => !pinned.has(k)),
    `${caseName}: HARD findings no pin names`
  ).toEqual([]);
  expect(
    [...pinned].filter((k) => !keys.includes(k)),
    `${caseName}: pinned findings that no longer fire; delete them`
  ).toEqual([]);
}

/** Pins naming no case the matrix runs. */
export function orphanPins(
  known: KnownFailures | Record<string, unknown>,
  names: Iterable<string>
) {
  const run = new Set(names);
  return Object.keys(known).filter((n) => !run.has(n));
}

/** Every pinned finding class, for the report-only fuzz rows. */
export function knownClasses(known: KnownFailures): Set<string> {
  return new Set(Object.values(known).flatMap((p) => p.keys));
}

export function allCards(deck: GeneratedDeck): ScryfallCard[] {
  return Object.values(deck.categories).flat();
}

// Universal invariants, gated by whichever settings a case turns on.
// mustIncludeCards bypass exceedsMaxPrice (confirmed by reading
// deckGenerator.ts's must-include loop) but still respect
// exceedsMaxRarity/exceedsCmcCap/notOnArena.
export function assertInvariants(
  deck: GeneratedDeck,
  cz: Customization,
  ctx: GenerationContext
): void {
  const cards = allCards(deck);
  const names = cards.map((c) => c.name);
  const commanderCount = ctx.partnerCommander ? 2 : 1;
  // deckGenerator.ts: format 99 is the "standard" 100-card-total sentinel
  // (100 - commanders); any other format number is its literal total minus
  // commanders (a 60-card Brawl deck really is 60 total, not 61).
  const expectedTotal =
    cz.deckFormat === 99 ? 100 - commanderCount : cz.deckFormat - commanderCount;

  expect(cards.length).toBe(expectedTotal);
  expect(deck.stats.totalCards).toBe(cards.length);
  expect(Number.isFinite(deck.stats.averageCmc)).toBe(true);

  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  for (const [n, c] of counts) if (!/^(Forest|Island|Wastes)$/.test(n)) expect(c).toBe(1);

  expect(names).not.toContain(ctx.commander.name);
  if (ctx.partnerCommander) expect(names).not.toContain(ctx.partnerCommander.name);

  const deckIdentity = new Set(ctx.colorIdentity);
  for (const c of cards) {
    if (c.name === 'Forest') continue;
    for (const ci of c.color_identity ?? []) expect(deckIdentity.has(ci)).toBe(true);
  }

  const banned = new Set([...(cz.bannedCards ?? []), ...(cz.tempBannedCards ?? [])]);
  for (const bl of cz.banLists ?? []) if (bl.enabled) bl.cards.forEach((c) => banned.add(c));
  // A banned basic is still the land the deck pads with (see the pairwise
  // matrix's "bans incl. a basic land" axis); the checker grades that.
  for (const b of banned) if (b !== 'Forest') expect(names).not.toContain(b);

  // deckGenerator.ts's shortage-fill pass (~line 3037, "shortagePriceCap")
  // relaxes the per-card cap to 5x budget-per-slot when both deckBudget and
  // maxCardPrice are set and the pool ran dry — but maxCardPrice is always
  // the ceiling: the relaxed cap is min(5x budget-per-slot, maxCardPrice),
  // never above it (a must-include is the only exempt case — a forced pick
  // is seated over price regardless, and disclosed).
  if (cz.maxCardPrice != null) {
    for (const c of cards) {
      if (/Basic/.test(c.type_line) || c.isMustInclude) continue;
      const priceStr = getCardPrice(c, cz.currency);
      const price = priceStr ? parseFloat(priceStr) : NaN;
      expect(!priceStr || isNaN(price) || price > cz.maxCardPrice).toBe(false);
    }
  }

  if (cz.maxRarity) {
    const order: Record<string, number> = { common: 0, uncommon: 1, rare: 2, mythic: 3 };
    for (const c of cards) {
      if (/Basic/.test(c.type_line)) continue;
      expect(order[c.rarity] ?? 3).toBeLessThanOrEqual(order[cz.maxRarity]);
    }
  }

  if (cz.tinyLeaders) {
    for (const c of cards)
      if (!deck.categories.lands.includes(c)) expect(c.cmc).toBeLessThanOrEqual(3);
  }

  if (cz.arenaOnly) {
    for (const c of cards) {
      if (/Basic/.test(c.type_line)) continue;
      expect(c.games?.includes('arena')).toBe(true);
    }
  }

  if (deck.roleCounts)
    for (const v of Object.values(deck.roleCounts)) expect(Number.isNaN(v)).toBe(false);
  if (deck.roleTargets)
    for (const v of Object.values(deck.roleTargets)) expect(Number.isNaN(v)).toBe(false);
  if (deck.deckScore != null) expect(Number.isNaN(deck.deckScore)).toBe(false);

  if (cz.landCount === 0) {
    expect(deck.categories.lands.length).toBe(0);
  } else {
    expect(deck.categories.lands.length).toBeGreaterThanOrEqual(1);
  }
}
