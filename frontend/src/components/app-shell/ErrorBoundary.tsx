import { reportError } from '@/lib/util/analytics';
import { logger } from '@/lib/util/logger';
import { Component, createRef, type ReactNode } from 'react';
import { Button } from '@/components/shared/Button';
import { EmptyState } from '@/components/shared/EmptyState';
import { Surface } from '@/components/shared/Surface';
import {
  chunkRecoveryStatus,
  isChunkLoadError,
  isServerUnreachable,
  onChunkRecoveryChange,
  recoverFromChunkError,
  reloadBudgetLeft,
  retryFailedChunks,
  serverReachable,
} from '@/lib/util/chunk-reload';
import { focusArrivalHeading } from '@/lib/util/scroll-to-heading';

interface Props {
  children: ReactNode;
  /**
   * `app` (the default) is the last-resort boundary around the whole tree in
   * main.tsx: its fallback fills the viewport. `route` sits inside the shell
   * (Layout), around the page outlet, so a page that fails to load or render
   * keeps the header and tab bar, and the player can go somewhere that works.
   */
  scope?: 'app' | 'route';
  /** A route boundary clears an error it was already showing when this
   *  changes (the location key), so leaving a failed page shows the next one. */
  resetKey?: string;
}

interface State {
  error: Error | null;
}

/** Which fallback a caught error gets. */
type Fallback = 'offline' | 'pending' | 'new-version' | 'crash';

/**
 * After the `online` event, how long to wait before each reachability check.
 * An interface comes up before DNS or the upstream does, so the first check
 * often fails; a few spaced tries catch the network once it is usable.
 */
const ONLINE_RETRY_DELAYS_MS = [0, 1000, 3000, 7000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fallbackFor(error: Error): Fallback {
  if (!isChunkLoadError(error)) return 'crash';
  // The server can't be reached: the chunk is fine, the network isn't. No
  // reload, and no "new version" claim.
  if (isServerUnreachable()) return 'offline';
  const status = chunkRecoveryStatus();
  if (status === 'checking' || status === 'reloading') return 'pending';
  // componentDidCatch runs after this first render and starts the check when
  // a reload is still allowed: show the loader, not a guess, until it answers.
  return reloadBudgetLeft() ? 'pending' : 'new-version';
}

/** True when focus went nowhere (its control unmounted, or nothing had it). */
function focusIsLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };
  private mounted = false;
  private unsubscribe: (() => void) | null = null;
  /** Bumped to cancel a pending `online` retry loop. */
  private onlineRun = 0;
  /** A retry cleared the error with focus on the fallback; refocus the page. */
  private refocusAfterRetry = false;
  private refocusObserver: MutationObserver | null = null;
  private fallbackRef = createRef<HTMLDivElement>();

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // A page chunk that a deploy replaced: reload once for the new build
    // rather than show an error the Retry button can never clear. The beacon
    // still hears about it, and counts it as a reload rather than a crash.
    // When the server can't be reached, recoverFromChunkError declines and
    // the offline state shows.
    if (!recoverFromChunkError(error)) logger.error('[ErrorBoundary]', error, info.componentStack);
    reportError('render', error);
  }

  componentDidMount() {
    this.mounted = true;
    window.addEventListener('online', this.onOnline);
    // The fallback follows the reachability check as it answers.
    this.unsubscribe = onChunkRecoveryChange(() => {
      if (this.state.error) this.forceUpdate();
    });
  }

  componentWillUnmount() {
    this.mounted = false;
    this.onlineRun += 1;
    window.removeEventListener('online', this.onOnline);
    this.unsubscribe?.();
    this.refocusObserver?.disconnect();
  }

  componentDidUpdate(prevProps: Props, prevState: State) {
    // Reset only an error that was already showing before the key changed. A
    // page that throws on arrival sets its error in this same update, and
    // resetting that would render it, and catch it, a second time.
    if (
      this.state.error &&
      this.state.error === prevState.error &&
      prevProps.resetKey !== this.props.resetKey
    ) {
      void this.retry();
    }
    if (this.state.error && this.state.error !== prevState.error && focusIsLost()) {
      // A Retry that failed again unmounted the button that had focus.
      const el = this.fallbackRef.current;
      if (el) focusArrivalHeading(el);
    }
    if (!this.state.error && prevState.error && this.refocusAfterRetry) {
      this.refocusAfterRetry = false;
      this.focusRecoveredPage();
    }
  }

  /**
   * After a successful retry, move focus to the page's <h1> the way Layout
   * does on arrival. Layout only does it on a route change, and a recovery
   * is not one. The heading may paint a moment later (the chunk is loading).
   */
  private focusRecoveredPage() {
    if (this.props.scope !== 'route') return;
    const main = document.getElementById('app-main');
    if (!main || focusArrivalHeading(main)) return;
    this.refocusObserver?.disconnect();
    const observer = new MutationObserver(() => {
      if (!focusIsLost() || focusArrivalHeading(main)) observer.disconnect();
    });
    observer.observe(main, { childList: true, subtree: true });
    this.refocusObserver = observer;
    setTimeout(() => observer.disconnect(), 10_000);
  }

  /**
   * Back online. The interface can come up before the network is usable, so
   * retry only once the server answers, checking a few times with a backoff.
   * If it never answers, the offline state stays and Retry still works.
   */
  private onOnline = () => {
    if (!this.state.error || !isChunkLoadError(this.state.error)) return;
    const run = ++this.onlineRun;
    void (async () => {
      for (const wait of ONLINE_RETRY_DELAYS_MS) {
        if (wait) await sleep(wait);
        if (run !== this.onlineRun || !this.mounted || !this.state.error) return;
        if (await serverReachable()) {
          if (run === this.onlineRun && this.mounted && this.state.error) void this.retry();
          return;
        }
      }
    })();
  };

  /** Clear the error and let a failed page chunk import again. */
  private retry = async () => {
    this.onlineRun += 1;
    const el = this.fallbackRef.current;
    const focusInFallback = !!el && (el.contains(document.activeElement) || focusIsLost());
    await retryFailedChunks();
    if (!this.mounted || !this.state.error) return;
    this.refocusAfterRetry = focusInFallback;
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const fallback = fallbackFor(error);
    return this.props.scope === 'route' ? this.renderRoute(fallback) : this.renderApp(fallback);
  }

  /**
   * Inside the shell: the page area says what happened, the nav stays. The
   * state is the page's <h1>, so arrival focus and heading navigation find
   * it, and it is an alert (STYLE_GUIDE: a load failure is `role="alert"`).
   */
  private renderRoute(fallback: Fallback) {
    if (fallback === 'pending') return <PageLoader />;
    const reload = (variant?: 'primary') => (
      <Button variant={variant} onClick={() => window.location.reload()}>
        Reload page
      </Button>
    );
    const retry = (
      <Button variant="primary" onClick={() => void this.retry()}>
        Retry
      </Button>
    );
    const [tagline, hint, actions]: [string, string, ReactNode] =
      fallback === 'offline'
        ? ["You're offline.", "This page opens once you're back online.", retry]
        : fallback === 'new-version'
          ? ['A new version is ready.', 'Reload to open this page.', reload('primary')]
          : [
              'Something went wrong.',
              'Retry, or reload the page.',
              <>
                {retry}
                {reload()}
              </>,
            ];
    return (
      <div role="alert" ref={this.fallbackRef}>
        <EmptyState taglineAs="h1" tagline={tagline} hint={hint} actions={actions} />
      </div>
    );
  }

  /** The whole tree failed: a full-viewport card is all there is to show. */
  private renderApp(fallback: Fallback) {
    if (fallback === 'pending') return <PageLoader />;
    if (fallback === 'offline') {
      return (
        <div className="error-boundary-page" ref={this.fallbackRef}>
          <Surface as="div" variant="framed" className="error-boundary-card" role="alert">
            <h1 className="auth-title">{"You're offline"}</h1>
            <p className="auth-subtitle">{"SpellControl opens once you're back online."}</p>
            <div className="error-boundary-actions">
              <Button variant="primary" onClick={() => void this.retry()}>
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
        <div className="error-boundary-page" ref={this.fallbackRef}>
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
      <div className="error-boundary-page" ref={this.fallbackRef}>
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

/** The same loader Layout shows while a page chunk arrives. */
function PageLoader() {
  return (
    <div className="page-loader" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span className="visually-hidden">Loading</span>
    </div>
  );
}
