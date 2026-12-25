// @vitest-environment happy-dom
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { useDecksStore, type Deck } from '@/store/decks';
import { useCurrencyStore } from '@/lib/collection/currency';
import { useDeckHistoryStore } from '@/store/deck-history';
import { useToastsStore } from '@/store/toasts';
import { setApplyingServer } from '@/lib/sync/applying-server';
import { pending } from '@/test/pending';
import {
  APPLY_LOOKUP_TIMEOUT_MESSAGE,
  APPLY_LOOKUP_TIMEOUT_MS,
} from '@/lib/coach/apply-upgrade-plan';
import { PLAN_WAIT_MS } from './upgrade-plan-sheet-data';
import { useDeckCoachApply } from '@/pages/deck-editor/use-deck-coach-apply';
import { UpgradePlanSheet, type UpgradePlanSheetProps } from './UpgradePlanSheet';
import type { Change } from '@/lib/coach/deck-change';
import type { UpgradePlanTools } from '@/lib/coach/upgrade-plan-tools';
import type { PlanJudge } from '@/lib/coach/plan-move-judge';

/** The Estimate line's value, read whole: each bracket label in it is a
 *  KeepTogether span, so it never tears across a phone line. */
const estimateLine = () =>
  [...document.querySelectorAll('.upgrade-plan-line')].find(
    (l) => l.querySelector('.upgrade-plan-line-key')?.textContent === 'Estimate'
  )?.lastElementChild?.textContent;

vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));
// The apply tests run the real apply path, up to the card lookup.
const getCardsByNames = vi.fn();
vi.mock('@/deck-builder/services/scryfall/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/scryfall/client')>()),
  getCardsByNames: (...a: unknown[]) => getCardsByNames(...a),
}));
vi.mock('@/lib/sync', () => ({ persistDecksState: vi.fn().mockResolvedValue(undefined) }));
const carouselOpen = vi.fn();
vi.mock('./useCardCarousel', () => ({
  useCardCarousel: () => ({ open: carouselOpen, preview: null }),
}));

const PRICES: Record<string, number> = {
  'threats around every corner': 0.34,
  'abhorrent oculus': 11.97,
  'cyclonic rift': 39.16,
  'hauntwoods shrieker': 1.26,
};
const priceState = { loaded: true, incomplete: false, retry: vi.fn() };
// One map, as the real hook returns until a new lookup answers.
const priceMap = new Map(Object.entries(PRICES));
vi.mock('./use-missing-prices', () => ({
  useCardPriceLookup: () => ({
    prices: priceMap,
    loaded: priceState.loaded,
    incomplete: priceState.incomplete,
    retry: priceState.retry,
  }),
}));
const planRuns = vi.fn();
vi.mock('@/lib/coach/upgrade-plan', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/coach/upgrade-plan')>();
  return {
    ...real,
    planUpgrades: (...a: Parameters<typeof real.planUpgrades>) => {
      planRuns();
      return real.planUpgrades(...a);
    },
  };
});
const media = { wide: true };
vi.mock('@/lib/util/use-media-query', () => ({ useMediaQuery: () => media.wide }));

const add = (name: string, extra: Partial<Change> = {}): Change => ({
  id: `fill-gaps:${name}`,
  type: 'add',
  lane: 'fill-gaps',
  name,
  ownership: 'unowned',
  inclusion: 50,
  ...extra,
});
const cut = (name: string): Change => ({
  id: `cut:${name}`,
  type: 'cut',
  lane: 'upgrade',
  name,
  inclusion: 0,
});

const tools: UpgradePlanTools = {
  landWorth: () => null,
  estimate: 2,
  current: 2,
  gameChangersInDeck: 0,
  isGameChanger: (n) => n === 'Cyclonic Rift',
  raisesBracket: (c) => c.name === 'Cyclonic Rift',
  estimateAfter: (adds) => (adds.includes('Cyclonic Rift') ? 3 : 2),
  weakestCuts: [],
  protects: () => false,
  bracketReason: (c) => (c.name === 'Cyclonic Rift' ? 'Game Changer' : 'Raises the bracket'),
  basics: 10,
  fetchers: 0,
};

function props(over: Partial<UpgradePlanSheetProps> = {}): UpgradePlanSheetProps {
  return {
    deckId: 'd1',
    moves: [
      add('Cyclonic Rift'),
      add('Threats Around Every Corner'),
      add('Harrow', { ownership: 'owned', role: 'ramp' }),
      add('Abhorrent Oculus'),
      add('Hauntwoods Shrieker'),
      add('Breeding Pool'),
    ],
    cuts: [
      cut('Kefnet the Mindful'),
      cut('Skaab Ruinator'),
      cut('Kianne'),
      cut('Body of Knowledge'),
      cut('Rashmi'),
    ],
    roleCounts: { ramp: 10 },
    roleTargets: { ramp: 12 },
    openSlots: 0,
    tools,
    commanderName: 'Zimone',
    analysisState: 'ready',
    onApply: vi.fn().mockResolvedValue(undefined),
    onClose: vi.fn(),
    ...over,
  };
}

const planRows = () =>
  screen
    .queryAllByRole('checkbox', { checked: true })
    .map((b) => b.getAttribute('aria-label')?.replace('Include ', ''));
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('UpgradePlanSheet', () => {
  beforeEach(() => {
    priceState.loaded = true;
    media.wide = true;
    carouselOpen.mockClear();
    localStorage.clear();
  });

  it('splits what the budget buys from what the collection gives free', () => {
    render(<UpgradePlanSheet {...props()} />);
    // Harrow fills a short role for free; the rest by value for money.
    expect(planRows()).toEqual([
      'Harrow',
      'Threats Around Every Corner',
      'Hauntwoods Shrieker',
      'Abhorrent Oculus',
    ]);
    expect(screen.getByText('$13.57')).toBeTruthy();
    expect(screen.getByText(/of \$50 · 3 cards/)).toBeTruthy();
    expect(screen.getByText('1 card')).toBeTruthy();
    expect(screen.getByText('free, no budget used')).toBeTruthy();
    // E1153 name
    expect(estimateLine()).toBe('Stays Bracket 2 · Battlecruiser');
    expect(screen.getByText('Ramp 10 → 11')).toBeTruthy();
    expect(screen.getByText(/Replaces Kefnet the Mindful/)).toBeTruthy();
  });

  it('brings back a cheaper land the player unticked, and names the one passed over', () => {
    const dual = (name: string): Change => ({
      id: `lands:swap:Mountain→${name}`,
      type: 'swap',
      lane: 'lands',
      name,
      inName: 'Mountain',
      role: 'land',
      typeLine: 'Land',
      deltaScore: 40,
      ownership: 'unowned',
    });
    const move = { ...dual('Cyclonic Rift'), landOptions: [dual('Hauntwoods Shrieker')] };
    const worth: Record<string, number> = { 'Cyclonic Rift': 41, 'Hauntwoods Shrieker': 40 };
    render(
      <UpgradePlanSheet
        {...props({
          moves: [move],
          cuts: [cut('Mountain')],
          tools: {
            ...tools,
            isGameChanger: () => false,
            raisesBracket: () => false,
            landWorth: (n) => worth[n] ?? 0,
          },
        })}
      />
    );
    fireEvent.click(screen.getByRole('radio', { name: '$100' }));
    expect(planRows()).toEqual(['Hauntwoods Shrieker']);
    expect(screen.getByText('Little better here than Hauntwoods Shrieker, $1.26.')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include Hauntwoods Shrieker' }));
    const dropped = screen.getByRole('region', { name: 'Left out by you' });
    fireEvent.click(within(dropped).getByRole('checkbox', { name: 'Include Hauntwoods Shrieker' }));
    expect(planRows()).toEqual(['Hauntwoods Shrieker']);
  });

  it('says why money is left over', () => {
    render(<UpgradePlanSheet {...props()} />);
    expect(screen.getByText('Nothing else worth buying fits the $36.43 left.')).toBeTruthy();
  });

  it('opens the card coming in and the card going out', () => {
    render(<UpgradePlanSheet {...props()} />);
    fireEvent.click(button('Preview Abhorrent Oculus'));
    expect(carouselOpen).toHaveBeenLastCalledWith(expect.any(Array), 'Abhorrent Oculus');
    fireEvent.click(button('Preview Kianne (being cut)'));
    expect(carouselOpen).toHaveBeenLastCalledWith(expect.any(Array), 'Kianne');
    // One carousel walks the whole plan, cuts included.
    const entries = carouselOpen.mock.calls[0][0] as Array<{ name: string }>;
    expect(entries.map((e) => e.name)).toContain('Kefnet the Mindful');
  });

  it('keeps a card the plan wanted to cut, and gives it back', () => {
    render(<UpgradePlanSheet {...props()} />);
    fireEvent.click(button('Keep Kefnet the Mindful'));
    expect(
      screen.getByText('Kept Kefnet the Mindful. Harrow replaces Skaab Ruinator instead.')
    ).toBeTruthy();
    const kept = screen.getByRole('region', { name: 'Kept in the deck' });
    fireEvent.click(within(kept).getByRole('button', { name: 'Let the plan cut it' }));
    expect(screen.queryByRole('region', { name: 'Kept in the deck' })).toBeNull();
    expect(screen.getByText(/Replaces Kefnet the Mindful/)).toBeTruthy();
  });

  it('lists every left-out card with its own reason', () => {
    render(<UpgradePlanSheet {...props()} />);
    // At $100 the Game Changer would fit, so holding the bracket names it.
    fireEvent.click(screen.getByRole('radio', { name: '$100' }));
    const list = screen.getByText('Left out').closest('details')!;
    expect(list.textContent).toContain('Cyclonic Rift');
    expect(list.textContent).toContain('Game Changer. Moves the deck past Bracket 2.');
    expect(list.textContent).toContain('Breeding Pool');
    expect(list.textContent).toContain('No price today.');
    fireEvent.click(within(list).getByRole('button', { name: 'Preview Cyclonic Rift' }));
    expect(carouselOpen).toHaveBeenLastCalledWith(expect.any(Array), 'Cyclonic Rift');
  });

  it('moves up a bracket from the left-out list, Game Changers first', () => {
    render(<UpgradePlanSheet {...props()} />);
    fireEvent.click(screen.getByRole('radio', { name: '$100' }));
    fireEvent.click(button('Plan for Bracket 3'));
    expect(
      (screen.getByRole('radio', { name: /Move up to Bracket 3/ }) as HTMLInputElement).checked
    ).toBe(true);
    expect(planRows()[0]).toBe('Cyclonic Rift');
    // E1153 names
    expect(estimateLine()).toBe('Bracket 2 · Battlecruiser → Bracket 3 · Clash');
  });

  it('re-plans when a row is unticked and names what took its place', () => {
    render(<UpgradePlanSheet {...props({ cuts: [cut('A'), cut('B'), cut('C')] })} />);
    expect(planRows()).not.toContain('Abhorrent Oculus');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include Hauntwoods Shrieker' }));
    expect(
      screen.getByText(/Left out Hauntwoods Shrieker\. Abhorrent Oculus takes its place\./)
    ).toBeTruthy();
    const dropped = screen.getByRole('region', { name: 'Left out by you' });
    fireEvent.click(within(dropped).getByRole('checkbox', { name: 'Include Hauntwoods Shrieker' }));
    expect(planRows()).toContain('Hauntwoods Shrieker');
  });

  it('applies the plan in place or to a copy', async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    render(<UpgradePlanSheet {...props({ onApply })} />);
    fireEvent.click(button('Apply 4 swaps'));
    expect(onApply).toHaveBeenLastCalledWith(
      [
        { addName: 'Harrow', cutName: 'Kefnet the Mindful' },
        { addName: 'Threats Around Every Corner', cutName: 'Skaab Ruinator' },
        { addName: 'Hauntwoods Shrieker', cutName: 'Kianne' },
        { addName: 'Abhorrent Oculus', cutName: 'Body of Knowledge' },
      ],
      false,
      expect.any(AbortSignal)
    );
    const copy = button('Apply to a copy') as HTMLButtonElement;
    expect(copy.disabled).toBe(true);
    await vi.waitFor(() => expect(copy.disabled).toBe(false));
    fireEvent.click(copy);
    expect(onApply).toHaveBeenLastCalledWith(expect.any(Array), true, expect.any(AbortSignal));
  });

  it('copies the cards to buy, not the owned ones', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<UpgradePlanSheet {...props()} />);
    fireEvent.click(button('Copy shopping list'));
    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        '1 Threats Around Every Corner\n1 Hauntwoods Shrieker\n1 Abhorrent Oculus'
      )
    );
  });

  it('says when nothing fits and offers the collection', () => {
    render(<UpgradePlanSheet {...props()} />);
    fireEvent.click(screen.getByRole('switch', { name: /Use cards I own/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Custom amount' }));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '0' } });
    expect(screen.getByText('Nothing fits $0.')).toBeTruthy();
    fireEvent.click(button('Use cards I own'));
    expect(planRows()).toEqual(['Harrow']);
  });

  it('holds the plan and Apply until the card facts load, and offers a retry', () => {
    const retry = vi.fn();
    const facts = (ready: boolean, failed: boolean) => ({
      ...tools,
      cardFacts: { ready, failed, retry },
    });
    const { rerender } = render(<UpgradePlanSheet {...props({ tools: facts(false, false) })} />);
    expect(planRows()).toEqual([]);
    const apply = screen.queryByRole('button', { name: /^Apply [0-9]+ swap/ });
    expect((apply as HTMLButtonElement | null)?.disabled ?? true).toBe(true);
    rerender(<UpgradePlanSheet {...props({ tools: facts(false, true) })} />);
    // No half-computed plan beside the error.
    expect(screen.queryByText('To buy')).toBeNull();
    fireEvent.click(button(/retry|try again/i));
    expect(retry).toHaveBeenCalled();
    expect(planRows()).toEqual([]);
    rerender(<UpgradePlanSheet {...props({ tools: facts(true, false) })} />);
    expect(planRows().length).toBeGreaterThan(0);
  });

  it.each([
    ['the analysis failed', { analysisState: 'error' as const }],
    ['there is no commander data', { edhrecMissing: 'no-page' as const, moves: [] }],
  ])('offers no Apply and no figures when %s', (_case, over) => {
    render(<UpgradePlanSheet {...props(over)} />);
    expect(screen.queryByText('To buy')).toBeNull();
    const apply = screen.queryByRole('button', { name: /^Apply [0-9]+ swap/ });
    expect((apply as HTMLButtonElement | null)?.disabled ?? true).toBe(true);
    expect(screen.queryByText(/to buy$/)).toBeNull();
  });

  it('says the objective found no upgrade, not that the budget is short', () => {
    // E540 S9: every swap scores worse, or gives up a card the deck relies on.
    const refuseAll = {
      verdict: () => ({ status: 'refused' as const, delta: -1, reason: 'scores worse' }),
      loss: () => ({ loss: false as const }),
    };
    // No bracket raiser, so nothing but the money line could speak of the budget.
    const moves = props().moves.filter((m) => m.name !== 'Cyclonic Rift');
    render(<UpgradePlanSheet {...props({ judge: refuseAll, moves })} />);
    expect(screen.getByText('No clear upgrade to plan.')).toBeTruthy();
    // Nor does the summary's money line, which would say something else.
    expect(document.querySelector('.upgrade-plan-note')).toBeNull();
    expect(screen.queryByText(/Nothing fits/)).toBeNull();
    expect(planRows()).toEqual([]);
  });

  it('blames the bracket goal, not the budget, when the goal left everything out', () => {
    render(<UpgradePlanSheet {...props({ moves: [add('Cyclonic Rift')] })} />);
    fireEvent.click(screen.getByRole('switch', { name: /Use cards I own/ }));
    fireEvent.click(screen.getByRole('radio', { name: '$100' }));
    expect(screen.getByText('Everything left out goes past Bracket 2.')).toBeTruthy();
    expect(screen.queryByText(/Nothing fits/)).toBeNull();
    expect(screen.queryByText(/Raise the budget/)).toBeNull();
    expect(screen.getByText('Nothing else fits Bracket 2.')).toBeTruthy();
    const empty = document.querySelector('.upgrade-plan-empty') as HTMLElement;
    fireEvent.click(within(empty).getByRole('button', { name: 'Plan for Bracket 3' }));
    expect(planRows()).toEqual(['Cyclonic Rift']);
  });

  it('says no price today when that is all that is left out', () => {
    render(<UpgradePlanSheet {...props({ moves: [add('Breeding Pool')] })} />);
    fireEvent.click(screen.getByRole('switch', { name: /Use cards I own/ }));
    expect(screen.getByText('Nothing here has a price today.')).toBeTruthy();
    expect(screen.queryByText(/Nothing fits/)).toBeNull();
  });

  it('still blames the budget when a card was over it', () => {
    render(<UpgradePlanSheet {...props({ moves: [add('Abhorrent Oculus')] })} />);
    fireEvent.click(screen.getByRole('switch', { name: /Use cards I own/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Custom amount' }));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5' } });
    expect(screen.getByText('Nothing fits $5.')).toBeTruthy();
  });

  it('remembers the budget and goal for the deck', () => {
    const { unmount } = render(<UpgradePlanSheet {...props()} />);
    fireEvent.click(screen.getByRole('radio', { name: '$100' }));
    fireEvent.click(screen.getByRole('radio', { name: /Any bracket/ }));
    unmount();
    render(<UpgradePlanSheet {...props()} />);
    expect((screen.getByRole('radio', { name: '$100' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: /Any bracket/ }) as HTMLInputElement).checked).toBe(
      true
    );
  });

  it('waits for the analysis and the prices before planning', () => {
    const { rerender } = render(<UpgradePlanSheet {...props({ analysisState: 'pending' })} />);
    expect((button(/^Apply \d+ swaps?$/) as HTMLButtonElement).disabled).toBe(true);
    expect(planRows()).toEqual([]);
    priceState.loaded = false;
    rerender(<UpgradePlanSheet {...props()} />);
    expect(planRows()).toEqual([]);
  });

  it('folds the settings into one row and the extra actions into a menu on a phone', () => {
    media.wide = false;
    render(<UpgradePlanSheet {...props()} />);
    expect(button(/Settings/).textContent?.replace(/\u00A0/g, ' ')).toContain(
      '$50 · Stay at Bracket 2 · Cards I own'
    );
    expect(screen.queryByRole('button', { name: 'Apply to a copy' })).toBeNull();
    expect(button('More plan actions')).toBeTruthy();
  });

  it('holds Bracket 4 without leaving out Game Changers, and cannot move up', () => {
    render(
      <UpgradePlanSheet
        {...props({ tools: { ...tools, estimate: 4, current: 4, estimateAfter: () => 4 } })}
      />
    );
    fireEvent.click(screen.getByRole('radio', { name: '$100' }));
    expect(planRows()).toContain('Cyclonic Rift');
    expect(screen.getByText('Left out').closest('details')!.textContent).not.toContain(
      'Cyclonic Rift'
    );
    const up = screen.getByRole('radio', { name: /Move up a bracket/ }) as HTMLInputElement;
    expect(up.disabled).toBe(true);
    expect(screen.getByText('Bracket 4 is the highest a plan builds to.')).toBeTruthy();
  });

  it("reaches past the feed's cuts into the deck's weakest cards", () => {
    const weakestCuts = [cut('Body of Knowledge'), cut('Weak One'), cut('Weak Two')];
    render(
      <UpgradePlanSheet
        {...props({ cuts: [cut('Kefnet the Mindful')], tools: { ...tools, weakestCuts } })}
      />
    );
    expect(planRows()).toHaveLength(4);
    expect(screen.getByText(/Replaces Weak Two/)).toBeTruthy();
  });

  it('rewrites a land swap moved onto another cut, dropping the old reason', () => {
    const swap = add('Breeding Pool', {
      type: 'swap',
      lane: 'lands',
      inName: 'Tapland',
      role: 'land',
      deltaScore: 30,
      ownership: 'owned',
      reason: 'Adds green fixing, over Tapland.',
    });
    const land = (name: string): Change => ({ ...cut(name), typeLine: 'Land' });
    render(
      <UpgradePlanSheet
        {...props({ moves: [swap], cuts: [land('Tapland'), land('Other Tapland')] })}
      />
    );
    expect(screen.getByText('Adds green fixing, over Tapland.')).toBeTruthy();
    fireEvent.click(button('Keep Tapland'));
    expect(screen.getByText('Replaces Other Tapland')).toBeTruthy();
    expect(screen.queryByText(/over Tapland/)).toBeNull();
    expect(button('Preview Other Tapland (being cut)')).toBeTruthy();
  });

  it('closes from the header', () => {
    const onClose = vi.fn();
    render(<UpgradePlanSheet {...props({ onClose })} />);
    fireEvent.click(button('Close'));
    expect(onClose).toHaveBeenCalled();
  });
});

/** The sheet over the real handleApplyPlan, which applies, toasts and closes
 *  the sheet on success. It skips CoachFeed, the sheet's only host, whose
 *  wrapper sits in between in the app: CoachFeed.plan.test.tsx covers that. */
// E1230/E1231: every wait ends, and a plan on screen stays put.
describe('UpgradePlanSheet: late and missing answers', () => {
  beforeEach(() => {
    priceState.loaded = true;
    priceState.incomplete = false;
    priceState.retry.mockClear();
    media.wide = true;
    localStorage.clear();
  });
  const late = [add('Cyclonic Rift'), add('Abhorrent Oculus')];
  const applyButton = () =>
    screen.getByRole('button', { name: /^Apply \d+ swaps?$/ }) as HTMLButtonElement;

  it('keeps the shown list when more arrives, until Refresh', () => {
    const view = render(<UpgradePlanSheet {...props({ moves: late })} />);
    expect(planRows()).toEqual(['Abhorrent Oculus']);
    view.rerender(<UpgradePlanSheet {...props()} />);
    expect(planRows()).toEqual(['Abhorrent Oculus']);
    expect(screen.getByText(/There are newer suggestions/)).toBeTruthy();
    fireEvent.click(button('Refresh'));
    expect(planRows()).toContain('Threats Around Every Corner');
    expect(screen.queryByText(/There are newer suggestions/)).toBeNull();
  });

  it('keeps the list and Apply while a source loads again', () => {
    const view = render(<UpgradePlanSheet {...props()} />);
    const rows = planRows();
    view.rerender(<UpgradePlanSheet {...props({ analysisState: 'pending' })} />);
    expect(planRows()).toEqual(rows);
    expect(applyButton().disabled).toBe(false);
  });

  // A plan costs bracket estimates: one run per change, none for a repaint.
  it('plans once, and again only when a setting or an input changes', () => {
    planRuns.mockClear();
    const given = props({ moves: late });
    const view = render(<UpgradePlanSheet {...given} />);
    expect(planRuns).toHaveBeenCalledTimes(1);
    fireEvent.pointerOver(screen.getByText('Abhorrent Oculus'));
    view.rerender(<UpgradePlanSheet {...given} />);
    view.rerender(<UpgradePlanSheet {...given} commanderName="Zimone" />);
    expect(planRuns).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('radio', { name: '$25' }));
    expect(planRuns).toHaveBeenCalledTimes(2);
    // A late land search: one run to see whether a refresh would differ.
    const landed = [...late, add('Breeding Pool')];
    view.rerender(<UpgradePlanSheet {...given} moves={landed} />);
    expect(planRuns).toHaveBeenCalledTimes(3);
    view.rerender(<UpgradePlanSheet {...given} moves={landed} />);
    expect(planRuns).toHaveBeenCalledTimes(3);
  });

  it('offers a refresh when a card in the plan is locked elsewhere', () => {
    const given = props({ moves: late });
    const view = render(<UpgradePlanSheet {...given} />);
    const cutName = button(/^Keep /).textContent!.replace('Keep ', '');
    view.rerender(
      <UpgradePlanSheet
        {...given}
        tools={{ ...tools, protects: (_: Change, n: string) => n === cutName }}
      />
    );
    expect(screen.getByText(/There are newer suggestions/)).toBeTruthy();
  });

  it('plans again when the deck itself changes', () => {
    const view = render(<UpgradePlanSheet {...props({ moves: late, deckKey: 'a' })} />);
    view.rerender(<UpgradePlanSheet {...props({ deckKey: 'b' })} />);
    expect(planRows()).toContain('Threats Around Every Corner');
  });

  it('stops loading with an error and Retry when a source never answers', () => {
    vi.useFakeTimers();
    try {
      const onRetry = vi.fn();
      render(<UpgradePlanSheet {...props({ analysisState: 'pending', onRetry })} />);
      expect(screen.getByRole('status', { name: 'Analyzing your deck…' })).toBeTruthy();
      act(() => void vi.advanceTimersByTime(PLAN_WAIT_MS));
      expect(screen.queryByRole('status', { name: 'Analyzing your deck…' })).toBeNull();
      expect(
        screen.queryByRole('button', { name: /^Apply \d+ swaps?$/ })?.hasAttribute('disabled')
      ).not.toBe(false);
      fireEvent.click(button(/retry/i));
      expect(onRetry).toHaveBeenCalled();
      expect(priceState.retry).toHaveBeenCalled();
      // The clock starts again.
      expect(screen.getByRole('status', { name: 'Analyzing your deck…' })).toBeTruthy();
      act(() => void vi.advanceTimersByTime(PLAN_WAIT_MS));
      expect(screen.queryByRole('status', { name: 'Analyzing your deck…' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the cards a cut-off price lookup left out, and asks again', () => {
    priceState.incomplete = true;
    render(<UpgradePlanSheet {...props()} />);
    expect(screen.getByText("Couldn't get prices for 1 card, so it is left out.")).toBeTruthy();
    const list = screen.getByText('Left out').closest('details')!;
    expect(list.textContent).toContain("Breeding PoolCouldn't get its price.");
    fireEvent.click(button(/retry/i));
    expect(priceState.retry).toHaveBeenCalled();
  });

  it('is an error, not an empty plan, when no price came back for anything to buy', () => {
    priceState.incomplete = true;
    render(<UpgradePlanSheet {...props({ moves: [add('Breeding Pool')], openSlots: 1 })} />);
    expect(screen.getByText("Couldn't get card prices.")).toBeTruthy();
  });
});

describe('UpgradePlanSheet apply, end to end', () => {
  const card = (name: string) => ({ id: `sf-${name}`, name }) as unknown as ScryfallCard;
  const DECK_CARDS = ['Kefnet the Mindful', 'Skaab Ruinator', 'Kianne', 'Body of Knowledge'];
  const noop = () => {};

  function Harness() {
    const [open, setOpen] = useState(true);
    const deck = useDecksStore((s) => s.decks.find((d) => d.id === 'd1'))!;
    const { handleApplyPlan } = useDeckCoachApply({
      deck,
      collectionCards: [],
      crossDeckMoves: [],
      deckIsFull: false,
      setPendingMove: noop,
      setPendingAdd: noop,
      setPendingAddPrinting: noop,
      setPendingAddGroup: noop,
      commitCrossDeckMove: async () => {},
      handleAddEngineCard: async () => {},
      handleCutEngineCard: noop,
      setPlanOpen: setOpen,
    });
    return open ? (
      <UpgradePlanSheet
        {...props({
          onApply: async (steps, toCopy, signal) => {
            await handleApplyPlan(steps, toCopy, signal);
          },
          onClose: () => setOpen(false),
        })}
      />
    ) : null;
  }

  beforeEach(() => {
    priceState.loaded = true;
    media.wide = true;
    localStorage.clear();
    setApplyingServer(false);
    useDeckHistoryStore.getState().clear();
    useToastsStore.setState({ toasts: [] });
    useDecksStore.setState({
      hydrated: true,
      decks: [
        {
          id: 'd1',
          name: 'Zimone',
          source: 'manual',
          format: 'commander',
          commander: null,
          partnerCommander: null,
          commanderAllocatedCopyId: null,
          partnerCommanderAllocatedCopyId: null,
          cards: DECK_CARDS.map((n, i) => ({
            slotId: `s${i}`,
            card: card(n),
            allocatedCopyId: null,
          })),
          sideboard: [],
          considering: [],
          generationContext: null,
          color: '#7a8a70',
          createdAt: 0,
          updatedAt: 0,
        } as unknown as Deck,
      ],
    });
  });

  const renderHarness = () =>
    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    );
  const deckNames = () => useDecksStore.getState().decks.map((d) => d.name);
  const cardsOf = (id: string) =>
    useDecksStore
      .getState()
      .decks.find((d) => d.id === id)!
      .cards.map((c) => c.card.name);

  // E1122: a lookup that never answers gives the sheet back at the deadline,
  // and the toast says what happened.
  it('toasts the timeout and gives the sheet back when the card lookup never answers', async () => {
    getCardsByNames.mockImplementation(() => pending(new Map()));
    renderHarness();
    const apply = button('Apply 4 swaps') as HTMLButtonElement;
    vi.useFakeTimers();
    try {
      fireEvent.click(apply);
      await vi.advanceTimersByTimeAsync(0);
      expect(apply.disabled).toBe(true);
      await vi.advanceTimersByTimeAsync(APPLY_LOOKUP_TIMEOUT_MS);
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() =>
      expect(useToastsStore.getState().toasts.map((t) => t.message)).toEqual([
        APPLY_LOOKUP_TIMEOUT_MESSAGE,
      ])
    );
    expect(apply.disabled).toBe(false);
    expect(cardsOf('d1')).toEqual(DECK_CARDS);
    fireEvent.click(button('Close'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // E1122: leaving during the lookup abandons the apply. No copy is made,
  // nothing toasts, and the deck is as it was when the lookup finally answers.
  it.each([
    ['the header Close', () => fireEvent.click(button('Close'))],
    [
      'Escape',
      () => {
        fireEvent.keyDown(document, { key: 'Escape' });
        // The modal's exit; happy-dom plays no animation of its own.
        fireEvent.animationEnd(screen.getByRole('dialog'), { animationName: 'modal-panel-out' });
      },
    ],
  ])('closing with %s during the lookup abandons an apply to a copy', async (_, leave) => {
    let answer: (cards: Map<string, ScryfallCard>) => void = () => {};
    getCardsByNames.mockImplementation(
      () => new Promise<Map<string, ScryfallCard>>((resolve) => (answer = resolve))
    );
    renderHarness();
    const copy = button('Apply to a copy') as HTMLButtonElement;
    await vi.waitFor(() => expect(copy.disabled).toBe(false));
    fireEvent.click(copy);
    await waitFor(() => expect(getCardsByNames).toHaveBeenCalled());

    leave();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    answer(
      new Map(
        ['Harrow', 'Threats Around Every Corner', 'Hauntwoods Shrieker', 'Abhorrent Oculus'].map(
          (n) => [n, card(n)]
        )
      )
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(deckNames()).toEqual(['Zimone']);
    expect(cardsOf('d1')).toEqual(DECK_CARDS);
    expect(useToastsStore.getState().toasts).toEqual([]);
  });
});

describe('UpgradePlanSheet: euro amounts', () => {
  // The plan's costs are in the display currency; its rows read "+$0.34".
  it('labels every row with the currency the plan is in', () => {
    useCurrencyStore.getState().setCurrency('EUR');
    render(
      <MemoryRouter>
        <UpgradePlanSheet {...props()} />
      </MemoryRouter>
    );
    const amounts = [...document.querySelectorAll('.deck-card-row-price')].map(
      (e) => e.textContent
    );
    useCurrencyStore.getState().setCurrency('USD');
    expect(amounts.length).toBeGreaterThan(0);
    expect(amounts.filter((a) => !a?.includes('€'))).toEqual([]);
  });
});

// A plan is a few hundred judged moves: seconds on a slow phone (E1230).
describe('UpgradePlanSheet: a plan that takes a while', () => {
  // Verdicts take a second each once `slow` is set, so a plan spans many slices.
  function slowJudge() {
    const state = { clock: 0, slow: false };
    const now = vi.spyOn(performance, 'now').mockImplementation(() => state.clock);
    const judge: PlanJudge = {
      verdict: () => {
        if (state.slow) state.clock += 1000;
        return { status: 'unscored' };
      },
      loss: () => ({ loss: null }),
    };
    return { state, judge, restore: () => now.mockRestore() };
  }
  const settled = () =>
    waitFor(() =>
      expect(document.querySelector('.upgrade-plan-panes')!.getAttribute('aria-busy')).toBeNull()
    );

  it('says only what is already true while the next plan is being made', async () => {
    priceState.loaded = true;
    media.wide = false;
    localStorage.clear();
    const { state, judge, restore } = slowJudge();
    const moves = Array.from({ length: 30 }, (_, i) => add(`Card ${i}`));
    for (const m of moves) priceMap.set(m.name.toLowerCase(), 4);
    const cuts = moves.map((_, i) => cut(`Old ${i}`));
    render(<UpgradePlanSheet {...props({ judge, moves, cuts })} />);
    await settled();
    state.slow = true;
    const note = () => document.querySelector('.upgrade-plan-change')?.textContent;

    // Keep: where the freed card goes is not known yet, so neither is a New chip.
    const keepButton = screen.getAllByRole('button', { name: /^Keep / })[0];
    const keptName = keepButton.textContent!.replace(/^Keep /, '');
    fireEvent.click(keepButton);
    expect(note()).toBe(`Kept ${keptName}.`);
    expect(screen.queryByText('New')).toBeNull();
    await settled();
    expect(note()).toMatch(/ instead\.$| no other slot\.$/);
    expect(note()).not.toContain(`replaces ${keptName} `);

    // Two left out before the plan lands: one note names both.
    const included = screen.getAllByRole('checkbox', { name: /^Include / });
    const names = included.slice(0, 2).map((b) => b.getAttribute('aria-label')!.slice(8));
    fireEvent.click(included[0]);
    fireEvent.click(screen.getByRole('checkbox', { name: `Include ${names[1]}` }));
    expect(note()).toBe(`Left out ${names[0]} and ${names[1]}.`);
    await settled();
    expect(note()).toMatch(/ and .* take their place\.$/);

    // The collapsed settings show what was asked, not the last plan's.
    const summary = () =>
      document.querySelector('.upgrade-plan-side summary, .upgrade-plan-side [aria-expanded]')!
        .textContent;
    expect(summary()).toContain('$50');
    fireEvent.click(button(/Settings/));
    fireEvent.click(screen.getByRole('radio', { name: '$100', hidden: true }));
    expect(document.querySelector('.upgrade-plan-panes')!.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(button(/Settings/));
    expect(summary()).toContain('$100');
    restore();
    for (const m of moves) priceMap.delete(m.name.toLowerCase());
  });

  it('keeps the note about newer suggestions through a new plan', async () => {
    priceState.loaded = true;
    media.wide = true;
    localStorage.clear();
    const { state, judge, restore } = slowJudge();
    const moves = Array.from({ length: 30 }, (_, i) => add(`Card ${i}`));
    for (const m of moves) priceMap.set(m.name.toLowerCase(), 4);
    const cuts = moves.map((_, i) => cut(`Old ${i}`));
    const given = props({ judge, moves: moves.slice(4), cuts });
    const view = render(<UpgradePlanSheet {...given} />);
    await settled();
    view.rerender(<UpgradePlanSheet {...given} moves={moves} />);
    await waitFor(() => expect(screen.getByText(/There are newer suggestions/)).toBeTruthy());
    state.slow = true;
    fireEvent.click(screen.getByRole('radio', { name: '$100' }));
    expect(document.querySelector('.upgrade-plan-panes')!.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText(/There are newer suggestions/)).toBeTruthy();
    restore();
    for (const m of moves) priceMap.delete(m.name.toLowerCase());
  });

  it('answers the tap at once, holds Apply, and drops the plan a newer tap replaces', async () => {
    priceState.loaded = true;
    media.wide = true;
    localStorage.clear();
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    let slow = false;
    const judge: PlanJudge = {
      verdict: () => {
        if (slow) clock += 1000;
        return { status: 'unscored' };
      },
      loss: () => ({ loss: null }),
    };
    const moves = Array.from({ length: 30 }, (_, i) => add(`Card ${i}`));
    for (const m of moves) priceMap.set(m.name.toLowerCase(), 4);
    const cuts = moves.map((_, i) => cut(`Old ${i}`));
    render(<UpgradePlanSheet {...props({ judge, moves, cuts })} />);
    const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
    const apply = () => button(/^Apply [0-9]+ swaps?$/) as HTMLButtonElement;
    const panes = () => document.querySelector('.upgrade-plan-panes')!;
    expect(planRows()).toHaveLength(12);

    slow = true;
    fireEvent.click(radio('$100'));
    // The control has moved; the last plan stays, marked busy and not to be applied.
    expect(radio('$100').checked).toBe(true);
    expect(panes().getAttribute('aria-busy')).toBe('true');
    expect(planRows()).toHaveLength(12);
    expect(screen.getByText(/of \$50 · 12 cards/)).toBeTruthy();
    expect(apply().disabled).toBe(true);

    fireEvent.click(radio('$25'));
    await waitFor(() => expect(panes().getAttribute('aria-busy')).toBeNull());
    expect(planRows()).toHaveLength(6);
    expect(screen.getByText(/of \$25 · 6 cards/)).toBeTruthy();
    expect(apply().disabled).toBe(false);
    now.mockRestore();
    for (const m of moves) priceMap.delete(m.name.toLowerCase());
  });
});
