import { ChevronDown } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/shared/Button';
import { REGENERATE_PENDING_LABEL } from '@/lib/deck/regenerate-prefill';
import { useMenuKeyboard } from '@/lib/overlays/use-menu-keyboard';
import {
  computePopoverPlacement,
  getSafeViewport,
  panelRoomStyle,
} from '@/lib/overlays/popover-placement';

/**
 * The header's Deck menu: what acts on the deck as a whole. Edits to the card
 * list (paste, bulk edit, resync, printings) are the toolbar's Edit menu, and
 * display settings its View menu, so each of the page's three menus is named
 * for the one thing it acts on (STYLE_GUIDE § Deck page menus).
 */
export function DeckEditorOverflowMenu({
  onDuplicate,
  onDelete,
  onExport,
  onTestHand,
  onFeedback,
  onPrimer,
  onBuildReport,
  onRegenerate,
  onRecheckLands,
  onPlaytest,
  onTokens,
  onPullList,
  onPrintProxies,
  onUndo,
  onRedo,
  undoLabel,
  redoLabel,
}: {
  onDuplicate: () => void;
  onDelete: () => void;
  /** Opens the export dialog. A deck leaves the app whole, so it is a deck
   *  action, not a list one. */
  onExport: () => void;
  /** Deals a test hand from this deck. */
  onTestHand: () => void;
  /** Opens the Feedback Tool sheet (mint link + review responses). */
  onFeedback: () => void;
  /** Opens the primer (strategy notes) editor sheet. */
  onPrimer: () => void;
  /** Reopens the one-shot generation Build Report (B6-06). Present only when
   *  the deck has one — a hand-built deck never got one to reopen. */
  onBuildReport?: () => void;
  /** Rebuild with this deck's own settings, landing on the compare diff.
   *  Present only on a generated deck, the one kind with settings to replay;
   *  it used to live only in the decks index's tile menu. */
  onRegenerate?: () => void | Promise<unknown>;
  /** Runs the land step again against today's collection, as reviewable
   *  swaps. Present only on a deck generated from the collection. */
  onRecheckLands?: () => void;
  onPlaytest?: () => void;
  /** Present only when the deck makes tokens. */
  onTokens?: () => void;
  /** Present only when the deck has cards to pull. */
  onPullList?: () => void;
  /** Opens the printable proxy sheet. Present only when the deck has cards. */
  onPrintProxies?: () => void;
  /** Present only when there's an edit to undo; carries the action label. */
  onUndo?: () => void;
  /** Present only when there's an edit to redo; carries the action label. */
  onRedo?: () => void;
  undoLabel?: string | null;
  redoLabel?: string | null;
}) {
  // Portal + fixed-position placement (B6-02): the panel used to be
  // `position: absolute; right: 0` inside a wrapper no wider than the 44px
  // kebab button, so a right-aligned panel wider than that wrapper computed a
  // negative `left` and clipped off the left edge of the viewport at 360px.
  // Portaling to <body> and computing coordinates from the trigger's real
  // screen position (same primitives as OverflowMenu/SelectMenu/ToolbarPopover)
  // clamps it into the safe viewport regardless of the wrapper's own width.
  // useMenuKeyboard also replaces the hand-rolled mousedown/Escape listeners
  // with real menu semantics (B6-13): arrow-key nav, Home/End, Escape/Tab
  // return focus to the trigger, pointerdown (not mousedown) dismiss.
  const [open, setOpen] = useState(false);
  const [panelPos, setPanelPos] = useState<{
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
    vars?: Record<string, string>;
  } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // The key of the row whose wait is running (a row with a pendingLabel).
  const [pending, setPending] = useState<string | null>(null);

  const { closeAndReturnFocus } = useMenuKeyboard({
    open,
    onClose: () => setOpen(false),
    panelRef,
    triggerRef: buttonRef,
  });

  useLayoutEffect(() => {
    if (!open || !panelRef.current || !buttonRef.current) return;
    const anchorRect = buttonRef.current.getBoundingClientRect();
    const panelRect = panelRef.current.getBoundingClientRect();
    const placement = computePopoverPlacement(
      anchorRect,
      { width: panelRect.width, height: panelRect.height },
      getSafeViewport(),
      'right',
      4
    );
    setPanelPos({
      top: placement.top,
      bottom: placement.bottom,
      left: placement.left,
      right: placement.right,
      vars: panelRoomStyle(placement, anchorRect),
    });
  }, [open]);

  const handleToggle = () => {
    if (!open && buttonRef.current) {
      const r = buttonRef.current.getBoundingClientRect();
      setPanelPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
    }
    setOpen((v) => !v);
  };

  // Sectioned groups (E181): a flat list read as an undifferentiated wall.
  // Undo/Redo stay unlabeled at top (existing convention) and Delete stays
  // last (STYLE_GUIDE UX-316: destructive actions live in this menu);
  // everything else buckets into labeled clusters. Each row is `{ key, label,
  // onClick }` so a whole section can be built + filtered in one line.
  // A row with a `pendingLabel` may return a wait from onClick: the menu
  // stays open with the row busy until it ends (OverflowMenu's rule).
  type Row = {
    key: string;
    label: string;
    onClick: () => void | Promise<unknown>;
    pendingLabel?: string;
  };
  const play: Row[] = [
    onPlaytest && { key: 'playtest', label: 'Playtest', onClick: onPlaytest },
    { key: 'test-hand', label: 'Test hand', onClick: onTestHand },
  ].filter((r): r is Row => !!r);
  const atTheTable: Row[] = [
    onPullList && { key: 'pull-list', label: 'Pull list', onClick: onPullList },
    onTokens && { key: 'tokens', label: 'Tokens to prep', onClick: onTokens },
    onPrintProxies && { key: 'proxies', label: 'Print proxies', onClick: onPrintProxies },
  ].filter((r): r is Row => !!r);
  const share: Row[] = [
    { key: 'export', label: 'Export', onClick: onExport },
    { key: 'primer', label: 'Primer', onClick: onPrimer },
    { key: 'feedback', label: 'Get feedback', onClick: onFeedback },
  ];
  const thisDeck: Row[] = [
    { key: 'duplicate', label: 'Duplicate', onClick: onDuplicate },
    onBuildReport && { key: 'build-report', label: 'Build report', onClick: onBuildReport },
    onRegenerate && {
      key: 'regenerate',
      label: 'Regenerate',
      onClick: onRegenerate,
      pendingLabel: REGENERATE_PENDING_LABEL,
    },
    onRecheckLands && { key: 'recheck-lands', label: 'Re-check lands', onClick: onRecheckLands },
  ].filter((r): r is Row => !!r);

  const renderRow = (row: Row) => {
    const busy = pending === row.key;
    return (
      <button
        key={row.key}
        type="button"
        role="menuitem"
        className="deck-editor-overflow-item"
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        onClick={() => {
          if (pending !== null) return;
          if (!row.pendingLabel) {
            closeAndReturnFocus();
            row.onClick();
            return;
          }
          const wait = row.onClick();
          if (!wait) return closeAndReturnFocus();
          setPending(row.key);
          void wait.finally(() => {
            setPending(null);
            closeAndReturnFocus();
          });
        }}
      >
        {busy ? row.pendingLabel : row.label}
      </button>
    );
  };

  const renderSection = (label: string, rows: Row[]) =>
    rows.length > 0 && (
      <div className="deck-editor-overflow-section" key={label}>
        <div className="deck-editor-overflow-label">{label}</div>
        {rows.map(renderRow)}
      </div>
    );

  return (
    <div className="deck-editor-overflow">
      {/* A named button, not a bare ⋮: the toolbar below carries its own
          Edit and View menus, and three unlabelled kebabs on one page left
          nobody sure which one held Export. The accessible name keeps the
          visible "Deck" and says what it opens. */}
      <Button
        className="deck-editor-action-btn deck-editor-overflow-btn"
        ref={buttonRef}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Deck actions"
        onClick={handleToggle}
        iconEnd={<ChevronDown width={14} height={14} strokeWidth={1.8} />}
      >
        Deck
      </Button>
      {open &&
        panelPos &&
        createPortal(
          <div
            ref={panelRef}
            className="deck-editor-overflow-panel"
            role="menu"
            style={{
              position: 'fixed',
              top: panelPos.top,
              bottom: panelPos.bottom,
              left: panelPos.left,
              right: panelPos.right,
              ...panelPos.vars,
            }}
          >
            {onUndo && (
              <button
                type="button"
                role="menuitem"
                className="deck-editor-overflow-item"
                onClick={() => {
                  closeAndReturnFocus();
                  onUndo();
                }}
              >
                Undo{undoLabel ? ` ${undoLabel}` : ''}
              </button>
            )}
            {onRedo && (
              <button
                type="button"
                role="menuitem"
                className="deck-editor-overflow-item"
                onClick={() => {
                  closeAndReturnFocus();
                  onRedo();
                }}
              >
                Redo{redoLabel ? ` ${redoLabel}` : ''}
              </button>
            )}
            {(onUndo || onRedo) && (
              <div className="deck-editor-overflow-divider" role="separator" aria-hidden />
            )}
            {/* Two columns wider up, so the whole menu shows without a
                scroll; one on a phone, in this same reading order. */}
            <div className="deck-editor-overflow-columns">
              <div className="deck-editor-overflow-column">
                {renderSection('Play', play)}
                {renderSection('At the table', atTheTable)}
              </div>
              <div className="deck-editor-overflow-column">
                {renderSection('Share', share)}
                {renderSection('This deck', thisDeck)}
              </div>
            </div>
            <div className="deck-editor-overflow-divider" role="separator" aria-hidden />
            <button
              type="button"
              role="menuitem"
              className="deck-editor-overflow-item deck-editor-overflow-item--danger"
              onClick={() => {
                closeAndReturnFocus();
                onDelete();
              }}
            >
              Delete
            </button>
          </div>,
          document.body
        )}
    </div>
  );
}
