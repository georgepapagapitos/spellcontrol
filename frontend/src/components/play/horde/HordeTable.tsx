import { DISCARD_GAME_BODY } from '@/lib/play/shared-copy';
import { useEffect, useRef, useState } from 'react';
import { DndContext } from '@dnd-kit/core';
import { Minimize2 } from 'lucide-react';
import '@/styles/playtest.css';
import '@/styles/horde-table.css';
import { useLockBodyScroll } from '@/lib/overlays/use-lock-body-scroll';
import { useMediaQuery } from '@/lib/util/use-media-query';
import { OverflowMenu } from '@/components/overlays/OverflowMenu';
import { ConfirmDialog } from '@/components/overlays/ConfirmDialog';
import { Modal } from '@/components/overlays/Modal';
import { LifeStrip } from '@/playtest/components/LifeStrip';
import { ZonePile } from '@/playtest/components/ZonePile';
import { Battlefield } from '@/playtest/components/Battlefield';
import { MeterBar } from '@/components/shared/MeterBar';
import { RotatePrompt } from '@/playtest/components/RotatePrompt';
import type { Rect } from '@/playtest/lib/auto-place';
import { useHordeGameStore } from '@/store/horde-game';
import { HordeRevealSheet } from './HordeRevealSheet';
import { HordeAttackBanner } from './HordeAttackBanner';
import { HordeDamageSheet } from './HordeDamageSheet';
import { HordeEndSheet } from './HordeEndSheet';
import { HordeCardMenu } from './HordeCardMenu';
import { EndGameDialog } from '@/components/play/EndGameDialog';
import { hordeOutcome } from '@/lib/horde';
import { Button, IconButton } from '@/components/shared/Button';

const EMPTY_SET: ReadonlySet<string> = new Set();

/** A tablet in portrait, same gate as `RotatePrompt`'s phone one but wider —
 *  the table's corner chrome is built landscape-first (design point 3). */
const PORTRAIT_TABLET = '(orientation: portrait) and (min-width: 768px) and (pointer: coarse)';

/** A phone on its side: too short for the combat total's full sentence to
 *  fit the reserved bottom strip (the CSS's own short-landscape tier). */
const COMPACT_COMBAT = '(max-height: 500px) and (orientation: landscape)';

function levelLabel(level: string): string {
  return level.charAt(0).toUpperCase() + level.slice(1);
}

/** How many cards still need to leave the library before the next
 *  not-yet-crossed `bossTicks` fraction fires (design point 3's "next boss
 *  in N"). `null` once every tick is crossed (or the horde has none). */
function cardsUntilNextBoss(
  librarySizeAtStart: number,
  remaining: number,
  bossTicks: readonly number[],
  crossed: readonly number[]
): number | null {
  const nextIndex = bossTicks.findIndex((_, i) => !crossed.includes(i));
  if (nextIndex === -1) return null;
  const nextRemaining = Math.ceil(librarySizeAtStart * (1 - bossTicks[nextIndex]));
  return Math.max(0, remaining - nextRemaining);
}

/** The reserved bands' floors: the corner chrome on a landscape tablet. */
const RESERVED_TOP = 0.18;
const RESERVED_BOTTOM = 0.24;

/** Reads the live battlefield box for `autoPlace`: the felt's pixel size plus
 *  the card box the CSS density var currently resolves to. The reserved bands
 *  are the chrome as measured, never less than the tablet floors:
 *  - top: the status's bottom (on a narrow screen it is a row of its own
 *    under the corners, and a fresh permanent must land below it);
 *  - bottom: the bottom bar's top;
 *  - right: the piles' width, only when they hang down past the top band
 *    into the rows (a phone on its side), so a long row wraps before it runs
 *    under them. The piles, not the corner: on a narrow screen the corner is
 *    `display: contents` and has no box of its own. */
function measureRect(el: HTMLElement): Rect {
  const box = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const cardW = parseFloat(style.getPropertyValue('--pt-card-w'));
  const cardH = parseFloat(style.getPropertyValue('--pt-card-h'));
  const status = el.querySelector('.horde-table-status')?.getBoundingClientRect();
  const bottom = el.querySelector('.horde-table-bottom')?.getBoundingClientRect();
  const piles = el.querySelector('.horde-table-piles')?.getBoundingClientRect();
  const fracH = (px: number) => (box.height > 0 ? Math.max(0, px) / box.height : 0);
  const fracW = (px: number) => (box.width > 0 ? Math.max(0, px) / box.width : 0);
  const reservedTop = Math.max(RESERVED_TOP, status ? fracH(status.bottom - box.top) : 0);
  const pilesInRows = piles && piles.bottom - box.top > reservedTop * box.height;
  return {
    width: box.width,
    height: box.height,
    cardW: Number.isFinite(cardW) && cardW > 0 ? cardW : undefined,
    cardH: Number.isFinite(cardH) && cardH > 0 ? cardH : undefined,
    reservedTop,
    reservedBottom: Math.max(RESERVED_BOTTOM, bottom ? fracH(box.bottom - bottom.top) : 0),
    reservedRight: pilesInRows ? fracW(box.right - piles.left) : 0,
  };
}

/**
 * The full-screen Local Horde table (design points 3-6): survivors' shared
 * life, the horde's status, its library/graveyard, its real battlefield, and
 * the two actions that run its turn and take damage off its library.
 */
export function HordeTable() {
  const config = useHordeGameStore((s) => s.config);
  const board = useHordeGameStore((s) => s.board);
  const survivorsLife = useHordeGameStore((s) => s.survivorsLife);
  const librarySizeAtStart = useHordeGameStore((s) => s.librarySizeAtStart);
  const survivorTurn = useHordeGameStore((s) => s.survivorTurn);
  const hordeTurn = useHordeGameStore((s) => s.hordeTurn);
  const phase = useHordeGameStore((s) => s.phase);
  const pendingReveal = useHordeGameStore((s) => s.pendingReveal);
  const pendingAttack = useHordeGameStore((s) => s.pendingAttack);
  const lastDamageResult = useHordeGameStore((s) => s.lastDamageResult);
  const attackingIds = useHordeGameStore((s) => s.attackingIds);
  const outcome = useHordeGameStore((s) => s.outcome);
  const damageTaken = useHordeGameStore((s) => s.damageTaken);
  const cardsMilledByDamage = useHordeGameStore((s) => s.cardsMilledByDamage);
  const undoCount = useHordeGameStore((s) => s.past.length);
  const bossTicksCrossed = useHordeGameStore((s) => s.bossTicksCrossed);
  const nothingAttacked = useHordeGameStore((s) => s.nothingAttacked);

  const endSurvivorTurn = useHordeGameStore((s) => s.endSurvivorTurn);
  const startHordeTurn = useHordeGameStore((s) => s.startHordeTurn);
  const confirmReveal = useHordeGameStore((s) => s.confirmReveal);
  const resolveAttack = useHordeGameStore((s) => s.resolveAttack);
  const damageHorde = useHordeGameStore((s) => s.damageHorde);
  const clearLastDamageResult = useHordeGameStore((s) => s.clearLastDamageResult);
  const moveHordeCard = useHordeGameStore((s) => s.moveHordeCard);
  const undo = useHordeGameStore((s) => s.undo);
  const endGame = useHordeGameStore((s) => s.endGame);
  const leaveGame = useHordeGameStore((s) => s.leaveGame);
  const hideBoard = useHordeGameStore((s) => s.hideBoard);

  useLockBodyScroll();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [damageSheetOpen, setDamageSheetOpen] = useState(false);
  const [cardMenuId, setCardMenuId] = useState<string | null>(null);
  const [pendingLeave, setPendingLeave] = useState<'discard' | 'end' | null>(null);
  const [portraitSkipped, setPortraitSkipped] = useState(false);
  const isPortraitTablet = useMediaQuery(PORTRAIT_TABLET);
  const compactCombat = useMediaQuery(COMPACT_COMBAT);

  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== 'undefined' && document.fullscreenElement !== null
  );
  useEffect(() => {
    const sync = () => setIsFullscreen(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  if (!config || !board) return null;

  const menuCard = cardMenuId
    ? board.battlefield.find((b) => b.card.id === cardMenuId)?.card
    : null;

  function statusLine(): string {
    if (phase === 'setup')
      return `survivors' turn ${survivorTurn} of ${config!.settings.setupTurns} setup`;
    // A turn with no creature to attack passes without a combat stop; this
    // is the only note that it happened (no toast: the reveal sheet showed it).
    if (phase === 'live')
      return nothingAttacked
        ? `nothing attacked · horde turn ${hordeTurn + 1} next`
        : `horde turn ${hordeTurn + 1} next`;
    if (phase === 'reveal') return 'the horde reveals';
    if (phase === 'combat') return 'the horde attacks';
    return outcome === 'won' ? 'the horde is gone' : 'overrun';
  }

  function handleHordeTurn() {
    const rect = wrapRef.current ? measureRect(wrapRef.current) : undefined;
    startHordeTurn(rect);
  }

  const bossesBeaten = board.zones.graveyard.filter((c) => c.id.startsWith('horde-boss-')).length;
  const libraryRemaining = board.zones.library.length;
  const nextBossIn = cardsUntilNextBoss(
    librarySizeAtStart,
    libraryRemaining,
    config.settings.bossTicks,
    bossTicksCrossed
  );

  if (isPortraitTablet && !portraitSkipped) {
    return (
      <div className="horde-table-page">
        <Modal onClose={() => setPortraitSkipped(true)} labelledBy="horde-rotate-title">
          <h2 id="horde-rotate-title">Turn your tablet sideways</h2>
          <p>The horde's table needs the width.</p>
          <Button variant="primary" onClick={() => setPortraitSkipped(true)}>
            Continue anyway
          </Button>
        </Modal>
      </div>
    );
  }

  return (
    <div className="horde-table-page">
      <RotatePrompt fullscreen={isFullscreen} />
      <div ref={wrapRef} className="horde-table-wrap playtest-battlefield-wrap">
        <div className="horde-table-top">
          <div className="horde-table-life">
            <span className="horde-table-life-label">Survivors · {config.survivors.length}</span>
            <LifeStrip
              life={survivorsLife}
              isNarrow={false}
              monarch={false}
              initiative={false}
              citysBlessing={false}
              playerCounters={{}}
              onAdjustLife={(delta) => {
                // A direct life edit outside a resolved attack — reuse resolveAttack's
                // math by folding it into the next attack step would be wrong here
                // (there's no attack in progress), so this is its own tiny store write.
                useHordeGameStore.setState((s) => ({
                  survivorsLife: Math.max(0, s.survivorsLife + delta),
                }));
              }}
              onAdjustCounter={() => {}}
              onlineTable={null}
              variant="table"
            />
          </div>

          <div className="horde-table-status">
            <span className="horde-table-status-name">{config.hordeName}</span>
            <span className="horde-table-status-line">
              {levelLabel(config.level)} · {statusLine()}
            </span>
            {phase === 'setup' && (
              <button type="button" className="horde-table-next-turn" onClick={endSurvivorTurn}>
                Next turn
              </button>
            )}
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
              <IconButton
                className="overflow-menu-trigger"
                onClick={hideBoard}
                label="Minimize the table"
                icon={<Minimize2 width={16} height={16} strokeWidth={2} />}
              />
              <OverflowMenu
                ariaLabel="Horde game menu"
                items={[
                  { label: 'Undo', onClick: undo, disabled: undoCount === 0 },
                  ...(phase !== 'ended'
                    ? [{ label: 'End game', onClick: () => setPendingLeave('end'), danger: true }]
                    : []),
                  {
                    label: 'Leave the table',
                    onClick: () => (phase === 'ended' ? leaveGame() : setPendingLeave('discard')),
                  },
                ]}
              />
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
        </div>

        <DndContext>
          <Battlefield
            cards={board.battlefield}
            selectedIds={EMPTY_SET}
            stackIds={EMPTY_SET}
            attackingIds={new Set(attackingIds)}
            dropId="horde-battlefield"
            cardsDraggable={false}
            spokenStats
            onBackgroundClick={() => {}}
            onCardClick={(cardId) => setCardMenuId(cardId)}
            onCardContextMenu={(cardId, e) => {
              e.preventDefault();
              setCardMenuId(cardId);
            }}
            onCardLongPress={(cardId) => setCardMenuId(cardId)}
          />
        </DndContext>

        {/* The bottom strip: in combat the total sits here, beside the actions,
            never over a horde card (same ruling as the solo half, #2946). */}
        <div className="horde-table-bottom">
          {pendingAttack && phase === 'combat' && (
            <HordeAttackBanner
              attackers={pendingAttack.attackers}
              power={pendingAttack.power}
              groups={pendingAttack.groups}
              onTake={resolveAttack}
              compact={compactCombat}
            />
          )}
          <div className="horde-table-actions">
            <Button
              onClick={() => setDamageSheetOpen(true)}
              disabled={board.zones.library.length === 0 && board.zones.graveyard.length === 0}
            >
              Damage the horde
            </Button>
            <Button variant="primary" onClick={handleHordeTurn} disabled={phase !== 'live'}>
              {phase === 'setup'
                ? `Horde arrives after turn ${config.settings.setupTurns}`
                : 'Horde turn'}
            </Button>
          </div>
        </div>
      </div>

      {pendingReveal && (
        <HordeRevealSheet
          revealed={pendingReveal.revealed}
          toResolveIds={new Set(pendingReveal.toResolve.map((c) => c.id))}
          waveEndId={pendingReveal.waveEndId}
          onConfirm={() => confirmReveal(wrapRef.current ? measureRect(wrapRef.current) : null)}
        />
      )}

      {damageSheetOpen && (
        <HordeDamageSheet
          libraryCount={board.zones.library.length}
          result={lastDamageResult}
          onConfirm={(amount) =>
            damageHorde(amount, wrapRef.current ? measureRect(wrapRef.current) : null)
          }
          onDone={() => {
            clearLastDamageResult();
            setDamageSheetOpen(false);
          }}
          onClose={() => setDamageSheetOpen(false)}
        />
      )}

      {menuCard && (
        <HordeCardMenu
          card={menuCard}
          onMove={(to) => moveHordeCard(menuCard.id, to)}
          onClose={() => setCardMenuId(null)}
        />
      )}

      {outcome && (
        <HordeEndSheet
          outcome={outcome}
          hordeId={config.hordeId}
          hordeTurns={hordeTurn}
          // The survivors' turn, not the horde's: conceding during the setup
          // turns read "Overrun on turn 0".
          endedOnTurn={survivorTurn}
          damageTaken={damageTaken}
          cardsMilledByDamage={cardsMilledByDamage}
          bossesBeaten={bossesBeaten}
          declared={!hordeOutcome(board, survivorsLife)}
          onPlayAgain={leaveGame}
          onDone={leaveGame}
          doneCloses
        />
      )}

      {pendingLeave === 'end' && (
        <EndGameDialog
          game={{ players: [], format: 'horde' }}
          noResult={false}
          note="This can't be undone."
          onConfirm={({ coopOutcome }) => {
            if (coopOutcome) endGame(coopOutcome);
            setPendingLeave(null);
          }}
          onCancel={() => setPendingLeave(null)}
        />
      )}

      {pendingLeave === 'discard' && (
        <ConfirmDialog
          title="Discard this game?"
          body={DISCARD_GAME_BODY}
          confirmLabel="Discard"
          danger
          onConfirm={() => {
            leaveGame();
            setPendingLeave(null);
          }}
          onCancel={() => setPendingLeave(null)}
        />
      )}
    </div>
  );
}
