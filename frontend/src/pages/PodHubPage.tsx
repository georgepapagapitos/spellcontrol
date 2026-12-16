import '@/styles/deck-builder-analysis.css';
import '@/styles/social-shared.css';
import './PodHubPage.css';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BackLink } from '@/components/app-shell/BackLink';
import { OverflowMenu } from '@/components/overlays/OverflowMenu';
import { Layers, Pencil } from 'lucide-react';
import { useAuth } from '../store/auth';
import { toast } from '../store/toasts';
import { Modal } from '@/components/overlays/Modal';
import { ConfirmDialog } from '@/components/overlays/ConfirmDialog';
import { StackedBar } from '../components/shared/MeterBar';
import { EmptyState } from '../components/shared/EmptyState';
import { UserAvatar } from '@/components/profile/UserAvatar';
import { Chip } from '../components/shared/Chip';
import { gameFormatLabel } from '@/lib/play/game-formats';
import { winnerOf } from '@/lib/play/winners';
import { useAnimatedNumber } from '@/lib/util/use-animated-number';
import { listFriends, type Friend } from '@/lib/social/friends-client';
import { getFriendShares, type FriendShareRow } from '@/lib/social/share-client';
import {
  acceptPodInvite,
  declinePodInvite,
  deletePod,
  fetchPodGames,
  POD_GAMES_CAP,
  fetchPodLeaderboard,
  getPod,
  invitePodMembers,
  leavePod,
  removePodMember,
  renamePod,
  PodNotFoundError,
  type PodDetail,
  type PodGameResult,
  type PodMember,
  type PodStanding,
  type PodRecords,
} from '@/lib/social/pods-client';

import { userMessage } from '@/lib/util/user-error';
import { Button } from '@/components/shared/Button';
import { InlineRename } from '@/components/shared/InlineRename';
import { Surface } from '@/components/shared/Surface';
import { PodRule0Notes } from '@/components/social/PodRule0Notes';
import { SectionHeader } from '@/components/shared/SectionHeader';
import { YearRecap } from '@/components/play/YearRecap';
import type { RecapGame } from '@/lib/play/year-recap';
import { NotFoundState } from '@/components/shared/NotFoundState';
import { LoadError } from '@/components/shared/LoadError';
const POD_NAME_MAX = 60;

type GamesFetch =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; games: PodGameResult[] };

type LeaderboardFetch =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; standings: PodStanding[]; records: PodRecords };

/** "What the pod plays" per-member resolution — a mutual friend's fetched
 *  deck shares (never fetched at all for a non-friend, per the spec's "zero
 *  new backend calls beyond one getFriendShares per mutual friend" rule). */
type MemberDecks =
  { kind: 'not-friend' } | { kind: 'loading' } | { kind: 'ready'; shares: FriendShareRow[] };

/* Its own component (not inlined in the .map()) so the legacy
   useAnimatedNumber calls below stay one-hook-per-instance. Only the played/
   wins integers tween — the win-rate percentage and the StackedBar's
   underlying values are derived/bands, which STYLE_GUIDE "Live values" says
   never count up. */
function PodLeaderboardRow({ standing }: { standing: PodStanding }) {
  const played = useAnimatedNumber(standing.played);
  const wins = useAnimatedNumber(standing.wins);
  return (
    <tr>
      <td>{standing.username}</td>
      <td>{played.display}</td>
      <td>{wins.display}</td>
      <td className="pod-hub-winrate-cell">
        <StackedBar
          className="pod-hub-winrate-bar"
          segments={[
            { key: 'w', value: standing.wins, color: 'var(--success)' },
            { key: 'l', value: standing.played - standing.wins, color: 'var(--err-text)' },
          ]}
          max={standing.played}
        />
        <span>{standing.played > 0 ? `${Math.round(standing.winRate * 100)}%` : '—'}</span>
      </td>
      {/* Not tweened: a mean isn't a counter, and "—" means no rated games
          yet — never render it as a 0th-place finish. */}
      <td>{standing.avgPlacement != null ? standing.avgPlacement.toFixed(1) : '—'}</td>
    </tr>
  );
}

/**
 * The pod's superlatives, as a one-line strip under the standings rather than
 * three more columns on a table that already scrolls at phone width. Renders
 * nothing at all when the pod has earned no records — an insight surface never
 * displaces content to show an empty state.
 */
function PodRecordsStrip({ records }: { records: PodRecords }) {
  const { firstBlood, mostKos, onThePlay, archenemy } = records;
  if (!firstBlood && !mostKos && !onThePlay && !archenemy) return null;
  return (
    <ul className="pod-hub-records" aria-label="Pod records">
      {firstBlood && (
        <li>
          <span className="pod-hub-record-label">First blood</span>
          <span className="pod-hub-record-value">
            {firstBlood.username} <b>{Math.round(firstBlood.rate * 100)}%</b>
          </span>
        </li>
      )}
      {mostKos && (
        <li>
          <span className="pod-hub-record-label">Most KOs</span>
          <span className="pod-hub-record-value">
            {mostKos.username} <b>{mostKos.kos}</b>
          </span>
        </li>
      )}
      {onThePlay && (
        <li>
          <span className="pod-hub-record-label">On the play</span>
          {/* Both numbers shown, not just the rate: "3 of 4" is honest about
              the sample in a way a bare 75% isn't. */}
          <span className="pod-hub-record-value">
            {onThePlay.username}{' '}
            <b>
              {onThePlay.wins}/{onThePlay.starts}
            </b>
          </span>
        </li>
      )}
      {archenemy && (
        <li>
          <span className="pod-hub-record-label">Archenemy</span>
          <span className="pod-hub-record-value">
            {archenemy.killerName} → {archenemy.victimName} <b>×{archenemy.kos}</b>
          </span>
        </li>
      )}
    </ul>
  );
}

export function PodHubPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const currentUserId = useAuth((s) => s.user?.id ?? null);

  const [pod, setPod] = useState<PodDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [inviteRespondBusy, setInviteRespondBusy] = useState(false);

  const [renaming, setRenaming] = useState(false);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<PodMember | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);

  const [gamesFetch, setGamesFetch] = useState<GamesFetch>({ status: 'loading' });
  const [leaderboardFetch, setLeaderboardFetch] = useState<LeaderboardFetch>({ status: 'loading' });
  const recapGames = useMemo<RecapGame[]>(
    () =>
      gamesFetch.status === 'ready'
        ? gamesFetch.games.map((g) => ({
            id: g.sessionId,
            format: g.format,
            endedAt: g.endedAt,
            durationMs: g.durationMs,
            winnerSeat: g.winnerSeat,
            seats: g.participants.map((p) => ({
              seat: p.seat,
              name: p.name,
              deckId: p.deckId,
              deckName: p.deckName,
            })),
          }))
        : [],
    [gamesFetch]
  );

  const [friends, setFriends] = useState<Friend[] | null>(null);
  // Only ever holds RESOLVED per-member deck shares — the 'loading' and
  // 'not-friend' states are derived at render time (see memberDeckState)
  // rather than seeded via a synchronous setState in an effect.
  const [memberDecks, setMemberDecks] = useState<Record<string, FriendShareRow[]>>({});

  // All state-setting happens inside the promise callbacks (never
  // synchronously in the function body) so calling this from an effect never
  // triggers cascading synchronous renders — mirrors FriendHubPage.tsx's own
  // fetch effects.
  const loadPod = useCallback(() => {
    if (!id) return;
    getPod(id)
      .then((p) => {
        setNotFound(false);
        setLoadError(null);
        setPod(p);
      })
      .catch((err: unknown) => {
        if (err instanceof PodNotFoundError) setNotFound(true);
        else setLoadError(userMessage(err, "Couldn't load this pod. Check your connection."));
      });
  }, [id]);

  useEffect(() => {
    loadPod();
  }, [loadPod]);

  // The roster is fetched once on mount, so an invite accepted on the other
  // person's phone left the owner's open hub reading "Invited" through a
  // focus nudge (playtest batch 9). Same window-focus cadence as /trades.
  useEffect(() => {
    window.addEventListener('focus', loadPod);
    return () => window.removeEventListener('focus', loadPod);
  }, [loadPod]);

  const isMember = pod?.myStatus === 'member';

  const loadGames = useCallback(() => {
    if (!id) return;
    fetchPodGames(id)
      .then((games) => setGamesFetch({ status: 'ready', games }))
      .catch((err: unknown) => {
        setGamesFetch({
          status: 'error',
          message: userMessage(err, "Couldn't load the pod's game history."),
        });
      });
  }, [id]);

  const loadLeaderboard = useCallback(() => {
    if (!id) return;
    fetchPodLeaderboard(id)
      .then(({ standings, records }) =>
        setLeaderboardFetch({ status: 'ready', standings, records })
      )
      .catch((err: unknown) => {
        setLeaderboardFetch({
          status: 'error',
          message: userMessage(err, "Couldn't load the leaderboard."),
        });
      });
  }, [id]);

  useEffect(() => {
    if (isMember) {
      loadGames();
      loadLeaderboard();
    }
  }, [isMember, loadGames, loadLeaderboard]);

  useEffect(() => {
    if (!isMember) return;
    let cancelled = false;
    listFriends()
      .then((f) => {
        if (!cancelled) setFriends(f);
      })
      .catch(() => {
        if (!cancelled) setFriends([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isMember]);

  // Every OTHER active member of the pod — "what the pod plays" never shows a
  // row for the viewer's own membership (nothing to friend-gate about your
  // own decks).
  const otherMembers = useMemo(
    () =>
      pod ? pod.members.filter((m) => m.status === 'member' && m.userId !== currentUserId) : [],
    [pod, currentUserId]
  );

  const friendIds = useMemo(() => new Set((friends ?? []).map((f) => f.id)), [friends]);

  useEffect(() => {
    const mutual = otherMembers.filter((m) => friendIds.has(m.userId));
    if (mutual.length === 0) return;
    let cancelled = false;
    Promise.allSettled(mutual.map((m) => getFriendShares(m.userId))).then((results) => {
      if (cancelled) return;
      setMemberDecks((prev) => {
        const next = { ...prev };
        mutual.forEach((m, i) => {
          const r = results[i];
          // A fetch failure folds into "no decks shared yet" rather than a
          // 4th visible state — see the section's Risks note (v1 tradeoff).
          next[m.userId] =
            r.status === 'fulfilled' ? r.value.shares.filter((s) => s.kind === 'deck') : [];
        });
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [otherMembers, friendIds]);

  /** Render-time resolution for one member's "what the pod plays" row —
   *  'loading' while the friends list or that member's own fetch is still in
   *  flight, 'not-friend' once we know they aren't a mutual friend (no fetch
   *  ever fires for them), else the resolved (possibly empty) deck shares. */
  function memberDeckState(userId: string): MemberDecks {
    const resolved = memberDecks[userId];
    if (resolved !== undefined) return { kind: 'ready', shares: resolved };
    if (friends === null) return { kind: 'loading' };
    return friendIds.has(userId) ? { kind: 'loading' } : { kind: 'not-friend' };
  }

  async function handleAcceptInvite() {
    if (!pod) return;
    setInviteRespondBusy(true);
    try {
      await acceptPodInvite(pod.id);
      toast.show({ message: `You joined ${pod.name}.`, tone: 'success' });
      loadPod();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't accept the invite. Try again."),
        tone: 'error',
      });
    } finally {
      setInviteRespondBusy(false);
    }
  }

  async function handleDeclineInvite() {
    if (!pod) return;
    setInviteRespondBusy(true);
    try {
      await declinePodInvite(pod.id);
      toast.show({ message: `Declined the invite to ${pod.name}.`, tone: 'info' });
      navigate('/pods');
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't decline the invite. Try again."),
        tone: 'error',
      });
      setInviteRespondBusy(false);
    }
  }

  async function commitRename(name: string) {
    try {
      const newName = await renamePod(pod!.id, name);
      setPod((prev) => (prev ? { ...prev, name: newName } : prev));
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't rename the pod. Try again."),
        tone: 'error',
      });
      throw err;
    }
  }

  async function handleRemoveMember() {
    if (!pod || !removeTarget) return;
    setRemoveBusy(true);
    try {
      await removePodMember(pod.id, removeTarget.userId);
      toast.show({ message: `Removed ${removeTarget.username} from ${pod.name}`, tone: 'success' });
      setRemoveTarget(null);
      loadPod();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't remove that member. Try again."),
        tone: 'error',
      });
    } finally {
      setRemoveBusy(false);
    }
  }

  async function handleDeletePod() {
    if (!pod) return;
    setDeleteBusy(true);
    try {
      await deletePod(pod.id);
      toast.show({ message: `Deleted ${pod.name}`, tone: 'success' });
      navigate('/pods');
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't delete the pod. Try again."),
        tone: 'error',
      });
      setDeleteBusy(false);
      setDeleteConfirmOpen(false);
    }
  }

  // A member's only exit. The API (DELETE …/members/me) and its client
  // (leavePod) existed from the start; no surface ever called them, so a
  // member stayed in a pod until the owner removed them (playtest batch 9).
  async function handleLeavePod() {
    if (!pod) return;
    setLeaveBusy(true);
    try {
      await leavePod(pod.id);
      toast.show({ message: `You left ${pod.name}.`, tone: 'info' });
      navigate('/pods');
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't leave the pod. Try again."),
        tone: 'error',
      });
      setLeaveBusy(false);
      setLeaveConfirmOpen(false);
    }
  }

  function handleInvited(count: number) {
    setInviteOpen(false);
    toast.show({
      message: `Invited ${count} ${count === 1 ? 'person' : 'people'}.`,
      tone: 'success',
    });
    loadPod();
  }

  // ── Not-found / error / loading ─────────────────────────────────────────
  if (notFound) {
    return (
      <div className="pod-hub">
        <NotFoundState
          title="Pod not found"
          hint="It was deleted, or you don't have access to it."
          action={{ label: 'Go to Pods', to: '/pods' }}
        />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="pod-hub">
        <BackLink to="/pods" label="Pods" />
        <LoadError
          message={loadError}
          onRetry={() => {
            // Clear the strip so the page's loader shows while it asks again.
            setLoadError(null);
            loadPod();
          }}
        />
      </div>
    );
  }

  if (!pod) {
    return (
      <div className="pod-hub">
        <BackLink to="/pods" label="Pods" />
        <div className="pod-hub-skeleton" role="status" aria-label="Loading" aria-busy="true">
          <span className="pod-hub-skeleton-bar is-title" />
          <span className="pod-hub-skeleton-bar" />
          <span className="pod-hub-skeleton-bar" />
          <span className="pod-hub-skeleton-bar" />
        </div>
      </div>
    );
  }

  const isOwner = currentUserId != null && pod.ownerUserId === currentUserId;
  const activeMembers = pod.members.filter((m) => m.status === 'member');
  const invitedMembers = pod.members.filter((m) => m.status === 'invited');
  const existingMemberIds = new Set(pod.members.map((m) => m.userId));

  return (
    <div className="pod-hub">
      <BackLink to="/pods" label="Pods" />

      <header className="pod-hub-header">
        <h1 className="pod-hub-name">
          {isOwner ? (
            // renameLabel carries the pod's own name (not a bare "Rename
            // pod") so a screen-reader user tabbing straight to this button
            // hears which pod, not just the verb — it's the only control on
            // the page named "Rename".
            <InlineRename
              value={pod.name}
              onCommit={commitRename}
              editing={renaming}
              onEditingChange={setRenaming}
              label="Pod name"
              renameLabel={`Rename ${pod.name}`}
              maxLength={POD_NAME_MAX}
              className="pod-hub-name-btn"
              icon={<Pencil width={14} height={14} strokeWidth={1.8} aria-hidden />}
            />
          ) : (
            pod.name
          )}
        </h1>
        {isOwner && (
          <div className="pod-hub-header-actions">
            <Button onClick={() => setInviteOpen(true)}>Invite more people</Button>
            <OverflowMenu
              ariaLabel={`Manage ${pod.name}`}
              items={[
                { label: 'Delete pod', onClick: () => setDeleteConfirmOpen(true), danger: true },
              ]}
            />
          </div>
        )}
        {isMember && !isOwner && (
          <div className="pod-hub-header-actions">
            <OverflowMenu
              ariaLabel={`Options for ${pod.name}`}
              items={[
                { label: 'Leave pod', onClick: () => setLeaveConfirmOpen(true), danger: true },
              ]}
            />
          </div>
        )}
      </header>

      {pod.myStatus === 'invited' && (
        <div className="pod-hub-invite-banner" role="status">
          <p className="pod-hub-invite-banner-text">You've been invited to this pod.</p>
          <div className="pod-hub-invite-banner-actions">
            <Button
              variant="primary"
              onClick={() => void handleAcceptInvite()}
              disabled={inviteRespondBusy}
            >
              {inviteRespondBusy ? 'Accepting…' : 'Accept'}
            </Button>
            <Button onClick={() => void handleDeclineInvite()} disabled={inviteRespondBusy}>
              Decline
            </Button>
          </div>
        </div>
      )}

      <section className="pod-hub-section" aria-label="Pod roster">
        <SectionHeader title="Members" titleClassName="pod-hub-section-head" variant="overline" />
        <ul className="list-stack list-stack--tight pod-hub-roster">
          {activeMembers.map((m) => (
            <li key={m.userId} className="pod-hub-roster-row">
              <UserAvatar name={m.username} size={28} />
              <span className="pod-hub-roster-name">{m.username}</span>
              {m.userId === pod.ownerUserId && (
                <Chip className="pod-hub-roster-owner-tag" tone="neutral">
                  Owner
                </Chip>
              )}
              {isOwner && m.userId !== pod.ownerUserId && (
                <Button
                  placement="row"
                  variant="danger"
                  onClick={() => setRemoveTarget(m)}
                  aria-label={`Remove ${m.username} from pod`}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>

        {invitedMembers.length > 0 && (
          <>
            <SectionHeader
              title="Invited"
              titleClassName="pod-hub-section-head"
              variant="overline"
            />
            <ul className="list-stack list-stack--tight pod-hub-roster">
              {invitedMembers.map((m) => (
                <li key={m.userId} className="pod-hub-roster-row">
                  <UserAvatar name={m.username} size={28} />
                  <span className="pod-hub-roster-name">{m.username}</span>
                  <span className="pod-hub-roster-pending">Invited</span>
                  {isOwner && (
                    <Button
                      placement="row"
                      variant="danger"
                      onClick={() => setRemoveTarget(m)}
                      aria-label={`Remove ${m.username} from pod`}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {isMember && (
        <>
          <div className="deck-stats-pair pod-hub-stats-pair">
            <Surface as="div" variant="framed" className="deck-stats-panel">
              <h2 className="deck-stats-panel-title">Shared history</h2>
              {gamesFetch.status === 'loading' ? (
                <div
                  className="pod-hub-table-skeleton"
                  role="status"
                  aria-label="Loading"
                  aria-busy="true"
                />
              ) : gamesFetch.status === 'error' ? (
                <LoadError
                  message={gamesFetch.message}
                  onRetry={() => {
                    setGamesFetch({ status: 'loading' });
                    loadGames();
                  }}
                />
              ) : gamesFetch.games.length === 0 ? (
                <EmptyState
                  compact
                  as="div"
                  className="pod-hub-stats-empty pod-hub-stats-empty-cta"
                >
                  <p>No games yet.</p>
                  <Button variant="primary" to="/play/nights">
                    Plan a game night
                  </Button>
                </EmptyState>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="play-records-table">
                    <thead>
                      <tr>
                        <th scope="col">Date</th>
                        <th scope="col">Format</th>
                        <th scope="col">Players</th>
                        <th scope="col">Winner</th>
                      </tr>
                    </thead>
                    <tbody>
                      {gamesFetch.games.map((g) => {
                        const winner = winnerOf({ ...g, players: g.participants });
                        const names = g.participants.map((p) => p.name).join(', ');
                        return (
                          <tr key={g.sessionId}>
                            <td>{new Date(g.endedAt).toLocaleDateString()}</td>
                            <td>{gameFormatLabel(g.format) ?? g.format}</td>
                            <td className="pod-hub-players-cell" title={names}>
                              {names}
                            </td>
                            <td>{winner ? winner.name : '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Surface>

            <Surface as="div" variant="framed" className="deck-stats-panel">
              <h2 className="deck-stats-panel-title">Leaderboard</h2>
              {leaderboardFetch.status === 'loading' ? (
                <div
                  className="pod-hub-table-skeleton"
                  role="status"
                  aria-label="Loading"
                  aria-busy="true"
                />
              ) : leaderboardFetch.status === 'error' ? (
                <LoadError
                  message={leaderboardFetch.message}
                  onRetry={() => {
                    setLeaderboardFetch({ status: 'loading' });
                    loadLeaderboard();
                  }}
                />
              ) : leaderboardFetch.standings.length === 0 ? (
                <EmptyState compact className="pod-hub-stats-empty">
                  No standings yet.
                </EmptyState>
              ) : (
                <>
                  <div style={{ overflowX: 'auto' }}>
                    <table className="play-records-table">
                      <thead>
                        <tr>
                          <th scope="col">Member</th>
                          <th scope="col">Played</th>
                          <th scope="col">W</th>
                          <th scope="col">Win%</th>
                          <th scope="col">Avg place</th>
                        </tr>
                      </thead>
                      <tbody>
                        {leaderboardFetch.standings.map((s) => (
                          <PodLeaderboardRow key={s.userId} standing={s} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <PodRecordsStrip records={leaderboardFetch.records} />
                </>
              )}
            </Surface>
          </div>

          {gamesFetch.status === 'loading' ? (
            <div
              className="pod-hub-table-skeleton"
              role="status"
              aria-label="Loading the year in review"
              aria-busy="true"
            />
          ) : gamesFetch.status === 'ready' ? (
            <YearRecap
              games={recapGames}
              capNote={
                gamesFetch.games.length >= POD_GAMES_CAP
                  ? `Counts the pod's ${POD_GAMES_CAP} most recent games.`
                  : undefined
              }
            />
          ) : null}

          <PodRule0Notes podId={pod.id} />

          {otherMembers.length > 0 && (
            <section className="pod-hub-section" aria-label="What the pod plays">
              <SectionHeader
                title="What the pod plays"
                titleClassName="pod-hub-section-head"
                variant="overline"
              />
              <ul className="list-stack pod-hub-wtpp-list">
                {otherMembers.map((m) => {
                  const state = memberDeckState(m.userId);
                  return (
                    <li key={m.userId} className="pod-hub-wtpp-row">
                      <span className="pod-hub-wtpp-name">{m.username}</span>
                      {state.kind === 'loading' ? (
                        <span className="pod-hub-wtpp-status">Checking…</span>
                      ) : state.kind === 'not-friend' ? (
                        <span className="pod-hub-wtpp-status">Friend them to see decks</span>
                      ) : state.shares.length === 0 ? (
                        <span className="pod-hub-wtpp-status">No decks shared yet</span>
                      ) : (
                        <>
                          <span className="pod-hub-wtpp-status">
                            {state.shares.length} {state.shares.length === 1 ? 'deck' : 'decks'}
                          </span>
                          <ul className="pod-hub-wtpp-decks">
                            {state.shares.map((s) => (
                              <li key={s.token} className="pod-hub-wtpp-deck-row">
                                <Layers width={14} height={14} strokeWidth={1.8} aria-hidden />
                                <span className="pod-hub-wtpp-deck-name" title={s.label}>
                                  {s.label}
                                </span>
                                <Link
                                  to={`/s/${s.token}`}
                                  className="pod-hub-wtpp-deck-open"
                                  aria-label={`View ${s.label}`}
                                >
                                  View
                                </Link>
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}

      {inviteOpen && (
        <InviteMembersDialog
          podId={pod.id}
          existingIds={existingMemberIds}
          onClose={() => setInviteOpen(false)}
          onInvited={handleInvited}
        />
      )}

      {removeTarget && (
        <ConfirmDialog
          title={`Remove ${removeTarget.username} from ${pod.name}?`}
          body={
            removeTarget.status === 'invited'
              ? "Withdraws the invite, so they can't join."
              : "They'll lose access to the pod immediately."
          }
          confirmLabel={removeBusy ? 'Removing…' : 'Remove'}
          danger
          onConfirm={() => void handleRemoveMember()}
          onCancel={() => setRemoveTarget(null)}
        />
      )}

      {deleteConfirmOpen && (
        <ConfirmDialog
          title={`Delete "${pod.name}"?`}
          body="Removes the pod for everyone in it. This can't be undone."
          confirmLabel={deleteBusy ? 'Deleting…' : 'Delete'}
          danger
          onConfirm={() => void handleDeletePod()}
          onCancel={() => setDeleteConfirmOpen(false)}
        />
      )}

      {leaveConfirmOpen && (
        <ConfirmDialog
          title={`Leave "${pod.name}"?`}
          body="You'll drop off its roster and leaderboard. The owner can invite you back."
          confirmLabel={leaveBusy ? 'Leaving…' : 'Leave'}
          danger
          onConfirm={() => void handleLeavePod()}
          onCancel={() => setLeaveConfirmOpen(false)}
        />
      )}
    </div>
  );
}

function InviteMembersDialog({
  podId,
  existingIds,
  onClose,
  onInvited,
}: {
  podId: string;
  existingIds: Set<string>;
  onClose: () => void;
  onInvited: (count: number) => void;
}) {
  const titleId = useId();
  const [friendsFetch, setFriendsFetch] = useState<
    { status: 'loading' } | { status: 'error' } | { status: 'ready'; friends: Friend[] }
  >({ status: 'loading' });
  const [checked, setChecked] = useState<Set<string>>(new Set());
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
        if (!cancelled) setFriendsFetch({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [friendsFetchAttempt]);

  // Friends already on the roster (member or still-invited) aren't candidates
  // — re-inviting them is a no-op the owner shouldn't have to think about.
  const candidates = useMemo(
    () =>
      friendsFetch.status === 'ready'
        ? friendsFetch.friends.filter((f) => !existingIds.has(f.id))
        : [],
    [friendsFetch, existingIds]
  );

  function toggleFriend(id: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function save() {
    if (checked.size === 0) {
      setFormError('Pick at least one friend to invite.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const result = await invitePodMembers(podId, Array.from(checked));
      onInvited(result.invited.length);
    } catch (err) {
      setFormError(userMessage(err, "Couldn't send invites. Try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} labelledBy={titleId} dismissable={!saving}>
      <form
        className="pod-hub-invite-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id={titleId} className="pod-hub-invite-dialog-title">
          Invite more people
        </h2>

        <fieldset className="pod-hub-invite-fieldset">
          <legend>Friends</legend>
          {friendsFetch.status === 'loading' ? (
            <p className="pod-hub-invite-hint">Loading friends…</p>
          ) : friendsFetch.status === 'error' ? (
            <LoadError message="Couldn't load your friends list." onRetry={retryFriendsFetch} />
          ) : candidates.length === 0 ? (
            <p className="pod-hub-invite-hint">
              {friendsFetch.friends.length === 0
                ? "You don't have any friends yet."
                : "Everyone you're friends with is already in this pod."}
            </p>
          ) : (
            <ul className="pod-hub-invite-list">
              {candidates.map((f) => (
                <li key={f.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked.has(f.id)}
                      disabled={saving}
                      onChange={() => toggleFriend(f.id)}
                    />
                    <span>{f.username}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>

        {formError && (
          <p className="pod-hub-form-error" role="alert">
            {formError}
          </p>
        )}

        <div className="pod-hub-invite-actions">
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={saving}>
            {saving ? 'Inviting…' : 'Invite'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
