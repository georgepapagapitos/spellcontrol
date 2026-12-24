// @vitest-environment happy-dom
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DeckCurvePhases, avgCmcBandWord } from './DeckCurvePhases';
import type { ScryfallCard } from '@/deck-builder/types';

// Shared fixture used across describe blocks.
const manaCurve = { 0: 1, 1: 6, 2: 14, 3: 12, 4: 8, 5: 5, 6: 3, 7: 2 };

describe('DeckCurvePhases', () => {
  it('renders a histogram bar with a count for every CMC slot 0..7+', () => {
    const { container } = render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    const cols = container.querySelectorAll('.deck-curve-phases-bar-col');
    expect(cols.length).toBe(8);

    // The "7+" slot label renders.
    expect(screen.getByText('7+')).toBeTruthy();

    // Each slot count is shown.
    const counts = container.querySelectorAll('.deck-curve-phases-bar-count');
    expect(Array.from(counts).map((n) => n.textContent)).toEqual([
      '1',
      '6',
      '14',
      '12',
      '8',
      '5',
      '3',
      '2',
    ]);
  });

  it('sums each phase total correctly (Early 0-2, Mid 3-4, Late 5+)', () => {
    const { container } = render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    const phases = container.querySelectorAll('.deck-curve-phases-phase');
    expect(phases.length).toBe(3);

    const countFor = (label: string) => {
      const phase = Array.from(phases).find(
        (p) => p.querySelector('.deck-curve-phases-phase-label')?.textContent === label
      );
      return phase?.querySelector('.deck-curve-phases-phase-count')?.textContent;
    };

    expect(countFor('Early')).toBe('21'); // 1 + 6 + 14
    expect(countFor('Mid')).toBe('20'); // 12 + 8
    expect(countFor('Late')).toBe('10'); // 5 + 3 + 2
  });

  it('renders a band word for each phase (no letter grades)', () => {
    const { container } = render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    const grades = container.querySelectorAll('.deck-curve-phases-grade');
    expect(grades.length).toBe(3);
    for (const g of grades) {
      expect(g.textContent).toMatch(/^(on target|a little off|off target)$/);
    }
  });

  it("shows the average at two decimals, the stat strip's figure", () => {
    // The strip said 2.09 while the curve said 2.1.
    const { container } = render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.14} />);
    expect(container.querySelector('.deck-curve-phases-avg-num')?.textContent).toBe('3.14');
  });

  it('keys the dashed target marks in the legend', () => {
    render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    expect(screen.getByText('Target for this pacing')).toBeTruthy();
  });

  it('lays each phase under the columns it rolls up', () => {
    const { container } = render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    const spans = Array.from(
      container.querySelectorAll<HTMLElement>('.deck-curve-phases-phase')
    ).map((p) => p.style.gridColumn);
    // Early 0-2, Mid 3-4, Late 5-7+: 3 + 2 + 3 = the 8 bars.
    expect(spans).toEqual(['span 3', 'span 2', 'span 3']);
  });

  it('makes bars and phases tappable when card lists are provided', () => {
    const cardsByCmc = {
      2: [{ name: 'Counterspell', count: 1 }],
      3: [{ name: 'Cultivate', count: 1 }],
    };
    render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} cardsByCmc={cardsByCmc} />);

    // The CMC-2 bar has cards → tappable; the CMC-0 bar has none → static.
    expect(screen.getByRole('button', { name: /mana value 2$/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /mana value 0$/ })).toBeNull();

    // Early (0-2) and Mid (3-4) have cards → tappable; Late (5+) has none.
    expect(screen.getByRole('button', { name: /Early-game cards/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Mid-game cards/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Late-game cards/ })).toBeNull();
  });

  it('renders no drill-down buttons when no card lists are provided', () => {
    const { container } = render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    // No bar-fill or phase buttons (drill-down interactions) — but the InfoTip
    // button is always present as a UI control and is not a drill-down.
    expect(container.querySelectorAll('.deck-curve-phases-bar-hit').length).toBe(0);
    expect(container.querySelectorAll('.deck-curve-phases-seg-btn').length).toBe(0);
    expect(container.querySelectorAll('.deck-curve-phases-phase-btn').length).toBe(0);
  });

  /**
   * The bar renders the DATA; a separate transparent overlay is the TARGET.
   * They used to be the same element — `style={{ height: <value>% }}` on the
   * button — so the tap height WAS the value it encoded, and a mana slot
   * holding one card was a 32x4 button (hit-tested 33x4 at phone in the
   * playtest sweep, batch 6). That made the rarest mana values, the ones a
   * curve reader most wants to drill into, the hardest to hit, and the target
   * shrank as the deck got better balanced.
   *
   * What this pins: the drill-down is NOT the sized element. If someone moves
   * the click handler back onto the fill, the fill regains an inline height and
   * this fails.
   */
  it('puts the drill-down on an unsized overlay, never on the height-encoded bar', () => {
    const cardsByCmc = {
      2: [{ name: 'Counterspell', count: 1 }],
      3: [{ name: 'Cultivate', count: 1 }],
    };
    const { container } = render(
      <DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} cardsByCmc={cardsByCmc} />
    );

    const hits = container.querySelectorAll('.deck-curve-phases-bar-hit');
    expect(hits.length).toBeGreaterThan(0);

    // The target carries no inline height — it fills its track.
    for (const hit of hits) {
      expect((hit as HTMLElement).style.height).toBe('');
      expect(hit.tagName).toBe('BUTTON');
    }

    // The sized bars are inert: no bar that encodes a value is also a button.
    const fills = container.querySelectorAll('.deck-curve-phases-bar-fill');
    expect(fills.length).toBeGreaterThan(0);
    for (const fill of fills) {
      expect((fill as HTMLElement).style.height).not.toBe('');
      expect(fill.tagName).not.toBe('BUTTON');
    }
  });

  it('handles an empty curve without dividing by zero', () => {
    const { container } = render(<DeckCurvePhases manaCurve={{}} averageCmc={0} />);
    const counts = container.querySelectorAll('.deck-curve-phases-bar-count');
    expect(Array.from(counts).every((n) => n.textContent === '0')).toBe(true);
    // Late phase with zero everywhere is graded against its target band.
    const grades = container.querySelectorAll('.deck-curve-phases-grade');
    expect(grades.length).toBe(3);
  });

  // ── Color-stacked ("by color") mode ──────────────────────────────────────
  const emptyBucket = () => ({ W: 0, U: 0, B: 0, R: 0, G: 0, gold: 0, colorless: 0 });
  const curveByColor = {
    0: { ...emptyBucket(), colorless: 1 },
    1: { ...emptyBucket(), G: 6 },
    2: { ...emptyBucket(), U: 10, gold: 4 },
    3: { ...emptyBucket(), R: 12 },
    4: { ...emptyBucket(), W: 8 },
    5: { ...emptyBucket(), B: 5 },
    6: { ...emptyBucket(), gold: 3 },
    7: { ...emptyBucket(), colorless: 2 },
  };

  it('defaults to by-color mode: stacked color segments + a legend with text labels', () => {
    const { container } = render(
      <DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} curveByColor={curveByColor} />
    );
    // "By color" is the default and the toggle reflects it. Native
    // <input type="radio"> now — `checked`, not the old aria-pressed (which
    // this control carried alongside role="radio", a contradiction).
    expect((screen.getByRole('radio', { name: 'By color' }) as HTMLInputElement).checked).toBe(
      true
    );

    // Stacked bars + segments are rendered (not solid count fills).
    expect(container.querySelectorAll('.deck-curve-phases-bar-stack').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.deck-curve-phases-seg').length).toBeGreaterThan(0);

    // The legend carries text labels, never color-only — a11y.
    expect(screen.getByText('Multicolor')).toBeTruthy();
    expect(screen.getByText('Colorless')).toBeTruthy();
  });

  it('switches to count mode (solid accent bars) when the Count toggle is clicked', () => {
    const { container } = render(
      <DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} curveByColor={curveByColor} />
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Count' }));
    expect((screen.getByRole('radio', { name: 'Count' }) as HTMLInputElement).checked).toBe(true);
    // No stacked bars remain; the classic solid fills are shown instead.
    expect(container.querySelectorAll('.deck-curve-phases-bar-stack').length).toBe(0);
    expect(container.querySelectorAll('.deck-curve-phases-bar-fill').length).toBeGreaterThan(0);
  });

  it('makes each by-color column ONE drill-down button; segments are not targets', () => {
    // Stacked slivers cannot each be a 24px target (WCAG 2.5.8), so the column
    // is the target and the sheet it opens is grouped by color.
    const cardsByCmc = {
      2: [
        { name: 'Counterspell', count: 1, card: { color_identity: ['U'] } as ScryfallCard },
        {
          name: 'Growth Spiral',
          count: 1,
          card: { color_identity: ['U', 'G'] } as ScryfallCard,
        },
      ],
    };
    const { container } = render(
      <DeckCurvePhases
        manaCurve={manaCurve}
        averageCmc={3.1}
        curveByColor={curveByColor}
        cardsByCmc={cardsByCmc}
      />
    );
    expect(container.querySelectorAll('.deck-curve-phases-seg-btn').length).toBe(0);
    expect(container.querySelectorAll('button.deck-curve-phases-seg').length).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: /Show the \d+ cards at mana value 2/i }));
    expect(screen.getByText('Counterspell')).toBeTruthy();
  });
});

// ── avgCmcBandWord mapping ────────────────────────────────────────────────
describe('avgCmcBandWord', () => {
  it('maps aggressive-early to lean', () => {
    expect(avgCmcBandWord('aggressive-early')).toBe('lean');
  });

  it('maps fast-tempo to lean', () => {
    expect(avgCmcBandWord('fast-tempo')).toBe('lean');
  });

  it('maps midrange to balanced', () => {
    expect(avgCmcBandWord('midrange')).toBe('balanced');
  });

  it('maps balanced to balanced', () => {
    expect(avgCmcBandWord('balanced')).toBe('balanced');
  });

  it('maps late-game to top-heavy', () => {
    expect(avgCmcBandWord('late-game')).toBe('top-heavy');
  });
});

// ── Avg CMC band word rendering ──────────────────────────────────────────
describe('DeckCurvePhases avg-CMC band word', () => {
  it('shows a band word (lean/balanced/top-heavy) when total > 0', () => {
    // manaCurve with early-heavy distribution → pacing aggressive-early → lean
    const earlyHeavy = { 0: 5, 1: 20, 2: 25, 3: 5, 4: 2, 5: 1, 6: 0, 7: 0 };
    render(<DeckCurvePhases manaCurve={earlyHeavy} averageCmc={1.8} />);
    expect(screen.getByText(/lean/)).toBeTruthy();
  });

  it('explains the band word by the rule that picks it', () => {
    render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    fireEvent.focus(screen.getByRole('button', { name: /avg mana value/i }));
    // The word comes from the curve's shape, not the old 2.8 / 3.5 averages.
    expect(document.body.textContent).toContain('over a quarter of cards at 5+');
    expect(document.body.textContent).not.toContain('avg over 3.5');
  });

  it('shows "avg mana value" label text', () => {
    render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    expect(screen.getByText('avg mana value')).toBeTruthy();
  });

  it('shows no band word when curve is empty', () => {
    render(<DeckCurvePhases manaCurve={{}} averageCmc={0} />);
    // With total = 0 the band word is suppressed.
    expect(screen.queryByText('lean')).toBeNull();
    expect(screen.queryByText('balanced')).toBeNull();
    expect(screen.queryByText('top-heavy')).toBeNull();
  });
});

// ── Target-band overlay ───────────────────────────────────────────────────
describe('DeckCurvePhases target-band overlay', () => {
  it('renders .deck-curve-phases-bar-target elements when total > 0', () => {
    const { container } = render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    const targets = container.querySelectorAll('.deck-curve-phases-bar-target');
    // One target overlay per CMC slot (all 8 slots)
    expect(targets.length).toBe(8);
  });

  it('does not render target overlays when curve is empty', () => {
    const { container } = render(<DeckCurvePhases manaCurve={{}} averageCmc={0} />);
    const targets = container.querySelectorAll('.deck-curve-phases-bar-target');
    expect(targets.length).toBe(0);
  });

  it('target overlay is aria-hidden (decorative)', () => {
    const { container } = render(<DeckCurvePhases manaCurve={manaCurve} averageCmc={3.1} />);
    const targets = container.querySelectorAll('.deck-curve-phases-bar-target');
    for (const el of targets) {
      expect(el.getAttribute('aria-hidden')).toBe('true');
    }
  });
});
