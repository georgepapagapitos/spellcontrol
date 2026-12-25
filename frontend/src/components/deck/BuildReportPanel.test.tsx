// @vitest-environment happy-dom
import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BuildReport } from '@/deck-builder/types';
import type { ComboMatch } from '@/types/combos';
import { BuildReportPanel } from './BuildReportPanel';
import { useCollectionStore } from '@/store/collection';

const own = (...names: string[]) =>
  useCollectionStore.setState({ cards: names.map((name) => ({ name })) as never });
afterEach(() => useCollectionStore.setState({ cards: [] }));

function makeReport(overrides: Partial<BuildReport> = {}): BuildReport {
  return {
    targetBracket: 3,
    estimatedBracket: 3,
    dataSource: 'theme+bracket',
    builtFromCollection: true,
    ownedPercentActual: 84,
    ...overrides,
  };
}

describe('BuildReportPanel', () => {
  it('renders the aimed vs estimated bracket line', () => {
    const { container } = render(<BuildReportPanel report={makeReport()} />);
    const line = container.querySelector('.build-report-bracket');
    expect(line?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Aimed for Bracket 3, estimated Bracket 3 · Clash' // E1153: renamed tier
    );
  });

  it('humanizes the data source (base fallback)', () => {
    render(<BuildReportPanel report={makeReport({ dataSource: 'base' })} />);
    expect(
      screen.getByText(
        "Drawn from EDHREC's decks for this commander. EDHREC has no list for your bracket."
      )
    ).toBeTruthy();
  });

  // A default build asks for no bracket, so "(bracket list unavailable)" read
  // like a failure on every one of them.
  it('says nothing about a bracket list when no bracket was asked for', () => {
    const { container } = render(
      <BuildReportPanel report={makeReport({ targetBracket: 'all', dataSource: 'base' })} />
    );
    expect(container.textContent).not.toMatch(/bracket list|no list for your bracket/i);
    expect(container.textContent).toContain('Estimated Bracket 3 · Clash'); // E1153: renamed tier
  });

  it('humanizes the scryfall fallback', () => {
    render(<BuildReportPanel report={makeReport({ dataSource: 'scryfall' })} />);
    expect(screen.getByText('Drawn from Scryfall by card function.')).toBeTruthy();
  });

  it('shows the owned-from-collection percentage', () => {
    const { container } = render(<BuildReportPanel report={makeReport()} />);
    expect(container.textContent).toContain('84%');
    expect(container.textContent).toContain('from your collection');
  });

  it('shows the owned target for partial collection builds', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({
          collectionStrategy: 'partial',
          ownedPercentActual: 60,
          ownedPercentTarget: 75,
        })}
      />
    );
    expect(container.textContent).toContain('60% of the nonland cards from your collection');
    expect(container.textContent).toContain('target 75%');
  });

  it('shows the owned-percent gap "why" note when present', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({
          collectionStrategy: 'partial',
          ownedPercentActual: 10,
          ownedPercentTarget: 100,
          ownedPercentGapNote:
            "You asked for 100% owned cards, but only 12 of your cards fit this commander's colors. 12 were used and the rest came from recommendations.",
        })}
      />
    );
    expect(container.textContent).toContain("only 12 of your cards fit this commander's colors");
  });

  it('lists the actual card names behind collectionRelaxed, not just the count', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({
          collectionRelaxed: 2,
          collectionRelaxedNames: ['Skullclamp', 'The One Ring'],
        })}
      />
    );
    expect(container.textContent).toContain('Skullclamp');
    expect(container.textContent).toContain('The One Ring');
  });

  it('lists the whole-deck search swaps with their reasons (E513)', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({
          wholeDeckSearchSwaps: [
            {
              cut: 'Strionic Resonator',
              added: 'Grave Pact',
              reason: 'Grave Pact for Strionic Resonator. Grave Pact: in 34% of decks.',
            },
          ],
        })}
      />
    );
    expect(container.textContent).toContain('1 swap after checking the whole deck');
    expect(
      screen.getByText('Grave Pact for Strionic Resonator. Grave Pact: in 34% of decks.')
    ).toBeTruthy();
    expect(screen.getByText('Whole-deck check')).toBeTruthy();
  });

  // E1134: a discovery pick whose every linked partner a later pass cut keeps
  // an empty link, and is still a discovery pick.
  it('badges a discovery pick whose link names no card as a discovery pick', () => {
    render(
      <BuildReportPanel
        report={makeReport({
          wholeDeckSearchSwaps: [
            {
              cut: 'Fathom Mage',
              added: 'Cordial Vampire',
              reason: 'Discovery pick. Fathom Mage was filler.',
              discovery: '',
            },
          ],
        })}
      />
    );
    expect(screen.getByText('Discovery pick')).toBeTruthy();
    expect(screen.queryByText('Whole-deck check')).toBeNull();
  });

  it('shows padded basics when present', () => {
    const { container } = render(<BuildReportPanel report={makeReport({ basicsPadded: 4 })} />);
    expect(container.textContent?.replace(/\s+/g, ' ')).toContain('padded 4 basics');
  });

  it('omits padded basics when zero', () => {
    const { container } = render(<BuildReportPanel report={makeReport({ basicsPadded: 0 })} />);
    expect(container.textContent).not.toContain('padded');
  });

  it('renders the Staples <-> Brew dial disclosure when present', () => {
    render(
      <BuildReportPanel
        report={makeReport({ brewDialNote: 'Brew dial leaned toward deep cuts' })}
      />
    );
    expect(screen.getByText('Brew dial leaned toward deep cuts')).toBeTruthy();
  });

  // E530: a previewed commander builds, and the report flags it.
  it('flags a previewed commander up front', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({
          commanderPreviewNote: "Seven of Nine isn't legal until Nov 13, 2026.",
        })}
      />
    );
    const flags = container.querySelectorAll('.build-report-flag');
    expect([...flags].map((f) => f.textContent)).toEqual([
      "Seven of Nine isn't legal until Nov 13, 2026.",
    ]);
  });

  it('omits the brew-dial note when unset (Balanced default)', () => {
    const { container } = render(<BuildReportPanel report={makeReport()} />);
    expect(container.textContent).not.toContain('Brew dial');
  });

  describe('generation-integrity notes (S1)', () => {
    it('renders each note up front with warning styling', () => {
      const { container } = render(
        <BuildReportPanel
          report={makeReport({
            integrityNotes: [
              "Card-role data couldn't be loaded, so role targets and balance limits weren't enforced on this build. Regenerate to retry with full data.",
              "Combo data couldn't be loaded — combo detection and combo seeding were skipped on this build.",
            ],
          })}
        />
      );
      const flags = container.querySelectorAll('.build-report-flag');
      expect(flags).toHaveLength(2);
      expect(flags[0].textContent).toContain("Card-role data couldn't be loaded");
      expect(flags[1].textContent).toContain("Combo data couldn't be loaded");
      // Rendered before every other line — the first child of the panel.
      expect(container.querySelector('.build-report')?.firstElementChild).toBe(flags[0]);
    });

    it('renders nothing when there are no integrity notes', () => {
      const { container } = render(<BuildReportPanel report={makeReport()} />);
      expect(container.querySelectorAll('.build-report-flag')).toHaveLength(0);
    });
  });

  it('renders role gaps as have / target with humanized labels', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({
          roleGaps: [
            { role: 'cardDraw', have: 9, want: 10 },
            { role: 'ramp', have: 8, want: 10 },
          ],
        })}
      />
    );
    expect(screen.getByText('Role gaps')).toBeTruthy();
    const gaps = container.querySelectorAll('.build-report-gap');
    expect(gaps.length).toBe(2);

    // Canonical label from ROLE_TITLES — never the raw "cardDraw" key.
    expect(gaps[0].textContent).toContain('Card advantage');
    expect(gaps[0].textContent).not.toContain('cardDraw');
    expect(gaps[1].textContent).toContain('Ramp');

    // Reads as have / target: count emphasized, target muted.
    expect(gaps[0].querySelector('.build-report-gap-label')?.textContent).toBe('Card advantage');
    const count = gaps[0].querySelector('.build-report-gap-count');
    expect(count?.textContent?.replace(/\s+/g, ' ').trim()).toBe('9 / 10');
    expect(
      count?.querySelector('.build-report-gap-target')?.textContent?.replace(/\s+/g, ' ')
    ).toBe(' / 10');
  });

  it('shows a "see cards to add" CTA that fires onFixGaps, only when the callback is given', () => {
    const onFixGaps = vi.fn();
    const report = makeReport({ roleGaps: [{ role: 'removal', have: 8, want: 12 }] });

    // No callback → informational only, no button.
    const { unmount } = render(<BuildReportPanel report={report} />);
    expect(screen.queryByRole('button', { name: /cards to add/i })).toBeNull();
    unmount();

    // With callback → actionable CTA that jumps to the fix-gaps lane.
    render(<BuildReportPanel report={report} onFixGaps={onFixGaps} />);
    const cta = screen.getByRole('button', { name: /cards to add/i });
    fireEvent.click(cta);
    expect(onFixGaps).toHaveBeenCalledTimes(1);
  });

  it('renders no CTA when there are no role gaps even if onFixGaps is given', () => {
    render(<BuildReportPanel report={makeReport()} onFixGaps={() => {}} />);
    expect(screen.queryByRole('button', { name: /cards to add/i })).toBeNull();
  });

  it('humanizes an unknown role key (camelCase fallback)', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({ roleGaps: [{ role: 'fastMana', have: 1, want: 3 }] })}
      />
    );
    const gap = container.querySelector('.build-report-gap-label');
    expect(gap?.textContent).toBe('Fast Mana');
  });

  it('does not render the collection line for non-collection builds', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({ builtFromCollection: false, ownedPercentActual: undefined })}
      />
    );
    expect(container.textContent).not.toContain('from your collection');
  });

  describe('protectionCount (E87-new Slice A)', () => {
    it('renders the count when nonzero', () => {
      const { container } = render(
        <BuildReportPanel report={makeReport({ protectionCount: 2 })} />
      );
      expect(container.textContent).toContain('2 protection or free-interaction cards');
    });

    it('renders 0, not nothing, when the report field is absent — always disclosed', () => {
      const { container } = render(<BuildReportPanel report={makeReport()} />);
      expect(container.textContent).toContain('0 protection or free-interaction cards');
    });

    it('uses singular phrasing for exactly one', () => {
      const { container } = render(
        <BuildReportPanel report={makeReport({ protectionCount: 1 })} />
      );
      expect(container.textContent).toContain('1 protection or free-interaction card');
      expect(container.textContent).not.toContain('interaction cards');
    });

    it('renders the Voltron zero-protection disclosure note when present', () => {
      const note =
        'No protection or free-interaction pieces — a Voltron deck usually wants insurance.';
      const { container } = render(
        <BuildReportPanel report={makeReport({ protectionCount: 0, protectionZeroNote: note })} />
      );
      expect(container.textContent).toContain(note);
    });

    it('omits the disclosure note when absent (non-Voltron or nonzero count)', () => {
      const { container } = render(
        <BuildReportPanel report={makeReport({ protectionCount: 3 })} />
      );
      expect(container.textContent).not.toContain('insurance');
    });
  });

  describe('synergyFills (off-EDHREC fill provenance)', () => {
    it('is absent when there are no fills', () => {
      const { container } = render(<BuildReportPanel report={makeReport()} />);
      expect(container.textContent).not.toContain('had no EDHREC data');
    });

    it('shows the tag-match reason when matchedTags is non-empty and there is no lift', () => {
      render(
        <BuildReportPanel
          report={makeReport({ synergyFills: [{ name: 'Fill A', matchedTags: ['ramp'] }] })}
        />
      );
      expect(screen.getByText("Fits your deck's ramp")).toBeTruthy();
    });

    it('shows the lift-flavored reason when liftedBy is present and there are no matched tags', () => {
      render(
        <BuildReportPanel
          report={makeReport({
            synergyFills: [{ name: 'Fill A', matchedTags: [], liftedBy: ['Sol Ring'] }],
          })}
        />
      );
      expect(screen.getByText('Lifted by Sol Ring')).toBeTruthy();
    });

    it('combines tag match and lift into one terse reason when both are present', () => {
      render(
        <BuildReportPanel
          report={makeReport({
            synergyFills: [
              { name: 'Fill A', matchedTags: ['ramp'], liftedBy: ['Sol Ring', 'Rhystic Study'] },
            ],
          })}
        />
      );
      // One line of two facts, joined by SeparatedList's dot.
      const reason = screen.getByText("Fits your deck's ramp").closest('.build-report-sub-reason');
      expect(reason?.textContent?.replace(/\u00A0/g, ' ')).toBe(
        "Fits your deck's ramp · Lifted by Sol Ring, Rhystic Study"
      );
    });

    it('falls back to the slot-filler line when neither tags nor lift are present', () => {
      render(
        <BuildReportPanel
          report={makeReport({ synergyFills: [{ name: 'Fill A', matchedTags: [] }] })}
        />
      );
      expect(screen.getByText('Slot filler, no shared synergy with the deck')).toBeTruthy();
    });
  });

  describe('hidden-synergy package picks', () => {
    it('is absent when there are no picks', () => {
      const { container } = render(<BuildReportPanel report={makeReport()} />);
      expect(container.textContent).not.toContain('hidden-synergy');
    });

    it('renders a bomb pick with its reason and chips (combo-style + owned)', () => {
      own('Bomb Card');
      const { container } = render(
        <BuildReportPanel
          report={makeReport({
            packagePicks: [
              {
                name: 'Bomb Card',
                kind: 'bomb',
                liftedBy: ['Sol Ring'],
                lowSample: false,
                owned: true,
              },
            ],
          })}
        />
      );
      expect(screen.getByText('Bomb Card')).toBeTruthy();
      expect(screen.getByText('Pairs hard with Sol Ring')).toBeTruthy();
      expect(screen.getByText('Combo-style pairing')).toBeTruthy();
      expect(screen.getByText('Owned')).toBeTruthy();
      expect(container.textContent).not.toContain('Low sample');
    });

    it('renders a cluster pick with its liftedBy list and unowned/low-sample chips', () => {
      render(
        <BuildReportPanel
          report={makeReport({
            packagePicks: [
              {
                name: 'Cluster Card',
                kind: 'cluster',
                liftedBy: ['Card A', 'Card B'],
                lowSample: true,
                owned: false,
              },
            ],
          })}
        />
      );
      expect(screen.getByText('Lifted by Card A, Card B')).toBeTruthy();
      expect(screen.getByText('Cluster pick')).toBeTruthy();
      expect(screen.getByText('Low sample')).toBeTruthy();
      expect(screen.getByText('Not owned')).toBeTruthy();
    });

    it('renders the disclosure footnote when present', () => {
      const { container } = render(
        <BuildReportPanel
          report={makeReport({
            packagePicks: [
              {
                name: 'Bomb Card',
                kind: 'bomb',
                liftedBy: ['Sol Ring'],
                lowSample: false,
                owned: true,
              },
            ],
            liftPicksNote: '2 higher-lift candidates hidden: over budget cap',
          })}
        />
      );
      expect(screen.getByText('2 higher-lift candidates hidden: over budget cap')).toBeTruthy();
      expect(container.querySelector('.build-report-lift-note')).toBeTruthy();
    });

    it('omits the footnote when absent', () => {
      const { container } = render(
        <BuildReportPanel
          report={makeReport({
            packagePicks: [
              {
                name: 'Bomb Card',
                kind: 'bomb',
                liftedBy: ['Sol Ring'],
                lowSample: false,
                owned: true,
              },
            ],
          })}
        />
      );
      expect(container.querySelector('.build-report-lift-note')).toBeNull();
    });
  });

  describe('one-tap add', () => {
    const pickReport = makeReport({
      synergyFills: [{ name: 'Fill A', matchedTags: ['ramp'] }],
      packagePicks: [
        { name: 'Bomb Card', kind: 'bomb', liftedBy: ['Sol Ring'], lowSample: false, owned: true },
      ],
    });

    it('renders no Add buttons when onAddCard is omitted (read-only sheet usage)', () => {
      render(<BuildReportPanel report={pickReport} />);
      expect(screen.queryByRole('button', { name: /^Add /i })).toBeNull();
    });

    it('fires onAddCard with the row name and flips to "Added" on click', () => {
      const onAddCard = vi.fn();
      render(<BuildReportPanel report={pickReport} onAddCard={onAddCard} />);

      const addBtn = screen.getByRole('button', { name: 'Add Fill A' });
      fireEvent.click(addBtn);

      expect(onAddCard).toHaveBeenCalledWith('Fill A');
      const addedBtn = screen.getByRole('button', { name: 'Added Fill A' });
      expect(addedBtn).toBeTruthy();
      expect(addedBtn.hasAttribute('disabled')).toBe(true);
    });

    it('shows "In deck" (disabled) for a row already in the deck, without needing a click', () => {
      render(
        <BuildReportPanel
          report={pickReport}
          onAddCard={vi.fn()}
          deckCardNames={new Set(['bomb card'])}
        />
      );
      const inDeckBtn = screen.getByRole('button', { name: 'Bomb Card is already in the deck' });
      expect(inDeckBtn.hasAttribute('disabled')).toBe(true);
      // The other row is untouched — still a live "+ Add".
      expect(screen.getByRole('button', { name: 'Add Fill A' })).toBeTruthy();
    });

    it('shows the in-flight spinner state and disables the button while adding', () => {
      render(
        <BuildReportPanel
          report={pickReport}
          onAddCard={vi.fn()}
          addingCardNames={new Set(['Fill A'])}
        />
      );
      const addingBtn = screen.getByRole('button', { name: 'Adding Fill A' });
      expect(addingBtn.hasAttribute('disabled')).toBe(true);
    });
  });

  describe('coherence flags (generation-end audit)', () => {
    it('is absent when there are no findings', () => {
      const { container } = render(<BuildReportPanel report={makeReport()} />);
      expect(container.textContent).not.toContain('this build may not support');
    });

    it('renders per-card findings with kind badges and deck-level notes without a card name', () => {
      const { container } = render(
        <BuildReportPanel
          report={makeReport({
            coherenceFindings: [
              {
                kind: 'dead-payoff',
                severity: 'warn',
                card: 'Academy Manufactor',
                message: 'Its Artifacts payoff has almost nothing feeding it in this deck.',
              },
              {
                kind: 'lopsided-engine',
                severity: 'info',
                message: 'Tokens: 5 producers but no payoff to reward them.',
              },
            ],
          })}
        />
      );
      expect(container.textContent).toContain('2 cards this build may not support');
      expect(screen.getByText('Academy Manufactor')).toBeTruthy();
      expect(screen.getByText('Dead payoff')).toBeTruthy();
      expect(screen.getByText('Engine note')).toBeTruthy();
      expect(screen.getByText('Tokens: 5 producers but no payoff to reward them.')).toBeTruthy();
    });

    it('labels land-sanity findings with a Land sanity badge', () => {
      render(
        <BuildReportPanel
          report={makeReport({
            coherenceFindings: [
              {
                kind: 'land-sanity',
                severity: 'warn',
                card: 'Flooded Strand',
                message:
                  'It fetches a Plains or Island, but the deck has no land of either basic type for it to find.',
              },
            ],
          })}
        />
      );
      expect(screen.getByText('Flooded Strand')).toBeTruthy();
      expect(screen.getByText('Land sanity')).toBeTruthy();
    });

    it('labels win-condition findings with a Win path badge (deck-level, no card name)', () => {
      render(
        <BuildReportPanel
          report={makeReport({
            coherenceFindings: [
              {
                kind: 'win-condition',
                severity: 'warn',
                message:
                  'No clear way to win — no finisher, complete combo, or committed strategy detected in the 99.',
              },
            ],
          })}
        />
      );
      expect(screen.getByText('Win path')).toBeTruthy();
      expect(screen.getByText(/No clear way to win/)).toBeTruthy();
    });

    it('labels a combo the build left out with a Combo left out badge (E1131)', () => {
      render(
        <BuildReportPanel
          report={makeReport({
            coherenceFindings: [
              {
                kind: 'combo-left-out',
                severity: 'info',
                message:
                  "Left out the Doomsday + Thassa's Oracle combo: it would go past your Game Changer limit.",
              },
            ],
          })}
        />
      );
      expect(screen.getByText('Combo left out')).toBeTruthy();
      expect(screen.getByText(/Left out the Doomsday/)).toBeTruthy();
    });

    it('counts a combo left out as a combo, not as a card the build may not support (E1131)', () => {
      const { container } = render(
        <BuildReportPanel
          report={makeReport({
            coherenceFindings: [
              {
                kind: 'dead-payoff',
                severity: 'warn',
                card: 'Academy Manufactor',
                message: 'Its Artifacts payoff has almost nothing feeding it in this deck.',
              },
              {
                kind: 'combo-left-out',
                severity: 'info',
                message:
                  "Left out the Doomsday + Thassa's Oracle combo: it would go past your Game Changer limit.",
              },
            ],
            coherenceRepairs: [
              { cut: 'Opt', added: 'Brainstorm', reason: 'Swapped in Brainstorm.' },
            ],
          })}
        />
      );
      const summary = container.querySelector('.build-report-subs summary')?.textContent;
      expect(summary).toBe(
        '1 card this build may not support · 1 combo left out · 1 swapped for a better fit'
      );
    });

    it('summarizes a lone combo left out without a card count (E1131)', () => {
      const { container } = render(
        <BuildReportPanel
          report={makeReport({
            coherenceFindings: [
              {
                kind: 'combo-left-out',
                severity: 'info',
                message:
                  "Left out the Doomsday + Thassa's Oracle combo: it would go past your budget.",
              },
            ],
          })}
        />
      );
      const summary = container.querySelector('.build-report-subs summary')?.textContent;
      expect(summary).toBe('1 combo left out');
    });

    it('labels answer-coverage findings with an Answer gap badge (deck-level, no card name)', () => {
      render(
        <BuildReportPanel
          report={makeReport({
            coherenceFindings: [
              {
                kind: 'answer-coverage',
                severity: 'warn',
                message:
                  'Nothing here can remove an opposing enchantment — a hole this color identity could fill.',
              },
            ],
          })}
        />
      );
      expect(screen.getByText('Answer gap')).toBeTruthy();
      expect(screen.getByText(/opposing enchantment/)).toBeTruthy();
    });

    it('labels nonbo findings with a Nonbo badge', () => {
      render(
        <BuildReportPanel
          report={makeReport({
            coherenceFindings: [
              {
                kind: 'nonbo',
                severity: 'warn',
                card: 'Rest in Peace',
                message:
                  "It shuts off the deck's own Graveyard / recursion engine — a hard nonbo with the plan.",
              },
            ],
          })}
        />
      );
      expect(screen.getByText('Rest in Peace')).toBeTruthy();
      expect(screen.getByText('Nonbo')).toBeTruthy();
    });

    it('renders auto-applied repairs — alone and alongside remaining flags', () => {
      const repair = {
        cut: 'Vanilla Beast',
        added: 'Sol Ring',
        reason: 'No EDHREC signal, engine link, role, or combo ties it to this deck.',
      };
      const { container } = render(
        <BuildReportPanel report={makeReport({ coherenceRepairs: [repair] })} />
      );
      expect(container.textContent).toContain('1 swapped for a better fit');
      expect(container.textContent).not.toContain('this build may not support');
      expect(screen.getByText('Auto-fixed')).toBeTruthy();
      expect(screen.getByText('Vanilla Beast')).toBeTruthy();
      expect(screen.getByText('Sol Ring')).toBeTruthy();

      const both = render(
        <BuildReportPanel
          report={makeReport({
            coherenceRepairs: [repair],
            coherenceFindings: [
              {
                kind: 'unjustified-slot',
                severity: 'warn',
                card: 'Leftover Card',
                message: 'No EDHREC signal, engine link, role, or combo ties it to this deck.',
              },
            ],
          })}
        />
      );
      expect(both.container.textContent).toContain('1 card this build may not support');
      expect(both.container.textContent).toContain('1 swapped for a better fit');
    });

    it('summarizes bracket swaps and broken combo pieces in their own words (E1145)', () => {
      const { container } = render(
        <BuildReportPanel
          report={makeReport({
            targetBracket: 2,
            estimatedBracket: 2,
            coherenceRepairs: [
              { cut: 'Opt', added: 'Brainstorm', reason: 'A better fit.' },
              { cut: "Ashnod's Altar", added: 'Mind Stone', kind: 'bracket', reason: 'Bracket.' },
              { cut: 'Aggravated Assault', added: 'Shock', kind: 'bracket', reason: 'Bracket.' },
              { cut: 'Kiki-Jiki', added: 'Reckless Lackey', kind: 'comboKept', reason: 'Kept.' },
              { cut: 'Ponder', added: 'Combo Piece', kind: 'comboResidual', reason: 'Kept it.' },
            ],
          })}
        />
      );
      const summary = container.querySelector('.build-report-subs summary')?.textContent;
      expect(summary).toBe(
        '1 swapped for a better fit · 2 swapped to fit Bracket 2 · 2 combo pieces whose combo broke'
      );
      // A piece the build could not replace is kept, not auto-fixed.
      expect(screen.getAllByText('Auto-fixed')).toHaveLength(4);
      expect(screen.getByText('Kept')).toBeTruthy();
    });
  });

  describe('one-away Spellbook combos (E78-P4)', () => {
    const makeMatch = (
      id: string,
      cards: Array<{ oracleId: string; cardName: string }>,
      missingOracleId: string,
      popularity: number,
      produces: string[] = ['Infinite mana']
    ): ComboMatch => ({
      combo: {
        id,
        identity: 'wu',
        produces,
        prerequisites: null,
        description: null,
        manaNeeded: null,
        popularity,
        cardCount: cards.length,
        bracket: null,
        cards: cards.map((c) => ({ ...c, quantity: 1 })),
      },
      presentOracleIds: cards.filter((c) => c.oracleId !== missingOracleId).map((c) => c.oracleId),
      missingOracleIds: [missingOracleId],
    });

    it('is absent when the prop is omitted or empty (offline / loading / no matches)', () => {
      const { container, unmount } = render(<BuildReportPanel report={makeReport()} />);
      expect(container.textContent).not.toContain('one card away');
      unmount();
      const empty = render(<BuildReportPanel report={makeReport()} oneAwayCombos={[]} />);
      expect(empty.container.textContent).not.toContain('one card away');
    });

    it('renders owned-missing combos first with the missing card named and an ownership badge', () => {
      const unownedButPopular = makeMatch(
        'c1',
        [
          { oracleId: 'a', cardName: 'Present A' },
          { oracleId: 'b', cardName: 'Unowned Missing' },
        ],
        'b',
        9999
      );
      const ownedMissing = makeMatch(
        'c2',
        [
          { oracleId: 'a', cardName: 'Present A' },
          { oracleId: 'x', cardName: 'Owned Missing' },
        ],
        'x',
        5
      );
      const { container } = render(
        <BuildReportPanel
          report={makeReport()}
          oneAwayCombos={[unownedButPopular, ownedMissing]}
          ownedOracleIds={new Set(['x'])}
        />
      );
      expect(container.textContent).toContain(
        '2 combos are one card away, you own 1 missing piece'
      );
      const rows = container.querySelectorAll('details .build-report-sub');
      // Owned-missing combo ranks first despite far lower popularity.
      expect(rows[0].textContent).toContain('Owned Missing');
      expect(rows[0].querySelector('.ownership-badge[data-tone="success"]')).toBeTruthy();
      expect(rows[1].textContent).toContain('Unowned Missing');
      expect(rows[1].querySelector('.ownership-badge[data-tone="neutral"]')).toBeTruthy();
      // The payoff line names the missing piece and the combo's result.
      expect(rows[0].textContent).toContain('Missing: Owned Missing');
      // The pieces, never a result promised off the list.
      expect(rows[0].textContent).not.toContain('Infinite mana');
    });

    it('ranks by payoff quality (E83) ahead of raw popularity within the same ownership bucket', () => {
      const popularButLowPayoff = makeMatch(
        'c1',
        [
          { oracleId: 'a', cardName: 'Present A' },
          { oracleId: 'b', cardName: 'Value Missing' },
        ],
        'b',
        9999,
        ['Gain infinite life']
      );
      const unpopularButWins = makeMatch(
        'c2',
        [
          { oracleId: 'a', cardName: 'Present A' },
          { oracleId: 'y', cardName: 'Win Missing' },
        ],
        'y',
        5,
        ['Win the game']
      );
      const { container } = render(
        <BuildReportPanel
          report={makeReport()}
          oneAwayCombos={[popularButLowPayoff, unpopularButWins]}
        />
      );
      const rows = container.querySelectorAll('details .build-report-sub');
      // Neither is owned, so payoff tier decides — the outright win ranks
      // first despite far lower popularity.
      expect(rows[0].textContent).toContain('Win Missing');
      expect(rows[1].textContent).toContain('Value Missing');
    });

    it('offers an Add button for the missing piece when onAddCard is given', () => {
      const onAddCard = vi.fn();
      const match = makeMatch(
        'c1',
        [
          { oracleId: 'a', cardName: 'Present A' },
          { oracleId: 'x', cardName: 'Owned Missing' },
        ],
        'x',
        10
      );
      render(
        <BuildReportPanel
          report={makeReport()}
          oneAwayCombos={[match]}
          ownedOracleIds={new Set(['x'])}
          onAddCard={onAddCard}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Add Owned Missing' }));
      expect(onAddCard).toHaveBeenCalledWith('Owned Missing');
    });

    it('drops a match whose missing card cannot be named instead of rendering a blank row', () => {
      const broken = makeMatch('c1', [{ oracleId: 'a', cardName: 'Present A' }], 'ghost', 10);
      const { container } = render(
        <BuildReportPanel report={makeReport()} oneAwayCombos={[broken]} />
      );
      expect(container.textContent).not.toContain('one card away');
    });
  });
});

describe('combo-seed confirmation (E215)', () => {
  const comboSeedContext = {
    pieceNames: ['Sanguine Bond', 'Exquisite Blood'],
    produces: ['Infinite life loss'],
  };

  it('is absent when the build was not seeded from a combo', () => {
    const { container } = render(<BuildReportPanel report={makeReport()} />);
    expect(container.querySelector('.build-report-combo-seed')).toBeNull();
  });

  it('confirms assembly when nothing was skipped', () => {
    render(<BuildReportPanel report={makeReport()} comboSeedContext={comboSeedContext} />);
    expect(screen.getByText('The combo you built around is in this deck')).toBeTruthy();
    expect(screen.getByText('Sanguine Bond + Exquisite Blood, all in the deck.')).toBeTruthy();
  });

  it("flags a partial assembly using the generator's own skip note, without double-printing it", () => {
    const note = "Couldn't include 1 of your 2 must-include cards: Exquisite Blood (over budget).";
    const { container } = render(
      <BuildReportPanel
        report={makeReport({ mustIncludeSkippedNote: note })}
        comboSeedContext={comboSeedContext}
      />
    );
    expect(screen.getByText("Didn't fully assemble the combo you built around")).toBeTruthy();
    // The note appears once (in the combo banner), not a second time in the
    // generic must-include flag it would otherwise also render.
    expect(screen.getAllByText(note)).toHaveLength(1);
    expect(container.querySelector('.build-report-combo-seed.is-partial')).not.toBeNull();
  });
});

describe('claimedConflicts (E134 — proactive visibility)', () => {
  it('renders nothing when there are no conflicts', () => {
    const { container } = render(<BuildReportPanel report={makeReport({ claimedConflicts: 0 })} />);
    expect(container.querySelector('.build-report-conflict-note')).toBeNull();
  });

  it('renders the conflict note and suggests switching to "Available only" for a full/partial/prefer build', () => {
    const { container } = render(
      <BuildReportPanel report={makeReport({ claimedConflicts: 2, collectionStrategy: 'full' })} />
    );
    const note = container.querySelector('.build-report-conflict-note');
    expect(note?.textContent).toMatch(/2 cards you own are committed to other decks/);
    expect(note?.textContent).toMatch(/Available only/);
  });

  it('singularizes the count for exactly one conflict', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({ claimedConflicts: 1, collectionStrategy: 'partial' })}
      />
    );
    const note = container.querySelector('.build-report-conflict-note');
    expect(note?.textContent).toMatch(/1 card you own is committed to other decks/);
  });

  it('omits the strategy suggestion when already building with "Available only"', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({ claimedConflicts: 2, collectionStrategy: 'available' })}
      />
    );
    const note = container.querySelector('.build-report-conflict-note');
    expect(note?.textContent).toMatch(/committed to other decks/);
    expect(note?.textContent).not.toMatch(/Available only/);
  });
});

describe('non-collection builds', () => {
  const pick = (owned: boolean) => ({
    name: 'Arbor Elf',
    kind: 'cluster' as const,
    liftedBy: ['Card A'],
    lowSample: false,
    owned,
  });

  it('marks an outside-EDHREC pick owned from the live collection, not the stamp', () => {
    own('Arbor Elf');
    render(
      <BuildReportPanel
        report={makeReport({ builtFromCollection: false, packagePicks: [pick(false)] })}
      />
    );
    expect(screen.getByText('Owned')).toBeTruthy();
    expect(screen.queryByText('Not owned')).toBeNull();
  });

  it('marks a stamped-owned pick unowned once it left the collection', () => {
    render(<BuildReportPanel report={makeReport({ packagePicks: [pick(true)] })} />);
    expect(screen.queryByText('Owned')).toBeNull();
  });

  it('keeps collection-mode advice out of the committed-copies note', () => {
    const { container } = render(
      <BuildReportPanel report={makeReport({ builtFromCollection: false, claimedConflicts: 4 })} />
    );
    const note = container.querySelector('.build-report-conflict-note');
    expect(note?.textContent).toMatch(/4 cards you own are committed to other decks/);
    expect(note?.textContent).toMatch(/Review shared cards/);
    expect(note?.textContent).not.toMatch(/collection mode/i);
  });
});

describe('committedExcluded (mirror note for "Available only" builds)', () => {
  it('renders nothing when the field is absent or zero', () => {
    for (const committedExcluded of [undefined, 0]) {
      const { container, unmount } = render(
        <BuildReportPanel
          report={makeReport({ committedExcluded, collectionStrategy: 'available' })}
        />
      );
      expect(container.querySelector('.build-report-conflict-note')).toBeNull();
      unmount();
    }
  });

  it('tells an "Available only" build how many owned in-color cards were skipped', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({ committedExcluded: 3, collectionStrategy: 'available' })}
      />
    );
    const note = container.querySelector('.build-report-conflict-note');
    expect(note?.textContent).toMatch(/Skipped 3 cards in these colors/);
    expect(note?.textContent).toMatch(/Only my cards/);
  });

  it('singularizes for exactly one skipped card', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({ committedExcluded: 1, collectionStrategy: 'available' })}
      />
    );
    expect(container.querySelector('.build-report-conflict-note')?.textContent).toMatch(
      /Skipped 1 card in these colors/
    );
  });

  it('never renders under other strategies even if the field is set', () => {
    const { container } = render(
      <BuildReportPanel report={makeReport({ committedExcluded: 3, collectionStrategy: 'full' })} />
    );
    expect(container.textContent).not.toMatch(/Skipped 3 cards/);
  });
});

describe('BuildReportPanel — bracket-1 (Exhibition) expectations', () => {
  it('renders the plain aimed-vs-estimated line for any bracket other than 1', () => {
    const { container } = render(
      // E1153: stamped with today's scheme, so the 4s read as 4 (High-Power).
      <BuildReportPanel
        report={makeReport({ targetBracket: 4, estimatedBracket: 4, bracketScheme: '2026-12' })}
      />
    );
    const line = container.querySelector('.build-report-bracket');
    expect(line?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Aimed for Bracket 4, estimated Bracket 4 · High-Power'
    );
  });

  it('explains Exhibition never reads below Bracket 2 instead of just stating the mismatch', () => {
    const { container } = render(
      <BuildReportPanel report={makeReport({ targetBracket: 1, estimatedBracket: 2 })} />
    );
    const line = container.querySelector('.build-report-bracket');
    expect(line?.textContent).toMatch(/Exhibition/);
    expect(line?.textContent).toMatch(/themed build, not a power level/);
    expect(line?.textContent).toMatch(/estimate at Bracket 2 or higher/); // E1153
  });
});

describe('BuildReportPanel — archetype disclosure', () => {
  it('renders nothing when the report predates the archetype note', () => {
    render(<BuildReportPanel report={makeReport()} />);
    expect(screen.queryByText(/Built as/)).toBeNull();
  });

  it('renders the archetype note when present', () => {
    render(
      <BuildReportPanel
        report={makeReport({
          archetypeNote: "Built as Enchantress — from EDHREC's dominant theme for this commander.",
        })}
      />
    );
    expect(screen.getByText(/Built as Enchantress/)).toBeTruthy();
  });
});

describe('BuildReportPanel — target misses (E1006)', () => {
  it('leads the report with a flag per missed target, ahead of every other flag', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({
          commanderPreviewNote: "Seven of Nine isn't legal until Nov 13, 2026.",
          targetMisses: [
            { key: 'nonbasic', asked: 11, got: 8, cause: 'no fitting land under the budget' },
            { key: 'budget', asked: 75, got: 90.5, cause: null, currency: 'USD' },
          ],
        })}
      />
    );
    const flags = [...container.querySelectorAll('.build-report-flag')].map((n) => n.textContent);
    expect(flags[0]).toBe('Asked for 11 nonbasic lands, got 8: no fitting land under the budget.');
    expect(flags[1]).toBe('Budget of $75.00, deck costs $90.50.');
    expect(flags[2]).toMatch(/Seven of Nine/);
  });

  it('renders nothing extra when every target was hit', () => {
    const { container } = render(<BuildReportPanel report={makeReport()} />);
    expect(container.querySelector('[data-target-miss]')).toBeNull();
  });
});

describe('BuildReportPanel — built around (E1116)', () => {
  it('names a card two named cards share once, and a fully shared row says it is listed above', () => {
    const { container } = render(
      <BuildReportPanel
        report={makeReport({
          buildAround: [
            { seed: 'Sai, Master Thopterist', broughtIn: ['Thopter Spy Network', 'Mox Amber'] },
            { seed: 'Emry, Lurker of the Loch', broughtIn: ['Mox Amber', 'Thopter Spy Network'] },
          ],
        })}
      />
    );
    const block = [...container.querySelectorAll('details')].find((d) =>
      d.querySelector('summary')?.textContent?.includes('Built around')
    )!;
    expect(block.querySelector('summary')?.textContent).toBe('Built around 2 cards you named');
    expect(block.textContent!.match(/Mox Amber/g)).toHaveLength(1);
    const reasons = [...block.querySelectorAll('.build-report-sub-reason')].map(
      (n) => n.textContent
    );
    expect(reasons).toEqual([
      'Brought in Thopter Spy Network, Mox Amber.',
      'In the deck. The 2 cards it brought in are listed above.',
    ]);
  });
});
