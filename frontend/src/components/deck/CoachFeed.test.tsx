// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setActiveDeckId } from '@/lib/util/active-deck-id';
import { CoachFeed, type CoachFeedProps } from './CoachFeed';
import { useDecksStore } from '@/store/decks';
import type { GapAnalysisCard } from '@/deck-builder/types';
import type { CostPlan } from '@/deck-builder/services/deckBuilder/costAnalyzer';
import type { ComboMatch } from '@/types/combos';
import type { CrossDeckMove } from '@/lib/coach/cross-deck-moves';

vi.mock('@/lib/cards/card-thumbs', () => ({
  useCardThumb: () => undefined,
}));
const carouselOpen = vi.fn();
/** The preview the last tap opened, with the actions and panel it would render. */
let preview: {
  entries: { name: string; label: string; key?: string }[];
  actions: (name: string) => { key: string; label: string; onClick: () => void }[];
};
vi.mock('./useCardCarousel', () => ({
  useCardCarousel: (
    _binder: string,
    getActions?: (
      e: unknown,
      i: number,
      controls: { open: (entries: unknown[], name: string) => void; close: () => void }
    ) => { key: string; label: string; onClick: () => void }[]
  ) => ({
    open: (entries: (typeof preview)['entries'], name: string) => {
      carouselOpen(entries, name);
      preview = {
        entries,
        actions: (n: string) =>
          getActions?.(
            entries.find((e) => e.name === n)!,
            0,
            {
              open: carouselOpen,
              close: vi.fn(),
            }
          ) ?? [],
      };
    },
    close: vi.fn(),
    preview: null,
  }),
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

/** Open a fold at the bottom of the tab by its title. */
const openFold = (title: RegExp) => fireEvent.click(screen.getByRole('button', { name: title }));
const rowNames = (section: string): (string | null)[] =>
  [...screen.getByRole('list', { name: section }).querySelectorAll('.coach-row-name')].map(
    (h) => h.textContent
  );
/** Tap a row's name, which opens its preview. */
const openCard = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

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
  it('gives every row one button, its name a heading, and the picture its own way in', () => {
    const { container } = render(<CoachFeed {...makeProps({ onPreviewFit: vi.fn() })} />);
    const rows = [...container.querySelectorAll('.coach-row')];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.querySelectorAll('.coach-row-act')).toHaveLength(1);
      // Name button, picture button, the one action: nothing else competes.
      expect(row.querySelectorAll('button')).toHaveLength(3);
      expect(row.querySelector('h3 button')).toBeTruthy();
    }
    expect(screen.getByRole('heading', { level: 2, name: 'Cards to try' })).toBeTruthy();
  });

  it('lists every lane but lands in one "Cards to try", in the ranking order', () => {
    render(<CoachFeed {...makeProps()} />);
    // Combo completion, gap staple and budget swap, in the order the ranking gives.
    expect(rowNames('Cards to try')).toEqual([
      'Heliod, Sun-Crowned',
      'Cultivate',
      'Esper Sentinel',
    ]);
    expect(screen.queryByRole('group', { name: 'Filter suggestions' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add Cultivate' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Swap Esper Sentinel' })).toBeTruthy();
  });

  it('shows four rows, then the rest behind "Show N more"', () => {
    const gaps = Array.from({ length: 7 }, (_, i) => ({
      ...gap,
      name: `Staple ${i}`,
      inclusion: 60 - i,
    })) as GapAnalysisCard[];
    render(<CoachFeed {...makeProps({ gaps, costPlan: undefined, oneAwayCombos: [] })} />);
    expect(rowNames('Cards to try')).toHaveLength(4);
    const more = screen.getByRole('button', { name: 'Show 3 more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(rowNames('Cards to try')).toHaveLength(7);
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(rowNames('Cards to try')).toHaveLength(4);
  });

  it('gives each row one plain reason and one line of facts', () => {
    render(
      <CoachFeed
        {...makeProps({
          gaps: [{ ...gap, price: '1.50', liftedBy: ['Beast Whisperer', 'Canopy Tactician'] }],
          commanderName: 'Lathril, Blade of the Elves',
          costPlan: undefined,
          oneAwayCombos: [],
        })}
      />
    );
    expect(screen.getByText('Adds ramp.')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Cards to try' }).textContent).toContain(
      '64% of Lathril decks'
    );
    expect(screen.getByRole('list', { name: 'Cards to try' }).textContent).toContain('$1.50');
  });

  it('marks a row the live AI reading also picked (E274), with its sentence in the preview', () => {
    render(
      <CoachFeed {...makeProps({ aiAgrees: new Map([['Cultivate', 'Ramp that also fixes.']]) })} />
    );
    // Only the matching row: the budget swap carries no AI mark.
    expect(screen.getAllByText('AI agrees')).toHaveLength(1);
  });

  it('a fold shows one kind of suggestion', () => {
    render(<CoachFeed {...makeProps()} />);
    openFold(/^Finishes a combo/);
    expect(rowNames('Finishes a combo')).toEqual(['Heliod, Sun-Crowned']);
    expect(screen.getByRole('list', { name: 'Finishes a combo' }).textContent).toContain(
      'You own this'
    );
  });

  it('a deep link on a MOUNTED feed opens that fold, once per press', () => {
    const onFilterHandled = vi.fn();
    const { rerender } = render(<CoachFeed {...makeProps({ onFilterHandled })} />);
    expect(screen.queryByRole('list', { name: 'Cheaper versions' })).toBeNull();
    rerender(<CoachFeed {...makeProps({ onFilterHandled, initialFilter: 'budget' })} />);
    expect(screen.getByRole('list', { name: 'Cheaper versions' })).toBeTruthy();
    expect(onFilterHandled).toHaveBeenCalledTimes(1);
    rerender(<CoachFeed {...makeProps({ onFilterHandled })} />); // parent cleared
    openFold(/^Cheaper versions/); // user closes it
    expect(screen.queryByRole('list', { name: 'Cheaper versions' })).toBeNull();
    rerender(<CoachFeed {...makeProps({ onFilterHandled, initialFilter: 'budget' })} />);
    expect(screen.getByRole('list', { name: 'Cheaper versions' })).toBeTruthy();
    expect(onFilterHandled).toHaveBeenCalledTimes(2);
  });

  it('a deep link on mount opens its fold', () => {
    render(<CoachFeed {...makeProps({ initialFilter: 'budget' })} />);
    expect(screen.getByRole('list', { name: 'Cheaper versions' })).toBeTruthy();
  });

  it('"Cheaper versions" applies every drop-in at once', () => {
    const onApplyAllDropIns = vi.fn();
    render(<CoachFeed {...makeProps({ onApplyAllDropIns, initialFilter: 'budget' })} />);
    fireEvent.click(screen.getByRole('button', { name: /Apply all 1 drop-in/ }));
    expect(onApplyAllDropIns).not.toHaveBeenCalled();
    expect(screen.getByText('Replace Smothering Tithe with Esper Sentinel.')).toBeTruthy();
    // The list of what will change comes first.
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 swap' }));
    expect(onApplyAllDropIns).toHaveBeenCalledWith([
      { removeName: 'Smothering Tithe', addName: 'Esper Sentinel' },
    ]);
  });

  const bracketFit = (moves: unknown[]) =>
    ({
      direction: 'too-strong',
      targetBracket: 2,
      detectedBracket: 3,
      summary: 'Swap 1 card to reach Bracket 2',
      achievable: true,
      moves,
    }) as unknown as CoachFeedProps['bracketFit'];
  const bracketSwap = {
    type: 'swap',
    name: 'Rhystic Study',
    inName: 'Mystic Remora',
    reason: 'too strong for B2',
    signal: 'fast-mana',
  };

  it('"Fit your bracket" shows the plan and applies only the swap moves (size-safe)', () => {
    const onConvergeBracket = vi.fn();
    render(
      <CoachFeed
        {...makeProps({
          onConvergeBracket,
          // pure cut → NOT eligible (changes deck size; keeps per-row apply)
          bracketFit: bracketFit([
            bracketSwap,
            { type: 'cut', name: 'Cyclonic Rift', reason: 'too strong for B2', signal: 'stax' },
          ]),
          // both cut cards must be in the deck for their rows to be offered
          deckNames: new Set(['rhystic study', 'cyclonic rift']),
          initialFilter: 'bracket-fit',
        })}
      />
    );
    expect(screen.getByText('Swap 1 card to reach Bracket 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Apply all 1 swap/ }));
    // The list of what will change comes first.
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 swap' }));
    expect(onConvergeBracket).toHaveBeenCalledWith([
      { removeName: 'Rhystic Study', addName: 'Mystic Remora' },
    ]);
  });

  it('"Fit your bracket" holds its cuts, so a plan of cuts alone can be acted on', () => {
    const onApplyMove = vi.fn();
    render(
      <CoachFeed
        {...makeProps({
          onApplyMove,
          bracketFit: bracketFit([
            { type: 'cut', name: 'Cyclonic Rift', reason: 'too strong for B2', signal: 'stax' },
          ]),
          deckNames: new Set(['cyclonic rift']),
          initialFilter: 'bracket-fit',
        })}
      />
    );
    expect(screen.getByText('Swap 1 card to reach Bracket 2')).toBeTruthy();
    expect(rowNames('Fit your bracket')).toEqual(['Cyclonic Rift']);
  });

  it('moves focus to the next row after a keyboard apply, not after a tap', () => {
    render(<CoachFeed {...makeProps({ gaps: [gap, { ...gap, name: 'Rampant Growth' }] })} />);
    const rows = () => [
      ...screen.getByRole('list', { name: 'Cards to try' }).querySelectorAll('.coach-row'),
    ];
    const [first, second] = rows();
    const button = first.querySelector<HTMLButtonElement>('.coach-row-act')!;
    button.focus();
    fireEvent.click(button, { detail: 0 });
    expect(document.activeElement).toBe(second.querySelector('.coach-row-name button'));
  });

  it('brings keyboard focus back when the feed rebuilds after an apply', () => {
    const gaps = [gap, { ...gap, name: 'Rampant Growth' }];
    const { rerender } = render(<CoachFeed {...makeProps({ gaps })} />);
    const button = screen
      .getByRole('list', { name: 'Cards to try' })
      .querySelector<HTMLButtonElement>('.coach-row-act')!;
    button.focus();
    fireEvent.click(button, { detail: 0 });
    const next = document.activeElement?.textContent;
    expect(next).toBeTruthy();
    // The deck is read again: the whole feed gives way to the skeleton.
    rerender(
      <CoachFeed
        {...makeProps({ gaps: [], costPlan: undefined, oneAwayCombos: [], synergy: [] })}
        analysisState="pending"
      />
    );
    expect(document.activeElement).toBe(document.body);
    rerender(<CoachFeed {...makeProps({ gaps })} />);
    expect(document.activeElement?.textContent).toBe(next);
  });

  it('scrolls to a linked fold after the page has scrolled to the tab', async () => {
    const order: string[] = [];
    const scroll = vi.fn(() => void order.push('fold'));
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    render(<CoachFeed {...makeProps({ initialFilter: 'budget' })} />);
    // The page's own scroll to the tab, queued for the next frame.
    requestAnimationFrame(() => order.push('page'));
    await vi.waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(order).toEqual(['page', 'fold']);
    Element.prototype.scrollIntoView = original;
  });

  it('a swap row can be compared with the card it replaces from its preview', () => {
    render(
      <CoachFeed
        {...makeProps({
          bracketFit: bracketFit([bracketSwap]),
          deckNames: new Set(['rhystic study']),
          initialFilter: 'bracket-fit',
          costPlan: undefined,
          oneAwayCombos: [],
          gaps: [],
        })}
      />
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Mystic Remora' })[0]);
    const compare = preview.actions('Mystic Remora').find((a) => a.key === 'compare')!;
    expect(compare.label).toBe('Compare with Rhystic Study');
    compare.onClick();
    expect(carouselOpen).toHaveBeenLastCalledWith(
      [
        expect.objectContaining({ name: 'Rhystic Study', label: 'Cut for Mystic Remora' }),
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
    expect(rowNames('Cards to try').filter((n) => n === 'Cultivate')).toHaveLength(1);
  });

  it('cuts have their own section, never among the cards to try', () => {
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
    expect(rowNames('Cards to try')).not.toContain('Bad Card');
    expect(rowNames('Cards you could cut')).toEqual(['Bad Card']);
    expect(screen.getByRole('button', { name: 'Cut Bad Card' })).toBeTruthy();
    // The engine's own label is a verdict: the row states its play rate and no more.
    expect(screen.getByRole('list', { name: 'Cards you could cut' }).textContent).not.toContain(
      'weak fit'
    );
  });

  it('lists a land with a swap under "Better lands" only, not also as an add', () => {
    const land = { name: 'Command Tower', inclusion: 70 } as GapAnalysisCard;
    const landUpgrades = [
      {
        outName: 'Tranquil Thicket',
        inName: 'Command Tower',
        inCard: { name: 'Command Tower', type_line: 'Land', cmc: 0 },
        reason: 'x',
        fixesShortColors: [],
        addsColors: ['B'],
        inScore: 50,
        outScore: 20,
        owned: false,
      },
    ] as unknown as CoachFeedProps['landUpgrades'];
    render(
      <CoachFeed
        {...makeProps({
          gaps: [gap, land],
          landUpgrades,
          deckNames: new Set(['smothering tithe', 'tranquil thicket']),
        })}
      />
    );
    expect(rowNames('Better lands')).toEqual(['Command Tower']);
    expect(rowNames('Cards to try')).not.toContain('Command Tower');
    expect(rowNames('Cards to try')).toContain('Cultivate');
  });

  it('says EDHREC was not reached, with Retry, where the lands painted without it', () => {
    const retry = vi.fn();
    render(
      <CoachFeed
        {...makeProps({
          gaps: [],
          costPlan: undefined,
          oneAwayCombos: [],
          synergy: [],
          landUpgrades: [
            {
              outName: 'Tranquil Thicket',
              inName: 'Command Tower',
              inCard: { name: 'Command Tower', type_line: 'Land', cmc: 0 },
              reason: 'x',
              fixesShortColors: [],
              addsColors: ['B'],
              inScore: 50,
              outScore: 20,
              owned: false,
            },
          ] as unknown as CoachFeedProps['landUpgrades'],
          deckNames: new Set(['tranquil thicket']),
        })}
        edhrecMissing="unreachable"
        onRetryAnalysis={retry}
      />
    );
    expect(screen.queryByText('No cards to add right now.')).toBeNull();
    expect(screen.getByText(/Couldn't reach EDHREC/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(retry).toHaveBeenCalled();
  });

  it('opens a row menu on right-click, with no ⋮ to see or tab to', () => {
    setActiveDeckId('d1');
    useDecksStore.setState({ decks: [{ id: 'd1', cards: [] }] as never });
    render(<CoachFeed {...makeProps()} />);
    const row = screen.getByRole('list', { name: 'Cards to try' }).querySelector('.coach-row')!;
    // Hidden by CoachRow.css; guarded in deck-tab-density.test.ts.
    expect(row.querySelector('.coach-row-menu .suggestion-menu-trigger')).not.toBeNull();
    fireEvent.contextMenu(row, { button: 2 });
    expect(screen.getByRole('menuitem', { name: 'Not for this deck' })).toBeTruthy();
    setActiveDeckId(null);
  });

  it('"Plan upgrades" stands in its own box', () => {
    const onOpenChange = vi.fn();
    render(
      <CoachFeed
        {...makeProps()}
        upgradePlan={{
          deckId: 'd1',
          tools: null,
          open: false,
          onOpenChange,
          onApply: vi.fn(),
        }}
      />
    );
    expect(screen.getByRole('heading', { name: 'Have a budget?' })).toBeTruthy();
    expect(screen.getByText(/^See which swaps fit .+ or any amount\.$/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Plan upgrades' }));
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('renders the tuned empty state when there is nothing to coach', () => {
    render(
      <CoachFeed
        {...makeProps({ gaps: [], costPlan: undefined, oneAwayCombos: [], synergy: [] })}
      />
    );
    expect(screen.getByText(/No suggestions for this deck/)).toBeTruthy();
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
    expect(screen.queryByText(/No suggestions for this deck/)).toBeNull();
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

  // ── What the row no longer carries is one tap further, in the preview ─────

  it('the preview offers the apply, Fit & cut and "Not for this deck"', () => {
    const onPreviewFit = vi.fn();
    const onApplyMove = vi.fn();
    render(<CoachFeed {...makeProps({ onPreviewFit, onApplyMove })} />);
    openCard('Cultivate');
    const actions = preview.actions('Cultivate');
    expect(actions.map((a) => a.label)).toEqual(['Add Cultivate', 'Fit & cut']);
    actions.find((a) => a.key === 'fit')!.onClick();
    expect(onPreviewFit).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Cultivate', type: 'add' })
    );
  });

  it('the preview has no Fit & cut on a cut, or without the prop', () => {
    render(<CoachFeed {...makeProps()} />);
    openCard('Cultivate');
    expect(preview.actions('Cultivate').map((a) => a.key)).toEqual(['act']);
  });

  // The whole list swipes, so the preview opens on the tapped card.
  it('opens the preview with every card of the section', () => {
    carouselOpen.mockClear();
    render(<CoachFeed {...makeProps()} />);
    openCard('Cultivate');
    expect(preview.entries.map((e) => e.name)).toEqual([
      'Heliod, Sun-Crowned',
      'Cultivate',
      'Esper Sentinel',
    ]);
  });

  // ── PR-2: leaving-row animation (animate, THEN apply) ────────────────────

  it('marks a row with the leaving class when Apply is clicked', () => {
    const { container } = render(<CoachFeed {...makeProps()} />);
    // Click the Apply button for Cultivate (the gap add row).
    const applyBtn = screen.getByRole('button', { name: 'Add Cultivate' });
    fireEvent.click(applyBtn);
    // The <li> wrapping the row should now have the is-leaving class.
    const leavingLi = container.querySelector('.coach-row.coach-feed-row-leaving');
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

  // ── "Only cards I own" ────────────────────────────────────────────────────

  it('"Only cards I own" leaves the owned cards, and the switch reports the change', () => {
    const onOwnedOnlyChange = vi.fn();
    const { rerender } = render(<CoachFeed {...makeProps({ onOwnedOnlyChange })} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Only cards I own' }));
    expect(onOwnedOnlyChange).toHaveBeenLastCalledWith(true);
    rerender(<CoachFeed {...makeProps({ ownedOnly: true, onOwnedOnlyChange })} />);
    expect(rowNames('Cards to try')).toEqual(['Heliod, Sun-Crowned']);
  });

  it('with none owned, says so and offers the way back', () => {
    const onOwnedOnlyChange = vi.fn();
    render(<CoachFeed {...makeProps({ ownedOnly: true, onOwnedOnlyChange, oneAwayCombos: [] })} />);
    expect(screen.getByText('You have no spare copy of any of the 2 suggestions.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all suggestions' }));
    expect(onOwnedOnlyChange).toHaveBeenLastCalledWith(false);
  });

  // ── E64: the off-the-beaten-path picks ────────────────────────────────────

  const offMetaGap: GapAnalysisCard = {
    name: 'Squirrel Nest',
    role: 'value',
    roleLabel: 'Value',
    inclusion: 0,
  } as GapAnalysisCard;

  it('"Less common picks" is absent when there are none', () => {
    render(<CoachFeed {...makeProps()} />);
    expect(screen.queryByRole('button', { name: /^Less common picks/ })).toBeNull();
  });

  it('"Less common picks" lists only the cards with no play rate', () => {
    render(<CoachFeed {...makeProps({ gaps: [gap, offMetaGap] })} />);
    openFold(/^Less common picks/);
    // A combo completion is proven by the combo, so it never counts.
    expect(rowNames('Less common picks')).toEqual(['Squirrel Nest']);
  });

  it('says when the player hid every suggestion', () => {
    setActiveDeckId('d1');
    useDecksStore.setState({
      decks: [
        {
          id: 'd1',
          dismissedSuggestions: [{ name: 'Cultivate', cut: false, surface: 'coach:all', at: 1 }],
        },
      ],
    } as never);
    render(<CoachFeed {...makeProps({ costPlan: undefined, oneAwayCombos: [] })} />);
    expect(screen.getByText('You hid every suggestion for this deck.')).toBeTruthy();
    setActiveDeckId(null);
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
      expect(screen.getAllByRole('heading', { name: 'Cultivate' })).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Move in Cultivate' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Add Cultivate' })).toBeNull();
      expect(
        screen.getByText('Sitting in Ramp Pile. Rampant Growth takes its place there.')
      ).toBeTruthy();
      // A card you own moving over has no play-rate to be missing: never a
      // "less common pick".
      expect(screen.queryByRole('button', { name: /^Less common picks/ })).toBeNull();
    });

    it('has no Fit & cut (that audition adds without patching the other deck)', () => {
      render(<CoachFeed {...makeProps({ crossDeckMoves: [move], onPreviewFit: vi.fn() })} />);
      openCard('Cultivate');
      expect(preview.actions('Cultivate').map((x) => x.key)).toEqual(['act']);
    });

    it('"From your other decks" narrows to moves, and Move in hands the page the move row', () => {
      const onApplyMove = vi.fn();
      const { container } = render(
        <CoachFeed {...makeProps({ crossDeckMoves: [move], onApplyMove })} />
      );
      openFold(/^From your other decks/);
      expect(rowNames('From your other decks')).toEqual(['Cultivate']);
      const fold = screen.getByRole('list', { name: 'From your other decks' });
      fireEvent.click(fold.querySelector('.coach-row-act')!);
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

    it('offers the plan in a box of its own that opens it', () => {
      const onOpenChange = vi.fn();
      render(<CoachFeed {...makeProps({ upgradePlan: plan(false, onOpenChange) })} />);
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Plan upgrades' }));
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
      expect(screen.queryByRole('button', { name: 'Plan upgrades' })).toBeNull();
    });
  });
});

// The rules of the 2026-12-25 rebuild: the first card is on the first screen,
// a row carries one button, the words are a player's, and nothing the old tab
// did is more than two taps away.
describe('CoachFeed: the redesign holds', () => {
  const everything = () =>
    makeProps({
      gaps: [
        { ...gap, liftedBy: ['Beast Whisperer'], synergy: 0.28 },
        { name: 'Squirrel Nest', role: 'value', roleLabel: 'Value', inclusion: 0 },
      ] as GapAnalysisCard[],
      crossDeckMoves: [],
      onPreviewFit: vi.fn(),
      browser: <p>catalog</p>,
      deckNames: new Set(['smothering tithe', 'bad card']),
      optimize: {
        additions: [],
        removals: [{ name: 'Bad Card', reason: 'Low inclusion', inclusion: 2 }],
      } as never,
      upgradePlan: {
        deckId: 'd',
        tools: null,
        open: false,
        onOpenChange: vi.fn(),
        onApply: vi.fn(),
      },
    });

  it('opens on cards: nothing but the fact-based move sits above "Cards to try"', () => {
    const { container } = render(
      <CoachFeed
        {...everything()}
        nextBestMoves={[
          { id: 'size-over', tier: 1, title: 'Trim 1 card', detail: 'd', navigateTo: 'deck' },
        ]}
        onNbmNavigate={vi.fn()}
      />
    );
    const kids = [...container.querySelector('.coach-feed')!.children];
    expect(kids[0].className).toBe('next-best-move');
    expect(kids[1].getAttribute('data-coach-focus')).toBe('try');
    // No filter rows, no plan box, no folds before the first card.
    expect(kids[1].querySelectorAll('[aria-pressed]')).toHaveLength(0);
  });

  it('shows one move; the others are folded as "Also worth doing"', () => {
    const move = (n: number) => ({
      id: `m${n}`,
      tier: 2 as const,
      title: `Move ${n}`,
      detail: 'd',
      navigateTo: 'stats' as const,
    });
    render(
      <CoachFeed {...everything()} nextBestMoves={[move(1), move(2)]} onNbmNavigate={vi.fn()} />
    );
    expect(screen.getByText('Move 1')).toBeTruthy();
    expect(screen.queryByText('Move 2')).toBeNull();
    openFold(/^Also worth doing/);
    expect(screen.getByText('Move 2')).toBeTruthy();
  });

  it('uses no engine words', () => {
    const { container } = render(<CoachFeed {...everything()} />);
    for (const toggle of container.querySelectorAll('.disclosure-toggle')) fireEvent.click(toggle);
    expect(container.textContent).not.toMatch(
      /Lifted by|Synergy|Off-meta|Fix gaps|Lean into|Re-orders|Stand-ins|AI reading/i
    );
  });

  it('keeps every old action reachable: on the row, in its preview, or in a fold', () => {
    const { container } = render(<CoachFeed {...everything()} />);
    const folds = [...container.querySelectorAll('.disclosure-title')].map((n) => n.textContent);
    expect(folds).toEqual([
      'Less common picks',
      'Cheaper versions',
      'Finishes a combo',
      'Everything EDHREC lists',
    ]);
    openCard('Cultivate');
    expect(preview.actions('Cultivate').map((a) => a.key)).toEqual(['act', 'fit']);
    expect(screen.getByRole('switch', { name: 'Only cards I own' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Plan upgrades' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cut Bad Card' })).toBeTruthy();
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
