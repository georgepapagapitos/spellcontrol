// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { CastabilityReport, CastabilityRow } from '@/lib/deck-analysis/castability';
import { DeckCastability } from './DeckCastability';

/** Rows shaped like the engine's answer for a real Henzie list (4,000 games). */
function row(name: string, rate: number, bar: number, mv: number, short = 0.1): CastabilityRow {
  return {
    name,
    cost: '{4}{R}{R}',
    mv,
    rate,
    bar,
    short: { symbol: 'R', share: short },
    commander: false,
  };
}

const UNDER = [
  row('Incinerator of the Guilty', 0.898, 0.95, 6),
  { ...row('Henzie "Toolbox" Torre', 0.906, 0.92, 3, 0.07), commander: true },
  row('Etali, Primal Conqueror', 0.944, 0.96, 7, 0.06),
];

function report(over: Partial<CastabilityReport> = {}): CastabilityReport {
  return {
    games: 4000,
    measured: 66,
    average: 0.965,
    under: UNDER,
    atBar: [row('Massacre Wurm', 0.947, 0.95, 6)],
    tightSymbol: 'R',
    starved: [],
    unsourced: [],
    ...over,
  };
}

describe('DeckCastability', () => {
  it('claims neither "every" nor "N of N" once a spell was left out', () => {
    const clean = report({ under: [], atBar: [], tightSymbol: null, measured: 3 });
    const { rerender } = render(<DeckCastability report={{ ...clean, leftOut: 3 }} owner />);
    expect(screen.getByText('3 scored')).toBeTruthy();
    expect(screen.getByText(/The 3 spells scored have their colors on curve/)).toBeTruthy();
    expect(screen.queryByText(/Every spell|of 3 pass/)).toBeNull();
    // A color only the skipped spells want: no pass line, and no advice.
    rerender(<DeckCastability report={{ ...clean, leftOut: 2, starved: ['U'] }} owner />);
    expect(screen.queryByText(/tight color|Add blue/)).toBeNull();
    expect(screen.queryByText(/colors on curve\./)).toBeNull();
  });

  it('gives no average while a color is starved, and names whose average it is', () => {
    const { rerender } = render(<DeckCastability report={report({ starved: ['U'] })} owner />);
    expect(screen.queryByText(/of the time/)).toBeNull();
    rerender(<DeckCastability report={report({ leftOut: 2 })} owner />);
    expect(screen.getByText(/the scored spells have their colors on curve 97%/)).toBeTruthy();
  });

  it('says how many spells were not scored, and nothing when none were', () => {
    const { rerender } = render(<DeckCastability report={report({ leftOut: 3 })} owner />);
    expect(
      screen.getByText(/3 spells aren't scored: what you pay for them varies \(X, convoke/)
    ).toBeTruthy();
    rerender(<DeckCastability report={report({ leftOut: 1 })} owner />);
    expect(screen.getByText(/1 spell isn't scored: what you pay for it varies/)).toBeTruthy();
    rerender(<DeckCastability report={report({ leftOut: 0 })} owner />);
    expect(screen.queryByText(/scored/)).toBeNull();
  });

  it('gives the owner the facts, card by card, and no advice', () => {
    render(<DeckCastability report={report()} owner />);
    expect(document.body.textContent).not.toMatch(/tight color|Add red|short|▾/);
    expect(screen.getByText('3 under the bar')).toBeTruthy();
    expect(
      screen.getByText(
        'With the mana there, your spells have their colors on curve 97% of the time.'
      )
    ).toBeTruthy();
    expect(screen.getByText('Turn 6 · needs 95%')).toBeTruthy();
    expect(screen.getByText(/not enough red on time in 10% of games/)).toBeTruthy();
    expect(screen.getByText('At the bar:')).toBeTruthy();
    expect(screen.getByText('Over 4,000 goldfish games.')).toBeTruthy();
  });

  it('describes the deck to a visitor and leads with the worst card', () => {
    render(<DeckCastability report={report()} owner={false} />);
    expect(screen.getByText(/this deck's spells have their colors on curve/)).toBeTruthy();
    expect(screen.getByText('Incinerator of the Guilty')).toBeTruthy();
    expect(screen.queryByText('Etali, Primal Conqueror')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all 3' }));
    expect(screen.getByText('Etali, Primal Conqueror')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show fewer' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('says so in one line when every spell clears the bar', () => {
    render(<DeckCastability report={report({ under: [], atBar: [], tightSymbol: null })} owner />);
    expect(screen.getByText('66 spells')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\d+ of \d+ pass/);
    expect(screen.getByText(/Every spell has its colors on curve\. 97% on average\./)).toBeTruthy();
  });

  it('names a commander whose cost changes the simulation leaves out', () => {
    render(<DeckCastability report={report()} owner costChangedBy={'Henzie "Toolbox" Torre'} />);
    expect(
      screen.getByText(
        'Over 4,000 goldfish games. Henzie "Toolbox" Torre\'s cost changes aren\'t counted.'
      )
    ).toBeTruthy();
  });

  it('opens a card preview from a name when there is one to open', () => {
    const onShowCard = vi.fn();
    render(<DeckCastability report={report()} owner onShowCard={onShowCard} />);
    fireEvent.click(screen.getByRole('button', { name: 'Massacre Wurm' }));
    expect(onShowCard).toHaveBeenCalledWith('Massacre Wurm');
  });
});

describe('DeckCastability and the deck facts', () => {
  it("says a commander's percentage is about colors only", () => {
    render(<DeckCastability report={report()} owner />);
    // The deck facts say how often the commander can be cast; this row's 91% is
    // a narrower figure and must not read as that one.
    const notes = screen.getAllByText(/Colors only, once the mana is there/);
    expect(notes).toHaveLength(1);
    expect(notes[0].closest('li')?.textContent).toContain('Henzie "Toolbox" Torre');
  });
});
