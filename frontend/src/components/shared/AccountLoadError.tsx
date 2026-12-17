import { useEffect, useState, type ReactNode } from 'react';
import { LoadError } from './LoadError';
import { retryAccountLoad, useAccountLoadFailed } from '@/lib/sync/use-account-load';
import { useAwaitingFirstPull } from '@/lib/sync/use-awaiting-first-pull';
import { useOnline } from '@/lib/util/use-online';

/**
 * The account's first pull failed (`useAccountLoadFailed`): the strip, whose
 * Retry pulls again, with the page loader while it does. Where a page would
 * otherwise say "not found" or "none yet" about the signed-in account's own
 * decks, binders, lists or cubes, it says this instead (E1164).
 */
export function AccountLoadError({
  message,
  offlineMessage = "You're offline. This page opens once you're back online.",
}: {
  message: string;
  /** What the strip says while the browser reports no connection, in the
   *  ErrorBoundary's offline words ("You're offline." and what reconnecting
   *  does). Retry stays: `navigator.onLine` can be wrong. */
  offlineMessage?: string;
}) {
  const [retrying, setRetrying] = useState(false);
  const online = useOnline();
  const retry = () => {
    setRetrying(true);
    void retryAccountLoad().finally(() => setRetrying(false));
  };
  // Back online: sync pulls on the `online` event, and the strip shows the
  // loader until that pull settles, then the page or the strip again.
  useEffect(() => {
    const onOnline = () => {
      setRetrying(true);
      void retryAccountLoad().finally(() => setRetrying(false));
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);
  if (retrying) {
    return (
      <div className="page-loader page-loader--message" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <span className="page-loader-message">Loading…</span>
      </div>
    );
  }
  return <LoadError message={online ? message : offlineMessage} onRetry={retry} />;
}

export type FirstPull = 'failed' | 'awaiting' | null;

/**
 * Where an index page stands on the account's first pull. An empty store is
 * only "none yet" once a pull has landed: while the first one is in flight it
 * is a loader (the indexes asserted "No decks yet" for 1 to 1.4s on a cold
 * device that owns some, #1935), and when it failed it is the account's
 * LoadError (E1164).
 */
export function useFirstPull(): FirstPull {
  const failed = useAccountLoadFailed();
  const awaiting = useAwaitingFirstPull();
  return failed ? 'failed' : awaiting ? 'awaiting' : null;
}

/**
 * What an index page shows in place of its empty state, per `useFirstPull`.
 * A failed pull takes back the empty state's claim ("No decks yet."), never
 * its doors: `actions` (the same buttons the empty state offers) stay under
 * the strip, so the page can still create or import while it can't load.
 */
export function FirstPullState({
  state,
  noun,
  actions,
}: {
  state: 'failed' | 'awaiting';
  /** Plural or mass noun: "decks", "collection". */
  noun: string;
  actions?: ReactNode;
}) {
  if (state === 'failed') {
    const verb = noun === 'collection' ? 'loads' : 'load';
    return (
      <div className="first-pull-failed">
        <AccountLoadError
          message={`Couldn't load your ${noun}.`}
          offlineMessage={`You're offline. Your ${noun} ${verb} once you're back online.`}
        />
        {actions && <div className="empty-state-actions">{actions}</div>}
      </div>
    );
  }
  return (
    <div className="page-loader" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span className="sr-only">{`Loading your ${noun}…`}</span>
    </div>
  );
}
