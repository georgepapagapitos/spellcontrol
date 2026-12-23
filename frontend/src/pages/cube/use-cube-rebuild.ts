import { useEffect, useRef, useState } from 'react';
import { useCubeStore, type SavedCube } from '../../store/cube';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore } from '../../store/decks';
import { useToastsStore } from '../../store/toasts';
import { generateCubeAsync, type CubeProgress } from '../../lib/cube/generate-async';
import type { GeneratedCube } from '../../lib/cube/generate';
import type { CubeCard } from '../../lib/cube/core';
import type { PoolFilters } from '../../lib/cube/pool-filters';
import type { CubeSize } from '../../lib/cube/targets';
import type { CardFetchProgress } from '@/deck-builder/services/scryfall/card-repository';
import { countCards } from '@/lib/util/format-count';
import { userMessage } from '@/lib/util/user-error';

/** "Your locked card stayed." / "Your 3 locked cards stay." */
const lockedPhrase = (n: number, past: boolean): string =>
  n === 1
    ? `Your locked card ${past ? 'stayed' : 'stays'}.`
    : `Your ${n.toLocaleString()} locked cards ${past ? 'stayed' : 'stay'}.`;

/** The confirm line: exact counts from the cube that was actually built. */
function rebuildSummary(before: SavedCube, next: GeneratedCube): string {
  const was = before.cube.picks.length;
  const now = next.picks.length;
  const had = new Set(before.cube.picks.map((p) => p.card.oracleId));
  const fresh = next.picks.filter((p) => !had.has(p.card.oracleId)).length;
  const locked = next.picks.filter((p) => before.locked?.includes(p.card.oracleId)).length;
  return [
    `"${before.name}" goes from ${countCards(was)} to ${countCards(now)}. ${fresh.toLocaleString()} of them ${fresh === 1 ? 'is' : 'are'} new.`,
    now < was && "Your collection hasn't enough eligible cards to keep the count.",
    locked > 0 && lockedPhrase(locked, false),
    'You can undo this.',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * "Rebuild the rest": build first, then confirm with the real before and after
 * counts, then apply with an Undo back to the exact previous cube. The new cube
 * keeps the old one's card count whenever the eligible pool can fill it.
 */
export function useCubeRebuild(
  target: SavedCube | null,
  filters: PoolFilters,
  loadPool: (onProgress?: CardFetchProgress) => Promise<CubeCard[] | null>
) {
  const [status, setStatus] = useState<'idle' | 'working' | 'error'>('idle');
  const [error, setError] = useState('');
  const [fetchProgress, setFetchProgress] = useState<{ fetched: number; total: number } | null>(
    null
  );
  const [refineProgress, setRefineProgress] = useState<CubeProgress | null>(null);
  const [preview, setPreview] = useState<{ cube: GeneratedCube; body: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const start = async () => {
    if (!target) return;
    setStatus('working');
    setError('');
    setFetchProgress(null);
    setRefineProgress(null);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const pool = await loadPool((fetched, total) => setFetchProgress({ fetched, total }));
      setFetchProgress(null);
      if (!pool) throw new Error("Couldn't load your collection's cards. Try again.");
      const locked = new Set(target.locked ?? []);
      const cube = await generateCubeAsync(
        pool,
        target.cube.picks.length as CubeSize,
        {
          synergyLevel: target.settings?.synergyLevel ?? 0,
          format: target.cube.format ?? filters.format,
          rarity: target.cube.rarity ?? filters.rarity,
          locked: target.cube.picks.filter((p) => locked.has(p.card.oracleId)).map((p) => p.card),
          banned: target.banned ?? [],
        },
        { onProgress: setRefineProgress, signal: controller.signal }
      );
      setPreview({ cube, body: rebuildSummary(target, cube) });
      setStatus('idle');
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setError(userMessage(e, "Couldn't rebuild the cube. Try again."));
      setStatus('error');
    }
  };

  const apply = () => {
    setPreview(null);
    if (!preview || !target) return;
    // The row as it is now, not as it was when the build started.
    const before = useCubeStore.getState().saved.find((c) => c.id === target.id);
    if (!before) return;
    const live = () =>
      [useCollectionStore.getState().cards, useDecksStore.getState().decks] as const;
    useCubeStore.getState().replaceCube(before.id, preview.cube, ...live());
    const locked = before.locked?.length ?? 0;
    useToastsStore.getState().push({
      message: `Rebuilt "${before.name}".${locked > 0 ? ` ${lockedPhrase(locked, true)}` : ''}`,
      tone: 'success',
      actionLabel: 'Undo',
      onAction: () => useCubeStore.getState().restoreCube(before, ...live()),
    });
  };

  return {
    status,
    error,
    fetchProgress,
    refineProgress,
    preview,
    start,
    apply,
    cancel: () => setPreview(null),
  };
}
