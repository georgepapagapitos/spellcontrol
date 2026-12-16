import '@/styles/shared.css';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useDocumentTitle } from '@/lib/util/use-document-title';
import { LoadError } from '@/components/shared/LoadError';
import { NotFoundState } from '@/components/shared/NotFoundState';

interface Props {
  children: ReactNode;
  action?: ReactNode;
  /** Footer CTA copy — override on surfaces where "binders & decks" misses
      (e.g. game nights). */
  ctaLabel?: string;
}

/**
 * Brand chrome for the public surfaces that deliberately sit OUTSIDE the app
 * shell: the game-night pages and the public playtest table. Both are
 * full-screen, chrome-owning surfaces where the app header/nav would be in the
 * way. Everything else public — /s/:token, /d/:slug, /u/:username — renders as
 * a normal page inside <Layout> instead, so a reader gets the same navigation
 * they'd have anywhere else in the app.
 *
 * Owns the page's <main> landmark (the views it wraps render a plain <div>),
 * exactly as <Layout> does for in-app pages.
 */
export function SharedShell({ children, action, ctaLabel }: Props) {
  return (
    <div className="shared-shell">
      <header className="shared-brandbar">
        <Link className="shared-brand" to="/">
          <span className="shared-brand-text">SpellControl</span>
        </Link>
        {action && <div className="shared-brandbar-action">{action}</div>}
      </header>

      <main className="shared-shell-main">{children}</main>

      <footer className="shared-footer">
        <Link className="shared-footer-cta" to="/">
          {ctaLabel ?? 'Plan your own binders & decks'}
        </Link>
        <p className="shared-footer-fineprint">
          Card data from{' '}
          <a href="https://scryfall.com" target="_blank" rel="noopener noreferrer">
            Scryfall
          </a>
        </p>
      </footer>
    </div>
  );
}

interface LoadingViewProps {
  /** Override for a surface loading something more specific than the page
   *  itself (e.g. "Loading deck…"). */
  label?: string;
}

/** Shared pending state for any `SharedShell`-wrapped public page: the app's
 *  page spinner plus a visible, `aria-busy` label — never a bare "Loading…"
 *  with no motion. Shared by every public page, like `NotFoundView` below. */
export function LoadingView({ label = 'Loading…' }: LoadingViewProps) {
  return (
    <div className="shared-view shared-view--loading" aria-busy="true">
      <span className="spinner" aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

interface NotFoundViewProps {
  title?: string;
  message?: string;
}

/**
 * Shared "nothing here" dead end for the public pages (/s/:token, /d/:slug,
 * /u/:username, /b/ and /l/, the game-night links). It is the app's one
 * not-found state, `NotFoundState`, in the public page's column: heading, one
 * sentence, one way back. Defaults preserve `/s/:token`'s original copy;
 * callers with a different subject pass their own `title`/`message`. The tab
 * says what the page says (E344), so a bookmark of a dead link keeps naming it.
 */
export function NotFoundView({
  title = 'Link not found',
  message = 'This share link is invalid or has been revoked.',
}: NotFoundViewProps) {
  return (
    <div className="shared-view">
      <NotFoundState
        title={title}
        hint={message}
        action={{ label: 'Go to SpellControl', to: '/' }}
      />
    </div>
  );
}

interface ErrorViewProps {
  /** The page's heading and the tab's title: what was being opened ("Shared
   *  link", "Deck", "@name"). The failure itself is the strip's sentence. */
  title: string;
  message: string;
  /** Required: a failed fetch on a public link is usually a dropped
   *  connection, and a stranger with no app to fall back on needs a way to
   *  ask again that is not "go somewhere else". The caller swaps back to its
   *  loading state while the retry runs. */
  onRetry: () => void;
}

/** Shared network/unexpected-error state for the public pages: the page's
 *  heading over the app's one failed-load strip (`LoadError`), the same
 *  recipe a failed list shows inside the app. The page chrome around it (the
 *  app nav, or the public brand bar) is the way out. */
export function ErrorView({ title, message, onRetry }: ErrorViewProps) {
  useDocumentTitle(title);
  return (
    <div className="shared-view">
      <h1 className="shared-view-title">{title}</h1>
      <LoadError message={message} onRetry={onRetry} />
    </div>
  );
}
