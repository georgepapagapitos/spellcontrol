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
const search = (without: string[] = [], bestOf?: number) =>
  optimizeDeck(
    { commanders: FIX.commanders, cards: FIX.seed },
    FIX.candidates.filter((c) => !without.includes(c.name)),
    context(),
    { trust: { roleCeilings: FIX.roleCeilings }, ...(bestOf ? { bestOf } : {}) }
  );

describe(
  'a combo seating against the premium answers it would pre-empt',
  { timeout: 60_000 },
  () => {
    // Run once each, after beforeAll has loaded the tagger.
    let memo: ReturnType<typeof search> | undefined;
    const best = () => (memo ??= search());
    let memoFirst: ReturnType<typeof search> | undefined;
    const firstOnly = () => (memoFirst ??= search([], 1));

    // Recorded from origin/main 4c5ad3bd8 (before bestOf existed): the same
    // search run in a worktree detached there, one fixture per process.
    it('with bestOf 1 is the first-improvement search exactly, counters included', () => {
      const r = firstOnly();
      expect(r.swaps.map((s) => [s.in, s.out, s.delta.toFixed(6)])).toEqual([
        [['Archaeomancer'], ['Silundi Vision // Silundi Isle'], '2.144603'],
        [['Archmage of Runes'], ['Hydro-Channeler'], '0.965259'],
        [['Fierce Guardianship'], ['Spectral Deluge'], '0.994097'],
        [['Mystical Tutor'], ['Deliberate'], '0.820895'],
        [['Case of the Ransacked Lab'], ['Silver Myr'], '0.420635'],
      ]);
      expect(r.refusals).toEqual({ 'role cap': 55 });
      expect(r.evaluations).toEqual({ fast: 1003, full: 20 });
      expect(r.stoppedBy).toBe('max-swaps');
      expect(r.score.total.toFixed(6)).toBe('70.223166');
    });

    it('leaves Fierce Guardianship and Mana Drain their slots', () => {
      const ins = best().swaps.flatMap((s) => s.in);
      expect(ins).toContain('Fierce Guardianship');
      expect(ins).toContain('Mana Drain');
      expect(ins).not.toContain("Narset's Reversal");
      expect(ins).not.toContain('Isochron Scepter');
    });

    // E1139. Curious Homunculus counts about 0.61 ramp, leaving ramp at 11.61
    // under the band's end of 12, so Case of the Ransacked Lab (tagged ramp)
    // pays less over-target penalty and its fast estimate (0.557) sorts ahead of
    // Mana Drain's (0.525), though Mana Drain scores higher in full. Taking the
    // first move to clear its margin seated Case with the fifth and last swap.
    it('takes the best of the moves it judged, not the first to clear its margin', () => {
      const first = firstOnly();
      const firstIns = first.swaps.flatMap((s) => s.in);
      expect(firstIns).toContain('Case of the Ransacked Lab');
      expect(firstIns).not.toContain('Mana Drain');
      expect(best().score.total).toBeGreaterThan(first.score.total);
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
