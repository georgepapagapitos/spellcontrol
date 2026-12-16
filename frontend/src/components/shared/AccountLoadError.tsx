import { useState } from 'react';
import { LoadError } from './LoadError';
import { retryAccountLoad, useAccountLoadFailed } from '@/lib/sync/use-account-load';
import { useAwaitingFirstPull } from '@/lib/sync/use-awaiting-first-pull';

/**
 * The account's first pull failed (`useAccountLoadFailed`): the strip, whose
 * Retry pulls again, with the page loader while it does. Where a page would
 * otherwise say "not found" or "none yet" about the signed-in account's own
 * decks, binders, lists or cubes, it says this instead (E1164).
 */
export function AccountLoadError({ message }: { message: string }) {
  const [retrying, setRetrying] = useState(false);
  if (retrying) {
    return (
      <div className="page-loader page-loader--message" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <span className="page-loader-message">Loading…</span>
      </div>
    );
  }
  return (
    <LoadError
      message={message}
      onRetry={() => {
        setRetrying(true);
        void retryAccountLoad().finally(() => setRetrying(false));
      }}
    />
  );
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

/** What an index page shows in place of its empty state, per `useFirstPull`. */
export function FirstPullState({ state, noun }: { state: 'failed' | 'awaiting'; noun: string }) {
  if (state === 'failed') return <AccountLoadError message={`Couldn't load your ${noun}.`} />;
  return (
    <div className="page-loader" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span className="sr-only">{`Loading your ${noun}…`}</span>
    </div>
  );
}
