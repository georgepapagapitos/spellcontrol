// What the mocked generation matrices share (deckGenerator.settings and
// deckGenerator.pairwise): the hand-written per-setting assertions, the
// committed invariant checker with its known-failure pins, and the app's own
// save gate. The live harness takes the gate from here too.
//
// Not a test file itself (see the *.test-matrix.ts note in vitest.config.ts).
// Import it AFTER __fixtures__/settings-mocks in a matrix, so the Scryfall
// client it reads prices through is the mocked one.
import { expect } from 'vitest';
import type { Customization, GeneratedDeck, ScryfallCard } from '@/deck-builder/types';
import type { GenerationContext } from './deckGeneration/state';
import {
  checkDeckInvariants,
  formatViolations,
  hardViolations,
  type InvariantCheck,
  type InvariantViolation,
} from './deckInvariants';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import { checkGenerationGate } from '@/lib/deck/use-deck-generation';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';

/**
 * The gate use-deck-generation runs on every build before it saves the deck,
 * with the same format config. A deck the generator returns but the app would
 * refuse is a HARD finding: the user sees an error instead of a deck.
 */
export function appGateViolations(deck: GeneratedDeck, cz: Customization): InvariantViolation[] {
  const gate = checkGenerationGate(deck, DECK_FORMAT_CONFIGS[cz.mtgFormat ?? 'commander']);
  return gate.ok ? [] : [{ level: 'HARD', check: 'app-gate', detail: gate.message }];
}

/**
 * Checks pinned per case: each must STILL fire (a fix that clears one fails
 * until its entry is deleted), and nothing unpinned may fire.
 */
export type KnownFailures = Record<string, { checks: InvariantCheck[]; why: string }>;

export function expectDeckInvariants(
  caseName: string,
  deck: GeneratedDeck,
  ctx: GenerationContext,
  known: KnownFailures
): void {
  const hard = hardViolations([
    ...checkDeckInvariants(deck, ctx),
    ...appGateViolations(deck, ctx.customization),
  ]);
  const pinned = new Set(known[caseName]?.checks ?? []);
  const unexpected = hard.filter((x) => !pinned.has(x.check));
  expect(formatViolations(unexpected), caseName).toBe('');
  for (const check of pinned) {
    expect(
      hard.some((x) => x.check === check),
      `${caseName}: pinned "${check}" no longer fires; delete its known-failure entry`
    ).toBe(true);
  }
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
