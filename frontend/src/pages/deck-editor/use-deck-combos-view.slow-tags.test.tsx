// @vitest-environment happy-dom
// E1218: one tag-based one-away combo held back every combo count while the
// oracle-tag snapshot was out, and with it the Coach and the upgrade plan.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Deck } from '@/store/decks';
import type { ComboMatch } from '@/types/combos';
import type { CutSwapSources } from '@/lib/coach/objective-for-deck';
import { pending } from '@/test/pending';
import { usePlanJudge } from '@/lib/coach/use-plan-judge';
import { useDeckCombosView } from './use-deck-combos-view';

const data = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/deck-analysis/use-deck-combos', () => ({ useDeckCombos: () => data.current }));
const objective = vi.hoisted(() => vi.fn(async () => ({ ok: false, reason: 'thin-page' })));
vi.mock('@/lib/coach/objective-for-deck', () => ({ loadSourcesObjective: objective }));

const combo = (id: string, missing: string[], query: string | null): ComboMatch =>
  ({
    combo: {
      id,
      cards: ['Altar', ...missing].map((c) => ({ cardName: c, oracleId: c, quantity: 1 })),
      produces: ['Infinite damage'],
      templates: query ? ['A sacrifice outlet'] : null,
      templateQueries: query ? [query] : null,
    },
    presentOracleIds: ['Altar'],
    missingOracleIds: missing,
  }) as unknown as ComboMatch;

const COMBOS = {
  inDeck: [combo('1-2', [], null), combo('3-4--7', [], 'otag:sacrifice-outlet')],
  oneAway: [combo('5-6', ['Piece'], null), combo('7-8--7', ['Other'], 'otag:sacrifice-outlet')],
  almostInCollection: [],
};

const card = (name: string) =>
  ({ name, type_line: 'Artifact', oracle_id: name, oracle_text: '' }) as unknown as ScryfallCard;
const deck = {
  id: 'd',
  format: 'commander',
  commander: null,
  cards: ['Altar', 'Altar2'].map((n, i) => ({ slotId: `s${i}`, card: card(n) })),
} as unknown as Deck;

let arrive = () => {};
beforeAll(() => {
  data.current = { data: COMBOS, loading: false, error: null, refetch: () => {} };
  vi.useFakeTimers();
  vi.stubGlobal('fetch', () => {
    void pending();
    return new Promise<Response>(
      (resolve) =>
        (arrive = () =>
          resolve(
            new Response(
              JSON.stringify({
                tags: [{ s: 'sacrifice-outlet', l: 'Sacrifice outlet', d: '' }],
                cards: { Altar2: [0] },
              })
            )
          ))
    );
  });
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function wait(ms: number) {
  for (let t = 0; t < ms; t += 500) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
  }
}

const sources = { deck, combos: null, owned: [] } as unknown as CutSwapSources;

describe('deck page with a tag snapshot that does not answer', () => {
  it('counts what needs no tag, frees the plan, and checks the rest when it arrives', async () => {
    const ids = new Set(['Altar', 'Altar2']);
    const { result } = renderHook(() => {
      const view = useDeckCombosView({
        deckOracleIds: ['Altar', 'Altar2'],
        ownedOracleIds: [],
        deck,
        comboColorIdentity: [],
        mainboardOracleIds: ids,
        ownedOracleIdSet: new Set(),
        combosRef: { current: null },
        wanted: true,
      });
      // The plan holds while combos are unanswered, as the page wires it.
      return { view, plan: usePlanJudge(sources, true, view.combosPending) };
    });

    await wait(1_000);
    expect(result.current.view.combosPending).toBe(true);
    expect(result.current.plan.status).toBe('loading');

    await wait(5_000);
    expect(result.current.view.combosPending).toBe(false);
    expect(result.current.view.comboInDeckCount).toBe(1);
    expect(result.current.view.comboOneAwayCount).toBe(1);
    expect(result.current.view.combosUnchecked).toBe(2);
    expect(result.current.plan.status).not.toBe('loading');

    arrive();
    await wait(2_000);
    expect(result.current.view.combosUnchecked).toBe(0);
    expect(result.current.view.comboInDeckCount).toBe(2);
    expect(result.current.view.comboOneAwayCount).toBe(2);
  });
});
