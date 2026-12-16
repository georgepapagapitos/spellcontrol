import { Fragment, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { StackedBar } from '../shared/MeterBar';
import { Button } from '../shared/Button';
import { LoadError } from '../shared/LoadError';
import { formatIdentity } from '@/lib/social/display-name';
import { H2HSummary } from './H2HSummary';
import {
  fetchLeaderboard,
  fetchH2H,
  type LeaderboardEntry,
  type H2HResponse,
} from '@/lib/play/game-results-client';
import '@/styles/social-shared.css';
import './FriendsLeaderboard.css';

import { userMessage } from '@/lib/util/user-error';
/**
 * Server-authoritative "Friends leaderboard": W/L over every game you and a
 * friend both sat in — at the table or online, one record per game —
 * expandable to a head-to-head detail. Social data is fetched online (not via
 * the local-first sync queue), refreshed on tab focus.
 */
export function FriendsLeaderboard() {
  const [entries, setEntries] = useState<LeaderboardEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchLeaderboard()
      .then((rows) => {
        setEntries(rows);
        setError(null);
      })
      .catch((e: unknown) =>
        setError(userMessage(e, "Couldn't load the leaderboard. Try again in a moment."))
      );
  }, []);

  useEffect(() => {
    load();
    const onFocus = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onFocus);
    return () => document.removeEventListener('visibilitychange', onFocus);
  }, [load]);

  if (error) {
    return (
      <section className="play-records">
        <h2 className="play-records-title">Friends leaderboard</h2>
        <LoadError
          message="Couldn't load friend records."
          onRetry={() => {
            // The skeleton while the retry runs, never the strip beside it.
            setError(null);
            setEntries(null);
            load();
          }}
        />
      </section>
    );
  }

  if (entries === null) {
    return (
      <section className="play-records">
        <h2 className="play-records-title">Friends leaderboard</h2>
        <div className="leaderboard-skeleton" role="status" aria-label="Loading" aria-busy="true" />
      </section>
    );
  }

  if (entries.length === 0) {
    return (
      <section className="play-records">
        <h2 className="play-records-title">Friends leaderboard</h2>
        <p className="leaderboard-empty">
          Seat a friend at your table, or play online together, to see head-to-head records.{' '}
          <Link to="/friends">Add friends</Link>.
        </p>
      </section>
    );
  }

  return (
    <section className="play-records">
      <h2 className="play-records-title">Friends leaderboard</h2>
      <table className="play-records-table">
        <thead>
          <tr>
            <th scope="col">Friend</th>
            <th scope="col">Played</th>
            <th scope="col">You</th>
            <th scope="col">Them</th>
            <th scope="col">W/L</th>
            <th scope="col">Last played</th>
            <th scope="col" aria-label="Expand" />
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => {
            const isOpen = expanded === e.friendId;
            const identity = formatIdentity({
              username: e.friendUsername,
              displayName: e.friendDisplayName,
            });
            return (
              <Fragment key={e.friendId}>
                <tr>
                  <td>
                    {identity.primary}
                    {identity.secondary && (
                      <span className="leaderboard-friend-handle">{identity.secondary}</span>
                    )}
                  </td>
                  <td>{e.gamesPlayed}</td>
                  <td>{e.callerWins}</td>
                  <td>{e.friendWins}</td>
                  <td className="play-matchup-bar">
                    <StackedBar
                      segments={[
                        { key: 'w', value: e.callerWins, color: 'var(--success)' },
                        { key: 'l', value: e.friendWins, color: 'var(--err-text)' },
                      ]}
                      max={e.gamesPlayed}
                    />
                  </td>
                  <td>{new Date(e.lastPlayedAt).toLocaleDateString()}</td>
                  <td>
                    <Button
                      variant="link"
                      aria-expanded={isOpen}
                      onClick={() => setExpanded(isOpen ? null : e.friendId)}
                    >
                      {isOpen ? 'Hide' : 'View'}
                    </Button>
                  </td>
                </tr>
                {isOpen && (
                  <tr key={`${e.friendId}-detail`}>
                    <td colSpan={7} className="leaderboard-detail-cell">
                      <H2HDetail friendId={e.friendId} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function H2HDetail({ friendId }: { friendId: string }) {
  const [data, setData] = useState<H2HResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // friendId is fixed per mounted instance (the detail row unmounts on
    // collapse), so initial null state already covers the reset; a Retry
    // clears both before it bumps `attempt`.
    let live = true;
    fetchH2H(friendId)
      .then((d) => live && setData(d))
      .catch(
        (e: unknown) =>
          live && setError(userMessage(e, "Couldn't load the leaderboard. Try again in a moment."))
      );
    return () => {
      live = false;
    };
  }, [friendId, attempt]);

  if (error) {
    return (
      <LoadError
        message="Couldn't load head-to-head."
        onRetry={() => {
          setError(null);
          setData(null);
          setAttempt((n) => n + 1);
        }}
      />
    );
  }
  if (!data) {
    return (
      <div className="leaderboard-skeleton" role="status" aria-label="Loading" aria-busy="true" />
    );
  }

  return <H2HSummary data={data} />;
}
