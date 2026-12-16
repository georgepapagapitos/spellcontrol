import { useState } from 'react';
import { EmptyState } from './EmptyState';
import { Button } from './Button';
import { LoadError } from './LoadError';
import { useDocumentTitle } from '@/lib/util/use-document-title';
import { retryAccountLoad, useAccountLoadFailed } from '@/lib/sync/use-account-load';

type Action = { label: string; to: string } | { label: string; onClick: () => void };

interface Props {
  /** The heading and the tab's title: what is missing, no trailing period
   *  ("Deck not found", "Link not found"). */
  title: string;
  /** One sentence: why it might be gone. */
  hint: string;
  /** The one way back, to the place that lists what was missing (or, in a
   *  popout window, closing it). */
  action: Action;
  /** The heading level. `h1` for a page, which also names the tab; `h2` only
   *  where the page already has its h1 and its own title (the component
   *  catalog's specimen), so it leaves the tab alone. */
  headingAs?: 'h1' | 'h2';
  /**
   * For an item that lives in the signed-in account (a deck, binder, list,
   * cube): what to say when the account's first pull failed, so the item is
   * unknown rather than gone. "Not found" would be a false claim, so the page
   * is this heading over a `LoadError` whose Retry pulls again (E1164).
   */
  account?: { title: string; message: string };
}

/**
 * The one not-found state (STYLE_GUIDE components § Empty states, "Not
 * found"): an unknown route, a deck, binder, list, cube or pod that is gone,
 * a dead share link or profile. Heading, one sentence, one action back to a
 * useful place, on the shared `EmptyState`, so every dead end reads the same
 * inside the app and on a public page. The tab says what the page says: a
 * host passes `null` to its own `useDocumentTitle` while this renders, or its
 * title (set after this one) wins. `src/test/not-found-state.test.ts` fails on
 * a not-found surface that skips it.
 */
export function NotFoundState(props: Props) {
  // Only an account item reads the sync driver; an unknown route or a public
  // page never touches it.
  return props.account ? (
    <AccountNotFound {...props} account={props.account} />
  ) : (
    <Missing {...props} />
  );
}

function AccountNotFound(props: Props & { account: NonNullable<Props['account']> }) {
  const { account, headingAs = 'h1' } = props;
  const failed = useAccountLoadFailed();
  const [retrying, setRetrying] = useState(false);
  useDocumentTitle(headingAs !== 'h1' ? null : failed ? account.title : null);

  if (retrying) {
    return (
      <div className="page-loader page-loader--message" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <span className="page-loader-message">Loading…</span>
      </div>
    );
  }
  if (!failed) return <Missing {...props} />;
  const Heading = headingAs;
  return (
    <div className="not-found-load">
      <Heading className="not-found-load-title">{account.title}</Heading>
      <LoadError
        message={account.message}
        onRetry={() => {
          setRetrying(true);
          void retryAccountLoad().finally(() => setRetrying(false));
        }}
      />
    </div>
  );
}

function Missing({ title, hint, action, headingAs = 'h1' }: Props) {
  useDocumentTitle(headingAs === 'h1' ? title : null);
  return (
    <EmptyState
      taglineAs={headingAs}
      tagline={title}
      hint={hint}
      actions={
        'to' in action ? (
          <Button variant="primary" to={action.to}>
            {action.label}
          </Button>
        ) : (
          <Button variant="primary" onClick={action.onClick}>
            {action.label}
          </Button>
        )
      }
    />
  );
}
