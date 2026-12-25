import { useRef, type JSX } from 'react';
import './NextBestMove.css';
import { Button } from '@/components/shared/Button';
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
  'fill-gaps': 'Show cards',
  upgrade: 'Show cards',
  budget: 'Show cheaper cards',
  collection: 'Show your cards',
  'bracket-fit': 'Show Bracket Fit',
};

export interface NextBestMoveProps {
  moves: NextBestMove[];
  /** Deep-link to an analysis view; `focus` optionally targets a panel within it. */
  onNavigate?: (view: DeckView, focus?: NextBestMove['focus']) => void;
  /** Add the card a move names (every card-naming move is an "Add X"). */
  onApply?: (cardName: string) => void;
  /** Cards mid-add: the matching button is disabled. */
  busyNames?: Set<string>;
  /** Open "Fill the rest" from the under-size move ("Add N cards"). */
  onFill?: () => void;
  /** The view the rows sit on: a move pointing at it has no "go there" button. */
  currentView?: DeckView;
}

/** An add retargets the list at once, so a second tap this soon is the same tap. */
const REPEAT_TAP_MS = 600;

/** A move with something to do: add its card, fill the deck, or open a place. */
export function isActionable(m: NextBestMove, currentView?: DeckView): boolean {
  return (
    !!m.cardName ||
    m.id === 'size-under' ||
    (!!m.navigateTo && (m.navigateTo !== currentView || !!m.focus))
  );
}

/**
 * The deck's fact-based moves as plain rows: what is wrong, and one button.
 * Renders nothing with no move.
 */
export function NextBestMove({
  moves,
  onNavigate,
  onApply,
  busyNames,
  onFill,
  currentView,
}: NextBestMoveProps): JSX.Element | null {
  const lastTap = useRef(-Infinity);
  const addOnce = (cardName: string, at: number) => {
    const repeat = at - lastTap.current < REPEAT_TAP_MS;
    lastTap.current = at;
    if (!repeat) onApply?.(cardName);
  };
  if (moves.length === 0) return null;

  return (
    <ul className="next-best-move" aria-label="Next best move">
      {moves.map((move) => {
        const canApply = !!move.cardName && !!onApply;
        const canFill = move.id === 'size-under' && !!onFill;
        const adding = !!move.cardName && (busyNames?.has(move.cardName) ?? false);
        const showNav = !!move.navigateTo && !!onNavigate && move.navigateTo !== currentView;
        // Same tab, but a part of it to open (a Coach move while on Coach).
        const showFocus =
          !showNav && move.navigateTo && onNavigate && move.focus ? move.focus : undefined;
        return (
          <li key={move.id} className="next-best-move-row">
            <div className="next-best-move-body">
              <p className="next-best-move-title">{move.title}</p>
              <p className="next-best-move-detail">{move.detail}</p>
              {/* A card move that also has a place to look keeps the way there. */}
              {canApply && showNav && move.navigateTo === 'power' && (
                <Button
                  variant="link"
                  className="next-best-move-see"
                  onClick={() => onNavigate!(move.navigateTo!, move.focus)}
                >
                  Go to {VIEW_LABELS[move.navigateTo!]}
                </Button>
              )}
            </div>
            {/* One button: the direct action wins over "go there". */}
            {canFill ? (
              <Button className="next-best-move-act" onClick={onFill}>
                Fill the deck
              </Button>
            ) : canApply ? (
              <Button
                variant="primary"
                className="next-best-move-act"
                onClick={(e) => addOnce(move.cardName!, e.timeStamp)}
                disabled={adding}
                aria-label={`Add ${move.cardName}`}
              >
                Add
              </Button>
            ) : showFocus ? (
              <Button
                className="next-best-move-act"
                onClick={() => onNavigate!(move.navigateTo!, showFocus)}
              >
                {FOCUS_ACTIONS[showFocus]}
              </Button>
            ) : showNav ? (
              <Button
                className="next-best-move-act"
                onClick={() => onNavigate!(move.navigateTo!, move.focus)}
                aria-label={`Go to ${VIEW_LABELS[move.navigateTo!]}`}
              >
                Go to {VIEW_LABELS[move.navigateTo!]}
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
