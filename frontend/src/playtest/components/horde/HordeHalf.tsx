import type { RefObject } from 'react';
import '@/styles/horde-table.css';
import { MeterBar } from '@/components/shared/MeterBar';
import { ZonePile } from '@/playtest/components/ZonePile';
import type { SoloHordeState } from '@/playtest/lib/horde-solo';
import { cardsUntilNextBoss, hordeLevelLabel, hordeStatusText } from '@/playtest/lib/horde-view';
import { useHordeActions } from './horde-actions';
import { useMediaQuery } from '@/lib/util/use-media-query';
import { HordeFelt } from './HordeFelt';
import { HordeDamageControl } from './HordeDamageControl';
import { HordeWaitingLine } from '@/components/play/horde/HordeWaitingLine';
import { HordeAttackBanner } from '@/components/play/horde/HordeAttackBanner';
import './HordeHalf.css';
import { Button } from '@/components/shared/Button';
import { LoadError } from '@/components/shared/LoadError';

interface Props {
  horde: SoloHordeState | null;
  hordeLoad: { status: 'idle' | 'loading' | 'error'; error: string | null };
  playerTurn: number;
  feltRef: RefObject<HTMLDivElement | null>;
  /** Requests the board-level card menu / damage sheet (see `HordeOverlays`
   *  for why neither renders inside this half). */
  onCardMenu(cardId: string): void;
  onOpenDamage(): void;
  /** Replaces the status line's "· <status>" half — an online table's own
   *  team-turn/waiting-on wording instead of the solo `hordeStatusText`. */
  statusText?: string;
  /** Replaces the felt with a message + button (same markup as the
   *  load-error state) — an online table's app-version skew. */
  blocked?:
    | { message: string; actionLabel: string; onAction(): void }
    /** A failed load: the one LoadError strip, not a hand-built line. */
    | { message: string; onRetry(): void };
  /** Hides "Damage the horde" and stops card taps — a spectator's view. */
  readOnly?: boolean;
  /** Damage waiting on a reveal, by the damage button. */
  waitingLine?: string | null;
}

/**
 * The horde's half of the felt at >=1024px (STYLE_GUIDE "Horde table",
 * solo'd): the paper table's own status/corner/action chrome and its real
 * `Battlefield`, fixed to exactly half the board's height, on top. Reuses
 * every class the paper `HordeTable` already defines in horde-table.css.
 */
export function HordeHalf({
  horde,
  hordeLoad,
  playerTurn,
  feltRef,
  onCardMenu,
  onOpenDamage,
  statusText,
  blocked,
  readOnly,
  waitingLine,
}: Props) {
  const { retryLoad, take } = useHordeActions();
  // An online table's rail takes 15rem of a small desktop, and the full
  // sentence wraps the banner up over the last row of creatures.
  const railed = useMediaQuery('(max-width: 1279px)') && statusText !== undefined;

  if (blocked) {
    return (
      <div ref={feltRef} className="horde-half horde-half--loading playtest-battlefield-wrap">
        {'onRetry' in blocked ? (
          <LoadError message={blocked.message} onRetry={blocked.onRetry} />
        ) : (
          <p className="horde-half-message">
            {blocked.message} <Button onClick={blocked.onAction}>{blocked.actionLabel}</Button>
          </p>
        )}
      </div>
    );
  }

  if (!horde) {
    return (
      <div ref={feltRef} className="horde-half horde-half--loading playtest-battlefield-wrap">
        {hordeLoad.status === 'error' ? (
          <LoadError
            message={hordeLoad.error ?? "Couldn't load the horde."}
            onRetry={() => retryLoad()}
          />
        ) : (
          <p className="horde-half-message">Loading the horde…</p>
        )}
      </div>
    );
  }

  const { board, config, bossTicksCrossed, librarySizeAtStart, attackingIds } = horde;
  const libraryRemaining = board.zones.library.length;
  const nextBossIn = cardsUntilNextBoss(
    librarySizeAtStart,
    libraryRemaining,
    config.settings.bossTicks,
    bossTicksCrossed
  );

  return (
    <div ref={feltRef} className="horde-half playtest-battlefield-wrap">
      <div className="horde-table-status">
        <span className="horde-table-status-name">{config.hordeName}</span>
        <span className="horde-table-status-line">
          {hordeLevelLabel(config.level)} · {statusText ?? hordeStatusText(horde, playerTurn)}
        </span>
      </div>

      <div className="horde-table-corner">
        <div className="horde-table-corner-top">
          <div className="horde-table-meter-block">
            <span className="horde-table-meter-label">
              Horde library · {libraryRemaining} / {librarySizeAtStart}
            </span>
            <div className="horde-table-meter-wrap">
              <MeterBar
                className="horde-table-meter"
                value={libraryRemaining}
                max={librarySizeAtStart}
              />
              {config.settings.bossTicks.map((tick, i) => (
                <span
                  key={tick}
                  className={`horde-table-meter-tick${bossTicksCrossed.includes(i) ? ' is-crossed' : ''}`}
                  style={{ left: `${(1 - tick) * 100}%` }}
                  aria-hidden
                />
              ))}
            </div>
            {nextBossIn != null && (
              <span className="horde-table-meter-next">Next boss in {nextBossIn}</span>
            )}
          </div>
        </div>
        <div className="horde-table-piles">
          <ZonePile
            zone="library"
            label="Library"
            cards={board.zones.library}
            click={{ label: 'Horde library', onClick: () => {}, disabled: true }}
            onMenu={() => {}}
          />
          <ZonePile
            zone="graveyard"
            label="Graveyard"
            cards={board.zones.graveyard}
            click={{ label: 'View graveyard', onClick: () => {}, disabled: true }}
            onMenu={() => {}}
          />
        </div>
      </div>

      <HordeFelt
        board={board}
        attackingIds={attackingIds}
        onCardMenu={readOnly ? () => {} : onCardMenu}
      />

      {/* The combat total sits in the horde's reserved bottom strip, which
            no card is ever placed in, never floating over your board: your
            top row is where your artifacts and enchantments sit. The phone
            band's bar carries it the same way. */}
      {horde.phase === 'combat' && horde.pendingAttack && !readOnly && (
        <div className="horde-half-combat">
          <HordeAttackBanner
            attackers={horde.pendingAttack.attackers}
            power={horde.pendingAttack.power}
            groups={horde.pendingAttack.groups}
            onTake={take}
            compact={railed}
          />
        </div>
      )}

      {/* A spectator has no reveal sheet to hear it from, so announces here. */}
      <HordeWaitingLine line={waitingLine} announce={readOnly} className="horde-waiting--half" />

      {horde.phase !== 'ended' && !readOnly && (
        <div className="horde-table-actions">
          <HordeDamageControl
            libraryCount={board.zones.library.length}
            graveyardCount={board.zones.graveyard.length}
            onOpen={onOpenDamage}
            label="Damage the horde"
          />
        </div>
      )}
    </div>
  );
}
