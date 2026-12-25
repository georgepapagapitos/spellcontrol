import './PlayHome.css';
import { CalendarDays, ChevronRight, KeyRound, Radio, Swords, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { GameNight } from '@/lib/play/game-nights-api';
import { isWinningSeat, type GameRecord, type GameState } from '@spellcontrol/game-core';
import { gameFormatLabel } from '@/lib/play/game-formats';
import { winnerOf } from '@/lib/play/winners';
import { coopShortLabel } from '@/lib/horde/horde-records';
import { aggregateDeckRecords } from '../../store/play';
import { Button } from '@/components/shared/Button';
import { Surface } from '@/components/shared/Surface';
import { SeparatedList } from '@/components/shared/SeparatedList';
import { ONLINE_PLAY_HINT, TABLE_PLAY_HINT } from '@/lib/util/shared-copy';

export type PlayHomeTarget =
  { tab: 'local' } | { tab: 'online'; mode?: 'host' | 'join' | 'browse' };

interface Props {
  local: GameState | null;
  online: GameState | null;
  history: GameRecord[];
  userId: string | null;
  isGuest: boolean;
  nights: GameNight[];
  nightsLoading: boolean;
  /** Open a section of the page. */
  go: (target: PlayHomeTarget) => void;
  /** Bring a minimized local board back and open it. */
  resumeLocal: () => void;
}

const RECENT_LIMIT = 3;

/**
 * The Play landing: what's live, the ways to start (one list of rows), the next game night, the
 * last few games and a one-line record. Everything here is a read of state
 * the page already holds — the doors are the only thing that starts anything,
 * and they only open a section, never a game.
 */
export function PlayHome({
  local,
  online,
  history,
  userId,
  isGuest,
  nights,
  nightsLoading,
  go,
  resumeLocal,
}: Props) {
  // Read once at mount: "upcoming" is judged when the page opens, not on
  // every re-render (the purity rule), and a night doesn't slip into the past
  // while you look at it.
  const [now] = useState(() => Date.now());
  const nextNight = useMemo(() => {
    return (
      nights
        .filter((n) => n.cancelledAt === null && n.startsAt >= now && n.myStatus !== 'declined')
        .sort((a, b) => a.startsAt - b.startsAt)[0] ?? null
    );
  }, [nights, now]);

  const recent = history.slice(0, RECENT_LIMIT);
  const record = useMemo(() => summarizeRecord(history, userId), [history, userId]);

  return (
    <div className="play-home">
      {(local || online) && (
        <section className="play-home-live" aria-label="Game in progress">
          {local && (
            <LiveGameRow
              label="Local game"
              game={local}
              cta={local.status === 'finished' ? 'Open' : 'Resume'}
              onOpen={resumeLocal}
            />
          )}
          {online && (
            <LiveGameRow
              label={`Online game ${online.code}`}
              game={online}
              cta="Open"
              onOpen={() => go({ tab: 'online' })}
            />
          )}
        </section>
      )}

      {/* Ways to start are one list, not four equal cards with an icon on top
          (STYLE_GUIDE § Layout system, "Ways to start are a list"). */}
      <section className="play-home-start" aria-label="Start playing">
        <ul className="play-home-doors" role="list">
          <li>
            <button type="button" className="play-home-door" onClick={() => go({ tab: 'local' })}>
              <Swords
                className="play-home-door-icon"
                width={14}
                height={14}
                strokeWidth={1.8}
                aria-hidden
              />
              <span className="play-home-door-text">
                <span className="play-home-door-title">Track a table</span>
                <span className="play-home-door-sub">{TABLE_PLAY_HINT} No account needed.</span>
              </span>
              <ChevronRight
                className="play-home-door-go"
                width={16}
                height={16}
                strokeWidth={2}
                aria-hidden
              />
            </button>
          </li>
          <li>
            <button
              type="button"
              className="play-home-door"
              onClick={() => go({ tab: 'online', mode: 'host' })}
            >
              <Radio
                className="play-home-door-icon"
                width={14}
                height={14}
                strokeWidth={1.8}
                aria-hidden
              />
              <span className="play-home-door-text">
                <span className="play-home-door-title">Host online</span>
                <span className="play-home-door-sub">
                  {isGuest ? 'Needs an account.' : ONLINE_PLAY_HINT}
                </span>
              </span>
              <ChevronRight
                className="play-home-door-go"
                width={16}
                height={16}
                strokeWidth={2}
                aria-hidden
              />
            </button>
          </li>
          <li>
            <button
              type="button"
              className="play-home-door"
              onClick={() => go({ tab: 'online', mode: 'join' })}
            >
              <KeyRound
                className="play-home-door-icon"
                width={14}
                height={14}
                strokeWidth={1.8}
                aria-hidden
              />
              <span className="play-home-door-text">
                <span className="play-home-door-title">Join with a code</span>
                <span className="play-home-door-sub">
                  {isGuest ? 'Needs an account.' : 'Take your seat at a table someone else hosts.'}
                </span>
              </span>
              <ChevronRight
                className="play-home-door-go"
                width={16}
                height={16}
                strokeWidth={2}
                aria-hidden
              />
            </button>
          </li>
          <li>
            <button
              type="button"
              className="play-home-door"
              onClick={() => go({ tab: 'online', mode: 'browse' })}
            >
              <Users
                className="play-home-door-icon"
                width={14}
                height={14}
                strokeWidth={1.8}
                aria-hidden
              />
              <span className="play-home-door-text">
                <span className="play-home-door-title">Browse games</span>
                <span className="play-home-door-sub">
                  {isGuest ? 'Needs an account.' : 'Public tables, no code needed.'}
                </span>
              </span>
              <ChevronRight
                className="play-home-door-go"
                width={16}
                height={16}
                strokeWidth={2}
                aria-hidden
              />
            </button>
          </li>
        </ul>
      </section>

      {!isGuest && (
        <Surface
          as="section"
          variant="sleeve"
          className="play-home-card"
          aria-labelledby="play-home-night-title"
        >
          <header className="play-home-card-head">
            <h2 id="play-home-night-title" className="play-home-card-title">
              <CalendarDays width={16} height={16} strokeWidth={2} aria-hidden />
              Next game night
            </h2>
            {/* A section's door: one link style app-wide (§ Layout system,
                Section header), a real link to the tab's route. */}
            <Button
              variant="link"
              to="/play/nights"
              iconEnd={<ChevronRight width={14} height={14} strokeWidth={1.8} />}
            >
              {nextNight ? 'All nights' : 'Plan one'}
            </Button>
          </header>
          {nightsLoading && nights.length === 0 ? (
            <p className="play-home-muted">Loading…</p>
          ) : nextNight ? (
            <div className="play-home-night">
              <span className="play-home-night-title">{nextNight.title}</span>
              <span className="play-home-night-when">
                <SeparatedList>
                  <span>
                    {new Date(nextNight.startsAt).toLocaleString(undefined, {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </span>
                  {nextNight.format && <span>{gameFormatLabel(nextNight.format)}</span>}
                  {nextNight.venue === 'online' && <span>Online</span>}
                  <span>{nextNight.isHost ? 'You host' : `${nextNight.hostUsername} hosts`}</span>
                </SeparatedList>
              </span>
            </div>
          ) : (
            <p className="play-home-muted">Nothing on the calendar.</p>
          )}
        </Surface>
      )}

      <Surface
        as="section"
        variant="sleeve"
        className="play-home-card"
        aria-labelledby="play-home-recent-title"
      >
        <header className="play-home-card-head">
          <h2 id="play-home-recent-title" className="play-home-card-title">
            Recent games
          </h2>
          {history.length > 0 && (
            <Button
              variant="link"
              to="/play/history"
              iconEnd={<ChevronRight width={14} height={14} strokeWidth={1.8} />}
            >
              All games
            </Button>
          )}
        </header>
        {record && (
          <dl className="play-home-record" aria-label="Your record">
            <div>
              <dt>Games</dt>
              <dd>{record.played}</dd>
            </div>
            {record.winRate !== null && (
              <div>
                <dt>Win rate</dt>
                <dd>{Math.round(record.winRate * 100)}%</dd>
              </div>
            )}
            {record.topDeck && (
              <div>
                <dt>Most played</dt>
                <dd>{record.topDeck}</dd>
              </div>
            )}
          </dl>
        )}
        {recent.length === 0 ? (
          <p className="play-home-muted">No games yet. Track a table to record one.</p>
        ) : (
          <ul className="list-stack play-home-recent">
            {recent.map((rec) => {
              const winner = winnerOf(rec);
              return (
                <li key={rec.id} className="play-home-recent-row">
                  <span className="play-home-recent-main">
                    {coopShortLabel(rec) ?? (winner ? `${winner.name} won` : 'No winner')}
                    <span className="play-home-recent-format">
                      {/* One truncating line, so no wrap to guard: the dots are glued
                          on both sides and can't be left at a line's edge. */}
                      {'\u00A0·\u00A0'}
                      {gameFormatLabel(rec.format)}
                      {'\u00A0·\u00A0'}
                      {rec.mode}
                    </span>
                  </span>
                  <span className="play-home-recent-when">
                    {new Date(rec.endedAt).toLocaleDateString()}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Surface>
    </div>
  );
}

function LiveGameRow({
  label,
  game,
  cta,
  onOpen,
}: {
  label: string;
  game: GameState;
  cta: string;
  onOpen: () => void;
}) {
  return (
    <div className="play-home-live-row">
      <div className="text-stack">
        <span className="play-home-live-label">
          <SeparatedList>
            <span>{label}</span>
            <span className="play-home-live-status">{game.status}</span>
          </SeparatedList>
        </span>
        <span className="play-home-live-players">
          <SeparatedList truncate>
            {game.players.map((p, i) => (
              <span key={i}>{p.name}</span>
            ))}
          </SeparatedList>
        </span>
      </div>
      <Button variant="primary" onClick={onOpen}>
        {cta}
      </Button>
    </div>
  );
}

/**
 * One line of record for the dashboard. Signed in, wins are the seats this
 * account held; a guest's device has no "you", so it gets games tracked and
 * the most-played deck only, never a made-up win rate.
 */
function summarizeRecord(
  history: GameRecord[],
  userId: string | null
): { played: number; winRate: number | null; topDeck: string | null } | null {
  if (history.length === 0) return null;
  let winRate: number | null = null;
  if (userId) {
    let decided = 0;
    let wins = 0;
    for (const rec of history) {
      const mine = rec.players.find((p) => p.userId === userId);
      // Horde is co-op: no winning seat, so it stays out of the win rate.
      if (!mine || rec.format === 'horde' || rec.winnerSeat === null) continue;
      decided += 1;
      if (isWinningSeat(rec, mine.seat)) wins += 1;
    }
    winRate = decided > 0 ? wins / decided : null;
  }
  const topDeck = aggregateDeckRecords(history, userId)[0]?.deckName ?? null;
  return { played: history.length, winRate, topDeck };
}
