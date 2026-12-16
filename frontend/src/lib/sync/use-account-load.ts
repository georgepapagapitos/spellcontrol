import { useSyncExternalStore } from 'react';
import { hasPullError, hasPulledOnce, onSyncedChange, refreshNow } from './';
import { useAuth } from '@/store/auth';

/**
 * True when a signed-in device has never completed a pull and the last one
 * failed: the stores hold only what the device cached, so an item missing from
 * them is unknown, not gone. A page that would say "not found" or "none yet"
 * says it could not load instead (E1164: a cold context with GET /api/sync at
 * 503 told the user their deck was deleted). Once any pull has succeeded, a
 * later failure no longer applies: the stores are the account as of then.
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

/** Retry for a failed account load: send what is waiting, then pull again. */
export function retryAccountLoad(): Promise<void> {
  return refreshNow();
}
