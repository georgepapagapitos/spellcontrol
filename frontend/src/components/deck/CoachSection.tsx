import { useRef, useState, type AnimationEvent, type JSX, type ReactNode } from 'react';
import { ArrowLeftRight, EyeOff, Minus, Plus, Scale } from 'lucide-react';
import type { CardPreviewAction } from '@/components/card/CardPreview';
import { Button } from '@/components/shared/Button';
import { rowFacts, rowReason, type RowCopyContext, type RowFact } from '@/lib/coach/coach-row-copy';
import { isPairedCut } from '@/lib/coach/coach-cut-swaps';
import { classifyInclusion } from '@/lib/deck-analysis/inclusion-label';
import { focusNeighborAfterRemoval, neighborTarget } from '@/lib/util/focus-neighbor';
import { isOffMetaChange } from '@/lib/coach/deck-change';
import type { Change } from '@/lib/coach/deck-change';
import { CoachCardDetail } from './CoachCardDetail';
import { CoachRow } from './CoachRow';
import { useCardCarousel, type CarouselEntry } from './useCardCarousel';
import { useCoachFeedLabels } from './use-coach-feed-labels';

/** Rows a section opens with; the rest are behind "Show N more". */
const FIRST_ROWS = 4;

/** What every section needs from the feed. */
export interface CoachRowHandlers {
  ctx: RowCopyContext;
  leavingIds: ReadonlySet<string>;
  onLeft: (id: string, e: AnimationEvent) => void;
  /** Apply a suggestion (the row leaves first when it is on screen). */
  apply: (change: Change) => void;
  busy: (change: Change) => boolean;
  /** Omit to leave "Fit & cut" off. */
  onPreviewFit?: (change: Change) => void;
  canDismiss: boolean;
  /** Put focus on this row, and bring it back if the feed rebuilds under it. */
  keepFocus: (row: HTMLElement) => void;
}

interface RowView {
  /** The card the row shows: the cut card on a Cuts-lane swap. */
  card: string;
  imageUrl?: string;
  reason: string;
  facts: RowFact[];
  label: string;
  /** The button's accessible name: the verb and the card. */
  name: string;
}

function rowView(change: Change, ctx: RowCopyContext): RowView {
  const facts = rowFacts(change, ctx);
  const reason = rowReason(change, ctx);
  if (isPairedCut(change) && change.inName) {
    const out = change.inName;
    return {
      card: out,
      // One sentence about the card leaving; the rest is in the preview. The row
      // is already titled with that card, so it isn't named again.
      reason: (change.cutFact ?? '')
        .replace(`${out} isn't `, 'Not ')
        .replace(`${out} is in `, 'In ')
        .replace(`${out} `, 'It '),
      // The play rate on a paired row is the replacement's: the preview says it.
      facts: [
        { text: `Swap in ${change.name}` },
        ...facts.filter((f) => !/% of .*decks$/.test(f.text)),
      ],
      label: 'Swap',
      name: `Cut ${out} and add ${change.name}`,
    };
  }
  const label =
    change.lane === 'decks'
      ? 'Move in'
      : change.type === 'add'
        ? 'Add'
        : change.type === 'cut'
          ? 'Cut'
          : 'Swap';
  return {
    card: change.name,
    imageUrl: change.imageUrl,
    reason,
    facts,
    label,
    name: `${label} ${change.name}`,
  };
}

/** The label under a slide: the card's play rate, or where it comes from. */
function slideLabel(change: Change): string {
  if (change.lane === 'decks') return 'From your decks';
  const incl = classifyInclusion(change.inclusion);
  if (incl.kind === 'pct') return incl.label;
  return isOffMetaChange(change) ? 'Less common pick' : 'Suggestion';
}

/**
 * A run of Coach rows with its own preview, labels (E518) and "Show N more".
 * `surface` is the lane name the labels report.
 */
export function CoachSection({
  surface,
  rows,
  listLabel,
  handlers,
  bulk,
  loading = false,
  children,
}: {
  surface: string;
  rows: Change[];
  listLabel: string;
  handlers: CoachRowHandlers;
  /** One button that applies several rows at once. */
  bulk?: { label: string; changes: Change[]; onApply: () => void };
  /** Rows still being judged: the labels wait. */
  loading?: boolean;
  /** Rendered above the rows (a summary line, an empty note). */
  children?: ReactNode;
}): JSX.Element {
  const [showAll, setShowAll] = useState(false);
  // "Apply all" lists what it will change before it does.
  const [reviewing, setReviewing] = useState(false);
  // This section's own rows: a card can show in a fold and above it.
  const listRef = useRef<HTMLUListElement>(null);
  const rowOf = (change: Change) =>
    [...(listRef.current?.querySelectorAll<HTMLElement>('.coach-row') ?? [])].find(
      (el) => el.dataset.changeId === change.id
    ) ?? null;
  const labels = useCoachFeedLabels(surface, rows, loading);
  const { ctx, apply, busy } = handlers;

  const keyed = (change: Change): CarouselEntry => ({
    name: change.name,
    label: slideLabel(change),
    key: change.id,
  });
  const byId = new Map(
    rows.flatMap((c) => [c, ...(c.alternatives ?? [])]).map((c) => [c.id, c] as const)
  );
  const act = (change: Change) => {
    labels.accept(change);
    apply(change);
  };
  /** The outgoing and incoming cards of a swap, side by side. */
  const tradeEntries = (change: Change): CarouselEntry[] => [
    { name: change.inName!, label: `Cut for ${change.name}`, key: change.id },
    keyed(change),
  ];

  const carousel = useCardCarousel(
    'Coach',
    (entry, _i, controls) => {
      const change = entry.key ? byId.get(entry.key) : undefined;
      if (!change) return [];
      const view = rowView(change, ctx);
      const Icon = change.type === 'add' ? Plus : change.type === 'cut' ? Minus : ArrowLeftRight;
      const actions: CardPreviewAction[] = [
        {
          key: 'act',
          icon: <Icon width={16} height={16} aria-hidden />,
          label: view.name,
          shortLabel: view.label,
          onClick: () => act(change),
          closesPreview: true,
        },
      ];
      // A move's apply carries the donor's patch, and a cut is already chosen: neither has a fit check.
      const { onPreviewFit } = handlers;
      if (
        onPreviewFit &&
        change.type !== 'cut' &&
        change.lane !== 'decks' &&
        !isPairedCut(change)
      ) {
        actions.push({
          key: 'fit',
          icon: <Scale width={16} height={16} aria-hidden />,
          label: 'Fit & cut',
          onClick: () => onPreviewFit(change),
          closesPreview: true,
        });
      }
      // A paired cut's preview already opens on the two cards side by side.
      if (change.type === 'swap' && change.inName && !isPairedCut(change)) {
        const out = change.inName;
        actions.push({
          key: 'compare',
          icon: <ArrowLeftRight width={16} height={16} aria-hidden />,
          label: `Compare with ${out}`,
          shortLabel: 'Compare',
          onClick: () => controls.open(tradeEntries(change), out),
        });
      }
      if (handlers.canDismiss) {
        actions.push({
          key: 'dismiss',
          icon: <EyeOff width={16} height={16} aria-hidden />,
          label: 'Not for this deck',
          shortLabel: 'Hide',
          onClick: () => {
            focusNeighborAfterRemoval(rowOf(change), '.coach-row', '.coach-row-name button');
            labels.dismiss(change);
          },
          closesPreview: true,
        });
      }
      return actions;
    },
    (entry, controls) => {
      const change = entry.key ? byId.get(entry.key) : undefined;
      return change ? (
        <CoachCardDetail
          change={change}
          ctx={ctx}
          onPreview={(name) => {
            const alt = change.alternatives?.find((a) => a.name === name) ?? change;
            controls.open([keyed(alt)], name);
          }}
          onAct={(c) => {
            controls.close();
            act(c);
          }}
          acting={(name) => busy({ ...change, name })}
        />
      ) : null;
    }
  );

  const open = (change: Change) => {
    if (isPairedCut(change) && change.inName) {
      carousel.open(tradeEntries(change), change.inName);
      return;
    }
    carousel.open(rows.map(keyed), change.name);
  };

  const shown = showAll ? rows : rows.slice(0, FIRST_ROWS);
  return (
    <>
      {children}
      {bulk && bulk.changes.length > 0 && (
        <div className="coach-bulk">
          <Button aria-expanded={reviewing} onClick={() => setReviewing((v) => !v)}>
            {bulk.label}
          </Button>
          {reviewing && (
            <>
              <ul className="coach-bulk-list">
                {bulk.changes.map((c) => (
                  <li key={c.id}>
                    Replace {c.inName} with {c.name}.
                  </li>
                ))}
              </ul>
              <Button
                variant="primary"
                onClick={() => {
                  setReviewing(false);
                  labels.acceptAll(bulk.changes);
                  bulk.onApply();
                }}
              >
                {bulk.changes.length === 1 ? 'Apply 1 swap' : `Apply ${bulk.changes.length} swaps`}
              </Button>
              <Button variant="link" onClick={() => setReviewing(false)}>
                Cancel
              </Button>
            </>
          )}
        </div>
      )}
      {rows.length > 0 && (
        <ul className="coach-rows" aria-label={listLabel} ref={listRef}>
          {shown.map((change) => {
            const view = rowView(change, ctx);
            return (
              <CoachRow
                key={change.id}
                changeId={change.id}
                name={view.card}
                imageUrl={view.imageUrl}
                reason={view.reason}
                facts={view.facts}
                aiAgrees={!!change.aiWhy}
                actionLabel={view.label}
                actionName={view.name}
                primary={change.type === 'add'}
                acting={busy(change)}
                onAct={(e) => {
                  // A key press leaves with the row: move on to the next one.
                  if (e.detail === 0) {
                    const next = neighborTarget(rowOf(change), '.coach-row', '.coach-row');
                    if (next) handlers.keepFocus(next);
                  }
                  act(change);
                }}
                onOpen={() => open(change)}
                onDismiss={handlers.canDismiss ? () => labels.dismiss(change) : undefined}
                leaving={handlers.leavingIds.has(change.id)}
                onLeft={handlers.onLeft}
              />
            );
          })}
        </ul>
      )}
      {rows.length > FIRST_ROWS && (
        <Button variant="link" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer' : `Show ${rows.length - FIRST_ROWS} more`}
        </Button>
      )}
      {carousel.preview}
    </>
  );
}
