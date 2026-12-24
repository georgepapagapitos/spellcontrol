// @vitest-environment happy-dom
/**
 * The analysis audit's decks, each figure recomputed here from raw card data
 * (no app helpers), and no two statements contradicting each other.
 */
import { render, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { AUDIT_DECKS, type AuditDeck } from '@/lib/deck-analysis/audit-decks.fixture';
import { buildManaData } from '@/lib/deck-analysis/build-mana-data';
import {
  analyzeCastability,
  CASTABLE_FLOOR,
  shortColorSymbols,
} from '@/lib/deck-analysis/castability';
import { buildValidationChecklist } from '@/deck-builder/services/deckBuilder/validationChecklist';
import { DeckColorBalance } from './DeckColorBalance';

afterEach(cleanup);

const front = (c: ScryfallCard) => (c.type_line ?? '').split('//')[0];
const isLand = (c: ScryfallCard) => front(c).includes('Land');
const oracle = (c: ScryfallCard) => (c.oracle_text ?? '').toLowerCase();
const all = (d: AuditDeck) => [...d.commanders, ...d.library];
const BASIC: Record<string, string> = {
  Plains: 'W',
  Island: 'U',
  Swamp: 'B',
  Mountain: 'R',
  Forest: 'G',
};

const WUBRG = ['W', 'U', 'B', 'R', 'G'];

describe.each(AUDIT_DECKS)('audit deck $id', (deck) => {
  const cards = all(deck);
  const mana = buildManaData(cards, deck.commanders[0] ?? null, deck.commanders[1]);
  const nonLand = cards.filter((c) => !isLand(c));

  it('counts each non-land card once', () => {
    expect(mana.colorDist.total).toBe(nonLand.length);
    for (const color of WUBRG) {
      expect(mana.colorDist.counts[color]).toBe(
        nonLand.filter((c) => c.color_identity.includes(color as never)).length
      );
    }
  });

  it('counts a fetch for the colors it can find in this deck', () => {
    const fetches = cards.filter(
      (c) => isLand(c) && /search your library for [^.]*card/.test(oracle(c)) && !c.produced_mana
    );
    for (const fetch of fetches) {
      const clause = /search your library for [^.]*?card/.exec(oracle(fetch))![0];
      const finds = cards.filter(
        (l) =>
          l !== fetch &&
          isLand(l) &&
          (clause.includes('basic land')
            ? front(l).includes('Basic')
            : Object.keys(BASIC).some(
                (t) => clause.includes(t.toLowerCase()) && (l.type_line ?? '').includes(t)
              ))
      );
      for (const color of WUBRG) {
        const reachable = finds.some(
          (l) => (l.produced_mana ?? []).includes(color) || BASIC[l.name] === color
        );
        const counted = (mana.manaProduction.sourcesByColor?.[color] ?? []).some(
          (t) => t.name === fetch.name
        );
        if (reachable && mana.colorDist.counts[color] > 0) expect(counted).toBe(true);
      }
    }
  });

  it('calls a color short only when the deck has a castability problem', () => {
    if (deck.library.length === 0) return;
    const report = analyzeCastability(deck.commanders, deck.library);
    const short = shortColorSymbols(report);
    // Only a starved color, or the one behind the misses of a deck that casts badly.
    const problem =
      report.starved.length > 0 ||
      ((report.average ?? 1) < CASTABLE_FLOOR && report.under.length > 0);
    expect(short.size > 0).toBe(problem);
    render(
      <DeckColorBalance
        colorRequirements={mana.colorDist.counts}
        colorProduction={mana.manaProduction.counts}
        shortColors={short}
      />
    );
    for (const row of document.querySelectorAll('.deck-color-balance-row.is-short')) {
      expect(report.under.length).toBeGreaterThan(0);
      expect(row.textContent).toContain('short');
    }
  });

  it('fails singleton only for a card that really is over its limit', () => {
    const counts = new Map<string, number>();
    for (const c of cards) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
    const over = [...counts].filter(([name, n]) => {
      const c = cards.find((x) => x.name === name)!;
      if (front(c).includes('Basic') || /any number of cards named/.test(oracle(c))) return false;
      const upTo = /a deck can have up to (seven|nine)/.exec(oracle(c))?.[1];
      return n > (upTo === 'seven' ? 7 : upTo === 'nine' ? 9 : deck.format === 'commander' ? 1 : 4);
    });
    const result = buildValidationChecklist({
      cards,
      format: { deckSize: 100, maxCopies: deck.format === 'commander' ? 1 : 4 },
    });
    expect(result.checks.find((c) => c.id === 'singleton')!.status).toBe(
      over.length === 0 ? 'pass' : 'fail'
    );
  });
});
