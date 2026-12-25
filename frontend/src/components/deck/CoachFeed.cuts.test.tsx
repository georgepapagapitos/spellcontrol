// @vitest-environment happy-dom
//
// The Cuts lane as swaps (E540 S6): each cut leads with its best replacement and
// one apply does both; a bare cut shows only to repair a rule; the lane has a
// face for loading, empty, error and "can't score this deck".
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CoachFeed, type CoachFeedProps } from './CoachFeed';
import type { Change } from '@/lib/coach/deck-change';
import type { CutOutcome, CutSwapState } from '@/lib/coach/coach-cut-swaps';
import type { BuyState } from '@/lib/coach/use-cut-swaps';

vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));
vi.mock('./useCardCarousel', () => ({
  useCardCarousel: () => ({ open: vi.fn(), preview: null }),
}));
vi.mock('./use-deck-hover-peek', () => ({
  useDeckHoverPeek: () => ({ listHandlers: {}, peek: null }),
}));

let pairing: CutSwapState = { status: 'idle' };
let buys: BuyState = { status: 'idle' };
vi.mock('./use-missing-prices', () => ({
  useCardPriceLookup: () => ({ prices: new Map([['gilded lotus', 2]]), loaded: true }),
}));
const retry = vi.fn();
vi.mock('@/lib/coach/use-cut-swaps', () => ({
  useCutSwaps: () => ({ state: pairing, buys, retry }),
}));

const removal = (name: string, reason = 'Low inclusion') => ({
  name,
  reason,
  reasonCategory: 'low-inclusion',
  inclusion: 4,
});

const outcomes = (entries: [string, CutOutcome][]): CutSwapState => ({
  status: 'ready',
  outcomes: new Map(entries.map(([n, o]) => [`upgrade:cut:${n}`, o])),
});

const swapFor = (cutName: string, addName: string): CutOutcome => ({
  status: 'swap',
  delta: 1,
  onPage: true,
  terms: [],
  change: {
    id: `upgrade:cut:${cutName}`,
    type: 'swap',
    lane: 'upgrade',
    name: addName,
    inName: cutName,
    pairedCut: true,
    cutFact: `${cutName} is in 4% of this commander's decks.`,
    reason: `${cutName} is in 4% of this commander's decks. ${addName} is in 41% of this commander's decks.`,
    inclusion: 41,
  } satisfies Change,
});

function makeProps(over: Partial<CoachFeedProps> = {}): CoachFeedProps {
  return {
    gaps: [],
    optimize: {
      removals: [removal('Skull Prophet'), removal('Strionic Resonator'), removal('Dread Return')],
      additions: [],
    },
    synergy: [],
    substitutes: [],
    roleCounts: {},
    roleTargets: {},
    deckSize: 100,
    deckTarget: 100,
    bracketOverridePresent: false,
    resolveOwnership: () => undefined,
    ownedNames: new Set(),
    deckNames: new Set(['skull prophet', 'strionic resonator', 'dread return']),
    onApplyMove: vi.fn(),
    onApplyAllDropIns: vi.fn(),
    onConvergeBracket: vi.fn(),
    ownedOnly: false,
    onOwnedOnlyChange: vi.fn(),
    ...over,
  };
}

function renderCuts(props: Partial<CoachFeedProps> = {}) {
  return render(<CoachFeed {...makeProps(props)} />);
}

const rowNames = (container: HTMLElement) =>
  [...container.querySelectorAll('[aria-label="Cards you could cut"] .coach-row-name')].map(
    (n) => n.textContent
  );
const section = () => screen.queryByRole('heading', { name: 'Cards you could cut' });

beforeEach(() => {
  pairing = { status: 'idle' };
  buys = { status: 'idle' };
  retry.mockClear();
  // Reduced motion: an apply fires on the click, not on the leave animation.
  window.matchMedia = ((q: string) => ({
    matches: q.includes('reduce'),
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});

describe('the Cuts lane while the pairing runs', () => {
  it('shows the existing skeleton and no rows', () => {
    pairing = { status: 'loading' };
    const { container } = renderCuts();
    expect(screen.getByRole('status', { name: /Analyzing your deck/ })).toBeTruthy();
    expect(container.querySelector('.coach-row')).toBeNull();
    expect(section()).toBeTruthy();
  });
});

describe('the Cuts lane once paired', () => {
  it('says a replacement is in another deck when there is no contention line', () => {
    const swap = swapFor('Skull Prophet', 'Toxic Deluge');
    if (swap.status !== 'swap') throw new Error('fixture');
    swap.change.ownership = 'in-other-deck';
    pairing = outcomes([['Skull Prophet', swap]]);
    const { container } = renderCuts();
    expect(container.textContent).toContain('In another of your decks');
    // One sentence, about the card leaving, which the title already names.
    expect(container.querySelector('.coach-row-reason')?.textContent).toBe(
      "In 4% of this commander's decks."
    );
  });

  it('says which other deck holds a replacement and what taking it costs there', () => {
    const swap = swapFor('Skull Prophet', 'Toxic Deluge');
    if (swap.status !== 'swap') throw new Error('fixture');
    swap.change.ownership = 'in-other-deck';
    swap.change.contention =
      'In your Atraxa deck. Taking it leaves that deck short on board wipes (1 of 2).';
    pairing = outcomes([['Skull Prophet', swap]]);
    swap.change.contentionShort = true;
    const { container } = renderCuts();
    // The line names the decks, so the general fact is dropped; a role loss takes the warn ink.
    expect(container.textContent).not.toContain('In another of your decks');
    expect(container.querySelector('.coach-row-warn')?.textContent).toBe(
      'In your Atraxa deck. Taking it leaves that deck short on board wipes (1 of 2).'
    );
  });

  it('shows each cut with its replacement, and applies both with one action', () => {
    pairing = outcomes([
      ['Skull Prophet', swapFor('Skull Prophet', 'Gilded Lotus')],
      ['Strionic Resonator', swapFor('Strionic Resonator', 'Cultivate')],
      ['Dread Return', { status: 'none', reason: 'gains 0.10 < 0.30' }],
    ]);
    const onApplyMove = vi.fn();
    const { container } = renderCuts({ onApplyMove });
    // The bare cut with no replacement is not shown; the others are, in legacy order.
    expect(rowNames(container)).toEqual(['Skull Prophet', 'Strionic Resonator']);
    expect(screen.getByText('Swap in Gilded Lotus')).toBeTruthy();
    expect(screen.queryByText('Dread Return')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cut Skull Prophet and add Gilded Lotus' }));
    expect(onApplyMove).toHaveBeenCalledTimes(1);
    expect(onApplyMove).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'swap', name: 'Gilded Lotus', inName: 'Skull Prophet' })
    );
  });

  // A buy row has no leave animation, so an apply that waited on one sat parked
  // until the tab was left (matchMedia says motion is fine here).
  it('applies a buy on the press, not on an animation that never runs', () => {
    window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
    pairing = outcomes([['Skull Prophet', swapFor('Skull Prophet', 'Cultivate')]]);
    const best = swapFor('Skull Prophet', 'Gilded Lotus');
    if (best.status !== 'swap') throw new Error('fixture');
    buys = { status: 'ready', buys: [{ cutName: 'Skull Prophet', delta: 3, change: best.change }] };
    const onApplyMove = vi.fn();
    renderCuts({ onApplyMove });
    fireEvent.click(screen.getByRole('button', { name: /^Cards worth buying/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Swap Gilded Lotus' }));
    expect(onApplyMove).toHaveBeenCalledWith(expect.objectContaining({ name: 'Gilded Lotus' }));
  });

  it('keeps a bare cut that repairs a rule, saying which', () => {
    pairing = outcomes([
      [
        'Skull Prophet',
        {
          status: 'repair',
          change: {
            id: 'upgrade:cut:Skull Prophet',
            type: 'cut',
            lane: 'upgrade',
            name: 'Skull Prophet',
            reason: 'The deck is over its card count, so a card has to go.',
            repair: true,
          },
        },
      ],
      ['Strionic Resonator', { status: 'none', reason: 'no replacement' }],
      ['Dread Return', { status: 'none', reason: 'no replacement' }],
    ]);
    const { container } = renderCuts();
    expect(rowNames(container)).toEqual(['Skull Prophet']);
    expect(screen.getByText(/over its card count/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cut Skull Prophet' })).toBeTruthy();
  });

  it('says so when no cut has a replacement and none fixes a rule', () => {
    pairing = outcomes([
      ['Skull Prophet', { status: 'none', reason: 'x' }],
      ['Strionic Resonator', { status: 'none', reason: 'x' }],
      ['Dread Return', { status: 'none', reason: 'x' }],
    ]);
    const { container } = renderCuts();
    expect(container.querySelector('.coach-row')).toBeNull();
    expect(screen.getByText(/No cut here has a replacement to suggest/)).toBeTruthy();
  });

  it('puts rows the budget left unscored below the scored ones, in their own order', () => {
    pairing = outcomes([
      ['Skull Prophet', { status: 'unscored', reason: 'over-budget' }],
      ['Dread Return', swapFor('Dread Return', 'Cultivate')],
    ]);
    const { container } = renderCuts();
    // Cuts read weakest first by the legacy order; the scored row leads, the rest follow.
    expect(rowNames(container)).toEqual(['Dread Return', 'Skull Prophet', 'Strionic Resonator']);
  });
});

describe('a deck the pairing cannot serve', () => {
  it("falls back to today's cut rows with a note, never a blank lane", () => {
    pairing = { status: 'fallback', reason: 'no-page' };
    const { container } = renderCuts();
    expect(rowNames(container).sort()).toEqual(
      ['Dread Return', 'Skull Prophet', 'Strionic Resonator'].sort()
    );
    expect(screen.getByText(/No replacements for these cuts right now/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('says the combos were slow, not that there are no replacements, and offers a retry (E628)', () => {
    pairing = { status: 'fallback', reason: 'combos-slow' };
    const { container } = renderCuts();
    expect(rowNames(container)).toHaveLength(3);
    expect(screen.getByText(/Combos were still loading/)).toBeTruthy();
    expect(screen.queryByText(/No replacements for these cuts/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('says the replacement cards were slow, and offers a retry (E1039)', () => {
    pairing = { status: 'fallback', reason: 'cards-slow' };
    const { container } = renderCuts();
    expect(rowNames(container)).toHaveLength(3);
    expect(screen.getByText(/Replacement cards were still loading/)).toBeTruthy();
    expect(screen.queryByText(/No replacements for these cuts/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("on an error shows today's rows and a retry", () => {
    pairing = { status: 'error' };
    const { container } = renderCuts();
    expect(rowNames(container)).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
