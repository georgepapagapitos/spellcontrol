import { useEffect, useId, useState } from 'react';
import {
  fetchTonightTrades,
  rsvpGameNight,
  TonightTradesNotFoundError,
  type GameNight,
  type TonightTradeAttendee,
} from '@/lib/play/game-nights-api';
import { TradeComposer } from '../trade/TradeComposer';
import { buildTonightTrades } from '@/lib/trade/tonight-trades';
import type { TradeRadarMatch } from '@/lib/trade/trade-radar';
import { useAuth } from '../../store/auth';
import { toast } from '../../store/toasts';
import { Modal } from '@/components/overlays/Modal';
import { RadarCardTile } from '../trade/RadarCardTile';
import './TonightTrades.css';

import { userMessage } from '@/lib/util/user-error';
import { Button } from '@/components/shared/Button';
import { EmptyState } from '@/components/shared/EmptyState';
import { LoadError } from '@/components/shared/LoadError';
interface TonightTradesData {
  incoming: (TradeRadarMatch & { supplierUsername: string })[];
  outgoing: (TradeRadarMatch & { wanterUsername: string })[];
}

/**
 * "Tonight's trades" sheet (w5-tonight-trades): opt into a specific night's
 * trade board, then see what you can get from — and bring to — everyone
 * else who's opted in. Mirrors AttendeeSheet's Modal wiring exactly.
 */
export function TonightTrades({
  night,
  refresh,
  onClose,
}: {
  night: GameNight;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const myUserId = useAuth((s) => s.user?.id ?? null);
  // Only ever flips true once the server confirms the write — never
  // optimistic — since the data fetch below depends on the server's own
  // reciprocity check already seeing this exact opt-in persisted.
  const [optedIn, setOptedIn] = useState(night.myTradeOptIn);
  const [toggling, setToggling] = useState(false);
  // Keyed result (mirrors FriendHubPage's own radarResult/radarKey pattern):
  // `data: null` means the fetch errored; the whole slot is `null` until the
  // first result lands. Keying by opt-in state means a stale result from
  // before an opt-out never renders once the key no longer matches — no
  // effect ever needs to synchronously reset it (which is what tripped
  // react-hooks/set-state-in-effect on the natural "set loading, then fetch"
  // shape: this codebase's rule wants that skipped, not just the reset).
  const [result, setResult] = useState<{ key: string; data: TonightTradesData | null } | null>(
    null
  );
  // The trade sections group by username, but proposing needs a user id and
  // the friend's cards. Both come from the SAME fetched payload, so they're
  // kept here rather than widening buildTonightTrades' pure shape.
  const [peers, setPeers] = useState<Map<string, TonightTradeAttendee>>(new Map());
  const [composingWith, setComposingWith] = useState<TonightTradeAttendee | null>(null);

  async function toggleOptIn(next: boolean) {
    if (toggling) return;
    setToggling(true);
    try {
      const rsvp = await rsvpGameNight(night.token, {
        status: night.myStatus ?? 'going',
        tradeOptIn: next,
      });
      setOptedIn(rsvp.tradeOptIn ?? next);
      void refresh();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't update tonight's trades. Try again."),
        tone: 'error',
      });
    } finally {
      setToggling(false);
    }
  }

  // `attempt` is LoadError's Retry: a new key reads as loading again.
  const [attempt, setAttempt] = useState(0);
  const dataKey = `${night.id}:${optedIn}:${attempt}`;

  useEffect(() => {
    if (!optedIn) return;
    let cancelled = false;
    fetchTonightTrades(night.id)
      .then((attendees) => {
        if (cancelled) return;
        setResult({ key: dataKey, data: buildTonightTrades(myUserId ?? '', attendees) });
        setPeers(new Map(attendees.map((a) => [a.username, a])));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof TonightTradesNotFoundError) {
          // Should be unreachable — the client already knows its own opt-in
          // state — but fall back to the not-opted-in state rather than a
          // dead sheet if it somehow happens.
          setOptedIn(false);
          toast.show({ message: "Couldn't load tonight's trades. Try again.", tone: 'error' });
        } else {
          setResult({ key: dataKey, data: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [optedIn, night.id, myUserId, dataKey]);

  // Stale (pre-toggle) results read as "not current" via the key mismatch —
  // undefined = still loading (or not opted in), null = the fetch errored.
  const current = result && result.key === dataKey ? result.data : undefined;

  const titleId = `tonight-trades-title-${night.id}`;

  return (
    // The composer is a SIBLING of this Modal, never one of its children:
    // Modal renders in place (no portal), so nesting one inside another's
    // scrolling panel puts a `position: fixed` backdrop inside an ancestor
    // that can form a containing block for it. Two sibling overlays are what
    // the shared overlay-layer stack already expects — it tracks them
    // module-globally, so Escape still resolves to the topmost.
    <>
      <Modal onClose={onClose} labelledBy={titleId}>
        <div className="game-night-dialog tonight-trades-dialog">
          <h2 id={titleId} className="game-night-dialog-title">
            Tonight's trades · {night.title}
          </h2>

          <label className="field-checkbox tonight-trades-optin">
            <input
              type="checkbox"
              checked={optedIn}
              disabled={toggling}
              onChange={(e) => void toggleOptIn(e.target.checked)}
            />
            Join tonight's trades
          </label>

          {!optedIn && (
            <p className="game-night-dialog-hint">
              See what you can trade with everyone else here tonight.
            </p>
          )}

          {optedIn && current === undefined && (
            <div className="tonight-trades-loading" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              Loading tonight's trades…
            </div>
          )}

          {optedIn && current === null && (
            <LoadError
              message="Couldn't load tonight's trades."
              onRetry={() => setAttempt((n) => n + 1)}
            />
          )}

          {optedIn && current && (
            <>
              <TonightTradesSection
                title="You can get tonight"
                matches={current.incoming}
                personKey="supplierUsername"
                emptyTagline="Nothing to get tonight."
                emptyHint="Nobody who's opted in has anything on your want lists."
                onPropose={(username) => setComposingWith(peers.get(username) ?? null)}
              />
              <TonightTradesSection
                title="Bring tonight"
                matches={current.outgoing}
                personKey="wanterUsername"
                emptyTagline="Nothing to bring tonight."
                emptyHint="Nobody who's opted in wants anything from your tradeable binders."
                onPropose={(username) => setComposingWith(peers.get(username) ?? null)}
              />
            </>
          )}

          <div className="game-night-dialog-actions">
            <Button onClick={onClose}>Close</Button>
          </div>
        </div>
      </Modal>

      {composingWith && (
        <TradeComposer
          friendId={composingWith.userId}
          friendName={composingWith.displayName || `@${composingWith.username}`}
          // Scoped to what they marked tradeable for TONIGHT — narrower than
          // their whole collection, and exactly what's on the table.
          friendCards={composingWith.tradeableCards}
          friendCardsLoading={false}
          // Unmarked on purpose: the "Bring tonight" section this composer
          // opens from already lists exactly what they want from you, on the
          // same screen. Re-marking it inside the give side answers a question
          // that was answered one tap ago.
          friendWants={null}
          onClose={() => setComposingWith(null)}
          onSent={() => setComposingWith(null)}
        />
      )}
    </>
  );
}

/**
 * One section ("You can get tonight" / "Bring tonight"), grouped by the
 * attendee on the other side of the trade — a card two different attendees
 * can each supply/want legitimately appears once per person, since that's
 * two independent trade opportunities.
 */
function TonightTradesSection<K extends 'supplierUsername' | 'wanterUsername'>({
  title,
  matches,
  personKey,
  emptyTagline,
  emptyHint,
  onPropose,
}: {
  title: string;
  matches: Array<TradeRadarMatch & Record<K, string>>;
  personKey: K;
  emptyTagline: string;
  emptyHint: string;
  /** Opens the composer for this person — the verb at the end of the board. */
  onPropose: (username: string) => void;
}) {
  const headingId = useId();
  const byPerson = new Map<string, Array<TradeRadarMatch & Record<K, string>>>();
  for (const m of matches) {
    const arr = byPerson.get(m[personKey]) ?? [];
    arr.push(m);
    byPerson.set(m[personKey], arr);
  }

  return (
    <section
      className="game-night-attendee-group tonight-trades-section"
      aria-labelledby={headingId}
    >
      <h3 className="game-night-attendee-group-title" id={headingId}>
        {title} {matches.length > 0 && <span className="game-night-count">{matches.length}</span>}
      </h3>
      {byPerson.size === 0 ? (
        <EmptyState
          className="tonight-trades-section-empty"
          tagline={emptyTagline}
          hint={emptyHint}
        />
      ) : (
        [...byPerson.entries()].map(([person, personMatches]) => (
          <div key={person} className="tonight-trades-person-group">
            <div className="tonight-trades-person-head">
              <h4 className="tonight-trades-person-title">{person}</h4>
              <Button
                variant="primary"
                onClick={() => onPropose(person)}
                className="tonight-trades-propose"
              >
                Propose a trade
              </Button>
            </div>
            <ul className="friend-hub-radar-strip" aria-label={`${title} from ${person}`}>
              {personMatches.map((m) => (
                <RadarCardTile key={m.name} match={m} />
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
