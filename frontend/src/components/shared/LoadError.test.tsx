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
});
