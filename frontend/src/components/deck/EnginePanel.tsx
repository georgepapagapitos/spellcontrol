import './EnginePanel.css';
import { type JSX, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { OwnershipBadge } from './OwnershipBadge';
import type { SynergyAnalysis, SynergyAxisView } from '@/deck-builder/services/synergy/analysis';
import { namedEngine } from '@/deck-builder/services/synergy/deckSynergy';
import type { WinConCategory } from '@/deck-builder/services/winConditions/types';
import type { SynergySuggestion } from '@/deck-builder/services/synergy/suggest';
import type { AxisSummary } from '@/deck-builder/services/synergy/deckSynergy';
import type { ScryfallCard } from '@/deck-builder/types';
import { buildAxisTally } from '@/deck-builder/services/synergy/axisTally';
import { useCardCarousel, tallyToEntries } from './useCardCarousel';
import { CardGroupSheet } from './CardGroupSheet';
import type { CardAnnotation } from './CardGroupSheet';
import type { CardTally } from '@/lib/deck-analysis/card-tally';
import { useOwnedCardThumb } from '@/lib/cards/owned-printing';
import { classifyInclusion } from '@/lib/deck-analysis/inclusion-label';
import { gluePhrases } from '@/lib/util/glue-phrases';
import { StackedBar } from '../shared/MeterBar';

export interface EnginePanelProps {
  analysis: SynergyAnalysis;
  /** The deck's main win path, which the named engine has to agree with. */
  winCategory?: WinConCategory;
  /** Card names the player already owns — surfaces an "Owned" badge. */
  ownedNames?: Set<string>;
  /**
   * Add a single suggested card by name. Omitted on a read-only surface (a
   * shared/public deck, where the viewer has no deck to add to) — the Add
   * button is then not rendered at all rather than rendered disabled, since
   * "disabled" would imply the action exists for this viewer.
   */
  onAdd?: (cardName: string) => unknown;
  /** Names currently being added (disables their button). */
  addingNames?: Set<string>;
  /**
   * Diagnostics-only mode: render just the headline + per-axis balance bars +
   * warnings, omitting the off-meta suggestion rows. Used on the Power tab,
   * where the bars are the gameplan diagnostic; the suggestion *rows* now live
   * in the Coach tab's unified feed (see CoachFeed), so all "add a card"
   * prescription stays in one place.
   */
  showSuggestions?: boolean;
  /**
   * Full axis summaries from `analyzeDeckSynergy` (includes card names and
   * reasons). When provided alongside `allCards`, each axis row becomes tappable
   * and opens a `CardGroupSheet` showing that axis's producer/payoff cards with
   * role annotations.
   */
  axisSummaries?: AxisSummary[];
  /** All deck cards — required for the tappable axis drill-through. */
  allCards?: ScryfallCard[];
}

/**
 * A producer↔payoff balance bar for one axis. Bar length is proportional to
 * the axis's weight (its producer+payoff card count) on a scale shared across
 * all displayed axes (`maxTotal`), so a 3-card fringe theme no longer paints
 * the same full-width bar as the 20-card primary engine.
 *
 * When `onTap` is provided the row becomes a `<button>` that opens the axis
 * card drill-through (producers + payoffs in a CardGroupSheet with role chips).
 */
function AxisBalance({
  axis,
  maxTotal,
  onTap,
}: {
  axis: SynergyAxisView;
  maxTotal: number;
  /** When present: row is tappable; opens the axis card drill-through. */
  onTap?: () => void;
}): JSX.Element {
  const inner = (
    <>
      <div className="engine-axis-head">
        <span className="engine-axis-label">{axis.label}</span>
        <span className="engine-axis-counts">
          <span className="is-prod">{axis.producers} producers</span>
          {' / '}
          <span className="is-pay">{axis.payoffs} payoffs</span>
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
          aria-label={`Show ${axis.label} cards: ${axis.producers} producers, ${axis.payoffs} payoffs`}
        >
          {inner}
        </button>
      ) : (
        inner
      )}
    </li>
  );
}

function SuggestionTile({
  suggestion,
  owned,
  adding,
  onAdd,
  onPreview,
}: {
  suggestion: SynergySuggestion;
  owned: boolean;
  adding: boolean;
  onAdd?: () => void;
  onPreview: () => void;
}): JSX.Element {
  const sideWord = suggestion.side === 'payoff' ? 'payoff' : 'producer';
  // Resolve the suggestion's CDN art by name (cached + batched); the art box
  // shows its own placeholder background until it lands.
  const thumb = useOwnedCardThumb(suggestion.cardName);
  return (
    <li className="engine-suggestion">
      <button
        type="button"
        className="engine-suggestion-art"
        onClick={onPreview}
        aria-label={`Preview ${suggestion.cardName}`}
      >
        {thumb && <img src={thumb} alt="" loading="lazy" decoding="async" />}
      </button>
      <button
        type="button"
        className="engine-suggestion-body"
        onClick={onPreview}
        aria-label={`Preview ${suggestion.cardName}`}
      >
        <span className="engine-suggestion-name">{suggestion.cardName}</span>
        <span className="engine-suggestion-reason">
          Adds a {sideWord}: {suggestion.reason}
        </span>
        <span className="engine-suggestion-meta">
          {classifyInclusion(suggestion.inclusion).label}
          <OwnershipBadge owned={owned} />
        </span>
      </button>
      {onAdd && (
        <button
          type="button"
          className="engine-suggestion-add"
          onClick={onAdd}
          disabled={adding}
          aria-label={`Add ${suggestion.cardName}`}
        >
          <Plus width={14} height={14} strokeWidth={1.8} aria-hidden />
          {adding ? 'Adding…' : 'Add'}
        </button>
      )}
    </li>
  );
}

export function EnginePanel({
  analysis,
  winCategory,
  ownedNames,
  onAdd,
  addingNames,
  showSuggestions = true,
  axisSummaries,
  allCards,
}: EnginePanelProps): JSX.Element {
  const owned = ownedNames ?? new Set<string>();
  const adding = addingNames ?? new Set<string>();

  const carousel = useCardCarousel('Engine axis cards');

  // Axis tap-through state: holds the tally + annotate fn for the open sheet.
  const [axisGroup, setAxisGroup] = useState<{
    title: string;
    subtitle: string;
    tally: CardTally[];
    annotate: (t: CardTally) => CardAnnotation | CardAnnotation[] | null;
  } | null>(null);

  // Build a map from AxisKey → AxisSummary for O(1) lookup per view axis.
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

    // Build per-card role lookup for annotation chips.
    const producerReasons = new Map(summary.producers.map((p) => [p.name, p.reason]));
    const payoffReasons = new Map(summary.payoffs.map((p) => [p.name, p.reason]));

    const annotate = (t: CardTally): CardAnnotation | CardAnnotation[] | null => {
      const chips: CardAnnotation[] = [];
      if (producerReasons.has(t.name))
        chips.push({ tone: 'accent', label: 'Producer', reason: producerReasons.get(t.name) });
      if (payoffReasons.has(t.name))
        chips.push({ tone: 'success', label: 'Payoff', reason: payoffReasons.get(t.name) });
      return chips.length === 1 ? chips[0] : chips.length > 1 ? chips : null;
    };

    setAxisGroup({
      title: summary.label,
      subtitle: `${summary.producers.length} producer${summary.producers.length !== 1 ? 's' : ''} · ${summary.payoffs.length} payoff${summary.payoffs.length !== 1 ? 's' : ''}`,
      tally,
      annotate,
    });
  };

  // Every suggestion (in render order) becomes a carousel slot, labeled with its
  // inclusion. Tapping any tile opens the shared CardPreview carousel at that card.
  const previewEntries = useMemo(
    () =>
      analysis.suggestions.map((s) => ({
        name: s.cardName,
        label: classifyInclusion(s.inclusion).label,
      })),
    [analysis.suggestions]
  );

  // Group suggestions by axis label so each gap reads as a section.
  const groups = useMemo(() => {
    const map = new Map<string, SynergySuggestion[]>();
    for (const s of analysis.suggestions) {
      const bucket = map.get(s.axisLabel);
      if (bucket) bucket.push(s);
      else map.set(s.axisLabel, [s]);
    }
    return Array.from(map.entries()).map(([label, items]) => ({ label, items }));
  }, [analysis.suggestions]);

  const named = namedEngine(analysis.axes, winCategory);

  // Only show axes the deck actually engages with (has at least one card).
  const axes = analysis.axes.filter((a) => a.producers + a.payoffs > 0);
  // Shared scale for the balance bars — the busiest axis spans the full track.
  const maxAxisTotal = axes.reduce((m, a) => Math.max(m, a.producers + a.payoffs), 0);

  return (
    <section className="engine-panel" aria-label="Deck engine analysis">
      {named && (
        <p className="engine-headline">
          {gluePhrases(
            `Primary engine: ${named.label} (${named.producers} producers / ${named.payoffs} payoffs).`
          )}
        </p>
      )}

      {axes.length > 0 && (
        <ul className="list-stack engine-axes">
          {axes.map((a) => {
            const summary = axisSummaryMap?.get(a.axis);
            const onTap = summary && allCards ? () => openAxis(summary) : undefined;
            return <AxisBalance key={a.axis} axis={a} maxTotal={maxAxisTotal} onTap={onTap} />;
          })}
        </ul>
      )}

      {showSuggestions &&
        (groups.length > 0 ? (
          <div className="engine-suggestions">
            <h3 className="engine-suggestions-title">Off-meta cards that fill your gaps</h3>
            {groups.map((group) => (
              <div key={group.label} className="engine-suggestion-group">
                <h4 className="engine-suggestion-group-label">{group.label}</h4>
                <ul className="engine-suggestion-list">
                  {group.items.map((s) => (
                    <SuggestionTile
                      key={s.cardName}
                      suggestion={s}
                      owned={owned.has(s.cardName)}
                      adding={adding.has(s.cardName)}
                      onAdd={onAdd ? () => onAdd(s.cardName) : undefined}
                      onPreview={() => void carousel.open(previewEntries, s.cardName)}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ) : (
          <p className="engine-empty">
            {axes.length > 0 ? 'Your engine looks balanced.' : 'No clear engine detected yet.'}
          </p>
        ))}

      {showSuggestions && carousel.preview}

      {/* ── Axis drill-through: card group sheet with role annotations ── */}
      {axisGroup && (
        <CardGroupSheet
          title={axisGroup.title}
          subtitle={axisGroup.subtitle}
          tally={axisGroup.tally}
          annotate={axisGroup.annotate}
          onPick={(picked) => {
            void carousel.open(tallyToEntries(axisGroup.tally), picked.name);
          }}
          onClose={() => setAxisGroup(null)}
        />
      )}
      {axisGroup && carousel.preview}
    </section>
  );
}
