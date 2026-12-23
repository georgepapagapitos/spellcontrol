import { useEffect, useRef, useState } from 'react';
import type { GameState } from '@spellcontrol/game-core';
import { HordeHalf } from '../../playtest/components/horde/HordeHalf';
import { useHordeReplay } from '../../playtest/hooks/use-horde-replay';
import { heldDamageLine } from '../../lib/horde';
import { measureHordeRect } from '../../playtest/lib/horde-view';
import type { Rect } from '../../playtest/lib/auto-place';

/** A watcher (no seat) at a horde table sees the horde itself, read-only,
 *  above the survivors' tiles — replayed locally like every seated device
 *  (`useHordeReplay`), never fetched. */
export function SpectatorHorde({ game }: { game: GameState }) {
  const feltRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<Rect | null>(null);

  useEffect(() => {
    const el = feltRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setRect(measureHordeRect(el));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { status, error, retry, replay } = useHordeReplay(game, rect);
  const survivorTurn = game.horde?.survivorTurn ?? 1;

  // `blocked` covers both failure states so its "try again"/"reload" action
  // calls THIS hook's own `retry` — the default `useHordeActions()` a
  // spectator falls back to (no provider here) is the SOLO playtest store's
  // `retryHordeLoad`, which has nothing to do with this replay.
  const blocked =
    status === 'skew'
      ? {
          message: 'This horde needs a newer version. Reload to watch.',
          actionLabel: 'Reload',
          onAction: () => window.location.reload(),
        }
      : status === 'error'
        ? { message: error ?? "Couldn't load the horde.", onRetry: retry }
        : undefined;

  return (
    <section className="ogv-spectator-horde" aria-label="The horde">
      <HordeHalf
        horde={replay?.view ?? null}
        hordeLoad={{ status: status === 'loading' ? 'loading' : 'idle', error: null }}
        playerTurn={survivorTurn}
        feltRef={feltRef}
        onCardMenu={() => {}}
        onOpenDamage={() => {}}
        statusText={`Survivors' team turn ${survivorTurn} · Watching`}
        blocked={blocked}
        waitingLine={
          game.status === 'active' ? heldDamageLine(game.horde?.held, game.players, null) : null
        }
        readOnly
      />
    </section>
  );
}
