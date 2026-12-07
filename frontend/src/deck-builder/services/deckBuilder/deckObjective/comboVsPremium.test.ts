// @vitest-environment node
//
// E1058, on Talrand, Sky Summoner's real page, combos and cards (the seed and
// candidates the whole-deck search got in the E1052 V1 panel, 2026-10-31). The
// search seated Narset's Reversal + Isochron Scepter (a two-card combo) in the
// two slots Fierce Guardianship and Mana Drain took otherwise, and the deck
// lost both counters. A combo seating the premium singles over its slots
// outscore is not taken.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DetectedCombo, LiftEntry, Pacing, ScryfallCard } from '@/deck-builder/types';
import { loadTaggerData } from '@/deck-builder/services/tagger/client';
import { countedRoleOf } from '../commanderDeckAnalysis';
import { createObjectiveContext, scoreDeck, type EdhrecRow } from './index';
import { optimizeDeck } from './optimizer';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) =>
  JSON.parse(readFileSync(resolve(here, '__fixtures__', name), 'utf8'));
const FIX = read('talrand.fixture.json') as {
  commanders: ScryfallCard[];
  seed: ScryfallCard[];
  candidates: ScryfallCard[];
  colorIdentity: string[];
  customization: Record<string, unknown>;
  rows: Array<[string, EdhrecRow]>;
  roleTargets: Record<string, number>;
  pacing: Pacing;
  combos: DetectedCombo[];
  lift: Array<[string, LiftEntry[]]>;
  globalRank: Array<[string, number]>;
  gameChangerNames: string[];
  roleCeilings: Record<string, number>;
};

// The shipped tagger snapshot cut to the names in the fixture.
beforeAll(async () => {
  const tags = read('talrand-tagger-tags.fixture.json');
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => tags }));
  if (!(await loadTaggerData())) throw new Error('tagger data failed to load');
});
afterAll(() => vi.unstubAllGlobals());

const context = () =>
  createObjectiveContext({
    colorIdentity: FIX.colorIdentity,
    customization: FIX.customization,
    edhrec: new Map(FIX.rows),
    roleTargets: FIX.roleTargets,
    roleOf: countedRoleOf,
    pacing: FIX.pacing,
    combos: FIX.combos,
    liftPools: new Map(FIX.lift),
    globalRank: new Map(FIX.globalRank),
    gameChangerNames: new Set(FIX.gameChangerNames),
  });
const search = (without: string[] = []) =>
  optimizeDeck(
    { commanders: FIX.commanders, cards: FIX.seed },
    FIX.candidates.filter((c) => !without.includes(c.name)),
    context(),
    { trust: { roleCeilings: FIX.roleCeilings } }
  );

describe(
  'a combo seating against the premium answers it would pre-empt',
  { timeout: 60_000 },
  () => {
    it('leaves the premium counters their slots', () => {
      const swaps = search().swaps.map((s) => `${s.out.join('+')} -> ${s.in.join('+')}`);
      // The combo takes neither counter's slot. Since E1016 (#3297) the fifth
      // and last swap is Silver Myr for Case of the Ransacked Lab, not Cryptic
      // Command for Mana Drain: on the four-swap deck the objective still scores
      // Mana Drain higher (the test below), but the first-improvement search
      // reaches the Case swap first and stops at MAX_SWAPS. A search-order
      // loss, not a valuation: E1016 records it.
      expect(swaps).toEqual([
        'Silundi Vision // Silundi Isle -> Archaeomancer',
        'Hydro-Channeler -> Archmage of Runes',
        'Spectral Deluge -> Fierce Guardianship',
        'Deliberate -> Mystical Tutor',
        'Silver Myr -> Case of the Ransacked Lab',
      ]);
    });

    it('scores Mana Drain over the Case swap on the deck the fifth swap starts from', () => {
      const ctx = context();
      const pool = new Map([...FIX.seed, ...FIX.candidates].map((c) => [c.name, c]));
      const swap = (cards: ScryfallCard[], out: string, inn: string) =>
        cards.map((c) => (c.name === out ? pool.get(inn)! : c));
      let cards = FIX.seed;
      for (const [o, i] of [
        ['Silundi Vision // Silundi Isle', 'Archaeomancer'],
        ['Hydro-Channeler', 'Archmage of Runes'],
        ['Spectral Deluge', 'Fierce Guardianship'],
        ['Deliberate', 'Mystical Tutor'],
      ])
        cards = swap(cards, o, i);
      const total = (cs: ScryfallCard[]) =>
        scoreDeck({ commanders: FIX.commanders, cards: cs }, ctx).total;
      const now = total(cards);
      const drain = total(swap(cards, 'Cryptic Command', 'Mana Drain')) - now;
      const casePick = total(swap(cards, 'Silver Myr', 'Case of the Ransacked Lab')) - now;
      expect(drain).toBeGreaterThan(casePick + 0.2);
    });

    it('still seats the combo when no premium answer is there to take the slots', () => {
      const swaps = search(['Fierce Guardianship', 'Mana Drain']).swaps;
      expect(swaps.find((s) => s.kind === 'combo')?.in).toEqual([
        "Narset's Reversal",
        'Isochron Scepter',
      ]);
    });
  }
);
