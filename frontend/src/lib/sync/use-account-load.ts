import { useSyncExternalStore } from 'react';
import { hasPullError, hasPulledOnce, onSyncedChange, refreshNow, waitForPullQuiescent } from './';
import { useAuth } from '@/store/auth';

/**
 * True when a signed-in device has never completed a pull and the last one
 * failed: the stores hold only what the device cached, so an item missing from
 * them is unknown, not gone (E1164: a cold context with GET /api/sync at 503
 * told the user their deck was deleted and that they had no decks). Two kinds
 * of page read it: an item page (deck, binder, list, cube, playtest, log,
 * proxies) shows it through `NotFoundState`'s `account` prop in place of "not
 * found", and an index page (decks, binders, lists, cubes, the collection)
 * shows `AccountLoadError` in place of "none yet" while its own store is
 * empty. Rows the device already cached still show. Guests never pull, so it
 * is false for them. Once any pull has succeeded, a later failure no longer
 * applies: the stores are the account as of then.
 *
 * The pair to `useAwaitingFirstPull`, which covers the pull still in flight.
 */
export function useAccountLoadFailed(): boolean {
  const isAuthed = useAuth((s) => s.status === 'authed');
  const failed = useSyncExternalStore(
    onSyncedChange,
    () => hasPullError() && !hasPulledOnce(),
    () => false
  );
  return isAuthed && failed;
}

/**
 * Retry for a failed account load: send what is waiting, then pull again.
 * Settles when the pull does, including one the `online` or focus listener
 * already started (`refreshNow`'s own pull returns at once while another
 * runs, which flashed the strip back mid-load).
 */
export async function retryAccountLoad(): Promise<void> {
  await refreshNow();
  await waitForPullQuiescent();
}
