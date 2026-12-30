// @vitest-environment node
//
// E1016, on Tatyova, Benthic Druid's real page, combos and cards: the seed and
// candidates the whole-deck search got in an "available" build (2026-12-06).
// The collection was a repro, not the repo's coll33 fixture as it stands: it is
// owned-collection.fixture.json with EDHREC ranks added and three names
// hand-added as owned (Emry, Lurker of the Loch; Tezzeret, Cruel Captain;
// Tenuous Truce), none of which coll33 holds. The search took Emry, an owned
// card the page has no row for, in place of Cryptic Command, which the page
// has no row for either. The off-page bar held only a swap that took out a
// page card, so the removal surplus Cryptic Command left paid for the seat:
// 0.12 of the gain was Emry's own, and the deck has no artifact cards for Emry
// to recast. An owned spell the page never ranked now clears MIN_GAIN of its
// own in place of a card the page doesn't rank either (OFF_PAGE_MIN_GAIN in
// place of a page card).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DetectedCombo, LiftEntry, Pacing, ScryfallCard } from '@/deck-builder/types';
import { loadTaggerData } from '@/deck-builder/services/tagger/client';
import { countedRoleOf } from '../commanderDeckAnalysis';
import { createObjectiveContext, type EdhrecRow } from './index';
import { judgeMove, MIN_GAIN, OFF_PAGE_MIN_GAIN, offPageGain } from './judge';
import { optimizeDeck } from './optimizer';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) =>
  JSON.parse(readFileSync(resolve(here, '__fixtures__', name), 'utf8'));
const FIX = read('tatyova.fixture.json') as {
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
  locks: string[];
};

// The shipped tagger snapshot cut to the names in the fixture.
beforeAll(async () => {
  const tags = read('tatyova-tagger-tags.fixture.json');
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => tags }));
  if (!(await loadTaggerData())) throw new Error('tagger data failed to load');
});
afterAll(() => vi.unstubAllGlobals());

const EMRY = 'Emry, Lurker of the Loch';
const WARD = "Curator's Ward";
const offPage = new Set(FIX.candidates.map((c) => c.name));
const deck = { commanders: FIX.commanders, cards: FIX.seed };
const ctx = () =>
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
    // "Available only": every card in play here is owned.
    ownedNames: new Set([...FIX.seed, ...FIX.candidates].map((c) => c.name)),
    gameChangerNames: new Set(FIX.gameChangerNames),
  });

describe(
  'an owned spell the page never ranked, for a card the page never ranked',
  {
    timeout: 120_000,
  },
  () => {
    it('is no gain of its own: the cut card leaves a removal surplus any card would fill', () => {
      const c = ctx();
      const emry = FIX.candidates.find((x) => x.name === EMRY)!;
      expect(c.qualityOf(emry).source).toBe('off-page');
      expect(c.qualityOf(FIX.seed.find((x) => x.name === 'Cryptic Command')!).source).toBe(
        'off-page'
      );
      const j = judgeMove(deck, { out: ['Cryptic Command'], in: [emry] }, c, { trust: false });
      // The swap clears the plain margin on the roles term, and Emry's own play
      // is a fraction of the bar.
      expect(j.delta).toBeGreaterThan(0.6);
      expect(j.terms.roles).toBeGreaterThan(0.5);
      expect(offPageGain(j.terms, j.delta)).toBeLessThan(MIN_GAIN / 2);
    });

    // Each swap's own gain and its cut card's page standing are read off the
    // final-deck re-read (optimizeDeck's swaps), not the step that chose it. The
    // cut card is resolved from the deck as it stood at that swap, so a swap
    // that cuts a card an earlier swap seated still finds it.
    const run = (names: string[], c: ReturnType<typeof ctx>, bestOf?: number) =>
      optimizeDeck(
        deck,
        FIX.candidates.filter((x) => names.includes(x.name)),
        c,
        {
          locks: FIX.locks,
          offPageOwned: offPage,
          trust: { roleCeilings: FIX.roleCeilings },
          ...(bestOf ? { bestOf } : {}),
        }
      );
    const search = (names: string[]) => {
      const c = ctx();
      const cands = FIX.candidates.filter((x) => names.includes(x.name));
      const r = run(names, c);
      let cards = [...deck.cards];
      return r.swaps.map((s) => {
        const out = cards.find((x) => x.name === s.out[0]);
        expect(out, `cut card ${s.out[0]} is not in the deck at its swap`).toBeDefined();
        cards = [
          ...cards.filter((x) => !s.out.includes(x.name)),
          ...s.in.map((n) => cands.find((x) => x.name === n)!),
        ];
        return {
          in: s.in[0],
          out: s.out[0],
          own: offPageGain(s.terms, s.delta),
          nonbo: s.terms.nonbo,
          outOnPage: c.qualityOf(out!).source === 'page',
        };
      });
    };
    const FOUR = [EMRY, 'Tezzeret, Cruel Captain', "Sojourner's Companion", 'Defend the Rider'];
    // Tests 2 and 4 read the same search; run it once.
    let four: ReturnType<typeof search> | undefined;
    const fourSwaps = () => (four ??= search(FOUR));

    it('is not seated below MIN_GAIN of its own', () => {
      const swaps = fourSwaps();
      const seated = swaps.map((s) => s.in);
      // Tezzeret's seat is a theme read (synergy) and its emblem; 0.22 its own.
      expect(seated).not.toContain('Tezzeret, Cruel Captain');
      expect(seated).not.toContain("Sojourner's Companion");
      for (const s of swaps) expect(s.outOnPage || s.own >= MIN_GAIN).toBe(true);
    });

    // Current behavior, pinned on purpose: the ponytail note at the bar in
    // optimizer.ts. Own gain still counts what the LEAVING card's faults earn,
    // so Emry clears MIN_GAIN in place of Turtles in Time, a symmetric wipe, on
    // the nonbo relief of the cut. The live build kept Emry out only because
    // another card took that slot first. Whoever judges the incoming card
    // against the best replacement for the same cut flips this expectation.
    // Emry alone: beside Defend the Rider the default search now gives Defend
    // the Rider Turtles in Time, its better cut (the next test, E1139).
    it("is seated on the cut card's faults: Emry for Turtles in Time (known ceiling)", () => {
      const emry = search([EMRY]).find((s) => s.in === EMRY);
      expect(emry?.out).toBe('Turtles in Time');
      expect(emry!.outOnPage).toBe(false);
      expect(emry!.own).toBeGreaterThanOrEqual(MIN_GAIN);
      // Most of that "own" gain is relief from cutting the wipe.
      expect(emry!.nonbo).toBeGreaterThan(MIN_GAIN);
    });

    // E1139: of Defend the Rider for Glyph of Reincarnation (+1.24, first by the
    // fast estimate) and for Turtles in Time (+1.36), the step takes the better.
    it('gives Defend the Rider its better cut, which leaves Emry no seat', () => {
      const swaps = fourSwaps();
      expect(swaps.map((s) => [s.in, s.out])).toEqual([['Defend the Rider', 'Turtles in Time']]);
    });

    // Recorded from origin/main 4c5ad3bd8 (before bestOf existed): the same
    // search run in a worktree detached there, one fixture per process.
    it('with bestOf 1 is the first-improvement search exactly, counters included', () => {
      const r = run(FOUR, ctx(), 1);
      expect(r.swaps.map((s) => [s.in, s.out, s.delta.toFixed(6)])).toEqual([
        [['Defend the Rider'], ['Glyph of Reincarnation'], '1.237699'],
        [[EMRY], ['Turtles in Time'], '1.228305'],
      ]);
      expect(r.refusals).toEqual({
        'role cap': 85,
        'Game Changer': 4,
        protection: 3,
        staple: 2,
        'combo piece': 4,
      });
      expect(r.evaluations).toEqual({ fast: 257, full: 22 });
      expect(r.stoppedBy).toBe('local-optimum');
      expect(r.score.total.toFixed(6)).toBe('31.769758');
    });

    it('is seated past MIN_GAIN of its own though short of the page bar', () => {
      // Curator's Ward for Oil-Gorger Troll: hexproof on the commander, 0.37 its own.
      const swaps = search([WARD]);
      expect(swaps.map((s) => s.in)).toEqual([WARD]);
      expect(swaps[0].outOnPage).toBe(false);
      expect(swaps[0].own).toBeGreaterThanOrEqual(MIN_GAIN);
      expect(swaps[0].own).toBeLessThan(OFF_PAGE_MIN_GAIN);
    });
  }
);
