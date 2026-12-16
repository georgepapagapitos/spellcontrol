import { reportError } from '@/lib/util/analytics';
import { logger } from '@/lib/util/logger';
import { Component, type ReactNode } from 'react';
import { Button } from '@/components/shared/Button';
import { EmptyState } from '@/components/shared/EmptyState';
import { Surface } from '@/components/shared/Surface';
import {
  isChunkLoadError,
  isOffline,
  recoverFromChunkError,
  retryFailedChunks,
} from '@/lib/util/chunk-reload';

interface Props {
  children: ReactNode;
  /**
   * `app` (the default) is the last-resort boundary around the whole tree in
   * main.tsx: its fallback fills the viewport. `route` sits inside the shell
   * (Layout), around the page outlet, so a page that fails to load or render
   * keeps the header and tab bar, and the player can go somewhere that works.
   */
  scope?: 'app' | 'route';
  /** A route boundary clears its error when this changes (the pathname), so
   *  leaving a failed page shows the next one. */
  resetKey?: string;
}

interface State {
  error: Error | null;
}

/** Which fallback a caught error gets. */
type Fallback = 'offline' | 'new-version' | 'crash';

function fallbackFor(error: Error): Fallback {
  if (!isChunkLoadError(error)) return 'crash';
  // Offline, a page chunk failed because the device can't reach the server,
  // not because a deploy replaced it: no reload, and no "new version" claim.
  return isOffline() ? 'offline' : 'new-version';
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // A page chunk that a deploy replaced: reload once for the new build
    // rather than show an error the Retry button can never clear. The beacon
    // still hears about it, and counts it as a reload rather than a crash.
    // Offline, recoverFromChunkError declines and the offline state shows.
    if (!recoverFromChunkError(error)) logger.error('[ErrorBoundary]', error, info.componentStack);
    reportError('render', error);
  }

  componentDidMount() {
    window.addEventListener('online', this.onOnline);
  }

  componentWillUnmount() {
    window.removeEventListener('online', this.onOnline);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.retry();
  }

  /** Back online: a page that failed only for want of a network loads now. */
  private onOnline = () => {
    if (this.state.error && isChunkLoadError(this.state.error)) this.retry();
  };

  /** Clear the error and let a failed page chunk import again. */
  private retry = () => {
    retryFailedChunks();
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const fallback = fallbackFor(error);
    return this.props.scope === 'route' ? this.renderRoute(fallback) : this.renderApp(fallback);
  }

  /** Inside the shell: the page area says what happened, the nav stays. */
  private renderRoute(fallback: Fallback) {
    const reload = (variant?: 'primary') => (
      <Button variant={variant} onClick={() => window.location.reload()}>
        Reload page
      </Button>
    );
    const retry = (
      <Button variant="primary" onClick={this.retry}>
        Retry
      </Button>
    );
    if (fallback === 'offline') {
      return (
        <EmptyState
          status
          tagline="You're offline."
          hint="This page opens once you're back online."
          actions={retry}
        />
      );
    }
    if (fallback === 'new-version') {
      return (
        <EmptyState
          status
          tagline="A new version is ready."
          hint="Reload to open this page."
          actions={reload('primary')}
        />
      );
    }
    return (
      <EmptyState
        status
        tagline="Something went wrong."
        hint="Retry, or reload the page."
        actions={
          <>
            {retry}
            {reload()}
          </>
        }
      />
    );
  }

  /** The whole tree failed: a full-viewport card is all there is to show. */
  private renderApp(fallback: Fallback) {
    if (fallback === 'offline') {
      return (
        <div className="error-boundary-page">
          <Surface as="div" variant="framed" className="error-boundary-card" role="alert">
            <h1 className="auth-title">{"You're offline"}</h1>
            <p className="auth-subtitle">{"SpellControl opens once you're back online."}</p>
            <div className="error-boundary-actions">
              <Button variant="primary" onClick={this.retry}>
                Retry
              </Button>
            </div>
          </Surface>
        </div>
      );
    }
    if (fallback === 'new-version') {
      // The one-time reload already happened (or storage is off): say what
      // it is and offer the only thing that works.
      return (
        <div className="error-boundary-page">
          <Surface as="div" variant="framed" className="error-boundary-card" role="alert">
            <h1 className="auth-title">A new version is ready</h1>
            <p className="auth-subtitle">Reload to open this page.</p>
            <div className="error-boundary-actions">
              <Button variant="primary" onClick={() => window.location.reload()}>
                Reload page
              </Button>
            </div>
          </Surface>
        </div>
      );
    }
    return (
      <div className="error-boundary-page">
        <Surface as="div" variant="framed" className="error-boundary-card" role="alert">
          {/* A raw JS exception message is never user-facing copy (cryptic,
              sometimes alarming) — the real detail already went to
              logger.error above for debugging; this stays a fixed,
              honest line regardless of what actually threw. */}
          <h1 className="auth-title">Something went wrong</h1>
          <p className="auth-subtitle">Retry, or reload the page.</p>
          <div className="error-boundary-actions">
            <Button variant="primary" onClick={() => this.setState({ error: null })}>
              Retry
            </Button>
            <Button onClick={() => window.location.reload()}>Reload page</Button>
          </div>
        </Surface>
      </div>
    );
  }
}
