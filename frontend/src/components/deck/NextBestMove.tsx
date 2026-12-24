import { useRef, type JSX } from 'react';
import './NextBestMove.css';
import {
  ArrowDown,
  ArrowRight,
  CircleCheck,
  ListOrdered,
  Loader2,
  Plus,
  Wand2,
} from 'lucide-react';
import type {
  NextBestMove,
  NextBestMoveFocus,
} from '@/deck-builder/services/deckBuilder/nextBestMove';
import type { DeckView } from '@/lib/deck-analysis/deck-view';

/** Human-readable destination names for the navigate button's aria-label. */
const VIEW_LABELS: Record<DeckView, string> = {
  deck: 'Deck',
  stats: 'Stats',
  power: 'Power',
  tune: 'Coach',
};

/** A move that points at the tab you're on opens its part of that tab. */
const FOCUS_ACTIONS: Record<NextBestMoveFocus, string> = {
  combos: 'Show combos',
  'fill-gaps': 'Show gaps',
  upgrade: 'Show upgrades',
  budget: 'Show budget swaps',
  collection: 'Show your cards',
  'bracket-fit': 'Show Bracket Fit',
};

export interface NextBestMoveProps {
  moves: NextBestMove[];
  /** Deep-link to an analysis view; `focus` optionally targets a panel within it. */
  onNavigate?: (view: DeckView, focus?: NextBestMove['focus']) => void;
  /** Add the card a move names directly from the hero (every card-naming move is
   *  an "Add X" — roles/strategy gap or combo completion). Skips the deep-link →
   *  lane → row round-trip. Moves without a `cardName` keep navigate-only. */
  onApply?: (cardName: string) => void;
  /** Cards mid-add (mirrors the Coach feed's busy set) — disables the matching
   *  "Add" button and shows a spinner while the add resolves. */
  busyNames?: Set<string>;
  /** Open "Fill the rest" from the under-size move ("Add N cards"), which
   *  otherwise only points back at the list. */
  onFill?: () => void;
  /** Near-miss combos load async (server round-trip), so the "Complete a combo"
   *  move arrives a beat after the rest. While that's in flight, hold a slot
   *  with a placeholder so the suggestion doesn't pop in unannounced. */
  combosLoading?: boolean;
  /** The currently-active view; suppresses the navigate button when a move
   *  points at the same view (self-referential). */
  currentView?: DeckView;
}

/** An add retargets the list at once, so a second tap this soon is the same tap. */
const REPEAT_TAP_MS = 600;

/**
 * Presentational list of the top deck-improvement moves (max 3). Each row gets
 * a tier-tinted rank chip, title, detail, and — when the move deep-links to an
 * analysis view — a navigate button. Renders a compact healthy state when
 * there's nothing to suggest. All copy/numbers come from `moves`.
 */
export function NextBestMove({
  moves,
  onNavigate,
  onApply,
  busyNames,
  onFill,
  combosLoading,
  currentView,
}: NextBestMoveProps): JSX.Element {
  const lastTap = useRef(-Infinity);
  const addOnce = (cardName: string, at: number) => {
    const repeat = at - lastTap.current < REPEAT_TAP_MS;
    lastTap.current = at;
    if (!repeat) onApply?.(cardName);
  };
  // A numbered step always has something to do (E415): a move with no card,
  // no fill and no place to go is a note under the steps, not a step.
  const actionable = (m: NextBestMove) =>
    !!m.cardName ||
    m.id === 'size-under' ||
    (!!m.navigateTo && (m.navigateTo !== currentView || !!m.focus));
  const top = moves.slice(0, 3);
  const shown = top.filter(actionable);
  const notes = top.filter((m) => !actionable(m));
  // Hold a slot for a still-loading combo suggestion — but only when there's
  // room (the list caps at 3) and no combo move is already shown.
  const showComboLoading =
    !!combosLoading && top.length < 3 && !top.some((m) => m.focus === 'combos');

  if (moves.length === 0 && !showComboLoading) {
    return (
      <section className="next-best-move is-clear" aria-label="Next best move">
        <CircleCheck className="next-best-move-clear-icon" aria-hidden="true" />
        <p className="next-best-move-clear-text">Looks dialed in. No changes to suggest.</p>
      </section>
    );
  }

  return (
    <section className="next-best-move" aria-label="Next best move">
      <header className="next-best-move-header">
        <ListOrdered className="next-best-move-header-icon" aria-hidden="true" />
        <span className="next-best-move-header-label">Next best move</span>
      </header>
      <ol className="list-stack list-stack--flush next-best-move-list">
        {shown.map((move, i) => {
          // Every card-naming move is an "Add X" (role/synergy gap or combo
          // completion), so a direct apply is unambiguous. Adds route through the
          // same handler as the Coach rows — including the replace-when-full
          // prompt on a maxed deck.
          const canApply = !!move.cardName && !!onApply;
          const canFill = move.id === 'size-under' && !!onFill;
          const adding = !!move.cardName && (busyNames?.has(move.cardName) ?? false);
          const showNav = move.navigateTo && onNavigate && move.navigateTo !== currentView;
          // Same tab, but a part of it to open (a Coach move while on Coach).
          const showFocus =
            !showNav && move.navigateTo && onNavigate && move.focus ? move.focus : undefined;
          return (
            <li
              key={move.id}
              className={`next-best-move-row is-tier-${move.tier}${i === 0 ? ' is-primary' : ''}`}
            >
              <span className="next-best-move-rank" aria-hidden="true">
                {i + 1}
              </span>
              <div className="text-stack text-stack--auto next-best-move-body">
                <p className="next-best-move-title">{move.title}</p>
                <p className="next-best-move-detail">{move.detail}</p>
              </div>
              {(canApply || canFill || showNav || showFocus) && (
                <div className="next-best-move-actions">
                  {canFill && (
                    <button type="button" className="next-best-move-add" onClick={onFill}>
                      <Wand2 className="next-best-move-add-icon" aria-hidden="true" />
                      Fill
                    </button>
                  )}
                  {canApply && (
                    <button
                      type="button"
                      className="next-best-move-add"
                      onClick={(e) => addOnce(move.cardName!, e.timeStamp)}
                      disabled={adding}
                      aria-label={`Add ${move.cardName}`}
                    >
                      {adding ? (
                        <Loader2 className="next-best-move-spinner" aria-hidden="true" />
                      ) : (
                        <Plus className="next-best-move-add-icon" aria-hidden="true" />
                      )}
                      Add
                    </button>
                  )}
                  {showFocus && (
                    <button
                      type="button"
                      className="next-best-move-nav"
                      onClick={() => onNavigate!(move.navigateTo!, showFocus)}
                    >
                      <span className="next-best-move-nav-label">{FOCUS_ACTIONS[showFocus]}</span>
                      <ArrowDown className="next-best-move-nav-icon" aria-hidden="true" />
                    </button>
                  )}
                  {showNav && (
                    <button
                      type="button"
                      className="next-best-move-nav"
                      onClick={() => onNavigate!(move.navigateTo!, move.focus)}
                      aria-label={`Go to ${VIEW_LABELS[move.navigateTo!]}`}
                    >
                      <span className="next-best-move-nav-label">
                        {VIEW_LABELS[move.navigateTo!]}
                      </span>
                      <ArrowRight className="next-best-move-nav-icon" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
        {showComboLoading && (
          <li className="next-best-move-row is-tier-3 is-loading" aria-live="polite">
            <span className="next-best-move-rank" aria-hidden="true">
              <Loader2 className="next-best-move-spinner" aria-hidden="true" />
            </span>
            <div className="text-stack text-stack--auto next-best-move-body">
              <p className="next-best-move-title">Checking for combos…</p>
              <p className="next-best-move-detail">Scanning your deck for near-miss combos.</p>
            </div>
          </li>
        )}
      </ol>
      {notes.map((m) => (
        <p key={m.id} className="next-best-move-note">
          <strong className="next-best-move-note-title">{m.title}</strong> <span>{m.detail}</span>
        </p>
      ))}
    </section>
  );
}
