// @vitest-environment happy-dom
/**
 * LoadError keeps keyboard focus across a retry (E1164 review, item 3). Every
 * host swaps the strip for its skeleton while the retry runs, which unmounts
 * the focused Retry button, and focus fell to <body>. The strip now moves
 * focus to the region the skeleton renders into, and back to Retry if the
 * load fails again.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { LoadError, _resetLoadErrorFocusForTests } from './LoadError';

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

  it('makes a partial failure a polite status with the same strip', () => {
    render(<LoadError tone="partial" message="1 image didn't load." onRetry={() => {}} />);
    expect(screen.queryByRole('alert')).toBeNull();
    const status = screen.getByRole('status');
    expect(status.textContent).toBe("1 image didn't load.");
    expect(status.parentElement?.className).toBe('load-error');
  });
});
