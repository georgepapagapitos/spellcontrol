import type { ReactNode } from 'react';
import { Button } from './Button';
import { joinClasses } from '@/lib/util/join-classes';

interface Props {
  /** One plain sentence naming what failed ("Couldn't load your friends.
   *  Check your connection and try again."). */
  message: ReactNode;
  /** Ask again. The host swaps this strip for its loading skeleton while the
   *  retry is in flight, then for the content or the strip again; the strip
   *  never sits beside a skeleton. Omit only where nothing can be retried. */
  onRetry?: () => void;
  /** For a host with no skeleton to swap in (an inline panel that refetches
   *  in place): the button disables and reads "Retrying…". */
  retrying?: boolean;
  /** Placement only (a margin in the host's own sheet), never a new look. */
  className?: string;
}

/**
 * The one failed-load state (STYLE_GUIDE § Verbs, loading, empty, error): a
 * row with the message and a Retry button, in place of the empty state the
 * list would otherwise claim. Every surface that failed to load its content
 * renders this, so a failure looks the same on Discover, Friends, Daily, a
 * public profile and the play leaderboard. The page around it (the nav, a
 * public page's brand bar) is the way out, so the strip carries Retry only.
 * Styled by `styles/load-failure-strip.css` (boot CSS, so it is styled before
 * any page sheet loads); `src/test/load-error-primitive.test.ts` fails on a
 * hand-rolled copy.
 */
export function LoadError({ message, onRetry, retrying = false, className }: Props) {
  return (
    <div className={joinClasses('load-error', className)} role="alert">
      <span>{message}</span>
      {onRetry && (
        <Button onClick={onRetry} disabled={retrying} className="load-error-retry">
          {retrying ? 'Retrying…' : 'Retry'}
        </Button>
      )}
    </div>
  );
}
