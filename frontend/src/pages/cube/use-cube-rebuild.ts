import { useEffect, useRef, useState } from 'react';
import { useCubeStore, type SavedCube } from '../../store/cube';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore, type Deck } from '../../store/decks';
import { useToastsStore } from '../../store/toasts';
import { generateCubeAsync, type CubeProgress } from '../../lib/cube/generate-async';
import type { GeneratedCube } from '../../lib/cube/generate';
import type { CubeCard } from '../../lib/cube/core';
import type { PoolFilters } from '../../lib/cube/pool-filters';
import { CUBE_SIZES, type CubeSize } from '../../lib/cube/targets';
import type { EnrichedCard } from '../../types';
import { intendedSize } from '../../lib/cube/cube-size';
import type { CardFetchProgress } from '@/deck-builder/services/scryfall/card-repository';
import { countCards } from '@/lib/util/format-count';
import { userMessage } from '@/lib/util/user-error';

/** "Your locked card stayed." / "Your 3 locked cards stay." */
const lockedPhrase = (n: number, past: boolean): string =>
  n === 1
    ? `Your locked card ${past ? 'stayed' : 'stays'}.`
    : `Your ${n.toLocaleString()} locked cards ${past ? 'stayed' : 'stay'}.`;

/** The confirm line: exact counts from the cube that was actually built. */
function rebuildSummary(before: SavedCube, next: GeneratedCube, size: number): string {
  const was = before.cube.picks.length;
  const now = next.picks.length;
  const had = new Set(before.cube.picks.map((p) => p.card.oracleId));
  const fresh = next.picks.filter((p) => !had.has(p.card.oracleId)).length;
  const locked = next.picks.filter((p) => before.locked?.includes(p.card.oracleId)).length;
  return [
    `"${before.name}" goes from ${countCards(was)} to ${countCards(now)}. ${fresh.toLocaleString()} of them ${fresh === 1 ? 'is' : 'are'} new.`,
    now < size && `Your collection has too few eligible cards to reach ${size.toLocaleString()}.`,
    locked > 0 && lockedPhrase(locked, false),
    'You can undo this.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Everything a rebuild replaces or a later edit can change, key order aside
 *  (a synced row comes back with its keys reordered). */
const editableState = (c: SavedCube): string =>
  JSON.stringify(
    [c.cube, c.size, c.picks, c.isPhysical, c.locked ?? [], c.banned ?? []],
    (_key, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort())
        : v
  );

/** The success toast. Its Undo puts the whole old cube back, so it is withdrawn
 *  as soon as the cube is edited: a later lock or ban is never thrown away. */
function offerUndo(
  before: SavedCube,
  message: string,
  live: () => readonly [EnrichedCard[], Deck[]]
) {
  const row = () => useCubeStore.getState().saved.find((c) => c.id === before.id);
  const rebuilt = row();
  if (!rebuilt) return;
  const after = editableState(rebuilt);
  const unchanged = () => {
    const now = row();
    return !!now && editableState(now) === after;
  };
  const toastId = useToastsStore.getState().push({
    message,
    tone: 'success',
    actionLabel: 'Undo',
    onAction: () => {
      if (unchanged()) useCubeStore.getState().restoreCube(before, ...live());
    },
  });
  const offCube = useCubeStore.subscribe(() => {
    if (unchanged()) return;
    stop();
    useToastsStore.getState().dismiss(toastId);
  });
  const offToast = useToastsStore.subscribe((s) => {
    if (!s.toasts.some((t) => t.id === toastId)) stop();
  });
  function stop() {
    offCube();
    offToast();
  }
}

/** The largest offered size a cube of `size` fills, or `size` below them all. */
export function offeredSizeFloor(size: number): CubeSize {
  return [...CUBE_SIZES].reverse().find((s) => s <= size) ?? (size as CubeSize);
}

/**
 * "Rebuild the rest": build first, then confirm with the real before and after
 * counts, then apply with an Undo back to the exact previous cube. The new cube
 * is the size the old one was built toward (`intendedSize`), so removed cards
 * are refilled and added ones stay counted.
 *
 * The caller must be remounted per cube (CubeDetailPage keys on the id): a
 * build still running when the user leaves is aborted by that unmount.
 */
export function useCubeRebuild(
  target: SavedCube | null,
  filters: PoolFilters,
  loadPool: (onProgress?: CardFetchProgress) => Promise<CubeCard[] | null>
) {
  const [status, setStatus] = useState<'idle' | 'working' | 'error'>('idle');
  const [error, setError] = useState('');
  /** A result there is nothing to retry: shown above the cube, which stays. */
  const [notice, setNotice] = useState('');
  const [fetchProgress, setFetchProgress] = useState<{ fetched: number; total: number } | null>(
    null
  );
  const [refineProgress, setRefineProgress] = useState<CubeProgress | null>(null);
  const [preview, setPreview] = useState<{
    cubeId: string;
    cube: GeneratedCube;
    body: string;
  } | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const start = async () => {
    if (!target) return;
    setStatus('working');
    setError('');
    setNotice('');
    setFetchProgress(null);
    setRefineProgress(null);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const pool = await loadPool((fetched, total) => setFetchProgress({ fetched, total }));
      if (controller.signal.aborted) return;
      setFetchProgress(null);
      if (!pool) throw new Error("Couldn't load your collection's cards. Try again.");
      const locked = new Set(target.locked ?? []);
      const size = intendedSize(target.cube);
      const built = await generateCubeAsync(
        pool,
        size as CubeSize,
        {
          synergyLevel: target.settings?.synergyLevel ?? 0,
          format: target.cube.format ?? filters.format,
          rarity: target.cube.rarity ?? filters.rarity,
          locked: target.cube.picks.filter((p) => locked.has(p.card.oracleId)).map((p) => p.card),
          banned: target.banned ?? [],
        },
        { onProgress: setRefineProgress, signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      if (built.picks.length === 0) {
        setNotice('No eligible cards to rebuild from. Your cube is unchanged.');
        setStatus('idle');
        return;
      }
      // A Commander cube grown past an offered size stores that offered size:
      // older builds have no legend target for any other, and halve the section.
      const cube =
        built.format === 'commander' ? { ...built, size: offeredSizeFloor(size) } : built;
      setPreview({ cubeId: target.id, cube, body: rebuildSummary(target, cube, size) });
      setStatus('idle');
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setError(userMessage(e, "Couldn't rebuild the cube. Try again."));
      setStatus('error');
    }
  };

  const apply = () => {
    setPreview(null);
    if (!preview || preview.cubeId !== target?.id) return;
    // The row as it is now, not as it was when the build started.
    const before = useCubeStore.getState().saved.find((c) => c.id === target.id);
    if (!before) return;
    const live = () =>
      [useCollectionStore.getState().cards, useDecksStore.getState().decks] as const;
    useCubeStore.getState().replaceCube(before.id, preview.cube, ...live());
    const locked = before.locked?.length ?? 0;
    offerUndo(
      before,
      `Rebuilt "${before.name}".${locked > 0 ? ` ${lockedPhrase(locked, true)}` : ''}`,
      live
    );
  };

  return {
    status,
    error,
    notice,
    fetchProgress,
    refineProgress,
    preview,
    start,
    apply,
    cancel: () => setPreview(null),
  };
}
