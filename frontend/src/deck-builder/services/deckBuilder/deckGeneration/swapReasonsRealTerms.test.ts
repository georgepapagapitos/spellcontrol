// @vitest-environment node
//
// E1134 review: the final-deck check reads card names out of the notes the
// objective's terms write. These run the REAL terms, the real search and the
// real discovery pass over Meren's fixture, so a change to a note's wording
// that the check no longer reads fails here instead of silently turning the
// check off, and a deck where no cited card was cut tells every reason
// exactly as the search wrote it.
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import { normalizeCardName } from '../cardIdentity';
import { scoreDeck, type ObjectiveDeck } from '../deckObjective';
import { discover } from '../deckObjective/discovery';
import { optimizeDeck } from '../deckObjective/optimizer';
import type { SwapReason } from '../deckObjective/swapReasons';
import {
  BASELINE,
  FIX,
  TREATMENT,
  cards,
  merenCtx,
  swap,
} from '../deckObjective/__fixtures__/objectiveFixture';
import { applySearchSwaps, discoveryRecord } from './phaseWholeDeckSearch';
import type { GenerationState } from './state';
import { cited, reasonInDeck } from './swapCopy';
import { reportFields } from './wholeDeckSearchStep';

const ctx = merenCtx();
const keys = (n: string) => [normalizeCardName(n), normalizeCardName(frontFaceName(n))];
const holds = (deck: ObjectiveDeck) => {
  const held = new Set([...deck.commanders, ...deck.cards].flatMap((c) => keys(c.name)));
  return (n: string) => keys(n).some((k) => held.has(k));
};

/** A generation state holding the deck, its commander in the command zone. */
const stateOf = (deck: ObjectiveDeck) =>
  ({
    context: { commander: deck.commanders[0] },
    categories: {
      lands: [],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: [...deck.cards],
      utility: [],
    },
    usedNames: new Set(deck.cards.map((c) => c.name)),
    bannedCards: new Set<string>(),
    currentRoleCounts: {},
    gameChangerNames: new Set<string>(),
    gameChangerCount: { value: 0 },
  }) as unknown as GenerationState;

// Every note shape that names a card besides its own.
const CITING: Record<string, RegExp> = {
  feeders: /^pays off .+, fed by /,
  feeds: /^feeds /,
  lift: /^lifted by /,
  combo: /^piece of /,
  tutor: /^tutor #\d+: finds /,
};

describe('the check reads the names the real terms write', { timeout: 120_000 }, () => {
  it('finds a card name in every citing note, and each one is in the deck the term read', () => {
    const seen: Record<string, number> = {};
    for (const deck of [BASELINE, TREATMENT]) {
      const has = holds(deck);
      const score = scoreDeck(deck, ctx);
      for (const term of ['synergy', 'lift', 'combos', 'tutors'] as const) {
        for (const n of score.terms[term].detail.cards) {
          const shape = Object.keys(CITING).find((k) => CITING[k].test(n.note));
          if (!shape) continue;
          seen[shape] = (seen[shape] ?? 0) + 1;
          const r = { ...n, term } as SwapReason;
          const { names } = cited(r);
          expect(names.length, n.note).toBeGreaterThan(0);
          for (const name of names) expect(has(name), `${name} in "${n.note}"`).toBe(true);
        }
      }
    }
    // Every citing shape occurs in the fixture and was read at least once.
    expect(Object.keys(seen).sort()).toEqual(Object.keys(CITING).sort());
  });

  it("names every discovery partner the label shows, the commander's included", () => {
    const deck = swap(
      swap(BASELINE, 'Golgari Germination', 'Shadow-Rite Priest'),
      'Desecrated Tomb',
      'Rattlechains'
    );
    const held = new Set(deck.cards.map((c) => c.name));
    const pool = FIX.cards.filter((c: ScryfallCard) => !held.has(c.name));
    const { picks, deck: after } = discover(deck, pool, ctx);
    expect(picks.length).toBeGreaterThan(0);
    const has = holds(after);
    for (const p of picks) {
      const record = discoveryRecord(p);
      expect(record.cites!.length).toBeGreaterThan(0);
      for (const name of record.cites!) {
        expect(p.label).toContain(name);
        expect(has(name), name).toBe(true);
      }
      // Nothing cut: the retold link is the label as written.
      expect(record.retell!(has)).toEqual({ reason: record.reason, discovery: p.label });
    }
  });
});

describe(
  'with no cited card cut, every reason reads as the search wrote it',
  { timeout: 120_000 },
  () => {
    it('retells nothing on the real search over Meren', () => {
      const SMALL = { maxSwaps: 3, maxEvaluations: 40, shortlist: 12, escapes: 0 };
      const pool = [
        ...BASELINE.cards,
        ...cards('Counterspell', 'Swords to Plowshares', 'Grave Pact', 'Pitiless Plunderer'),
      ];
      const result = optimizeDeck(TREATMENT, pool, ctx, SMALL);
      expect(result.swaps.length).toBeGreaterThan(0);
      const state = stateOf(TREATMENT);
      const byName = new Map(pool.map((c) => [c.name, c]));
      const records = applySearchSwaps(state, result.swaps, byName);
      state.wholeDeckSearch = { swaps: records, note: 'n' };
      const has = holds({
        commanders: TREATMENT.commanders,
        cards: Object.values(state.categories).flat(),
      });
      // The search's reasons do cite cards here, so the check has work to do,
      // and not one of them, shown or not, is narrowed or dropped.
      const reasons = result.swaps.flatMap((s) => s.reasons);
      expect(reasons.filter((r) => cited(r).names.length > 0).length).toBeGreaterThan(0);
      for (const r of reasons) expect(reasonInDeck(r, has), r.note).toBe(r);
      for (const r of records) expect(r.retell!(has).reason).toBe(r.reason);
      expect(reportFields(state).wholeDeckSearchSwaps!.map((s) => s.reason)).toEqual(
        records.map((r) => r.reason)
      );
    });
  }
);
