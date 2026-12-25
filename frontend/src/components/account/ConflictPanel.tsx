import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '@/components/overlays/Modal';
import { useConflictsStore, type DeckConflict } from '@/store/conflicts';
import { restoreConflict } from '@/lib/sync/restore-conflict';
import { toast } from '@/store/toasts';
import { diffDeckCards, type CardDelta } from '@/lib/deck/deck-diff';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import type { Deck } from '@/store/decks';
import { DiffCardRow, type Tone } from '@/components/deck/DiffCardRow';
import './ConflictPanel.css';
import { Button } from '@/components/shared/Button';

const SECTION_LABEL: Record<Tone, string> = {
  // Order matters — what the user is about to lose comes first.
  removed: 'Only in your edit (discarded)',
  added: 'Only in the kept version',
  changed: 'Quantity changed',
};
const SECTION_ORDER: Tone[] = ['removed', 'added', 'changed'];

/** One diff section, reusing the shared DiffCardRow row markup (see
 *  components/deck/DiffCardRow.tsx) but with copy framed for "your edit vs.
 *  the version that was kept" instead of A-vs-B. */
function ConflictDiffSection({ tone, deltas }: { tone: Tone; deltas: CardDelta[] }) {
  if (deltas.length === 0) return null;
  return (
    <div className="deck-diff-group">
      <h3 className="deck-diff-group-title">
        {SECTION_LABEL[tone]} ({deltas.length})
      </h3>
      <ul className="deck-diff-list" role="list">
        {deltas.map((d) => (
          <DiffCardRow key={d.card.oracle_id || d.card.name} delta={d} tone={tone} />
        ))}
      </ul>
    </div>
  );
}

/** The words around the first difference of two texts, or "none". */
function excerpt(text: string, other: string): string {
  if (!text) return 'none';
  let at = 0;
  while (at < text.length && text[at] === other[at]) at++;
  const from = Math.max(0, at - 20);
  const cut = text.slice(from, from + 60).trim();
  return `"${from > 0 ? '…' : ''}${cut}${from + 60 < text.length ? '…' : ''}"`;
}

/** What differs between the two versions besides their cards. */
function detailDifferences(mine: Deck, kept: Deck): string[] {
  const format = (d: Deck) => DECK_FORMAT_CONFIGS[d.format]?.label ?? d.format;
  const rows: [string, string, string][] = [
    ['Name', mine.name, kept.name],
    ['Notes', mine.primer ?? '', kept.primer ?? ''],
    ['Format', format(mine), format(kept)],
  ];
  return rows
    .filter(([, a, b]) => a !== b)
    .map(([label, a, b]) => `${label}: yours ${excerpt(a, b)}, kept ${excerpt(b, a)}`);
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
  const bodyId = 'conflict-panel-body';
  // What the panel opened on stays as read: a newer offer for this deck is
  // shown when the person presses a choice, never swapped in under the pointer.
  const [shown, setShown] = useState(conflict);
  const stale = conflict !== shown;
  const { serverDeck, localDeck } = shown;
  const deleted = serverDeck === null;
  const name = serverDeck?.name || localDeck.name || 'this deck';
  const words = deleted
    ? {
        title: 'was deleted on another device',
        body: "Your last change wasn't saved. Restore the deck with it, or leave the deck deleted.",
        keep: 'Keep it deleted',
        restore: 'Restore deck',
        done:
          localDeck.initialVisibility === 'public'
            ? `Restored "${name}" as private.`
            : `Restored "${name}".`,
      }
    : {
        title: 'changed on another device',
        body: 'Another device saved a newer version first. Keep that one or restore your edits on top of it.',
        keep: 'Keep server version',
        restore: 'Restore my changes',
        done: `Restored your changes to "${name}".`,
      };

  // Focus starts on the heading, not a choice: the panel opens by itself, and an
  // Enter meant for the field the person was typing in must not answer it.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => headingRef.current?.focus({ preventScroll: true }), [shown]);

  // Pure + synchronous (both decks are already in memory), but defensively
  // caught: a malformed Deck slipping past sync.ts's shape check must not
  // crash an app-wide overlay that can mount on any page. The fallback still
  // offers the same Restore/Keep actions — they don't depend on the diff.
  const diff = useMemo(() => {
    try {
      return shown.serverDeck && diffDeckCards(shown.localDeck, shown.serverDeck);
    } catch {
      return null;
    }
  }, [shown]);
  const untouched =
    diff != null && diff.added.length + diff.removed.length + diff.changed.length === 0;
  const details = serverDeck ? detailDifferences(localDeck, serverDeck) : [];

  // The deck changed again since the panel opened: either choice shows that
  // first. A double click's second press is ignored, so it can't answer unread.
  const choose = (act: () => void) => (e: MouseEvent) => {
    if (e.detail > 1) return;
    if (stale) setShown(conflict);
    else act();
  };
  const restore = () => {
    if (restoreConflict(shown)) toast.show({ message: words.done, tone: 'success' });
    onDismiss();
  };

  return (
    // Escape, a tap outside and Back leave it open: dismissing would drop what
    // may be the only copy of the edit, so it takes one of the two choices.
    <Modal
      onClose={onDismiss}
      dismissable={false}
      labelledBy={headingId}
      describedBy={bodyId}
      className="modal conflict-panel"
    >
      <p className="conflict-panel-eyebrow" aria-live="polite">
        {stale
          ? 'This deck changed again'
          : moreWaiting > 0
            ? `Sync conflict: ${moreWaiting} more ${moreWaiting === 1 ? 'deck' : 'decks'} waiting`
            : 'Sync conflict'}
      </p>
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className="conflict-panel-title">
        &quot;{name}&quot; {words.title}
      </h2>
      <p id={bodyId} className="conflict-panel-body">
        {words.body}
      </p>

      {details.length > 0 && (
        <div className="deck-compare-empty-hint conflict-panel-details">
          {details.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}

      {deleted ? null : diff == null ? (
        <p className="deck-compare-empty-hint">
          Couldn&apos;t compare card lists. You can still keep either version.
        </p>
      ) : untouched ? (
        <p className="deck-compare-empty-hint">
          {details.length > 0
            ? 'No card differences.'
            : 'No card differences. Only deck details changed.'}
        </p>
      ) : (
        <div className="conflict-panel-diff">
          <p className="deck-compare-summary">
            {diff.removed.length} only yours · {diff.added.length} only kept · {diff.changed.length}{' '}
            changed
          </p>
          {SECTION_ORDER.map((tone) => (
            <ConflictDiffSection key={tone} tone={tone} deltas={diff[tone]} />
          ))}
        </div>
      )}

      <div className="conflict-panel-actions">
        {!deleted && (
          <Button to={`/decks/${conflict.id}`} onClick={onDismiss} className="conflict-panel-view">
            View saved deck
          </Button>
        )}
        <Button onClick={choose(onDismiss)}>{words.keep}</Button>
        <Button variant="primary" onClick={choose(restore)}>
          {stale ? 'Show newest version' : words.restore}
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
      key={current.id}
      conflict={current}
      moreWaiting={queueList.length - 1}
      onDismiss={() => dismiss(current.id)}
    />,
    document.body
  );
}
