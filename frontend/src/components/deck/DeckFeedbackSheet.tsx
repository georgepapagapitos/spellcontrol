import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSignInPath } from '@/lib/account/sign-in-path';
import { Check, X } from 'lucide-react';
import './DeckFeedbackSheet.css';
import { createShare, shareUrl } from '@/lib/social/share-client';
import {
  deleteFeedback,
  listDeckFeedback,
  setSuggestionStatus,
  type FeedbackResponse,
  type FeedbackSuggestion,
} from '@/lib/social/feedback-client';
import { findSlotForCut, suggestionBlockedReason } from '@/lib/social/feedback-apply';
import { formatRelativeTime } from '@/lib/util/format-time';
import { canShare, openShareSheet } from '@/lib/util/web-share';
import { Sheet } from '@/components/overlays/Sheet';
import { useAuth } from '../../store/auth';
import { useDeckHistoryStore } from '../../store/deck-history';
import { useDecksStore, type Deck } from '../../store/decks';
import { toast } from '../../store/toasts';

import { userMessage } from '@/lib/util/user-error';
import { Button, IconButton } from '@/components/shared/Button';
import { CopyButton } from '@/components/shared/CopyButton';
import { LoadError } from '@/components/shared/LoadError';
interface Props {
  deck: Deck;
  onClose: () => void;
}

/**
 * Owner side of the Feedback Tool: mints/copies the deck's feedback link and
 * reviews submitted responses — accept applies the suggestion to the deck
 * through the normal store mutations (so it syncs and is undoable like any
 * edit), then records the verdict server-side. Rides the shared
 * `.card-picker-*` sheet shell like {@link CardOtagsSheet}.
 */
export function DeckFeedbackSheet({ deck, onClose }: Props) {
  const isGuest = useAuth((s) => s.status === 'guest');
  const signInHref = useSignInPath();
  const [link, setLink] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [responses, setResponses] = useState<FeedbackResponse[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const addCard = useDecksStore((s) => s.addCard);
  const removeCard = useDecksStore((s) => s.removeCard);

  useEffect(() => {
    if (isGuest) return;
    let cancelled = false;
    createShare({ kind: 'feedback', resourceId: deck.id })
      .then((row) => {
        if (!cancelled) setLink(shareUrl(row.token));
      })
      .catch((err) => {
        if (!cancelled)
          setLinkError(userMessage(err, "Couldn't create the feedback link. Try again."));
      });
    return () => {
      cancelled = true;
    };
  }, [deck.id, isGuest]);

  useEffect(() => {
    if (isGuest) return;
    let cancelled = false;
    listDeckFeedback(deck.id)
      .then((rows) => {
        if (!cancelled) setResponses(rows);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(userMessage(err, "Couldn't load the feedback on this deck."));
      });
    return () => {
      cancelled = true;
    };
  }, [deck.id, isGuest, attempt]);

  const retryResponses = () => {
    setLoadError(null);
    setResponses(null);
    setAttempt((n) => n + 1);
  };

  // System share sheet — parity with ShareDialog's handleShare.
  const handleShare = async () => {
    if (!link) return;
    await openShareSheet({
      title: `Feedback on ${deck.name}`,
      text: `Suggest cuts and adds for ${deck.name} on SpellControl`,
      url: link,
    });
  };

  // Optimistically stamp the verdict locally; the server call runs after the
  // deck edit so a failure can be reported without leaving a half-applied UI.
  const stampStatus = (
    feedbackId: string,
    suggestionId: string,
    status: FeedbackSuggestion['status']
  ) => {
    setResponses(
      (prev) =>
        prev?.map((r) =>
          r.id === feedbackId
            ? {
                ...r,
                suggestions: r.suggestions.map((s) =>
                  s.id === suggestionId ? { ...s, status } : s
                ),
              }
            : r
        ) ?? null
    );
  };

  const handleVerdict = async (
    response: FeedbackResponse,
    suggestion: FeedbackSuggestion,
    status: 'accepted' | 'rejected'
  ) => {
    if (status === 'accepted') {
      if (suggestion.type === 'add') {
        const card = suggestion.card;
        if (!card) {
          toast.show({ message: 'This suggestion has no card data to apply.', tone: 'warn' });
          return;
        }
        useDeckHistoryStore
          .getState()
          .record(deck.id, `add ${suggestion.cardName}`, () => addCard(deck.id, card));
        toast.show({ message: `Added ${suggestion.cardName}`, tone: 'success' });
      } else {
        const current = useDecksStore.getState().decks.find((d) => d.id === deck.id);
        const slot = current ? findSlotForCut(current.cards, suggestion) : null;
        if (!slot) {
          toast.show({ message: `${suggestion.cardName} is no longer in the deck.`, tone: 'warn' });
          return;
        }
        useDeckHistoryStore
          .getState()
          .record(deck.id, `cut ${suggestion.cardName}`, () => removeCard(deck.id, slot.slotId));
        toast.show({ message: `Cut ${suggestion.cardName}`, tone: 'success' });
      }
    }
    stampStatus(response.id, suggestion.id, status);
    try {
      await setSuggestionStatus(response.id, suggestion.id, status);
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't save that verdict. Try again."),
        tone: 'warn',
      });
    }
  };

  const handleDelete = async (response: FeedbackResponse) => {
    setResponses((prev) => prev?.filter((r) => r.id !== response.id) ?? null);
    try {
      await deleteFeedback(response.id);
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't delete that response. Try again."),
        tone: 'warn',
      });
    }
  };

  const deckCards = useDecksStore((s) => s.decks.find((d) => d.id === deck.id)?.cards ?? []);

  return (
    <Sheet
      onClose={onClose}
      className="deck-feedback-sheet"
      label={`Feedback for ${deck.name}`}
      eyebrow="Deck feedback"
      title={deck.name}
      footer={(close) => (
        <>
          <Button variant="primary" onClick={() => close()}>
            Close
          </Button>
        </>
      )}
    >
      {isGuest ? (
        <div className="card-picker-empty">
          Feedback links need an account.{' '}
          <Link to={signInHref} onClick={onClose}>
            Sign in
          </Link>{' '}
          to use the feedback tool.
        </div>
      ) : (
        <div className="deck-feedback-body">
          <p className="deck-feedback-hint">
            Anyone with this link can suggest cuts and adds, rate the bracket and comment. Nothing
            changes until you accept it.
          </p>
          {linkError && (
            <p role="alert" className="deck-feedback-error">
              {linkError}
            </p>
          )}
          {link && (
            <div className="deck-feedback-link">
              <input
                type="text"
                value={link}
                readOnly
                onFocus={(e) => e.currentTarget.select()}
                aria-label="Feedback link"
              />
              <CopyButton value={link} what="the feedback link" variant="primary" />
              {canShare() && <Button onClick={handleShare}>Share…</Button>}
            </div>
          )}

          <h3 className="deck-feedback-section-title">
            Responses{responses ? ` (${responses.length})` : ''}
          </h3>
          {loadError && <LoadError message={loadError} onRetry={retryResponses} />}
          {responses && responses.length === 0 && (
            <p className="deck-feedback-empty">No responses yet.</p>
          )}
          {responses?.map((response) => (
            <article key={response.id} className="deck-feedback-response">
              <header className="deck-feedback-response-head">
                <span className="deck-feedback-author">{response.authorName}</span>
                {response.bracketSuggestion != null && (
                  <span className="deck-feedback-bracket">
                    Bracket {response.bracketSuggestion}
                  </span>
                )}
                <span className="deck-feedback-time">{formatRelativeTime(response.createdAt)}</span>
                <IconButton
                  variant="quiet"
                  className="deck-feedback-beginClose"
                  onClick={() => handleDelete(response)}
                  label={`Delete response from ${response.authorName}`}
                  icon={<X width={14} height={14} strokeWidth={1.8} />}
                />
              </header>
              {response.comment && <p className="deck-feedback-comment">{response.comment}</p>}
              {response.suggestions.length > 0 && (
                <ul className="list-stack list-stack--tight deck-feedback-suggestions">
                  {response.suggestions.map((suggestion) => {
                    const blocked =
                      suggestion.status === 'pending'
                        ? suggestionBlockedReason(deckCards, suggestion)
                        : null;
                    return (
                      <li key={suggestion.id} className="deck-feedback-suggestion">
                        {suggestion.imageUrl ? (
                          <img
                            src={suggestion.imageUrl}
                            alt=""
                            loading="lazy"
                            className="deck-feedback-thumb"
                          />
                        ) : (
                          <span
                            className="deck-feedback-thumb deck-feedback-thumb--ph"
                            aria-hidden
                          />
                        )}
                        <span
                          className={`deck-feedback-kind deck-feedback-kind--${suggestion.type}`}
                        >
                          {suggestion.type === 'add' ? 'Add' : 'Cut'}
                        </span>
                        <span className="truncate-fill deck-feedback-suggestion-name">
                          {suggestion.cardName}
                        </span>
                        {suggestion.status === 'pending' ? (
                          blocked ? (
                            <span className="deck-feedback-blocked">{blocked}</span>
                          ) : (
                            <span className="deck-feedback-verdicts">
                              <button
                                type="button"
                                className="deck-feedback-verdict deck-feedback-verdict--accept"
                                onClick={() => handleVerdict(response, suggestion, 'accepted')}
                              >
                                <Check width={14} height={14} strokeWidth={1.8} aria-hidden />
                                Accept
                              </button>
                              <button
                                type="button"
                                className="deck-feedback-verdict"
                                onClick={() => handleVerdict(response, suggestion, 'rejected')}
                              >
                                <X width={14} height={14} strokeWidth={1.8} aria-hidden />
                                Reject
                              </button>
                            </span>
                          )
                        ) : (
                          <span
                            className={`deck-feedback-status deck-feedback-status--${suggestion.status}`}
                          >
                            {suggestion.status === 'accepted' ? 'Accepted' : 'Rejected'}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </article>
          ))}
          {!responses && !loadError && <p className="deck-feedback-empty">Loading responses…</p>}
        </div>
      )}
    </Sheet>
  );
}
