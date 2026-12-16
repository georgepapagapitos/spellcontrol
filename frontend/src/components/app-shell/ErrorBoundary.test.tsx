// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetForTests } from '@/lib/util/chunk-reload';
import { ErrorBoundary } from './ErrorBoundary';

const reportError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/util/analytics', () => ({ reportError }));

function Bomb({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error('boom: some cryptic internal exception');
  return <div>All good</div>;
}

describe('ErrorBoundary', () => {
  // React logs the caught error to console in dev; expected noise, not a
  // real failure signal for these tests.
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  afterEach(() => consoleErrorSpy.mockClear());

  it('renders children normally when nothing throws', () => {
    render(
      <ErrorBoundary>
        <Bomb shouldThrow={false} />
      </ErrorBoundary>
    );
    expect(screen.getByText('All good')).toBeTruthy();
  });

  it('shows a fixed, friendly fallback — never the raw exception message', () => {
    render(
      <ErrorBoundary>
        <Bomb shouldThrow={true} />
      </ErrorBoundary>
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Something went wrong')).toBeTruthy();
    // The real message still reaches logger.error (console.error) for
    // diagnostics — it just never becomes user-facing copy.
    expect(screen.queryByText(/cryptic internal exception/)).toBeNull();
    // ...and the first-party beacon, so a render crash in production is
    // counted rather than invisible.
    expect(reportError).toHaveBeenCalledWith(
      'render',
      expect.objectContaining({ message: 'boom: some cryptic internal exception' })
    );
  });

  it('offers both a retry and a reload action, each with real button semantics', () => {
    const reloadSpy = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadSpy },
    });

    render(
      <ErrorBoundary>
        <Bomb shouldThrow={true} />
      </ErrorBoundary>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('"Retry" clears the error so the tree re-renders past a since-fixed cause', () => {
    let shouldThrow = true;
    function Toggle() {
      return <Bomb shouldThrow={shouldThrow} />;
    }

    render(
      <ErrorBoundary>
        <Toggle />
      </ErrorBoundary>
    );
    expect(screen.getByRole('alert')).toBeTruthy();

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(screen.getByText('All good')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// A deploy replaced the page's hashed chunk while this tab was open: the lazy
// import 404s, and re-rendering can never clear it. The 2026-09-28 task walk
// hit it twice on production, and "Retry" re-threw every time.
describe('ErrorBoundary: a chunk a deploy replaced', () => {
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const originalLocation = window.location;
  let reloadSpy: ReturnType<typeof vi.fn>;
  function StaleChunk(): never {
    throw new TypeError(
      'Failed to fetch dynamically imported module: https://spellcontrol.com/assets/HomePage-JNI35S0t.js'
    );
  }
  beforeEach(() => {
    sessionStorage.clear();
    _resetForTests();
    reportError.mockClear();
    reloadSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadSpy },
    });
    // The server answers the reachability check: this is a deploy.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 200 }))
    );
  });
  afterEach(() => {
    consoleErrorSpy.mockClear();
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('reloads once for the new build, and leaves the beacon to count it as a reload', async () => {
    render(
      <ErrorBoundary>
        <StaleChunk />
      </ErrorBoundary>
    );
    // While the server is asked, a loader, never a guess at "new version".
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByText(/new version/i)).toBeNull();
    await waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
    // analytics.reportError files a chunk error under `reload` once a reload is
    // under way (analytics.test.ts); the boundary only has to hand it over.
    expect(reportError).toHaveBeenCalledWith('render', expect.any(TypeError));
  });

  it("reloads for a page stylesheet the deploy replaced (Vite's CSS preload wording)", async () => {
    function StaleCss(): never {
      throw new Error('Unable to preload CSS for /assets/DeckEditorPage-Cq1x2a.css');
    }
    render(
      <ErrorBoundary>
        <StaleCss />
      </ErrorBoundary>
    );
    await waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
  });

  it('a second failure within the minute offers Reload, never a Retry that cannot work', () => {
    sessionStorage.setItem('sc-chunk-reload-at', String(Date.now()));
    render(
      <ErrorBoundary>
        <StaleChunk />
      </ErrorBoundary>
    );
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(screen.getByText('A new version is ready')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });
});

// P1-2 (audit 2026-12-15) and the review of #3351: a page chunk that can't
// load because the server can't be reached. The app boundary used to call
// that "A new version is ready" on a full-viewport card that replaced the
// shell, and a dead network with navigator.onLine still true reloaded onto
// the browser's error page. The route boundary (inside Layout) shows an
// honest offline state in the page area, keeps everything around it, and
// loads the page by itself once the server answers again.
describe('ErrorBoundary scope="route": a page chunk the network failed', () => {
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const originalLocation = window.location;
  let reloadSpy: ReturnType<typeof vi.fn>;
  let onLine: { mockRestore(): void; mockReturnValue(v: boolean): unknown };
  let serverFetch: ReturnType<typeof vi.fn>;
  const chunkError = () =>
    new TypeError(
      'Failed to fetch dynamically imported module: https://spellcontrol.com/assets/DiscoverDecksPage-x1.js'
    );
  beforeEach(() => {
    sessionStorage.clear();
    _resetForTests();
    reportError.mockClear();
    reloadSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadSpy },
    });
    onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    serverFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', serverFetch);
  });
  afterEach(() => {
    consoleErrorSpy.mockClear();
    onLine.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  function Shell({ children, resetKey = 'a' }: { children: React.ReactNode; resetKey?: string }) {
    return (
      <>
        <nav aria-label="Main">nav</nav>
        <ErrorBoundary scope="route" resetKey={resetKey}>
          {children}
        </ErrorBoundary>
      </>
    );
  }

  it('keeps the shell, says the device is offline as the page heading, and never reloads', () => {
    function Offline(): never {
      throw chunkError();
    }
    render(
      <Shell>
        <Offline />
      </Shell>
    );
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: "You're offline." })).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText(/new version/i)).toBeNull();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('onLine true but the server does not answer: the offline state, no reload', async () => {
    onLine.mockReturnValue(true);
    function Dead(): never {
      throw chunkError();
    }
    render(
      <Shell>
        <Dead />
      </Shell>
    );
    expect(screen.queryByText(/new version/i)).toBeNull();
    expect(await screen.findByText("You're offline.")).toBeTruthy();
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('sc-chunk-reload-at')).toBeNull();
  });

  it('loads the page by itself once the server answers after the online event', async () => {
    let fail = true;
    function Page() {
      if (fail) throw chunkError();
      return <p>Discover</p>;
    }
    render(
      <Shell>
        <Page />
      </Shell>
    );
    expect(screen.getByText("You're offline.")).toBeTruthy();
    fail = false;
    onLine.mockReturnValue(true);
    serverFetch.mockResolvedValue(new Response(null, { status: 200 }));
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(await screen.findByText('Discover')).toBeTruthy();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('the online event with the network not yet usable keeps the offline state, then retries with a backoff', async () => {
    vi.useFakeTimers();
    let fail = true;
    function Page() {
      if (fail) throw chunkError();
      return <p>Discover</p>;
    }
    render(
      <Shell>
        <Page />
      </Shell>
    );
    onLine.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    // Two checks so far, both unanswered: no retry, no reload.
    expect(serverFetch).toHaveBeenCalledTimes(2);
    expect(screen.getByText("You're offline.")).toBeTruthy();
    expect(reloadSpy).not.toHaveBeenCalled();
    // The network comes up before the next check.
    fail = false;
    serverFetch.mockResolvedValue(new Response(null, { status: 200 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(screen.getByText('Discover')).toBeTruthy();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('gives up after a few checks and leaves Retry', async () => {
    vi.useFakeTimers();
    function Page(): never {
      throw chunkError();
    }
    render(
      <Shell>
        <Page />
      </Shell>
    );
    onLine.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(serverFetch).toHaveBeenCalledTimes(4);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('online, a chunk that is truly gone still says a new version is ready, in the page area', () => {
    onLine.mockReturnValue(true);
    sessionStorage.setItem('sc-chunk-reload-at', String(Date.now()));
    function Gone(): never {
      throw chunkError();
    }
    render(
      <Shell>
        <Gone />
      </Shell>
    );
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(screen.getByText('A new version is ready.')).toBeTruthy();
    expect(screen.queryByText(/offline/i)).toBeNull();
  });

  it('a page that throws on arrival is caught once, not reset and caught again', () => {
    onLine.mockReturnValue(true);
    function Crash(): never {
      throw new Error('boom');
    }
    const { rerender } = render(
      <Shell resetKey="a">
        <p>Home</p>
      </Shell>
    );
    rerender(
      <Shell resetKey="b">
        <Crash />
      </Shell>
    );
    expect(screen.getByText('Something went wrong.')).toBeTruthy();
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('a new location clears an error it was already showing', async () => {
    function Page({ crash }: { crash: boolean }) {
      if (crash) throw chunkError();
      return <p>Search results</p>;
    }
    const { rerender } = render(
      <Shell resetKey="a">
        <Page crash />
      </Shell>
    );
    expect(screen.getByText("You're offline.")).toBeTruthy();
    rerender(
      <Shell resetKey="b">
        <Page crash={false} />
      </Shell>
    );
    expect(await screen.findByText('Search results')).toBeTruthy();
  });

  it('a Retry that fails again keeps focus in the fallback, not on the page body', async () => {
    function Offline(): never {
      throw chunkError();
    }
    render(
      <Shell>
        <Offline />
      </Shell>
    );
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    await act(async () => {});
    // Focus stays in the fallback (its heading or Retry), never on <body>.
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole('alert').contains(document.activeElement)).toBe(true);
  });
});
