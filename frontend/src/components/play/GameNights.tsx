import { EmptyState } from '../shared/EmptyState';
import { SeparatedList } from '../shared/SeparatedList';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useSignInPath } from '@/lib/account/sign-in-path';
import {
  cancelGameNight,
  createGameNight,
  deleteGameNight,
  endGameNightSeries,
  gameNightSeriesUrl,
  gameNightUrl,
  listGameNights,
  lockGameNight,
  openGameNightPoll,
  removeGameNightInvite,
  createGameNightGuestInvite,
  revokeGameNightGuestInvite,
  type GuestInvite,
  removeGameNightRsvp,
  rsvpGameNight,
  suggestGameNightOption,
  unblockGameNightUser,
  updateGameNight,
  voteGameNight,
  type GameNight,
  type NightOption,
  type NightRsvp,
  type RsvpStatus,
  NIGHT_VENUES,
  type NightVenue,
  STATUS_LABELS,
} from '@/lib/play/game-nights-api';
import { CalendarPlus, ChevronDown, ChevronRight } from 'lucide-react';
import { downloadIcs, googleCalendarUrl, type CalendarEvent } from '@/lib/play/calendar-links';
import { mapsSearchUrl, searchPlaces } from '@/lib/play/place-search';
import { listFriends, sendFriendRequest, type Friend } from '@/lib/social/friends-client';
import { FORMAT_OPTIONS, MAX_LOCAL_PLAYERS, gameFormatLabel } from '@/lib/play/game-formats';
import { useAuth } from '../../store/auth';
import { usePlayStore } from '../../store/play';
import { toast } from '../../store/toasts';
import { Modal } from '@/components/overlays/Modal';
import { OverflowMenu } from '@/components/overlays/OverflowMenu';
import { ConfirmDialog } from '@/components/overlays/ConfirmDialog';
import { NightPoll, formatSlot } from './NightPoll';
import { TonightTrades } from './TonightTrades';
import { Field, SwitchRow, SegmentedControl, ChoiceList } from '../shared/form';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import './GameNights.css';

import { userMessage } from '@/lib/util/user-error';
import { Button, buttonClass } from '@/components/shared/Button';
import { Chip } from '@/components/shared/Chip';
import { CopyButton } from '@/components/shared/CopyButton';
import { copyToClipboard } from '@/lib/util/clipboard';
import { Surface } from '@/components/shared/Surface';
import { useFocusOnOpen } from '@/lib/overlays/focus-intent';
import { LoadError } from '@/components/shared/LoadError';
/** Loading placeholder — two `.game-night-card` shells (real chrome, so the
 *  silhouette can't drift from the loaded card) with shimmering bars standing
 *  in for the title/pill, when, meta, tally, and action-row lines. Mirrors the
 *  `deck-analysis-skeleton` convention (STYLE_GUIDE "Deck analysis tabs"):
 *  reuse the real content's shape rather than a single flat placeholder. */
function GameNightsSkeleton() {
  return (
    <ul className="list-stack list-stack--loose" aria-label="Loading" aria-busy="true">
      {[0, 1].map((i) => (
        <Surface as="li" variant="sleeve" key={i} className="game-night-card">
          <div className="game-night-card-head">
            <span className="game-nights-skeleton-bar is-title" />
            <span className="game-nights-skeleton-bar is-pill" />
          </div>
          <span className="game-nights-skeleton-bar is-when" />
          <span className="game-nights-skeleton-bar is-meta" />
          <span className="game-nights-skeleton-bar is-tally" />
          <div className="game-night-card-actions">
            <span className="game-nights-skeleton-bar is-action" />
            <span className="game-nights-skeleton-bar is-action" />
          </div>
        </Surface>
      ))}
    </ul>
  );
}

/** Nights needing the caller's reply — surfaced as the tab's count badge. */
export function pendingInviteCount(nights: GameNight[]): number {
  return nights.filter((n) => !n.isHost && n.myStatus === null && n.cancelledAt === null).length;
}

export function useGameNights(enabled: boolean) {
  const [nights, setNights] = useState<GameNight[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);

  // setState only inside promise callbacks (never synchronously) so the
  // react-hooks/set-state-in-effect lint holds — same shape as use-inbox.
  const refresh = useCallback((): Promise<void> => {
    if (!enabled) return Promise.resolve();
    return listGameNights()
      .then((next) => {
        setNights(next);
        setError(null);
      })
      .catch((err: unknown) => {
        setError(userMessage(err, "Couldn't load game nights."));
      })
      .finally(() => setLoading(false));
  }, [enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Retry shows the skeleton while it asks again (LoadError's contract).
  const retry = useCallback(() => {
    setLoading(true);
    setError(null);
    void refresh();
  }, [refresh]);

  return { nights, loading, error, refresh, retry };
}

interface GameNightsTabProps {
  isGuest: boolean;
  nights: GameNight[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Ask again after a failed load, with the skeleton up meanwhile. */
  retry: () => void;
}

export function GameNightsTab({
  isGuest,
  nights,
  loading,
  error,
  refresh,
  retry,
}: GameNightsTabProps) {
  const signInHref = useSignInPath();
  const [dialog, setDialog] = useState<'closed' | 'create' | GameNight>('closed');
  const [pendingCancel, setPendingCancel] = useState<GameNight | null>(null);
  const [pendingDelete, setPendingDelete] = useState<GameNight | null>(null);

  if (isGuest) {
    return (
      <EmptyState
        tagline="Game nights need an account."
        hint="Sign in to plan a night and invite friends."
        actions={
          <Button variant="primary" to={signInHref}>
            Sign in
          </Button>
        }
      />
    );
  }

  if (loading) {
    return <GameNightsSkeleton />;
  }

  if (error) {
    return <LoadError message={error} onRetry={retry} />;
  }

  return (
    <div className="game-nights">
      {nights.length === 0 ? (
        <EmptyState
          tagline="No game nights planned."
          hint="Pick a date or let the group vote, then share the link. No account needed to RSVP."
          actions={
            <Button variant="primary" onClick={() => setDialog('create')}>
              Plan a game night
            </Button>
          }
        />
      ) : (
        <>
          <header className="play-setup-header game-nights-header">
            <div>
              <h2 className="play-setup-title">Game nights</h2>
            </div>
            <Button variant="primary" onClick={() => setDialog('create')}>
              Plan a game night
            </Button>
          </header>
          <ul className="list-stack list-stack--loose">
            {nights.map((night) => (
              <NightCard
                key={night.id}
                night={night}
                onEdit={() => setDialog(night)}
                onCancel={() => setPendingCancel(night)}
                onDelete={() => setPendingDelete(night)}
                refresh={refresh}
              />
            ))}
          </ul>
        </>
      )}

      {dialog !== 'closed' && (
        <NightDialog
          night={dialog === 'create' ? null : dialog}
          onClose={() => setDialog('closed')}
          onSaved={() => {
            setDialog('closed');
            void refresh();
          }}
          onPeopleChanged={() => void refresh()}
        />
      )}

      {pendingCancel && (
        <ConfirmDialog
          title={
            pendingCancel.series && pendingCancel.series.endedAt === null
              ? `Skip "${pendingCancel.title}"?`
              : `Cancel "${pendingCancel.title}"?`
          }
          body={
            pendingCancel.series && pendingCancel.series.endedAt === null
              ? "Anyone with the link sees it as canceled. Next week's night takes its place."
              : "Anyone with the link sees it as canceled. This can't be undone."
          }
          confirmLabel={
            pendingCancel.series && pendingCancel.series.endedAt === null
              ? 'Skip night'
              : 'Cancel night'
          }
          danger
          onConfirm={() => {
            const night = pendingCancel;
            const skipped = night.series !== null && night.series.endedAt === null;
            setPendingCancel(null);
            cancelGameNight(night.id)
              .then(refresh)
              .then(() =>
                toast.show({
                  message: skipped ? 'Night skipped.' : 'Game night canceled.',
                })
              )
              .catch((err) =>
                toast.show({
                  message: userMessage(err, "Couldn't cancel the game night. Try again."),
                  tone: 'error',
                })
              );
          }}
          onCancel={() => setPendingCancel(null)}
        />
      )}

      {pendingDelete && (
        <ConfirmDialog
          title={`Delete "${pendingDelete.title}"?`}
          body="Deletes the night and its link for everyone. This can't be undone."
          confirmLabel="Delete night"
          danger
          onConfirm={() => {
            const night = pendingDelete;
            setPendingDelete(null);
            deleteGameNight(night.id)
              .then(refresh)
              .then(() => toast.show({ message: `Deleted ${night.title}`, tone: 'success' }))
              .catch((err) =>
                toast.show({
                  message: userMessage(err, "Couldn't delete the game night. Try again."),
                  tone: 'error',
                })
              );
          }}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </div>
  );
}

function NightCard({
  night,
  onEdit,
  onCancel,
  onDelete,
  refresh,
}: {
  night: GameNight;
  onEdit: () => void;
  onCancel: () => void;
  onDelete: () => void;
  refresh: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const seedGameSetup = usePlayStore((s) => s.seedGameSetup);
  const [busy, setBusy] = useState<RsvpStatus | null>(null);
  const [pendingLock, setPendingLock] = useState<NightOption | null>(null);
  const [pendingStopRepeat, setPendingStopRepeat] = useState(false);
  const [pollDialogOpen, setPollDialogOpen] = useState(false);
  const [attendeeSheetOpen, setAttendeeSheetOpen] = useState(false);
  const [tonightTradesOpen, setTonightTradesOpen] = useState(false);
  const cancelled = night.cancelledAt !== null;
  const polling = night.options.length > 0;
  const weekly = night.series !== null && night.series.endedAt === null;
  const formatLabel = gameFormatLabel(night.format);
  const when = formatSlot(night.startsAt);
  const going = night.rsvps.filter((r) => r.status === 'going').length;
  const maybe = night.rsvps.filter((r) => r.status === 'maybe').length;

  // Host payoff, by venue. At the table: seed the local setup with the going
  // roster + this night's format, then jump to Play → Local to review and
  // start (capped at the local setup's player limit — a night can outgrow
  // it). Online: host the session with the night's format and land in its
  // lobby; the others join with the code from their own devices.
  const hostOnline = usePlayStore((s) => s.hostOnline);
  const [startingOnline, setStartingOnline] = useState(false);
  async function startOnline() {
    if (startingOnline) return;
    setStartingOnline(true);
    try {
      const fmt = FORMAT_OPTIONS.find((f) => f.value === night.format) ?? FORMAT_OPTIONS[0];
      await hostOnline({
        format: fmt.value,
        startingLife: fmt.defaultLife,
        commanderDamageEnabled: fmt.cmdDmg,
        poisonEnabled: false,
      });
      navigate('/play/online');
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't open the online table. Check your connection."),
        tone: 'error',
      });
    } finally {
      setStartingOnline(false);
    }
  }
  function startGame() {
    if (night.venue === 'online') {
      void startOnline();
      return;
    }
    // Account-backed RSVPs carry a handle; the form seats the account behind
    // it (so the game credits them), and a link guest just keeps their name.
    const names = night.rsvps
      .filter((r) => r.status === 'going')
      .map((r) => ({ name: r.displayName, username: r.username ?? null }));
    const seeded = names.slice(0, MAX_LOCAL_PLAYERS);
    seedGameSetup(seeded, night.format);
    if (names.length > seeded.length) {
      toast.show({
        message: `Added the first ${MAX_LOCAL_PLAYERS} players. Add the rest from the seat list.`,
      });
    }
    navigate('/play/local');
  }

  async function reply(status: RsvpStatus) {
    if (busy) return;
    setBusy(status);
    try {
      await rsvpGameNight(night.token, { status });
      await refresh();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't save your RSVP. Try again."),
        tone: 'error',
      });
    } finally {
      setBusy(null);
    }
  }

  const calendarEvent: CalendarEvent = {
    title: night.title,
    startsAt: night.startsAt,
    location: night.location,
    description: night.notes,
    url: gameNightUrl(night.token),
  };

  // A live weekly occurrence can't be hard-deleted (the next read would just
  // re-materialize the slot) — Skip / Stop repeating cover it.
  const hostItems = !night.isHost
    ? []
    : cancelled
      ? weekly
        ? []
        : [{ label: 'Delete night', onClick: onDelete, danger: true }]
      : [
          { label: 'Edit night', onClick: onEdit },
          ...(!polling
            ? [{ label: 'Vote on a new date', onClick: () => setPollDialogOpen(true) }]
            : []),
          ...(weekly
            ? [{ label: 'Stop repeating', onClick: () => setPendingStopRepeat(true) }]
            : []),
          {
            label: weekly ? 'Skip this night' : 'Cancel night',
            onClick: onCancel,
            danger: true,
          },
          ...(!weekly ? [{ label: 'Delete night', onClick: onDelete, danger: true }] : []),
        ];

  return (
    <Surface
      as="li"
      variant="sleeve"
      className={`game-night-card${cancelled ? ' is-cancelled' : ''}`}
    >
      <div className="game-night-card-head">
        <h3 className="game-night-card-title">{night.title}</h3>
        {/* Cancelled leads the pill group — the most urgent status reads
            first, not buried after format/weekly/invite-only (STYLE_GUIDE
            "at a glance" cancelled-cue ruling). */}
        {cancelled && (
          <Chip className="game-night-cancelled-pill" tone="err">
            Canceled
          </Chip>
        )}
        {formatLabel && (
          <Chip className="game-night-format-pill" tone="accent">
            {formatLabel}
          </Chip>
        )}
        {night.venue === 'online' && (
          <Chip className="game-night-online-pill" tone="accent">
            Online
          </Chip>
        )}
        {weekly && (
          <Chip className="game-night-weekly-pill" tone="accent">
            Weekly
          </Chip>
        )}
        {night.inviteOnly && (
          <Chip className="game-night-invite-pill" tone="neutral">
            Invite only
          </Chip>
        )}
        {hostItems.length > 0 && (
          <OverflowMenu
            className="game-night-card-menu"
            ariaLabel={`Manage ${night.title}`}
            contextHost=".game-night-card"
            items={hostItems}
          />
        )}
      </div>
      <p className="game-night-card-when">
        {polling ? (
          <SeparatedList>
            <span>Date up for vote</span>
            <span>{night.options.length} times proposed</span>
          </SeparatedList>
        ) : (
          when
        )}
      </p>
      <p className="game-night-card-meta">
        <SeparatedList>
          <span>{night.isHost ? 'Hosted by you' : `Hosted by ${night.hostUsername}`}</span>
          {night.location && (
            <a
              className="game-night-map-link"
              href={mapsSearchUrl(night.location)}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open "${night.location}" in Google Maps`}
            >
              {night.location}
            </a>
          )}
        </SeparatedList>
      </p>
      {night.notes && <p className="game-night-card-notes">{night.notes}</p>}
      {!polling && (
        <button
          type="button"
          className="game-night-card-tally-btn"
          onClick={() => setAttendeeSheetOpen(true)}
          aria-haspopup="dialog"
          aria-label={`See who's in for ${night.title}`}
        >
          <SeparatedList plain>
            <span>{going} going</span>
            {maybe > 0 && <span>{maybe} maybe</span>}
            {night.isHost && night.awaiting.length > 0 && (
              <span className="game-night-card-awaiting">
                waiting on {night.awaiting.join(', ')}
              </span>
            )}
            <span>see who's in</span>
          </SeparatedList>
          <ChevronRight
            width={16}
            height={16}
            strokeWidth={2}
            aria-hidden
            className="game-night-card-tally-chevron"
          />
        </button>
      )}

      {!polling && (
        <button
          type="button"
          className="game-night-card-tally-btn"
          onClick={() => setTonightTradesOpen(true)}
          aria-haspopup="dialog"
          aria-label={`Tonight's trades for ${night.title}`}
        >
          <span>Tonight's trades</span>
          <ChevronRight
            width={16}
            height={16}
            strokeWidth={2}
            aria-hidden
            className="game-night-card-tally-chevron"
          />
        </button>
      )}

      {!cancelled && polling && (
        <NightPoll
          options={night.options}
          onVote={async (optionIds) => {
            await voteGameNight(night.token, { optionIds });
            await refresh();
          }}
          onSuggest={async (startsAt) => {
            await suggestGameNightOption(night.token, { startsAt });
            await refresh();
          }}
          onLock={night.isHost ? setPendingLock : undefined}
        />
      )}

      {!cancelled && !polling && (
        <div className="game-night-card-reply" role="group" aria-label={`RSVP to ${night.title}`}>
          {STATUS_LABELS.map(({ status, label }) => (
            <Button
              key={status}
              aria-pressed={night.myStatus === status}
              disabled={busy !== null}
              onClick={() => void reply(status)}
              className={`game-night-status-btn${night.myStatus === status ? ' is-selected' : ''}`}
            >
              {busy === status ? 'Saving…' : label}
            </Button>
          ))}
        </div>
      )}

      <div className="game-night-card-actions">
        <CopyButton
          // An active series shares its stable link — pin it once, it always
          // opens the upcoming night. Whether it's invite-only or open, and
          // whether it repeats weekly, is already on the card (the pills
          // above), so the copy confirmation doesn't repeat it.
          value={() =>
            weekly ? gameNightSeriesUrl(night.series!.token) : gameNightUrl(night.token)
          }
          what="the link"
          label="Copy link"
        />
        {!cancelled && !polling && (
          <OverflowMenu
            ariaLabel={`Add ${night.title} to your calendar`}
            triggerClassName={`${buttonClass()} game-night-cal-trigger`}
            align="left"
            trigger={
              <>
                <CalendarPlus width={16} height={16} strokeWidth={2} aria-hidden />
                Add to calendar
                <ChevronDown width={14} height={14} strokeWidth={1.8} aria-hidden />
              </>
            }
            items={[
              {
                label: 'Google Calendar',
                onClick: () =>
                  window.open(googleCalendarUrl(calendarEvent), '_blank', 'noopener,noreferrer'),
              },
              {
                label: 'Apple / Outlook (.ics)',
                onClick: () =>
                  downloadIcs(calendarEvent, `${night.token}@spellcontrol.com`, 'game-night.ics'),
              },
            ]}
          />
        )}
        {night.isHost && !cancelled && !polling && (
          <Button
            variant="primary"
            aria-label={`Start a game for ${night.title}`}
            aria-busy={startingOnline}
            disabled={startingOnline}
            onClick={startGame}
          >
            {night.venue === 'online' ? 'Open the online table' : 'Start game'}
          </Button>
        )}
      </div>

      {pollDialogOpen && (
        <PollDialog
          night={night}
          onClose={() => setPollDialogOpen(false)}
          onSaved={() => {
            setPollDialogOpen(false);
            void refresh();
          }}
        />
      )}

      {pendingStopRepeat && (
        <ConfirmDialog
          title={`Stop repeating "${night.title}"?`}
          body="No new weeks get scheduled. This night stays on the calendar."
          confirmLabel="Stop repeating"
          onConfirm={() => {
            setPendingStopRepeat(false);
            endGameNightSeries(night.series!.id)
              .then(refresh)
              .then(() => toast.show({ message: 'Series stopped. No more weekly nights.' }))
              .catch((err) =>
                toast.show({
                  message: userMessage(err, "Couldn't stop the series. Try again."),
                  tone: 'error',
                })
              );
          }}
          onCancel={() => setPendingStopRepeat(false)}
        />
      )}

      {pendingLock && (
        <ConfirmDialog
          title={`Lock in ${formatSlot(pendingLock.startsAt)}?`}
          body="Voting closes and everyone with the link sees this date."
          confirmLabel="Lock it in"
          onConfirm={() => {
            const option = pendingLock;
            setPendingLock(null);
            lockGameNight(night.id, option.id)
              .then(refresh)
              .then(() => toast.show({ message: 'Date locked in.' }))
              .catch((err) =>
                toast.show({
                  message: userMessage(err, "Couldn't lock the date in. Try again."),
                  tone: 'error',
                })
              );
          }}
          onCancel={() => setPendingLock(null)}
        />
      )}

      {attendeeSheetOpen && (
        <AttendeeSheet night={night} onClose={() => setAttendeeSheetOpen(false)} />
      )}

      {tonightTradesOpen && (
        <TonightTrades
          night={night}
          refresh={refresh}
          onClose={() => setTonightTradesOpen(false)}
        />
      )}
    </Surface>
  );
}

/**
 * "Who's in" sheet, opened from the tally line — lists rsvps grouped by
 * status (host and attendees see the same thing), plus awaiting invitees
 * when the viewer is the host. Account-backed rows carry a `username`
 * (E123+ authed-viewer exposure); anyone else's, still-unfriended attendee
 * gets an inline "Add friend" action.
 */
function AttendeeSheet({ night, onClose }: { night: GameNight; onClose: () => void }) {
  const signedInUsername = useAuth((s) => s.user?.username ?? null);
  const [friendsFetch, setFriendsFetch] = useState<
    { status: 'loading' } | { status: 'error' } | { status: 'ready'; usernames: Set<string> }
  >({ status: 'loading' });
  const [requested, setRequested] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Set<string>>(new Set());

  const [friendsFetchAttempt, setFriendsFetchAttempt] = useState(0);
  const retryFriendsFetch = () => {
    setFriendsFetch({ status: 'loading' });
    setFriendsFetchAttempt((n) => n + 1);
  };
  useEffect(() => {
    let cancelled = false;
    listFriends()
      .then((friends) => {
        if (!cancelled) {
          setFriendsFetch({ status: 'ready', usernames: new Set(friends.map((f) => f.username)) });
        }
      })
      .catch(() => {
        if (!cancelled) setFriendsFetch({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [friendsFetchAttempt]);

  async function addFriend(username: string, displayName: string) {
    if (busy.has(username) || requested.has(username)) return;
    setBusy((prev) => new Set(prev).add(username));
    try {
      await sendFriendRequest(username);
      setRequested((prev) => new Set(prev).add(username));
      toast.show({ message: `Friend request sent to ${displayName}.`, tone: 'success' });
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't send the friend request. Try again."),
        tone: 'error',
      });
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(username);
        return next;
      });
    }
  }

  function renderRow(r: NightRsvp, key: string) {
    const canAddFriend =
      friendsFetch.status === 'ready' &&
      r.username !== undefined &&
      r.username !== signedInUsername &&
      !friendsFetch.usernames.has(r.username);
    return (
      <li key={key} className="game-night-attendee-row">
        <span className="game-night-person-name">
          {r.displayName}
          {r.isHost && (
            <Chip className="game-night-host-pill" tone="neutral">
              Host
            </Chip>
          )}
        </span>
        {canAddFriend && r.username !== undefined && (
          <Button
            disabled={busy.has(r.username) || requested.has(r.username)}
            aria-label={
              requested.has(r.username)
                ? `Friend request sent to ${r.displayName}`
                : `Add ${r.displayName} as a friend`
            }
            onClick={() => void addFriend(r.username!, r.displayName)}
            className="game-night-attendee-add-friend"
          >
            {requested.has(r.username)
              ? 'Requested'
              : busy.has(r.username)
                ? 'Sending…'
                : 'Add friend'}
          </Button>
        )}
      </li>
    );
  }

  const titleId = `game-night-attendee-sheet-title-${night.id}`;

  return (
    <Modal onClose={onClose} labelledBy={titleId}>
      <div className="game-night-dialog">
        <h2 id={titleId} className="game-night-dialog-title">
          <SeparatedList plain>
            <span>Who's in</span>
            <span>{night.title}</span>
          </SeparatedList>
        </h2>
        {friendsFetch.status === 'loading' && (
          <p className="game-night-dialog-hint">Checking who you're already friends with…</p>
        )}
        {friendsFetch.status === 'error' && (
          <LoadError message="Couldn't check your friends." onRetry={retryFriendsFetch} />
        )}
        {night.rsvps.length === 0 && <p className="game-night-dialog-hint">No replies yet.</p>}
        {STATUS_LABELS.map(({ status, label }) => {
          const group = night.rsvps.filter((r) => r.status === status);
          if (group.length === 0) return null;
          return (
            <section key={status} className="game-night-attendee-group">
              <h3 className="game-night-attendee-group-title">
                {label} <span className="game-night-count">{group.length}</span>
              </h3>
              <ul className="list-stack list-stack--tight game-night-attendee-sheet-list">
                {group.map((r, i) => renderRow(r, r.id ?? `${status}-${i}-${r.displayName}`))}
              </ul>
            </section>
          );
        })}
        {night.isHost && night.awaiting.length > 0 && (
          <section className="game-night-attendee-group">
            <h3 className="game-night-attendee-group-title">
              Hasn't replied yet <span className="game-night-count">{night.awaiting.length}</span>
            </h3>
            <ul className="list-stack list-stack--tight game-night-attendee-sheet-list">
              {night.awaiting.map((username) => (
                <li key={username} className="game-night-attendee-row">
                  <span className="game-night-person-name">{username}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="game-night-dialog-actions">
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Host tool: open a date vote on an existing night — "should we move this
 * one?". The current date is pre-filled as the first candidate; voting,
 * suggestions, and lock-in are the same poll everyone already knows.
 */
function PollDialog({
  night,
  onClose,
  onSaved,
}: {
  night: GameNight;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [optionInputs, setOptionInputs] = useState<string[]>([epochToInput(night.startsAt), '']);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function save() {
    const slots = optionInputs.map((v) => (v ? new Date(v).getTime() : NaN));
    if (slots.some((t) => !Number.isFinite(t))) {
      setFormError('Fill in every candidate time.');
      return;
    }
    if (new Set(slots).size !== slots.length) {
      setFormError('Candidate times must be different.');
      return;
    }
    setFormError(null);
    setSaving(true);
    try {
      await openGameNightPoll(night.id, slots);
      toast.show({ message: 'Date vote opened. Attendees can vote now.' });
      onSaved();
    } catch (err) {
      setFormError(userMessage(err, "Couldn't open the date vote. Try again."));
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} labelledBy="game-night-poll-dialog-title" dismissable={!saving}>
      <form
        className="game-night-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id="game-night-poll-dialog-title" className="game-night-dialog-title">
          Vote on a new date
        </h2>
        <p className="game-night-dialog-hint">
          Attendees vote on times. You lock one in from the night's card.
        </p>
        <fieldset className="game-night-dialog-options">
          <legend>Times to vote on (2–5)</legend>
          {optionInputs.map((value, i) => (
            <div key={i} className="game-night-dialog-option-row">
              <input
                type="datetime-local"
                className="form-input"
                value={value}
                aria-label={`Candidate time ${i + 1}`}
                onChange={(e) =>
                  setOptionInputs(optionInputs.map((v, j) => (j === i ? e.target.value : v)))
                }
              />
              {optionInputs.length > 2 && (
                <Button
                  aria-label={`Remove candidate time ${i + 1}`}
                  onClick={() => setOptionInputs(optionInputs.filter((_, j) => j !== i))}
                >
                  Remove
                </Button>
              )}
            </div>
          ))}
          {optionInputs.length < 5 && (
            <Button
              onClick={() => setOptionInputs([...optionInputs, ''])}
              className="game-night-dialog-add-option"
            >
              Add another time
            </Button>
          )}
        </fieldset>
        {formError && (
          <p className="game-night-form-error" role="alert">
            {formError}
          </p>
        )}
        <div className="game-night-dialog-actions">
          <Button onClick={onClose} disabled={saving}>
            Close
          </Button>
          <Button variant="primary" type="submit" disabled={saving}>
            {saving ? 'Opening…' : 'Start the vote'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function epochToInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Create/edit dialog. `night` null = create. */
function NightDialog({
  night,
  onClose,
  onSaved,
  onPeopleChanged,
}: {
  night: GameNight | null;
  onClose: () => void;
  onSaved: () => void;
  /** A removal happened (people list changed) — parent should refresh. */
  onPeopleChanged: () => void;
}) {
  const focusTitle = useFocusOnOpen('type');
  const [title, setTitle] = useState(night?.title ?? '');
  const [whenInput, setWhenInput] = useState(night ? epochToInput(night.startsAt) : '');
  // A 3-way single-select modeled as a radio group — "fixed date" (default),
  // "vote on a date", or "repeat weekly" are mutually exclusive by construction.
  const [dateMode, setDateMode] = useState<'fixed' | 'poll' | 'weekly'>('fixed');
  const pollMode = dateMode === 'poll';
  const repeatWeekly = dateMode === 'weekly';
  const [inviteOnly, setInviteOnly] = useState(night?.inviteOnly ?? false);
  const [optionInputs, setOptionInputs] = useState<string[]>(['', '']);
  const [format, setFormat] = useState(night?.format ?? '');
  const [venue, setVenue] = useState<NightVenue>(night?.venue ?? 'table');
  const [location, setLocation] = useState(night?.location ?? '');
  const [placeOptions, setPlaceOptions] = useState<string[]>([]);
  const [placeOpen, setPlaceOpen] = useState(false);
  const [placeHighlight, setPlaceHighlight] = useState(0);
  const placeWrapRef = useRef<HTMLDivElement>(null);
  const placeListboxId = useId();
  const placeInputId = useId();
  const guestLabelId = useId();
  const [notes, setNotes] = useState(night?.notes ?? '');
  const [friendsFetch, setFriendsFetch] = useState<
    { status: 'loading' } | { status: 'error' } | { status: 'ready'; friends: Friend[] }
  >({ status: 'loading' });
  const [invited, setInvited] = useState<Set<string>>(new Set());
  // The dialog holds a snapshot of the night; removals/blocks are tracked
  // locally so the list updates in place while the parent list refreshes
  // behind it.
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<string | null>(null);
  const [pendingBlock, setPendingBlock] = useState<{
    rsvpId: string;
    displayName: string;
    username: string;
  } | null>(null);
  const [blockedLocally, setBlockedLocally] = useState<Set<string>>(new Set());
  const [unblockedLocally, setUnblockedLocally] = useState<Set<string>>(new Set());
  // Named invite links (E208), held locally so minting/revoking updates the
  // list in place while the parent refreshes behind the dialog.
  const [guestInvites, setGuestInvites] = useState<GuestInvite[]>(night?.guestInvites ?? []);
  const [guestLabel, setGuestLabel] = useState('');
  const [minting, setMinting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [friendsFetchAttempt, setFriendsFetchAttempt] = useState(0);
  const retryFriendsFetch = () => {
    setFriendsFetch({ status: 'loading' });
    setFriendsFetchAttempt((n) => n + 1);
  };
  useEffect(() => {
    let cancelled = false;
    listFriends()
      .then((friends) => {
        if (!cancelled) setFriendsFetch({ status: 'ready', friends });
      })
      .catch(() => {
        // No friends list ≠ no dialog — link-sharing still works.
        if (!cancelled) setFriendsFetch({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [friendsFetchAttempt]);

  // Debounced place suggestions for the Where combobox. Best-effort only:
  // aborted/failed lookups leave the typed text standing as the location.
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      if (location.trim().length < 3) {
        setPlaceOptions([]);
        return;
      }
      searchPlaces(location, ctrl.signal)
        .then((opts) => {
          setPlaceOptions(opts);
          setPlaceHighlight(0);
        })
        .catch(() => {});
    }, 300);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [location]);

  // Close the suggestion list on outside taps (SetFilterPicker pattern).
  useEffect(() => {
    if (!placeOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (placeWrapRef.current && !placeWrapRef.current.contains(e.target as Node)) {
        setPlaceOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [placeOpen]);

  function pickPlace(label: string) {
    setLocation(label);
    setPlaceOpen(false);
    setPlaceOptions([]); // the refetch for the picked text repopulates silently
  }

  function onPlaceKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (!placeOpen || placeOptions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setPlaceHighlight((h) => Math.min(h + 1, placeOptions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setPlaceHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === 'Enter') {
      // Pick instead of submitting the dialog while the list is open.
      e.preventDefault();
      const pick = placeOptions[Math.min(placeHighlight, placeOptions.length - 1)];
      if (pick) pickPlace(pick);
    } else if (e.key === 'Escape') {
      // Close just the list — don't let the Modal's Esc handler dismiss the dialog.
      e.preventDefault();
      e.stopPropagation();
      setPlaceOpen(false);
    }
  }

  // Friends already invited or replied can't be re-invited (authed reply names
  // are usernames, so this matches the common case).
  const alreadyIn = new Set([
    ...(night?.awaiting ?? []),
    ...(night?.rsvps.map((r) => r.displayName) ?? []),
  ]);

  // Editable people list (host's view carries rsvp ids as removal handles).
  const people = night?.rsvps.filter((r) => r.id !== undefined && !removed.has(r.id)) ?? [];
  const awaitingLeft = night?.awaiting.filter((u) => !removed.has(`invite:${u}`)) ?? [];
  const blockedList = Array.from(
    new Set([...(night?.blocked.filter((u) => !unblockedLocally.has(u)) ?? []), ...blockedLocally])
  ).sort((a, b) => a.localeCompare(b));

  async function removeRsvp(rsvpId: string, displayName: string) {
    if (!night || removing) return;
    setRemoving(rsvpId);
    try {
      await removeGameNightRsvp(night.id, rsvpId);
      setRemoved((prev) => new Set(prev).add(rsvpId));
      toast.show({ message: `Removed ${displayName} from the night`, tone: 'success' });
      onPeopleChanged();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't remove them from the night. Try again."),
        tone: 'error',
      });
    } finally {
      setRemoving(null);
    }
  }

  async function blockRsvp(rsvpId: string, displayName: string, username: string) {
    if (!night || removing) return;
    setRemoving(rsvpId);
    try {
      await removeGameNightRsvp(night.id, rsvpId, { block: true });
      setRemoved((prev) => new Set(prev).add(rsvpId));
      setBlockedLocally((prev) => new Set(prev).add(username));
      toast.show({ message: `Removed and blocked ${displayName} from the night`, tone: 'success' });
      onPeopleChanged();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't block them. Try again."),
        tone: 'error',
      });
    } finally {
      setRemoving(null);
    }
  }

  async function unblockUser(username: string) {
    if (!night || removing) return;
    setRemoving(`unblock:${username}`);
    try {
      await unblockGameNightUser(night.id, username);
      setUnblockedLocally((prev) => new Set(prev).add(username));
      toast.show({ message: `${username} unblocked.` });
      onPeopleChanged();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't unblock them. Try again."),
        tone: 'error',
      });
    } finally {
      setRemoving(null);
    }
  }

  async function removeInvite(username: string) {
    if (!night || removing) return;
    setRemoving(`invite:${username}`);
    try {
      await removeGameNightInvite(night.id, username);
      setRemoved((prev) => new Set(prev).add(`invite:${username}`));
      toast.show({ message: `Removed the invite to ${username}`, tone: 'success' });
      onPeopleChanged();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't remove the invite. Try again."),
        tone: 'error',
      });
    } finally {
      setRemoving(null);
    }
  }

  async function addGuestInvite() {
    const label = guestLabel.trim();
    if (!night || minting || label === '') return;
    setMinting(true);
    try {
      const invite = await createGameNightGuestInvite(night.id, label);
      setGuestInvites((prev) => [...prev, { ...invite, weekly: night.series !== null }]);
      setGuestLabel('');
      await shareInviteLink(invite.url, label);
      onPeopleChanged();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't create the invite link. Try again."),
        tone: 'error',
      });
    } finally {
      setMinting(false);
    }
  }

  /**
   * Hand the link off however the device prefers — the OS share sheet covers
   * mail, SMS and every chat app in one tap, which is the whole delivery story
   * for someone without an account. Clipboard is the desktop fallback.
   */
  async function shareInviteLink(url: string, label: string) {
    const shareData = { title: `Game night invite for ${label}`, url };
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share(shareData);
        return;
      }
      const ok = await copyToClipboard(url);
      toast.show(
        ok
          ? { message: `Copied the invite link for ${label}`, tone: 'success' }
          : { message: `Couldn't copy the invite link for ${label}. Try again.`, tone: 'error' }
      );
    } catch (err) {
      // A dismissed share sheet rejects; that's a choice, not a failure.
      if (err instanceof DOMException && err.name === 'AbortError') return;
      toast.show({ message: "Couldn't share the link. Try again.", tone: 'error' });
    }
  }

  async function revokeGuestInvite(invite: GuestInvite) {
    if (!night || removing) return;
    setRemoving(`guest:${invite.id}`);
    try {
      await revokeGameNightGuestInvite(night.id, invite.id);
      setGuestInvites((prev) => prev.filter((g) => g.id !== invite.id));
      toast.show({ message: `${invite.label}'s link no longer works.` });
      onPeopleChanged();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't revoke the link. Try again."),
        tone: 'error',
      });
    } finally {
      setRemoving(null);
    }
  }

  function toggleInvite(id: string) {
    setInvited((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // While a night polls, its date belongs to the poll — edits leave it alone.
  const pollingEdit = night !== null && night.options.length > 0;
  const pollCreate = night === null && pollMode;

  async function save() {
    const trimmed = title.trim();
    if (trimmed.length === 0) {
      setFormError('Give the night a name.');
      return;
    }
    let startsAt: number | undefined;
    if (!pollingEdit && !pollCreate) {
      startsAt = whenInput ? new Date(whenInput).getTime() : NaN;
      if (!Number.isFinite(startsAt)) {
        setFormError('Pick a date and time.');
        return;
      }
    }
    let options: number[] | undefined;
    if (pollCreate) {
      const slots = optionInputs.map((v) => (v ? new Date(v).getTime() : NaN));
      if (slots.some((t) => !Number.isFinite(t))) {
        setFormError('Fill in every candidate time.');
        return;
      }
      if (new Set(slots).size !== slots.length) {
        setFormError('Candidate times must be different.');
        return;
      }
      options = slots;
    }
    setFormError(null);
    setSaving(true);
    try {
      const inviteIds = [...invited];
      if (night) {
        await updateGameNight(night.id, {
          title: trimmed,
          ...(pollingEdit ? {} : { startsAt }),
          location: location.trim(),
          notes: notes.trim(),
          format,
          venue,
          inviteOnly,
          addInviteUserIds: inviteIds,
        });
        toast.show({ message: 'Game night updated.' });
      } else {
        const created = await createGameNight({
          title: trimmed,
          ...(options ? { options } : { startsAt }),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          location: location.trim() || undefined,
          notes: notes.trim() || undefined,
          format: format || undefined,
          venue,
          inviteUserIds: inviteIds,
          inviteOnly,
          ...(repeatWeekly ? { repeatsWeekly: true } : {}),
        });
        // A weekly night copies its stable series link — the one to pin.
        const createdLabel = created.series ? 'Weekly night' : 'Game night';
        const createdUrl = created.series
          ? gameNightSeriesUrl(created.series.token)
          : gameNightUrl(created.token);
        const copied = await copyToClipboard(createdUrl);
        toast.show({
          message: `${createdLabel} created.${copied ? ' Link copied.' : " Couldn't copy the link."}`,
          tone: copied ? 'success' : 'warn',
        });
      }
      onSaved();
    } catch (err) {
      setFormError(userMessage(err, "Couldn't save the game night. Try again."));
      setSaving(false);
    }
  }

  return (
    <>
      <Modal onClose={onClose} labelledBy="game-night-dialog-title" dismissable={!saving}>
        <form
          className="game-night-dialog"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h2 id="game-night-dialog-title" className="game-night-dialog-title">
            {night ? 'Edit game night' : 'Plan a game night'}
          </h2>

          <Field label="Title" htmlFor="game-night-title">
            <input
              id="game-night-title"
              className="form-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={80}
              placeholder="Friday commander"
              autoFocus={focusTitle}
            />
          </Field>

          {night === null && (
            <>
              <Field label="Date">
                <SegmentedControl
                  ariaLabel="Date"
                  value={dateMode}
                  options={[
                    { value: 'fixed', label: 'Fixed date' },
                    { value: 'poll', label: 'Vote on a date' },
                    { value: 'weekly', label: 'Repeat weekly' },
                  ]}
                  onChange={setDateMode}
                />
              </Field>
              {repeatWeekly && (
                <p className="game-night-dialog-hint">One link always opens the next night.</p>
              )}
            </>
          )}
          {night !== null && night.series !== null && night.series.endedAt === null && (
            <p className="game-night-dialog-hint">Changes carry forward to future weeks.</p>
          )}

          {pollingEdit ? (
            <p className="game-night-dialog-hint">
              The date is being voted on. Lock one in from the night's card.
            </p>
          ) : pollCreate ? (
            <fieldset className="game-night-dialog-options">
              <legend>Times to vote on (2–5)</legend>
              {optionInputs.map((value, i) => (
                <div key={i} className="game-night-dialog-option-row">
                  <input
                    type="datetime-local"
                    className="form-input"
                    value={value}
                    aria-label={`Candidate time ${i + 1}`}
                    onChange={(e) =>
                      setOptionInputs(optionInputs.map((v, j) => (j === i ? e.target.value : v)))
                    }
                  />
                  {optionInputs.length > 2 && (
                    <Button
                      aria-label={`Remove candidate time ${i + 1}`}
                      onClick={() => setOptionInputs(optionInputs.filter((_, j) => j !== i))}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              ))}
              {optionInputs.length < 5 && (
                <Button
                  onClick={() => setOptionInputs([...optionInputs, ''])}
                  className="game-night-dialog-add-option"
                >
                  Add another time
                </Button>
              )}
            </fieldset>
          ) : (
            <Field label="When" htmlFor="game-night-when">
              <input
                id="game-night-when"
                className="form-input"
                type="datetime-local"
                value={whenInput}
                onChange={(e) => setWhenInput(e.target.value)}
              />
            </Field>
          )}

          {/* Where it's played decides what "Start game" does: one device
              tracking the table, or an online session everyone joins. */}
          <Field label="Where it's played">
            <ChoiceList
              ariaLabel="Where it's played"
              value={venue}
              options={NIGHT_VENUES.map((v) => ({ value: v.value, label: v.label, hint: v.hint }))}
              onChange={setVenue}
            />
          </Field>

          <Field label="Format (optional)">
            <SelectMenu
              ariaLabel="Format"
              value={format}
              placeholder="Undecided"
              options={FORMAT_OPTIONS.map((f) => ({ value: f.value, label: f.label }))}
              onChange={setFormat}
            />
          </Field>

          {/* Combobox (SetFilterPicker pattern): typed text ALWAYS stands as-is;
            suggestions are real places from the geocoder, shown exactly as
            returned — no browser substring filtering hiding fuzzy matches. */}
          <div className="game-night-place-field" ref={placeWrapRef}>
            <Field label="Where (optional)" htmlFor={placeInputId}>
              <input
                id={placeInputId}
                className="form-input"
                value={location}
                onChange={(e) => {
                  setLocation(e.target.value);
                  setPlaceOpen(true);
                }}
                onFocus={() => setPlaceOpen(true)}
                onKeyDown={onPlaceKeyDown}
                maxLength={120}
                placeholder="Sam's place"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={placeOpen && placeOptions.length > 0}
                aria-controls={placeListboxId}
                aria-activedescendant={
                  placeOpen && placeOptions.length > 0
                    ? `${placeListboxId}-option-${Math.min(placeHighlight, placeOptions.length - 1)}`
                    : undefined
                }
              />
              {placeOpen && placeOptions.length > 0 && (
                <ul
                  id={placeListboxId}
                  className="game-night-place-results"
                  role="listbox"
                  aria-label="Place suggestions"
                >
                  {placeOptions.map((p, i) => (
                    <li
                      key={p}
                      id={`${placeListboxId}-option-${i}`}
                      role="option"
                      aria-selected={i === placeHighlight}
                      className={`game-night-place-result${i === placeHighlight ? ' is-highlight' : ''}`}
                      onMouseEnter={() => setPlaceHighlight(i)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickPlace(p);
                      }}
                    >
                      {p}
                    </li>
                  ))}
                </ul>
              )}
            </Field>
          </div>

          <Field label="Notes (optional)" htmlFor="game-night-notes">
            <textarea
              id="game-night-notes"
              className="form-input"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder="Bracket 2 decks"
            />
          </Field>

          <SwitchRow
            label="Invite only"
            hint={
              inviteOnly
                ? 'Anyone with the link can see it. Only people you invite, or who already replied, can RSVP.'
                : undefined
            }
            checked={inviteOnly}
            onChange={setInviteOnly}
          />

          {night !== null && (people.length > 0 || awaitingLeft.length > 0) && (
            <fieldset className="game-night-dialog-people">
              <legend>Who's in</legend>
              <ul className="game-night-dialog-people-list">
                {people.map((r) => (
                  <li key={r.id}>
                    <span className="game-night-person-name">
                      {r.displayName}
                      {r.isHost ? ' (you)' : ''}
                    </span>
                    <span className="game-night-person-status">
                      {STATUS_LABELS.find((s) => s.status === r.status)?.label}
                    </span>
                    {!r.isHost && (
                      <div className="game-night-person-actions">
                        <Button
                          disabled={removing !== null || saving}
                          aria-label={`Remove ${r.displayName} from the night`}
                          onClick={() => void removeRsvp(r.id!, r.displayName)}
                        >
                          {removing === r.id ? 'Removing…' : 'Remove'}
                        </Button>
                        {r.username !== undefined && (
                          <Button
                            variant="danger"
                            disabled={removing !== null || saving}
                            aria-label={`Block ${r.displayName} from rejoining the night`}
                            onClick={() =>
                              setPendingBlock({
                                rsvpId: r.id!,
                                displayName: r.displayName,
                                username: r.username!,
                              })
                            }
                          >
                            Block
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
                {awaitingLeft.map((username) => (
                  <li key={`invite:${username}`}>
                    <span className="game-night-person-name">{username}</span>
                    <span className="game-night-person-status">Invited · hasn't replied</span>
                    <Button
                      disabled={removing !== null || saving}
                      aria-label={`Remove the invite to ${username}`}
                      onClick={() => void removeInvite(username)}
                    >
                      {removing === `invite:${username}` ? 'Removing…' : 'Remove'}
                    </Button>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}

          {night !== null && (
            <fieldset className="game-night-dialog-people">
              <legend>Invite someone without an account</legend>
              <p className="game-night-dialog-hint">
                {night.series !== null
                  ? 'Each person gets their own link, valid every week. No signup, and it works on invite-only nights.'
                  : 'Each person gets their own link. No signup, and it works on invite-only nights.'}
              </p>
              <div className="game-night-guest-invite-add">
                <Field label="Who's it for?" htmlFor={guestLabelId}>
                  <input
                    id={guestLabelId}
                    className="form-input"
                    type="text"
                    value={guestLabel}
                    maxLength={40}
                    placeholder="Dave"
                    disabled={minting || saving}
                    onChange={(e) => setGuestLabel(e.target.value)}
                    enterKeyHint="done"
                    onKeyDown={(e) => {
                      // Enter here mints the link; it must not submit the dialog.
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void addGuestInvite();
                      }
                    }}
                  />
                </Field>
                <Button
                  disabled={minting || saving || guestLabel.trim() === ''}
                  onClick={() => void addGuestInvite()}
                >
                  {minting ? 'Creating…' : 'Create link'}
                </Button>
              </div>
              {guestInvites.length > 0 && (
                <ul className="game-night-dialog-people-list">
                  {guestInvites.map((invite) => (
                    <li key={`guest:${invite.id}`}>
                      <span className="game-night-person-name">{invite.label}</span>
                      <span className="game-night-person-status">
                        {invite.weekly ? 'Invite link · every week' : 'Invite link'}
                      </span>
                      <div className="game-night-person-actions">
                        <Button
                          disabled={removing !== null || saving}
                          aria-label={`Share ${invite.label}'s invite link`}
                          onClick={() => void shareInviteLink(invite.url, invite.label)}
                        >
                          Share
                        </Button>
                        <Button
                          variant="danger"
                          disabled={removing !== null || saving}
                          aria-label={`Revoke ${invite.label}'s invite link`}
                          onClick={() => void revokeGuestInvite(invite)}
                        >
                          {removing === `guest:${invite.id}` ? 'Revoking…' : 'Revoke'}
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
          )}

          {night !== null && blockedList.length > 0 && (
            <fieldset className="game-night-dialog-people">
              <legend>Blocked</legend>
              <ul className="game-night-dialog-people-list">
                {blockedList.map((username) => (
                  <li key={`blocked:${username}`}>
                    <span className="game-night-person-name">{username}</span>
                    <span className="game-night-person-status">Can't rejoin from the link</span>
                    <Button
                      disabled={removing !== null || saving}
                      aria-label={`Unblock ${username}`}
                      onClick={() => void unblockUser(username)}
                    >
                      {removing === `unblock:${username}` ? 'Unblocking…' : 'Unblock'}
                    </Button>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}

          <fieldset className="game-night-dialog-invites">
            <legend>Invite friends</legend>
            {friendsFetch.status === 'loading' ? (
              <p className="game-night-dialog-hint">Loading friends…</p>
            ) : friendsFetch.status === 'error' ? (
              <LoadError
                message="Couldn't load your friends list. Share the link instead, no account needed."
                onRetry={retryFriendsFetch}
              />
            ) : friendsFetch.friends.length === 0 ? (
              <p className="game-night-dialog-hint">No friends yet. Share the link instead.</p>
            ) : (
              <ul className="game-night-dialog-friend-list">
                {friendsFetch.friends.map((f) => {
                  const already = alreadyIn.has(f.username);
                  return (
                    <li key={f.id}>
                      <label className={already ? 'is-disabled' : undefined}>
                        <input
                          type="checkbox"
                          checked={already || invited.has(f.id)}
                          disabled={already || saving}
                          onChange={() => toggleInvite(f.id)}
                        />
                        <span className="game-night-person-name">{f.username}</span>
                        {already && <span className="game-night-dialog-hint">already invited</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          {formError && (
            <p className="game-night-form-error" role="alert">
              {formError}
            </p>
          )}

          <div className="game-night-dialog-actions">
            <Button onClick={onClose} disabled={saving}>
              Close
            </Button>
            <Button variant="primary" type="submit" disabled={saving}>
              {saving
                ? 'Saving…'
                : night
                  ? 'Save changes'
                  : pollMode
                    ? 'Start the vote'
                    : repeatWeekly
                      ? 'Start weekly night'
                      : 'Create night'}
            </Button>
          </div>
        </form>
      </Modal>
      {pendingBlock && (
        <ConfirmDialog
          title={`Block ${pendingBlock.displayName}?`}
          body="They're removed from the night and can't rejoin from the link. You can unblock them here later."
          confirmLabel="Remove & block"
          danger
          onConfirm={() => {
            const { rsvpId, displayName, username } = pendingBlock;
            setPendingBlock(null);
            void blockRsvp(rsvpId, displayName, username);
          }}
          onCancel={() => setPendingBlock(null)}
        />
      )}
    </>
  );
}
