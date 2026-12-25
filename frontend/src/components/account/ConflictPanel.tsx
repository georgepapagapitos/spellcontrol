import { useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '@/components/overlays/Modal';
import { useConflictsStore, type DeckConflict } from '@/store/conflicts';
import { restoreConflict } from '@/lib/sync/restore-conflict';
import { toast } from '@/store/toasts';
import { diffDeckCards, type CardDelta } from '@/lib/deck/deck-diff';
import { DiffCardRow, type Tone } from '@/components/deck/DiffCardRow';
import './ConflictPanel.css';
import { Button } from '@/components/shared/Button';

// Order matters — what the user is about to lose comes first.
const DEVICE_LABELS: Record<Tone, string> = {
  removed: 'Only in your edit (discarded)',
  added: 'Only in the kept version',
  changed: 'Quantity changed',
};
/** Two tabs: either version may be this tab's, so neither is called "yours". */
const TAB_LABELS: Record<Tone, string> = {
  removed: 'Only in the other version (discarded)',
  added: 'Only in the saved version',
  changed: 'Quantity changed',
};
const SECTION_ORDER: Tone[] = ['removed', 'added', 'changed'];

/** One diff section, reusing the shared DiffCardRow row markup (see
 *  components/deck/DiffCardRow.tsx) but with copy framed for "your edit vs.
 *  the version that was kept" instead of A-vs-B. */
function ConflictDiffSection({
  label,
  tone,
  deltas,
}: {
  label: string;
  tone: Tone;
  deltas: CardDelta[];
}) {
  if (deltas.length === 0) return null;
  return (
    <div className="deck-diff-group">
      <h3 className="deck-diff-group-title">
        {label} ({deltas.length})
      </h3>
      <ul className="deck-diff-list" role="list">
        {deltas.map((d) => (
          <DiffCardRow key={d.card.oracle_id || d.card.name} delta={d} tone={tone} />
        ))}
      </ul>
    </div>
  );
}

function ConflictDialog({
  conflict,
  moreWaiting,
  onDismiss,
}: {
  conflict: DeckConflict;
  /** How many other conflicting decks are queued behind this one. */
  moreWaiting: number;
  onDismiss: () => void;
}) {
  const headingId = 'conflict-panel-title';
  const { serverDeck, tab } = conflict;
  const deleted = serverDeck === null;
  const name = serverDeck?.name || conflict.localDeck.name || 'this deck';
  const words = deleted
    ? {
        title: 'was deleted on another device',
        body: "Your last change wasn't saved. Restore the deck with it, or leave the deck deleted.",
        keep: 'Keep it deleted',
        restore: 'Restore deck',
        done: `Restored "${name}".`,
      }
    : tab
      ? {
          title: 'was also changed in another tab',
          body: 'Two tabs saved different versions. Keep the saved one or restore the other.',
          keep: 'Keep saved version',
          restore: 'Restore other version',
          done: `Restored the other version of "${name}".`,
        }
      : {
          title: 'changed on another device',
          body: 'Another device saved a newer version first. Keep that one or restore your edits on top of it.',
          keep: 'Keep server version',
          restore: 'Restore my changes',
          done: `Restored your changes to "${name}".`,
        };
  const labels = tab ? TAB_LABELS : DEVICE_LABELS;

  // Pure + synchronous (both decks are already in memory), but defensively
  // caught: a malformed Deck slipping past sync.ts's shape check must not
  // crash an app-wide overlay that can mount on any page. The fallback still
  // offers the same Restore/Keep actions — they don't depend on the diff.
  const diff = useMemo(() => {
    try {
      return conflict.serverDeck && diffDeckCards(conflict.localDeck, conflict.serverDeck);
    } catch {
      return null;
    }
  }, [conflict]);
  const untouched =
    diff != null && diff.added.length + diff.removed.length + diff.changed.length === 0;

  const handleRestore = () => {
    restoreConflict(conflict);
    toast.show({ message: words.done, tone: 'success' });
    onDismiss();
  };

  return (
    <Modal onClose={onDismiss} labelledBy={headingId} className="modal conflict-panel">
      <p className="conflict-panel-eyebrow">
        {moreWaiting > 0
          ? `Sync conflict: ${moreWaiting} more ${moreWaiting === 1 ? 'deck' : 'decks'} waiting`
          : 'Sync conflict'}
      </p>
      <h2 id={headingId} className="conflict-panel-title">
        &quot;{name}&quot; {words.title}
      </h2>
      <p className="conflict-panel-body">{words.body}</p>

      {deleted ? null : diff == null ? (
        <p className="deck-compare-empty-hint">
          Couldn&apos;t compare card lists. You can still keep either version.
        </p>
      ) : untouched ? (
        <p className="deck-compare-empty-hint">No card differences. Only deck details changed.</p>
      ) : (
        <div className="conflict-panel-diff">
          <p className="deck-compare-summary">
            {diff.removed.length} only {tab ? 'in the other' : 'yours'} · {diff.added.length} only{' '}
            {tab ? 'saved' : 'kept'} · {diff.changed.length} changed
          </p>
          {SECTION_ORDER.map((tone) => (
            <ConflictDiffSection key={tone} label={labels[tone]} tone={tone} deltas={diff[tone]} />
          ))}
        </div>
      )}

      <div className="conflict-panel-actions">
        {!deleted && (
          <Button to={`/decks/${conflict.id}`} onClick={onDismiss} className="conflict-panel-view">
            View saved deck
          </Button>
        )}
        <Button onClick={onDismiss}>{words.keep}</Button>
        <Button variant="primary" onClick={handleRestore} autoFocus>
          {words.restore}
        </Button>
      </div>
    </Modal>
  );
}

/**
 * Root-mounted (Layout.tsx, alongside ToastViewport) global overlay for a
 * rejected deck push (E170). `applyPushResult` (lib/sync/index.ts) can fire from a
 * background push while the user is on any page — it isn't a React
 * component — so it pushes structured conflict data into `store/conflicts.ts`
 * instead of calling into a component directly; this always-mounted viewport
 * reads that queue and renders a Modal when it's non-empty.
 *
 * Multiple conflicting decks: a queue with a "N of M" indicator (not one
 * panel with N stacked sections) — a card-list diff can run long, and
 * stacking several decks' worth in one scrolling modal would bury the
 * decision under scroll. One deck, one focused decision at a time; dismissing
 * or restoring advances to the next.
 */
export function ConflictPanel() {
  const queueList = useConflictsStore((s) => s.queue);
  const dismiss = useConflictsStore((s) => s.dismiss);

  if (queueList.length === 0) return null;
  const current = queueList[0];

  return createPortal(
    <ConflictDialog
      key={`${current.id}:${current.detectedAt}:${current.tab ? 'tab' : 'device'}`}
      conflict={current}
      moreWaiting={queueList.length - 1}
      onDismiss={() => dismiss(current.id)}
    />,
    document.body
  );
}
