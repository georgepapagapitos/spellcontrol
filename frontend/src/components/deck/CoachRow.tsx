import type { AnimationEvent, JSX, MouseEvent } from 'react';
import { Loader2 } from 'lucide-react';
// The spinner is DeckCardRow's, so the two rows spin alike.
import './DeckCardRow.css';
import './CoachRow.css';
import { Button } from '@/components/shared/Button';
import { SeparatedList } from '@/components/shared/SeparatedList';
import { useCardThumb } from '@/lib/cards/card-thumbs';
import { useOwnedPrintingImage } from '@/lib/cards/owned-printing';
import type { RowFact } from '@/lib/coach/coach-row-copy';
import { AiMarker } from './AiMarker';
import { SuggestionDismissMenu } from './SuggestionDismissMenu';

/** A price or a percentage never breaks inside itself. */
const figures = (text: string) =>
  text.split(/([^\s\d]?\d[\d,.]*%?(?:\s?[€£])?)/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="coach-row-fig">
        {part}
      </span>
    ) : (
      part
    )
  );

/**
 * A Coach row: the whole card, its name, one plain reason, one line of facts and
 * one button. Everything else about the suggestion is in the preview the picture
 * and the name open (STYLE_GUIDE decks appendix, "Suggestion feeds"). The Coach
 * has its own row on purpose: `DeckCardRow` stays the dense anatomy the Add
 * panel, similar cards and the plan sheet use.
 */
export interface CoachRowProps {
  /** The card whose picture and name the row shows. */
  name: string;
  /** Art the change already carries; a small size is upgraded to normal. */
  imageUrl?: string;
  reason: string;
  facts: RowFact[];
  /** A theme this row serves (the lean folds). */
  note?: string;
  /** A live AI reading picks this card too. */
  aiAgrees?: boolean;
  actionLabel: string;
  actionName: string;
  /** The one filled button is an add; a swap or a cut is outlined. */
  primary?: boolean;
  acting?: boolean;
  onAct: (e: MouseEvent) => void;
  onOpen: () => void;
  /** "Not for this deck", in the row's right-click and Shift+F10 menu. */
  onDismiss?: () => void;
  changeId: string;
  leaving?: boolean;
  onLeft?: (id: string, e: AnimationEvent) => void;
}

export function CoachRow({
  name,
  imageUrl,
  reason,
  facts,
  note,
  aiAgrees,
  actionLabel,
  actionName,
  primary,
  acting,
  onAct,
  onOpen,
  onDismiss,
  changeId,
  leaving,
  onLeft,
}: CoachRowProps): JSX.Element {
  const owned = useOwnedPrintingImage(name, 'normal');
  const byName = useCardThumb(owned || imageUrl ? undefined : name, 'normal');
  const src = owned ?? imageUrl?.replace('/small/', '/normal/') ?? byName;

  return (
    <li
      className={`coach-row${leaving ? ' coach-feed-row-leaving' : ''}`}
      data-change-id={changeId}
      onAnimationEnd={leaving && onLeft ? (e) => onLeft(changeId, e) : undefined}
    >
      {/* The name is the keyboard's way in; the picture repeats it for pointers. */}
      <button
        type="button"
        className="coach-row-art"
        tabIndex={-1}
        aria-hidden
        aria-label={name}
        data-peek-name={name}
        onClick={onOpen}
      >
        {src ? (
          <img src={src} alt="" loading="lazy" decoding="async" draggable={false} />
        ) : (
          <span className="coach-row-art-empty" />
        )}
      </button>
      <div className="coach-row-text">
        <h3 className="coach-row-name">
          <button type="button" onClick={onOpen}>
            {name}
          </button>
        </h3>
        {reason && <p className="coach-row-reason">{reason}</p>}
        {(facts.length > 0 || aiAgrees || note) && (
          <div className="coach-row-facts">
            <SeparatedList>
              {facts.map((f) => (
                <span key={f.text} className={f.warn ? 'coach-row-warn' : undefined}>
                  {figures(f.text)}
                </span>
              ))}
              {note && <span>{note}</span>}
              {aiAgrees && <AiMarker label="AI agrees" />}
            </SeparatedList>
          </div>
        )}
      </div>
      <Button
        variant={primary ? 'primary' : 'secondary'}
        className="coach-row-act"
        onClick={onAct}
        disabled={acting}
        aria-label={acting ? `${actionName}, in progress` : actionName}
        icon={acting ? <Loader2 className="deck-card-row-spinner" /> : undefined}
      >
        {actionLabel}
      </Button>
      {onDismiss && (
        <span className="coach-row-menu">
          <SuggestionDismissMenu
            name={name}
            host=".coach-row"
            focusTarget=".coach-row-name button"
            onDismiss={onDismiss}
          />
        </span>
      )}
    </li>
  );
}
