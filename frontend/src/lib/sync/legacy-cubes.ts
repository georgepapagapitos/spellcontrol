/**
 * The pre-sync cube migration, split out of the driver (`index.ts`) to keep
 * it under its size ceiling. The driver hands in its own `recordUpsert`, so
 * this module never imports the driver back.
 */
import { sessionGuard } from './wipe-epoch';

const LEGACY_CUBE_KEY = 'spellcontrol-cube';

/**
 * One-time migration of saved cubes from their pre-sync home. Feature #737
 * (2026-06-18) persisted `saved` cubes in localStorage under `spellcontrol-cube`
 * before cubes were a synced entity kind. Move any such cubes into IDB as `cube`
 * rows (+ enqueue for upload) and strip `saved` from the blob so it runs once.
 *
 * Runs at the TOP of every rehydrate but is self-disabling (the blob no longer
 * carries `saved` after the first run, and the store's partialize never writes it
 * back). recordUpsert here behaves exactly like the user saving those cubes:
 * IDB-persisted for everyone, durably queued for guests, uploaded once signed in.
 * Safe to delete once all clients have upgraded past 0.8.0.
 */
export async function migrateLegacyCubesWith(
  recordUpsert: (kind: 'cube', id: string, data: unknown) => Promise<void>
): Promise<void> {
  // A sign-out partway: the rest, and the blob, are no longer this account's.
  const live = sessionGuard();
  let raw: string | null;
  try {
    raw = localStorage.getItem(LEGACY_CUBE_KEY);
  } catch {
    return; // no/blocked localStorage (SSR, privacy mode)
  }
  if (!raw) return;
  try {
    const blob = JSON.parse(raw) as { state?: { saved?: Array<{ id?: unknown }> } };
    const saved = blob?.state?.saved;
    if (!Array.isArray(saved) || saved.length === 0) return;
    for (const c of saved) {
      if (!live()) return;
      if (c && typeof c.id === 'string') await recordUpsert('cube', c.id, c);
    }
    if (!live()) return;
    // Drop `saved` so this is a no-op on every later rehydrate; keep size/result.
    if (blob.state) {
      delete blob.state.saved;
      localStorage.setItem(LEGACY_CUBE_KEY, JSON.stringify(blob));
    }
  } catch {
    /* malformed blob — nothing safe to migrate */
  }
}
