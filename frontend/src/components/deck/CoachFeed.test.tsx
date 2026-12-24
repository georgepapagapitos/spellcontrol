// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CoachFeed, type CoachFeedProps } from './CoachFeed';
import type { GapAnalysisCard } from '@/deck-builder/types';
import type { CostPlan } from '@/deck-builder/services/deckBuilder/costAnalyzer';
import type { ComboMatch } from '@/types/combos';
import type { CrossDeckMove } from '@/lib/coach/cross-deck-moves';

vi.mock('@/lib/cards/card-thumbs', () => ({
  useCardThumb: () => undefined,
}));
const carouselOpen = vi.fn();
vi.mock('./useCardCarousel', () => ({
  useCardCarousel: () => ({ open: carouselOpen, preview: null }),
}));
vi.mock('./use-deck-hover-peek', () => ({
  useDeckHoverPeek: () => ({ listHandlers: {}, peek: null }),
}));
// The plan's own behavior lives in UpgradePlanSheet.test.tsx; here only what
// the feed hands it.
vi.mock('./UpgradePlanSheet', () => ({
  UpgradePlanSheet: (p: {
    moves: { name: string }[];
    cuts: unknown[];
    openSlots: number;
    analysisState?: string;
  }) => (
    <div role="dialog" aria-label="Upgrade plan" data-state={p.analysisState}>
      {p.moves.map((m) => m.name).join(',')}|{p.cuts.length}|{p.openSlots}
    </div>
  ),
}));

const gap: GapAnalysisCard = {
  name: 'Cultivate',
  role: 'ramp',
  roleLabel: 'Ramp',
  inclusion: 64,
} as GapAnalysisCard;

const costPlan: CostPlan = {
  spellRows: [
    {
      id: 'Smothering Tithe',
      currentName: 'Smothering Tithe',
      currentPrice: 24,
      currentInclusion: 41,
      currentCmc: 4,
      suggestionName: 'Esper Sentinel',
      suggestionPrice: 8,
      suggestionInclusion: 38,
      suggestionCmc: 1,
      savings: 16,
      confidence: 'drop-in',
      category: 'spell',
    },
  ],
  landRows: [],
} as unknown as CostPlan;

const oneAway: ComboMatch[] = [
  {
    combo: {
      id: 'combo-1',
      identity: 'W',
      produces: ['infinite damage'],
      prerequisites: null,
      description: null,
      manaNeeded: null,
      popularity: 100,
      cardCount: 2,
      bracket: 4,
      cards: [
        { oracleId: 'o1', cardName: 'Walking Ballista', quantity: 1 },
        { oracleId: 'o2', cardName: 'Heliod, Sun-Crowned', quantity: 1 },
      ],
    },
    presentOracleIds: ['o1'],
    missingOracleIds: ['o2'],
  },
];

function makeProps(over: Partial<CoachFeedProps> = {}): CoachFeedProps {
  return {
    gaps: [gap],
    optimize: undefined,
    synergy: [],
    substitutes: [],
    costPlan,
    bracketFit: undefined,
    oneAwayCombos: oneAway,
    planScore: undefined,
    roleCounts: {},
    roleTargets: {},
    deckSize: 99,
    deckTarget: 99,
    bracketOverridePresent: false,
    resolveOwnership: (name) => (name === 'Heliod, Sun-Crowned' ? 'owned' : undefined),
    ownedNames: new Set(['Heliod, Sun-Crowned']),
    // Swap rows need their outgoing card in the deck to be offered at all.
    deckNames: new Set(['smothering tithe']),
    onApplyMove: vi.fn(),
    onApplyAllDropIns: vi.fn(),
    onConvergeBracket: vi.fn(),
    ownedOnly: false,
    onOwnedOnlyChange: vi.fn(),
    ...over,
  };
}

describe('CoachFeed', () => {
  it('never nests a list item inside a feed row (the row wrapper owns the <li>)', () => {
    const { container } = render(<CoachFeed {...makeProps()} />);
    expect(container.querySelectorAll('.coach-feed-rows > li').length).toBeGreaterThan(0);
    expect(container.querySelector('li li')).toBeNull();
  });

  it('renders rows from every source and the filter chips with counts', () => {
    render(<CoachFeed {...makeProps()} />);
    expect(screen.getByText('Cultivate')).toBeTruthy();
    expect(screen.getByText('Esper Sentinel')).toBeTruthy();
    expect(screen.getByText('Heliod, Sun-Crowned')).toBeTruthy();
    const chips = screen.getByRole('group', { name: 'Filter suggestions' });
    expect(chips.textContent).toContain('Fix gaps');
    expect(chips.textContent).toContain('Budget');
    expect(chips.textContent).toContain('Combos');
  });

  it('marks a row the live AI reading also picked, with its own sentence (E274)', () => {
    render(
      <CoachFeed {...makeProps({ aiAgrees: new Map([['Cultivate', 'Ramp that also fixes.']]) })} />
    );
    expect(screen.getByText('AI agrees')).toBeTruthy();
    expect(screen.getByText(/Ramp that also fixes\./)).toBeTruthy();
    // Only the matching row: the budget swap carries no AI line.
    expect(screen.getAllByText('AI agrees')).toHaveLength(1);
  });

  it('filter chip narrows the feed to one lane', () => {
    render(<CoachFeed {...makeProps()} />);
    fireEvent.click(screen.getByRole('button', { name: /Combos/ }));
    expect(screen.getByText('Heliod, Sun-Crowned')).toBeTruthy();
    expect(screen.queryByText('Cultivate')).toBeNull();
  });

  it('combo completion row carries the resolved ownership badge', () => {
    render(<CoachFeed {...makeProps()} />);
    fireEvent.click(screen.getByRole('button', { name: /Combos/ }));
    // OwnershipBadge renders "Owned" for ownership:'owned'
    expect(screen.getByText('Owned')).toBeTruthy();
  });

  it('initialFilter prop change on a MOUNTED feed activates the chip (NBM preset on the Coach tab)', () => {
    const onFilterHandled = vi.fn();
    const { rerender } = render(<CoachFeed {...makeProps({ onFilterHandled })} />);
    expect(screen.getByText('Cultivate')).toBeTruthy();
    rerender(<CoachFeed {...makeProps({ onFilterHandled, initialFilter: 'budget' })} />);
    expect(screen.queryByText('Cultivate')).toBeNull();
    expect(screen.getByText('Esper Sentinel')).toBeTruthy();
    expect(onFilterHandled).toHaveBeenCalledTimes(1);
  });

  it('the same preset can re-fire after the parent clears the prop', () => {
    const onFilterHandled = vi.fn();
    const { rerender } = render(<CoachFeed {...makeProps({ onFilterHandled })} />);
    rerender(<CoachFeed {...makeProps({ onFilterHandled, initialFilter: 'budget' })} />);
    rerender(<CoachFeed {...makeProps({ onFilterHandled })} />); // parent cleared
    fireEvent.click(screen.getByRole('button', { name: 'All' })); // user wanders off
    rerender(<CoachFeed {...makeProps({ onFilterHandled, initialFilter: 'budget' })} />);
    expect(screen.queryByText('Cultivate')).toBeNull();
    expect(onFilterHandled).toHaveBeenCalledTimes(2);
  });

  it('initialFilter on mount activates the chip (deep-link from another tab)', () => {
    render(<CoachFeed {...makeProps({ initialFilter: 'budget' })} />);
    expect(screen.queryByText('Cultivate')).toBeNull();
    expect(screen.getByText('Esper Sentinel')).toBeTruthy();
  });

  it('budget filter shows the "Apply all drop-ins" action and dispatches the swap list', () => {
    const onApplyAllDropIns = vi.fn();
    render(<CoachFeed {...makeProps({ onApplyAllDropIns, initialFilter: 'budget' })} />);
    const btn = screen.getByRole('button', { name: /Apply all 1 drop-in/ });
    fireEvent.click(btn);
    expect(onApplyAllDropIns).toHaveBeenCalledWith([
      { removeName: 'Smothering Tithe', addName: 'Esper Sentinel' },
    ]);
  });

  it('bracket-fit filter shows "Converge to target" and dispatches only the swap moves (size-safe)', () => {
    const onConvergeBracket = vi.fn();
    const bracketFit = {
      direction: 'too-strong',
      targetBracket: 2,
      detectedBracket: 3,
      summary: 'Swap 1 card to reach Bracket 2',
      achievable: true,
      moves: [
        // swap → eligible for bulk converge
        {
          type: 'swap',
          name: 'Rhystic Study',
          inName: 'Mystic Remora',
          reason: 'too strong for B2',
          signal: 'fast-mana',
        },
        // pure cut → NOT eligible (changes deck size; keeps per-row apply)
        { type: 'cut', name: 'Cyclonic Rift', reason: 'too strong for B2', signal: 'stax' },
      ],
    } as unknown as CoachFeedProps['bracketFit'];
    render(
      <CoachFeed
        {...makeProps({
          onConvergeBracket,
          bracketFit,
          // both cut cards must be in the deck for their rows to be offered
          deckNames: new Set(['rhystic study', 'cyclonic rift']),
          initialFilter: 'bracket-fit',
        })}
      />
    );
    // Only the single swap is counted, not the pure cut.
    const btn = screen.getByRole('button', { name: /Apply all 1 swap/ });
    fireEvent.click(btn);
    expect(onConvergeBracket).toHaveBeenCalledWith([
      { removeName: 'Rhystic Study', addName: 'Mystic Remora' },
    ]);
  });

  it('tapping the card being cut on a swap row opens the cut → incoming pair', () => {
    carouselOpen.mockClear();
    const bracketFit = {
      direction: 'too-strong',
      targetBracket: 2,
      detectedBracket: 3,
      summary: 'Swap 1 card to reach Bracket 2',
      achievable: true,
      moves: [
        {
          type: 'swap',
          name: 'Rhystic Study',
          inName: 'Mystic Remora',
          reason: 'too strong for B2',
          signal: 'fast-mana',
        },
      ],
    } as unknown as CoachFeedProps['bracketFit'];
    render(
      <CoachFeed
        {...makeProps({
          bracketFit,
          deckNames: new Set(['rhystic study']),
          initialFilter: 'bracket-fit',
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Preview Rhystic Study (being cut)' }));
    expect(carouselOpen).toHaveBeenCalledWith(
      [
        { name: 'Rhystic Study', label: 'Cut for Mystic Remora' },
        expect.objectContaining({ name: 'Mystic Remora' }),
      ],
      'Rhystic Study'
    );
  });

  it('deduplicates a card suggested by two sources (gap + combo)', () => {
    const dupCombo: ComboMatch[] = [
      {
        ...oneAway[0],
        combo: {
          ...oneAway[0].combo,
          cards: [
            { oracleId: 'o1', cardName: 'Walking Ballista', quantity: 1 },
            { oracleId: 'o3', cardName: 'Cultivate', quantity: 1 },
          ],
        },
        missingOracleIds: ['o3'],
      },
    ];
    render(<CoachFeed {...makeProps({ oneAwayCombos: dupCombo })} />);
    expect(screen.getAllByText('Cultivate')).toHaveLength(1);
  });

  it('cuts render behind the Cuts filter chip, not in the All feed', () => {
    const props = makeProps({
      // Cut rows only render while their card is still in the deck.
      deckNames: new Set(['smothering tithe', 'bad card']),
      optimize: {
        additions: [],
        removals: [
          { name: 'Bad Card', reason: 'weak fit', inclusion: 2 } as unknown as NonNullable<
            CoachFeedProps['optimize']
          >['removals'][number],
        ],
      } as CoachFeedProps['optimize'],
    });
    render(<CoachFeed {...props} />);
    // Under the default "All" filter the cut row is not in the feed…
    expect(screen.queryByText('Bad Card')).toBeNull();
    // …but the chip announces it with its count.
    const chip = screen.getByRole('button', { name: /^Cuts\b/ });
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(chip);
    expect(screen.getByText('Bad Card')).toBeTruthy();
  });

  it('renders the tuned empty state when there is nothing to coach', () => {
    render(
      <CoachFeed
        {...makeProps({ gaps: [], costPlan: undefined, oneAwayCombos: [], synergy: [] })}
      />
    );
    expect(screen.getByText(/Nothing to coach/)).toBeTruthy();
  });

  // A run whose price lookups didn't finish: every row is unpriced, which a
  // price cap hides. That is unknown, not "nothing to coach".
  it('says the check is unfinished instead of claiming nothing fits', () => {
    const retry = vi.fn();
    render(
      <CoachFeed
        {...makeProps({ costPlan: undefined, oneAwayCombos: [] })}
        settingsBreak={() => 'unpriced'}
        cutSwaps={
          {
            deck: { cards: [], gradeBracketSignature: 'v|a#partial' },
            combos: null,
            owned: [],
          } as never
        }
        onRetryAnalysis={retry}
        retryingAnalysis={false}
      />
    );
    expect(screen.queryByText(/Nothing to coach/)).toBeNull();
    expect(screen.getByText(/Coach hasn't checked everything/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalled();
  });

  it('says a lane may be short while the check is unfinished', async () => {
    render(
      <CoachFeed
        {...makeProps({ costPlan: undefined, oneAwayCombos: [], deckNames: new Set(['bad card']) })}
        optimize={
          {
            additions: [],
            removals: [{ name: 'Bad Card', reason: 'weak fit', inclusion: 2 }],
          } as never
        }
        settingsBreak={(c) => (c.type === 'cut' ? null : 'unpriced')}
        cutSwaps={
          {
            deck: { cards: [], gradeBracketSignature: 'v|a#partial' },
            combos: null,
            owned: [],
          } as never
        }
      />
    );
    expect(await screen.findByText(/this list may be short/)).toBeTruthy();
    expect(screen.queryByText(/No suggestions right now/)).toBeNull();
  });

  // T171 lane M: the deck's own settings hide the moves that break them, and
  // an empty feed says which setting did it instead of calling the deck tuned.
  it("hides moves the deck's settings rule out and names the setting when none are left", () => {
    render(
      <CoachFeed
        {...makeProps({ costPlan: undefined, oneAwayCombos: [] })}
        settingsBreak={(c) => (c.name === 'Cultivate' ? 'over-budget' : null)}
      />
    );
    expect(screen.queryByText('Cultivate')).toBeNull();
    expect(screen.getByText("Nothing to coach within this deck's settings.")).toBeTruthy();
    expect(screen.getByText('Every suggestion would take the deck over its budget.')).toBeTruthy();
    expect(screen.queryByText(/looks tuned/)).toBeNull();
  });

  it('falls back to a reason-agnostic line when several settings emptied the feed', () => {
    render(
      <CoachFeed
        {...makeProps({ oneAwayCombos: [] })}
        settingsBreak={(c) => (c.lane === 'budget' ? 'over-rarity' : 'unowned')}
      />
    );
    expect(
      screen.getByText("Every suggestion breaks one of this deck's build settings.")
    ).toBeTruthy();
  });

  it('keeps the rows the settings allow', () => {
    render(<CoachFeed {...makeProps()} settingsBreak={() => null} />);
    expect(screen.getByText('Cultivate')).toBeTruthy();
  });

  // ── PR-2: Fit? button ───────────────────────────────────────────────────

  it('Fit? button is present on add rows when onPreviewFit is provided', () => {
    const onPreviewFit = vi.fn();
    render(<CoachFeed {...makeProps({ onPreviewFit })} />);
    // Cultivate is an add row — should have a Fit? button
    const fitBtns = screen.getAllByRole('button', {
      name: (n) =>
        n.startsWith('Will ') && n.endsWith(' fit this deck, and what would it replace?'),
    });
    expect(fitBtns.length).toBeGreaterThan(0);
  });

  it('Fit? button is present on swap rows when onPreviewFit is provided', () => {
    const onPreviewFit = vi.fn();
    render(<CoachFeed {...makeProps({ onPreviewFit })} />);
    // Esper Sentinel is a budget swap row — should have a Fit? button
    expect(
      screen.getByRole('button', {
        name: 'Will Esper Sentinel fit this deck, and what would it replace?',
      })
    ).toBeTruthy();
  });

  it('Fit? button is absent on cut rows', () => {
    const onPreviewFit = vi.fn();
    const props = makeProps({
      onPreviewFit,
      optimize: {
        additions: [],
        removals: [
          { name: 'Bad Card', reason: 'weak fit', inclusion: 2 } as unknown as NonNullable<
            CoachFeedProps['optimize']
          >['removals'][number],
        ],
      } as CoachFeedProps['optimize'],
    });
    render(<CoachFeed {...props} />);
    expect(screen.queryByRole('button', { name: 'Will Bad Card fit this deck?' })).toBeNull();
  });

  it('clicking Fit? calls onPreviewFit with the change', () => {
    const onPreviewFit = vi.fn();
    render(<CoachFeed {...makeProps({ onPreviewFit })} />);
    const btn = screen.getByRole('button', {
      name: 'Will Cultivate fit this deck, and what would it replace?',
    });
    fireEvent.click(btn);
    expect(onPreviewFit).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Cultivate', type: 'add' })
    );
  });

  it('Fit? button is absent when onPreviewFit prop is omitted', () => {
    render(<CoachFeed {...makeProps()} />);
    expect(screen.queryByRole('button', { name: /fit this deck/ })).toBeNull();
  });

  // ── PR-2: `f` key cycles filters ────────────────────────────────────────

  it('f key cycles to the next filter with rows', () => {
    render(<CoachFeed {...makeProps()} />);
    // Initially on 'All'; first cycle should move to the next non-zero chip.
    // Our fixture has fill-gaps (Cultivate), budget (Esper Sentinel), combos (Heliod).
    // The cycle order follows FILTER_LABELS key order: all, fill-gaps, upgrade,
    // budget, collection, bracket-fit, combos. First non-zero after 'all' is fill-gaps.
    fireEvent.keyDown(window, { key: 'f' });
    expect(screen.getByRole('button', { name: /Fix gaps/ }).getAttribute('aria-pressed')).toBe(
      'true'
    );
  });

  it('f key does nothing when typing in an input', () => {
    render(
      <>
        <CoachFeed {...makeProps()} />
        <input type="text" data-testid="text-input" />
      </>
    );
    // Initially on 'All'.
    const input = screen.getByTestId('text-input');
    input.focus();
    fireEvent.keyDown(input, { key: 'f' });
    // Should still be on 'All' (filter didn't cycle).
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
  });

  // ── PR-2: leaving-row animation (animate, THEN apply) ────────────────────

  it('marks a row with the leaving class when Apply is clicked', () => {
    const { container } = render(<CoachFeed {...makeProps()} />);
    // Click the Apply button for Cultivate (the gap add row).
    const applyBtn = screen.getByRole('button', { name: 'Add Cultivate' });
    fireEvent.click(applyBtn);
    // The <li> wrapping the row should now have the is-leaving class.
    const leavingLi = container.querySelector('.coach-feed-row-leaving');
    expect(leavingLi).toBeTruthy();
  });

  it('defers the apply to animationend, then hides the row while data catches up', () => {
    const onApplyMove = vi.fn();
    const { container } = render(<CoachFeed {...makeProps({ onApplyMove })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Cultivate' }));
    // Animate-then-apply: the click alone must NOT fire the apply.
    expect(onApplyMove).not.toHaveBeenCalled();
    const leavingLi = container.querySelector('.coach-feed-row-leaving');
    expect(leavingLi).toBeTruthy();
    fireEvent.animationEnd(leavingLi!, { animationName: 'coach-row-leave' });
    expect(onApplyMove).toHaveBeenCalledTimes(1);
    expect(onApplyMove).toHaveBeenCalledWith(expect.objectContaining({ name: 'Cultivate' }));
    // The row stays hidden (departed) even though the analysis data still
    // contains it — the deck update is what drops it for real.
    expect(screen.queryByText('Cultivate')).toBeNull();
  });

  it('flushes a pending apply on unmount so a mid-animation tab switch keeps the click', () => {
    const onApplyMove = vi.fn();
    const { unmount } = render(<CoachFeed {...makeProps({ onApplyMove })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Cultivate' }));
    expect(onApplyMove).not.toHaveBeenCalled();
    unmount();
    expect(onApplyMove).toHaveBeenCalledTimes(1);
  });

  // ── PR-2: deck-contents ground-truth filtering ────────────────────────────

  it('hides an add row once its card is in the deck (and an undo brings it back)', () => {
    const { rerender } = render(<CoachFeed {...makeProps()} />);
    expect(screen.getByText('Cultivate')).toBeTruthy();
    rerender(
      <CoachFeed {...makeProps({ deckNames: new Set(['smothering tithe', 'cultivate']) })} />
    );
    expect(screen.queryByText('Cultivate')).toBeNull();
    rerender(<CoachFeed {...makeProps()} />);
    expect(screen.getByText('Cultivate')).toBeTruthy();
  });

  it('hides a swap row when its outgoing card is no longer in the deck', () => {
    render(<CoachFeed {...makeProps({ deckNames: new Set<string>() })} />);
    // The budget swap (Smothering Tithe → Esper Sentinel) has no live target slot.
    expect(screen.queryByText('Esper Sentinel')).toBeNull();
  });

  // ── "Owned only" count/body consistency ───────────────────────────────────

  it('counts honor "Owned only": the all-unowned lane stays visible but empties', () => {
    // Only Heliod (the combo) is owned; Cultivate (gap) and Esper Sentinel
    // (budget swap) are not — so the Fix gaps lane has no owned suggestion.
    render(<CoachFeed {...makeProps({ ownedOnly: true })} />);

    // The chip stays visible (so the gap isn't silently hidden) but carries no
    // count badge — the number always matches what the body would show.
    const fixGaps = screen.getByRole('button', { name: /Fix gaps/ });
    expect(fixGaps.textContent).toBe('Fix gaps');

    // Its body explains the empty state instead of dead-ending.
    fireEvent.click(fixGaps);
    expect(screen.queryByText('Cultivate')).toBeNull();
    expect(screen.getByText(/you don't own yet/)).toBeTruthy();
  });

  it('"Owned only" checkbox and "Show unowned too" both call onOwnedOnlyChange', () => {
    const onOwnedOnlyChange = vi.fn();
    const { rerender } = render(
      <CoachFeed {...makeProps({ ownedOnly: false, onOwnedOnlyChange })} />
    );
    fireEvent.click(screen.getByLabelText('Owned only'));
    expect(onOwnedOnlyChange).toHaveBeenLastCalledWith(true);

    // With the toggle on and a fresh callback, the empty-state relax button fires it.
    onOwnedOnlyChange.mockClear();
    rerender(<CoachFeed {...makeProps({ ownedOnly: true, onOwnedOnlyChange })} />);
    fireEvent.click(screen.getByRole('button', { name: /Fix gaps/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Show unowned too' }));
    expect(onOwnedOnlyChange).toHaveBeenLastCalledWith(false);
  });

  // ── E64: off-meta discoverability toggle ──────────────────────────────────

  const offMetaGap: GapAnalysisCard = {
    name: 'Squirrel Nest',
    role: 'value',
    roleLabel: 'Value',
    inclusion: 0,
  } as GapAnalysisCard;

  it('off-meta chip is absent when the deck has no off-meta picks (insight-strip zero rule)', () => {
    render(<CoachFeed {...makeProps()} />);
    expect(screen.queryByText('Off-meta')).toBeNull();
  });

  it('off-meta chip shows a count and narrows the feed to off-meta picks only', () => {
    render(<CoachFeed {...makeProps({ gaps: [gap, offMetaGap] })} />);
    // Both the staple gap and the off-meta gap show up before filtering.
    expect(screen.getByText('Cultivate')).toBeTruthy();
    expect(screen.getByText('Squirrel Nest')).toBeTruthy();

    const chip = screen.getByRole('button', { name: /Off-meta picks, 1/ });
    expect(chip.textContent).toContain('Off-meta');
    expect(chip.textContent).toContain('1');

    fireEvent.click(chip);
    expect(screen.getByText('Squirrel Nest')).toBeTruthy();
    expect(screen.queryByText('Cultivate')).toBeNull();
    // Combos never count as off-meta by definition (a proven completion isn't spicy).
    expect(screen.queryByText('Heliod, Sun-Crowned')).toBeNull();

    // Toggling back off restores the full feed.
    fireEvent.click(chip);
    expect(screen.getByText('Cultivate')).toBeTruthy();
  });

  it('off-meta empty state names the toggle as the cause and offers a relax button', () => {
    render(<CoachFeed {...makeProps({ gaps: [gap, offMetaGap], initialFilter: 'budget' })} />);
    // Budget's only row (Esper Sentinel) has a real inclusion %, so toggling
    // Off-meta on empties this lane specifically because of the toggle.
    fireEvent.click(screen.getByRole('button', { name: /Off-meta picks/ }));
    expect(screen.getByText(/No off-meta Budget picks right now/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all suggestions' }));
    expect(screen.getByText('Esper Sentinel')).toBeTruthy();
  });

  // ── E162: error/stalled analysis state ────────────────────────────────────

  describe('analysisState', () => {
    // No gaps/optimize/synergy/etc. — mirrors the real "first analysis never
    // landed" shape (deck.gapAnalysis etc. are all undefined pre-success).
    const emptyProps = { gaps: [], costPlan: undefined, oneAwayCombos: [] };

    it('shows the shimmer skeleton while pending and nothing has landed', () => {
      render(<CoachFeed {...makeProps({ ...emptyProps, analysisState: 'pending' })} />);
      expect(screen.getByRole('status', { name: /analyzing your deck/i })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    it('shows a failure message + retry button when analysis errors', () => {
      const onRetryAnalysis = vi.fn();
      render(
        <CoachFeed {...makeProps({ ...emptyProps, analysisState: 'error', onRetryAnalysis })} />
      );
      expect(screen.queryByRole('status', { name: /analyzing your deck/i })).toBeNull();
      expect(screen.getByText(/Couldn.t analyze this deck/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(onRetryAnalysis).toHaveBeenCalledTimes(1);
    });

    it('omits the retry button when onRetryAnalysis is not provided', () => {
      render(<CoachFeed {...makeProps({ ...emptyProps, analysisState: 'error' })} />);
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    it('renders the real feed instead of the skeleton once changes have landed, even mid-error', () => {
      // A stale-but-real result (e.g. a prior successful analysis) always wins
      // over the placeholder — 'error' only ever gates the true empty case.
      render(<CoachFeed {...makeProps({ analysisState: 'error' })} />);
      expect(screen.getByText('Cultivate')).toBeTruthy();
      expect(screen.queryByText(/Couldn.t analyze this deck/)).toBeNull();
    });

    // ── Defect 2: a partial (EDHREC-missing) analysis ───────────────────────

    it('shows a retryable EDHREC-missing notice when ready but every lane is EDHREC-derived and empty', () => {
      const onRetryAnalysis = vi.fn();
      render(
        <CoachFeed
          {...makeProps({
            ...emptyProps,
            analysisState: 'ready',
            edhrecMissing: 'unreachable',
            onRetryAnalysis,
          })}
        />
      );
      expect(screen.queryByRole('status', { name: /analyzing your deck/i })).toBeNull();
      expect(screen.getByText(/Couldn.t reach EDHREC/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(onRetryAnalysis).toHaveBeenCalledTimes(1);
    });

    // E1174: the reason decides the copy and whether Retry is offered.
    it('says EDHREC has no page for an unindexed commander, with no Retry', () => {
      const onRetryAnalysis = vi.fn();
      render(
        <CoachFeed
          {...makeProps({
            ...emptyProps,
            analysisState: 'ready',
            edhrecMissing: 'no-page',
            onRetryAnalysis,
          })}
        />
      );
      expect(screen.getByText(/EDHREC has no page for this commander yet/)).toBeTruthy();
      expect(screen.queryByText(/Couldn.t reach EDHREC/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    it('says "these commanders" for a partner pair with no page', () => {
      render(
        <CoachFeed
          {...makeProps({
            ...emptyProps,
            analysisState: 'ready',
            edhrecMissing: 'no-page',
            edhrecPair: true,
          })}
        />
      );
      expect(screen.getByText(/EDHREC has no page for these commanders yet/)).toBeTruthy();
    });

    it('reads unreachable as a polite status, not an alert', () => {
      render(
        <CoachFeed
          {...makeProps({
            ...emptyProps,
            analysisState: 'ready',
            edhrecMissing: 'unreachable',
            onRetryAnalysis: vi.fn(),
          })}
        />
      );
      expect(screen.queryByRole('alert')).toBeNull();
      expect(
        screen.getByText("Couldn't reach EDHREC. Bracket and win conditions are current.")
      ).toBeTruthy();
    });

    it('says offline in the offline words, keeping Retry', () => {
      const onRetryAnalysis = vi.fn();
      render(
        <CoachFeed
          {...makeProps({
            ...emptyProps,
            analysisState: 'ready',
            edhrecMissing: 'offline',
            onRetryAnalysis,
          })}
        />
      );
      expect(
        screen.getByText(/You.re offline\. EDHREC suggestions load once you.re back online\./)
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(onRetryAnalysis).toHaveBeenCalledTimes(1);
    });

    it('shimmers, not the stale reason, while EDHREC is fetched again', () => {
      render(
        <CoachFeed
          {...makeProps({
            ...emptyProps,
            analysisState: 'ready',
            edhrecMissing: 'loading',
            onRetryAnalysis: vi.fn(),
          })}
        />
      );
      expect(screen.getByRole('status', { name: /analyzing your deck/i })).toBeTruthy();
      expect(screen.queryByText(/Couldn.t reach EDHREC|no page/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    it('renders the real feed instead of the EDHREC-missing notice once changes have landed', () => {
      render(
        <CoachFeed {...makeProps({ analysisState: 'ready', edhrecMissing: 'unreachable' })} />
      );
      expect(screen.getByText('Cultivate')).toBeTruthy();
      expect(screen.queryByText(/Couldn.t reach EDHREC/)).toBeNull();
    });
  });

  describe('bounded first page ("Show all")', () => {
    const manyGaps = Array.from(
      { length: 10 },
      (_, i) =>
        ({
          name: `Gap Card ${i + 1}`,
          role: 'ramp',
          roleLabel: 'Ramp',
          inclusion: 90 - i,
        }) as GapAnalysisCard
    );
    const manyProps = () =>
      makeProps({ gaps: manyGaps, costPlan: undefined, oneAwayCombos: undefined });

    it('caps the feed at the first page and expands on "Show all"', () => {
      render(<CoachFeed {...manyProps()} />);
      const list = screen.getByRole('list', { name: 'Deck suggestions' });
      expect(list.querySelectorAll(':scope > li').length).toBe(8);
      const toggle = screen.getByRole('button', { name: 'Show all 10 suggestions' });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(toggle);
      expect(list.querySelectorAll(':scope > li').length).toBe(10);
      expect(screen.getByRole('button', { name: 'Show fewer' })).toBeTruthy();
    });

    it('re-collapses to the first page when the lane changes', () => {
      render(<CoachFeed {...manyProps()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Show all 10 suggestions' }));
      fireEvent.click(screen.getByRole('button', { name: /Fix gaps/ }));
      const list = screen.getByRole('list', { name: 'Deck suggestions' });
      expect(list.querySelectorAll(':scope > li').length).toBe(8);
      expect(screen.getByRole('button', { name: 'Show all 10 suggestions' })).toBeTruthy();
    });

    it('shows no expander when the feed fits one page', () => {
      render(<CoachFeed {...makeProps()} />);
      expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
    });
  });

  describe('Your decks lane (E90 cross-deck moves)', () => {
    // Cultivate is ALSO the gap row's card: the move must replace that plain
    // add, which would list the card unowned instead of bringing the copy over.
    const move: CrossDeckMove = {
      id: 'ramp-pile:Cultivate:this-deck',
      cardName: 'Cultivate',
      fromDeckId: 'ramp-pile',
      fromDeckName: 'Ramp Pile',
      fromDeckColor: '#7a8a70',
      slotId: 'slot-cultivate',
      cardCopyId: 'copy-cultivate',
      toDeckId: 'this-deck',
      toDeckName: 'This Deck',
      toDeckColor: '#8a707a',
      fitGain: 1,
      replacementName: 'Rampant Growth',
      replacementCopyId: 'copy-rampant',
      whyMove: [{ text: "Feeds This Deck's Landfall engine", tone: 'pro' }],
      whyReplacement: [],
    };

    it('shows the move once, in place of the plain add, with where it comes from', () => {
      render(<CoachFeed {...makeProps({ crossDeckMoves: [move] })} />);
      expect(screen.getAllByText('Cultivate')).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Move in Cultivate' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Add Cultivate' })).toBeNull();
      expect(
        screen.getByText('Sitting in Ramp Pile. Rampant Growth takes its place there.')
      ).toBeTruthy();
      const chips = screen.getByRole('group', { name: 'Filter suggestions' });
      expect(chips.textContent).toContain('Your decks');
      // A card you own moving over has no play-rate to be missing: never "Off-meta",
      // on the row or in the feed's Off-meta count.
      const row = screen
        .getByRole('button', { name: 'Move in Cultivate' })
        .closest('.deck-card-row')!;
      expect(row.textContent).not.toContain('Off-meta');
      expect(chips.textContent).not.toContain('Off-meta');
    });

    it('has no Fit & cut (that audition adds without patching the other deck)', () => {
      render(<CoachFeed {...makeProps({ crossDeckMoves: [move], onPreviewFit: vi.fn() })} />);
      expect(
        screen.queryByRole('button', {
          name: 'Will Cultivate fit this deck, and what would it replace?',
        })
      ).toBeNull();
    });

    it('the Your decks chip narrows to moves, and Move in hands the page the move row', () => {
      const onApplyMove = vi.fn();
      const { container } = render(
        <CoachFeed {...makeProps({ crossDeckMoves: [move], onApplyMove })} />
      );
      fireEvent.click(screen.getByRole('button', { name: /Your decks/ }));
      expect(screen.queryByText('Esper Sentinel')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Move in Cultivate' }));
      fireEvent.animationEnd(container.querySelector('.coach-feed-row-leaving')!, {
        animationName: 'coach-row-leave',
      });
      expect(onApplyMove).toHaveBeenCalledWith(
        expect.objectContaining({ lane: 'decks', type: 'add', name: 'Cultivate' })
      );
    });

    it('drops the move once the card is in this deck', () => {
      render(
        <CoachFeed
          {...makeProps({
            crossDeckMoves: [move],
            deckNames: new Set(['smothering tithe', 'cultivate']),
          })}
        />
      );
      expect(screen.queryByRole('button', { name: 'Move in Cultivate' })).toBeNull();
    });
  });

  describe('upgrade plan (E458)', () => {
    const plan = (open: boolean, onOpenChange = vi.fn()) => ({
      deckId: 'd1',
      tools: {} as never,
      open,
      onOpenChange,
      onApply: vi.fn(),
    });

    it('offers the plan as one row that opens it', () => {
      const onOpenChange = vi.fn();
      render(<CoachFeed {...makeProps({ upgradePlan: plan(false, onOpenChange) })} />);
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Upgrade plan/ }));
      expect(onOpenChange).toHaveBeenCalledWith(true);
    });

    it("hands the sheet the feed's ranked moves, its cuts and the open slots", () => {
      render(
        <CoachFeed {...makeProps({ upgradePlan: plan(true), deckSize: 97, deckTarget: 100 })} />
      );
      const sheet = screen.getByRole('dialog', { name: 'Upgrade plan' });
      expect(sheet.textContent).toContain('Cultivate');
      expect(sheet.textContent).toMatch(/|0|3$/);
    });

    it('opens even while the analysis is still running', () => {
      render(
        <CoachFeed
          {...makeProps({
            upgradePlan: plan(true),
            gaps: [],
            costPlan: undefined,
            oneAwayCombos: [],
            analysisState: 'pending',
          })}
        />
      );
      expect(screen.getByRole('dialog', { name: 'Upgrade plan' })).toBeTruthy();
    });

    it('waits for the combo check, which its bracket reads', () => {
      render(
        <CoachFeed
          {...makeProps({ upgradePlan: plan(true), analysisState: 'ready', combosLoading: true })}
        />
      );
      expect(screen.getByRole('dialog', { name: 'Upgrade plan' }).dataset.state).toBe('pending');
    });

    it('is absent without plan tools', () => {
      render(<CoachFeed {...makeProps()} />);
      expect(screen.queryByRole('button', { name: /Upgrade plan/ })).toBeNull();
    });
  });
});

describe('CoachFeed retry', () => {
  it('shows that the press was taken', () => {
    render(
      <CoachFeed
        {...makeProps({ gaps: [], costPlan: undefined, oneAwayCombos: [] })}
        cutSwaps={
          {
            deck: { cards: [], gradeBracketSignature: 'v|a#partial' },
            combos: null,
            owned: [],
          } as never
        }
        onRetryAnalysis={vi.fn()}
        retryingAnalysis
      />
    );
    expect(screen.getByRole('button', { name: /Retrying/ })).toBeTruthy();
  });
});
