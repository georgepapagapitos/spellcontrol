// @vitest-environment happy-dom
/**
 * LoadError keeps keyboard focus across a retry (E1164 review, item 3). Every
 * host swaps the strip for its skeleton while the retry runs, which unmounts
 * the focused Retry button, and focus fell to <body>. The strip now moves
 * focus to the region the skeleton renders into, and back to Retry if the
 * load fails again.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { LoadError, _resetLoadErrorFocusForTests } from './LoadError';
import { describeHttpFailure } from '@/lib/api/fetch-utils';
import { SERVER_UNREACHABLE } from '@/lib/api';
import { scryfallErrorMessage } from '@/lib/cards/scryfall-fetch';

type Phase = 'error' | 'loading' | 'done';

let settle: ((ok: boolean) => void) | null = null;

/** A host shaped like every converted page: strip, skeleton, or content. */
function Host() {
  const [phase, setPhase] = useState<Phase>('error');
  const retry = () => {
    setPhase('loading');
    settle = (ok) => setPhase(ok ? 'done' : 'error');
  };
  return (
    <main>
      <h1>Friends</h1>
      <section data-testid="region">
        {phase === 'error' && <LoadError message="Couldn't load your friends." onRetry={retry} />}
        {phase === 'loading' && (
          <div role="status" aria-label="Loading friends" className="skeleton" />
        )}
        {phase === 'done' && <ul aria-label="Friends" />}
      </section>
      <button type="button">Elsewhere</button>
    </main>
  );
}

async function clickRetry() {
  const retry = screen.getByRole('button', { name: 'Retry' });
  retry.focus();
  fireEvent.click(retry);
  // settleFocus runs after the host's re-render, on a zero timeout.
  await act(() => new Promise((r) => setTimeout(r, 0)));
}

async function clickRetryNamed(name: string) {
  const retry = screen.getByRole('button', { name });
  retry.focus();
  fireEvent.click(retry);
  await act(() => new Promise((r) => setTimeout(r, 0)));
}

afterEach(() => {
  _resetLoadErrorFocusForTests();
  settle = null;
});

describe('LoadError', () => {
  it('puts the alert on the message only, not the button', () => {
    render(<LoadError message="Couldn't load your friends." onRetry={() => {}} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe("Couldn't load your friends.");
    expect(alert.querySelector('button')).toBeNull();
  });

  it('keeps focus on the page while the retry runs, then on Retry when it fails again', async () => {
    render(<Host />);
    await clickRetry();
    const region = screen.getByTestId('region');
    expect(document.activeElement, 'focus fell to <body> when the strip unmounted').toBe(region);
    expect(region.getAttribute('tabindex')).toBe('-1');

    act(() => settle?.(false));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retry' }));
    // The hop made the region focusable for one move only.
    expect(region.hasAttribute('tabindex')).toBe(false);
  });

  it('leaves focus in the region the content renders into when the retry succeeds', async () => {
    render(<Host />);
    await clickRetry();
    act(() => settle?.(true));
    expect(screen.getByRole('list', { name: 'Friends' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('region'));
  });

  // A page that shows only a heading and the strip (an account item whose
  // first pull failed) is replaced wholesale by the loaded page.
  it('moves focus to the new page heading when the content replaces the region', async () => {
    function Page() {
      const [phase, setPhase] = useState<Phase>('error');
      const retry = () => {
        setPhase('loading');
        settle = (ok) => setPhase(ok ? 'done' : 'error');
      };
      return phase === 'done' ? (
        <main key="page">
          <h1>Krenko</h1>
        </main>
      ) : (
        <div key="failed">
          <h1>Deck</h1>
          {phase === 'error' ? (
            <LoadError message="Couldn't load your decks." onRetry={retry} />
          ) : (
            <p role="status">Loading…</p>
          )}
        </div>
      );
    }
    render(<Page />);
    await clickRetry();
    await act(async () => {
      settle?.(true);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Krenko' }));
  });

  it('does not pull focus back from a user who moved on', async () => {
    render(<Host />);
    await clickRetry();
    screen.getByRole('button', { name: 'Elsewhere' }).focus();
    act(() => settle?.(false));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Elsewhere' }));
  });

  it('keeps focus on Retry for an inline host that retries in place', () => {
    const { rerender } = render(
      <LoadError message="Couldn't load more decks." onRetry={() => {}} />
    );
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    rerender(<LoadError message="Couldn't load more decks." onRetry={() => {}} retrying />);
    const busy = screen.getByRole('button', { name: 'Retrying…' });
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(busy);
  });

  // An inline host retries in place, so focus stays on Retry while it asks.
  // When the load succeeds the strip goes, and focus used to fall to <body>.
  function InlineHost({ emptyOnSuccess = false }: { emptyOnSuccess?: boolean }) {
    const [phase, setPhase] = useState<Phase>('error');
    const retry = () => {
      setPhase('loading');
      settle = (ok) => setPhase(ok ? 'done' : 'error');
    };
    return (
      <main>
        <h1>Discover</h1>
        <section data-testid="rail">
          <h2>Trending</h2>
          {phase === 'done' ? (
            emptyOnSuccess ? null : (
              <ul aria-label="Trending decks" />
            )
          ) : (
            <LoadError
              message="Couldn't load trending decks."
              onRetry={retry}
              retrying={phase === 'loading'}
            />
          )}
        </section>
        <button type="button">Elsewhere</button>
      </main>
    );
  }

  async function settleAndFlush(ok: boolean) {
    await act(async () => {
      settle?.(ok);
      await new Promise((r) => setTimeout(r, 0));
    });
  }

  it('moves focus to the region heading when an inline retry succeeds', async () => {
    render(<InlineHost />);
    await clickRetry();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retrying…' }));
    await settleAndFlush(true);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Trending' }));
  });

  it('never drops to the body when the inline host renders nothing on success', async () => {
    function RailThatVanishes() {
      const [phase, setPhase] = useState<Phase>('error');
      const retry = () => {
        setPhase('loading');
        settle = (ok) => setPhase(ok ? 'done' : 'error');
      };
      return (
        <main>
          <h1>Discover</h1>
          <div data-testid="panel">
            {phase !== 'done' && (
              <section>
                <LoadError
                  message="Couldn't load trending decks."
                  onRetry={retry}
                  retrying={phase === 'loading'}
                />
              </section>
            )}
            <ul aria-label="Decks" />
          </div>
        </main>
      );
    }
    render(<RailThatVanishes />);
    await clickRetry();
    await settleAndFlush(true);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(screen.getByTestId('panel'));
  });

  it('puts focus back on Retry when an inline retry fails again', async () => {
    render(<InlineHost />);
    await clickRetry();
    await settleAndFlush(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retry' }));
  });

  it('re-announces a second failure with a fresh live region', async () => {
    render(<InlineHost />);
    const first = screen.getByRole('alert');
    await clickRetry();
    expect(screen.getByRole('alert')).toBe(first);
    await settleAndFlush(false);
    const second = screen.getByRole('alert');
    expect(second).not.toBe(first);
    expect(first.isConnected).toBe(false);
    expect(second.textContent).toBe("Couldn't load trending decks.");
  });

  it("hops to the page's h1 when the strip sat in a page-level container", async () => {
    function HubLike() {
      const [phase, setPhase] = useState<Phase>('error');
      const retry = () => {
        setPhase('loading');
        settle = (ok) => setPhase(ok ? 'done' : 'error');
      };
      return (
        <div className="hub-page">
          <h1>Social</h1>
          <nav aria-label="Social tabs">
            <a href="#trades">Trades</a>
          </nav>
          {phase === 'error' && <LoadError message="Couldn't load trades." onRetry={retry} />}
          {phase === 'loading' && <div className="skeleton" aria-hidden="true" />}
        </div>
      );
    }
    render(<HubLike />);
    await clickRetry();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Social' }));
    await settleAndFlush(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retry' }));
  });

  // Two sections that load on their own (FriendHub, Discover). Retrying A
  // and B failing for the first time is not A failing again: every ancestor
  // up to <body> holds B too, so only the nearest one still on the page may
  // count as A's region.
  it("never moves focus to a sibling section's strip that fails while a retry is pending", async () => {
    let failB: (() => void) | null = null;
    function TwoSections() {
      const [a, setA] = useState<Phase>('error');
      const [b, setB] = useState<'loading' | 'error'>('loading');
      useEffect(() => {
        failB = () => setB('error');
      }, []);
      const retry = () => {
        setA('loading');
        settle = (ok) => setA(ok ? 'done' : 'error');
      };
      return (
        <main>
          <h1>Friends</h1>
          <section data-testid="a">
            <h2>Requests</h2>
            {a === 'error' && (
              <LoadError message="Couldn't load requests." onRetry={retry} retryLabel="Retry A" />
            )}
            {a === 'loading' && <div className="skeleton" aria-hidden="true" />}
          </section>
          <section data-testid="b">
            <h2>Activity</h2>
            {b === 'error' && (
              <LoadError
                message="Couldn't load activity."
                onRetry={() => {}}
                retryLabel="Retry B"
              />
            )}
          </section>
        </main>
      );
    }
    render(<TwoSections />);
    await clickRetryNamed('Retry A');
    const heading = screen.getByRole('heading', { name: 'Requests' });
    expect(document.activeElement).toBe(heading);
    await act(async () => {
      failB?.();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.activeElement, "B's first failure took focus from A's retry").toBe(heading);
    // A failing again still brings focus back to A's own Retry.
    await settleAndFlush(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retry A' }));
  });

  it('stops watching focus when the route changes before the retry settles', async () => {
    let navigate: (() => void) | null = null;
    function App() {
      const [route, setRoute] = useState<'decks' | 'play'>('decks');
      useEffect(() => {
        navigate = () => {
          window.history.pushState({}, '', '/play');
          setRoute('play');
        };
      }, []);
      return route === 'decks' ? (
        <Host />
      ) : (
        <main>
          <h1>Play</h1>
          <p>Nothing focusable here.</p>
        </main>
      );
    }
    window.history.pushState({}, '', '/decks');
    render(<App />);
    await clickRetry();
    await act(async () => {
      navigate?.();
      await new Promise((r) => setTimeout(r, 0));
    });
    // The new page's h1 never takes focus for the old page's retry.
    const h1 = screen.getByRole('heading', { name: 'Play' });
    expect(h1.hasAttribute('tabindex')).toBe(false);
    expect(document.activeElement).not.toBe(h1);
    window.history.pushState({}, '', '/');
  });

  it("stops watching focus when the strip's dialog closes before the retry settles", async () => {
    let close: (() => void) | null = null;
    function PageWithDialog() {
      const [open, setOpen] = useState(true);
      const [phase, setPhase] = useState<Phase>('error');
      useEffect(() => {
        close = () => setOpen(false);
      }, []);
      const retry = () => {
        setPhase('loading');
        settle = (ok) => setPhase(ok ? 'done' : 'error');
      };
      return (
        <>
          <main>
            <h1>Deck</h1>
          </main>
          {open && (
            <div role="dialog" aria-label="Printings">
              <section>
                {phase === 'error' && (
                  <LoadError message="Couldn't load printings." onRetry={retry} />
                )}
                {phase === 'loading' && <div className="skeleton" aria-hidden="true" />}
              </section>
            </div>
          )}
        </>
      );
    }
    render(<PageWithDialog />);
    await clickRetry();
    await act(async () => {
      close?.();
      await new Promise((r) => setTimeout(r, 0));
    });
    const h1 = screen.getByRole('heading', { name: 'Deck' });
    expect(h1.hasAttribute('tabindex')).toBe(false);
    expect(document.activeElement).not.toBe(h1);
  });

  it('makes a partial failure a polite status with the same strip', () => {
    render(<LoadError tone="partial" message="1 image didn't load." onRetry={() => {}} />);
    expect(screen.queryByRole('alert')).toBeNull();
    const status = screen.getByRole('status');
    expect(status.textContent).toBe("1 image didn't load.");
    expect(status.parentElement?.className).toBe('load-error');
  });
});

// E1166: the shared failure strings keep "try again" for their toast and form
// readers, and reach LoadError hosts too (admin lists, printings, combos, card
// search). Beside a Retry the clause is dropped; with no Retry it stays.
describe('LoadError and the shared failure strings', () => {
  it.each([
    ['408/504', describeHttpFailure(504), 'That took too long.'],
    ['5xx', describeHttpFailure(502), "The server isn't responding right now."],
    ['import network failure', SERVER_UNREACHABLE, "The server isn't responding."],
    ['Scryfall 5xx', scryfallErrorMessage(503), 'Scryfall is temporarily unavailable.'],
    [
      'Scryfall unreachable',
      scryfallErrorMessage(null),
      "Couldn't reach Scryfall. Check your connection.",
    ],
    [
      'wrapped',
      `Couldn't check combos. ${describeHttpFailure(503)}`,
      "Couldn't check combos. The server isn't responding right now.",
    ],
  ])('drops the try-again clause beside Retry: %s', (_name, message, shown) => {
    render(<LoadError message={message} onRetry={() => {}} />);
    const text = screen.getByRole('alert').textContent ?? '';
    expect(text).toBe(shown);
    expect(text).not.toMatch(/try again/i);
  });

  it('keeps it when there is no Retry to press', () => {
    render(<LoadError message={describeHttpFailure(502)} />);
    expect(screen.getByRole('alert').textContent).toMatch(/Try again in a moment\.$/);
  });
});
