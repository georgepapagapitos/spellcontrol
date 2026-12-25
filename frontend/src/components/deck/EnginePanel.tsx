import './EnginePanel.css';
import { type JSX, useMemo, useState } from 'react';
import type { SynergyAnalysis, SynergyAxisView } from '@/deck-builder/services/synergy/analysis';
import type { AxisSummary } from '@/deck-builder/services/synergy/deckSynergy';
import type { ScryfallCard } from '@/deck-builder/types';
import { buildAxisTally } from '@/deck-builder/services/synergy/axisTally';
import { useCardCarousel, tallyToEntries } from './useCardCarousel';
import { CardGroupSheet } from './CardGroupSheet';
import type { CardAnnotation } from './CardGroupSheet';
import type { CardTally } from '@/lib/deck-analysis/card-tally';
import { plainAxisLabel } from '@/lib/deck-analysis/power-words';
import { StackedBar } from '../shared/MeterBar';

export interface EnginePanelProps {
  analysis: SynergyAnalysis;
  /**
   * Full axis summaries from `analyzeDeckSynergy` (includes card names and
   * reasons). When provided alongside `allCards`, each theme row becomes tappable
   * and opens a `CardGroupSheet` showing that theme's cards.
   */
  axisSummaries?: AxisSummary[];
  /** All deck cards — required for the tappable drill-through. */
  allCards?: ScryfallCard[];
  /** The creature type the deck shares, to name its creature-type theme. */
  tribe?: string | null;
  /** A theme the surface already names, left out of the list. */
  omit?: string | null;
}

const feeds = (n: number) => `${n} ${n === 1 ? 'feeds' : 'feed'} it`;
const rewards = (n: number) => `${n} ${n === 1 ? 'rewards' : 'reward'} it`;

/**
 * A balance bar for one theme: the cards that feed it, then those that reward
 * it. Length is proportional to the theme's card count on a scale shared across
 * all displayed axes (`maxTotal`), so a 3-card fringe theme no longer paints
 * the same full-width bar as the 20-card primary engine.
 *
 * When `onTap` is provided the row becomes a `<button>` that opens the axis
 * card drill-through.
 */
function AxisBalance({
  axis,
  maxTotal,
  onTap,
  label,
}: {
  label: string;
  axis: SynergyAxisView;
  maxTotal: number;
  /** When present: row is tappable; opens the axis card drill-through. */
  onTap?: () => void;
}): JSX.Element {
  const inner = (
    <>
      <div className="engine-axis-head">
        <span className="engine-axis-label">{label}</span>
        <span className="engine-axis-counts">
          <span className="is-prod">{feeds(axis.producers)}</span>
          {', '}
          <span className="is-pay">{rewards(axis.payoffs)}</span>
        </span>
      </div>
      {/* Decorative (aria-hidden via the primitive) — the colored counts above
          already convey this to AT; the inter-segment divider gives a non-color
          cue for the producer/payoff split. */}
      <StackedBar
        className="engine-axis-bar"
        max={maxTotal}
        segments={[
          { key: 'producers', value: axis.producers, color: 'var(--accent)' },
          { key: 'payoffs', value: axis.payoffs, color: 'var(--success, #2f7d4f)' },
        ]}
      />
    </>
  );

  return (
    <li className="engine-axis">
      {onTap ? (
        <button
          type="button"
          className="engine-axis-btn"
          onClick={onTap}
          aria-label={`Show ${label} cards: ${feeds(axis.producers)}, ${rewards(axis.payoffs)}`}
        >
          {inner}
        </button>
      ) : (
        inner
      )}
    </li>
  );
}

export function EnginePanel({
  analysis,
  axisSummaries,
  allCards,
  tribe,
  omit,
}: EnginePanelProps): JSX.Element {
  const carousel = useCardCarousel('Theme cards');

  // Tap-through state: holds the tally + annotate fn for the open sheet.
  const [axisGroup, setAxisGroup] = useState<{
    title: string;
    tally: CardTally[];
    annotate: (t: CardTally) => CardAnnotation | CardAnnotation[] | null;
  } | null>(null);

  const axisSummaryMap = useMemo(() => {
    if (!axisSummaries) return null;
    const m = new Map<string, AxisSummary>();
    for (const s of axisSummaries) m.set(s.axis, s);
    return m;
  }, [axisSummaries]);

  const openAxis = (summary: AxisSummary) => {
    if (!allCards) return;
    const tally = buildAxisTally(summary, allCards);
    if (tally.length === 0) return;

    const feeding = new Map(summary.producers.map((p) => [p.name, p.reason]));
    const rewarding = new Map(summary.payoffs.map((p) => [p.name, p.reason]));
    const annotate = (t: CardTally): CardAnnotation | CardAnnotation[] | null => {
      const chips: CardAnnotation[] = [];
      if (feeding.has(t.name))
        chips.push({ tone: 'accent', label: 'Feeds it', reason: feeding.get(t.name) });
      if (rewarding.has(t.name))
        chips.push({ tone: 'success', label: 'Rewards it', reason: rewarding.get(t.name) });
      return chips.length === 1 ? chips[0] : chips.length > 1 ? chips : null;
    };
    setAxisGroup({ title: plainAxisLabel(summary, tribe), tally, annotate });
  };

  // Only themes the deck has at least one card in.
  const axes = analysis.axes.filter(
    (a) => a.producers + a.payoffs > 0 && plainAxisLabel(a, tribe) !== omit
  );
  // Shared scale for the balance bars — the busiest theme spans the full track.
  const maxAxisTotal = axes.reduce((m, a) => Math.max(m, a.producers + a.payoffs), 0);

  return (
    <section className="engine-panel" aria-label="Themes in the deck">
      {axes.length > 0 && (
        <ul className="list-stack engine-axes">
          {axes.map((a) => {
            const summary = axisSummaryMap?.get(a.axis);
            const onTap = summary && allCards ? () => openAxis(summary) : undefined;
            return (
              <AxisBalance
                key={a.axis}
                axis={a}
                label={plainAxisLabel(a, tribe)}
                maxTotal={maxAxisTotal}
                onTap={onTap}
              />
            );
          })}
        </ul>
      )}

      {axisGroup && (
        <CardGroupSheet
          title={axisGroup.title}
          tally={axisGroup.tally}
          annotate={axisGroup.annotate}
          onPick={(picked) => {
            void carousel.open(tallyToEntries(axisGroup.tally), picked.name);
          }}
          onClose={() => setAxisGroup(null)}
        />
      )}
      {carousel.preview}
    </section>
  );
}
