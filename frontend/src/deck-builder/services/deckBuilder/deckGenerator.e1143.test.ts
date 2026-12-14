// E1143: the two pairwise rows that broke the report against its own deck,
// rebuilt through the real pipeline (deckGenerator.pairwise.test-matrix.ts's
// rowContext and mocks), so each guard fails on the source that shipped them.
//
// (b) A Game Changer limit of 0: the whole-deck search traded an unowned card
//     the generator had left (a relaxed, disclosed rule) for an owned Game
//     Changer. The summed violations held level, so the move passed.
// (c) Pauper Commander, "available only": the must-include intake named
//     Relic_5 as having no free copy, then the fill that reaches outside the
//     collection seated it.
import './__fixtures__/settings-mocks';
import { describe, expect, it } from 'vitest';
import type { GeneratedDeck } from '@/deck-builder/types';
import { coveringArray, rowName } from './__fixtures__/pairwise-settings';
import { rowContext, setupMocks } from './deckGenerator.pairwise.test-matrix';
import { clearGenerationCache, generateDeck } from './deckGenerator';
import { deepensAnyCheck } from './deckObjective/constraints';
import type { ConstraintViolation } from './deckObjective/types';

async function buildRow(name: string): Promise<GeneratedDeck> {
  const row = coveringArray().find((r) => rowName(r) === name);
  if (!row) throw new Error(`no pairwise row named ${name}`);
  const ctx = rowContext(row);
  setupMocks(row.format, ctx);
  clearGenerationCache();
  try {
    return await generateDeck(ctx);
  } finally {
    clearGenerationCache();
  }
}

const seated = (deck: GeneratedDeck) =>
  new Set(
    Object.values(deck.categories)
      .flat()
      .map((c) => c.name)
  );

describe('E1143: every phase keeps the rules the report states', () => {
  it('(b) seats no Game Changer under a limit of 0, whole-deck search on', async () => {
    const deck = await buildRow(
      'simic paupercommander collection=available ignoreOwned=budget bracket=3 price=1 gc=0 rarity=uncommon salt=1 combos=2 brew=0 tempo=balanced tiny=on bans=withBasic locks=3 partner=pair budgetOption=expensive banList=preset search=on'
    );
    const names = seated(deck);
    expect((deck.gameChangerNames ?? []).filter((n) => names.has(n))).toEqual([]);
  }, 240_000);

  it('(c) leaves out a must-include the skip note says has no free copy', async () => {
    const deck = await buildRow(
      'simic paupercommander collection=available ignoreOwned=budget bracket=2 budget=100 gc=0 rarity=common salt=1 combos=0 brew=1 tempo=fast-tempo lands=min arena=on must=some bans=withBasic locks=3 mana=on budgetOption=expensive'
    );
    expect(deck.mustIncludeSkippedNote).toContain('Relic_5: no free copy in your collection');
    expect(seated(deck).has('Relic_5')).toBe(false);
    expect(deck.collectionRelaxedNames ?? []).not.toContain('Relic_5');
  }, 240_000);
});

describe('deepensAnyCheck', () => {
  const v = (check: string, magnitude: number): ConstraintViolation => ({
    check: check as ConstraintViolation['check'],
    magnitude,
    cards: [],
    detail: '',
  });

  it('refuses a trade that nets zero: one unowned card out, a Game Changer over the limit in', () => {
    expect(
      deepensAnyCheck(
        [v('max-price', 1), v('collection', 18)],
        [v('max-price', 1), v('game-changers', 1), v('collection', 17)]
      )
    ).toBe(true);
  });

  it('allows a change that makes no check worse', () => {
    expect(deepensAnyCheck([v('collection', 18)], [v('collection', 17)])).toBe(false);
    expect(deepensAnyCheck([v('budget', 3)], [])).toBe(false);
  });
});
