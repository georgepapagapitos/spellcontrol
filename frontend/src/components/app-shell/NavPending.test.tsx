// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retryableLazy } from '@/lib/util/retryable-lazy';
import { ErrorBoundary } from './ErrorBoundary';
import { Header } from './Header';
import { HubTabsNav } from './HubTabsNav';
import { MobileTabBar } from './MobileTabBar';
import { NAV_SLOW_MS, NavPendingProvider } from './NavPending';

/** A page whose chunk arrives when the test says so. */
function slowPage(title: string) {
  let arrive!: () => void;
  let fail!: (e: Error) => void;
  const chunk = new Promise<{ default: () => React.JSX.Element }>((resolve, reject) => {
    arrive = () => resolve({ default: () => <h1>{title}</h1> });
    fail = reject;
  });
  return { Page: retryableLazy(() => chunk), arrive, fail };
}

function renderApp() {
  const play = slowPage('Play page');
  const decks = slowPage('Decks page');
  render(
    <BrowserRouter>
      <NavPendingProvider>
        <Header />
        <ErrorBoundary scope="route">
          <Suspense fallback={<p>loader</p>}>
            <Routes>
              <Route
                path="/collection"
                element={
                  <>
                    <h1>Collection page</h1>
                    <HubTabsNav
                      ariaLabel="Hub"
                      tabs={[
                        { to: '/collection', label: 'Cards', active: true },
                        { to: '/collection/sets', label: 'Sets', active: false },
                      ]}
                    />
                  </>
                }
              />
              <Route path="/collection/sets" element={<play.Page />} />
              <Route path="/play" element={<play.Page />} />
              <Route path="/decks" element={<decks.Page />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
        <MobileTabBar />
      </NavPendingProvider>
    </BrowserRouter>
  );
  return { play, decks };
}

const bar = () => screen.getByRole('navigation', { name: 'Primary mobile' });
const tab = (nav: HTMLElement, to: string) =>
  nav.querySelector<HTMLAnchorElement>(`a[href="${to}"]`)!;
const hrefs = (nav: HTMLElement, selector: string) =>
  [...nav.querySelectorAll(selector)].map((a) => a.getAttribute('href'));
const selected = (nav = bar()) => hrefs(nav, 'a.active');
const current = (nav = bar()) => hrefs(nav, 'a[aria-current="page"]');
const spinners = (nav = bar()) => nav.querySelectorAll('.nav-pending').length;
const said = () => document.querySelector('[data-nav-status]')!.textContent;
const settle = () => act(async () => void (await Promise.resolve()));
async function tap(el: HTMLElement) {
  fireEvent.click(el, { button: 0 });
  await settle();
}

beforeEach(() => window.history.replaceState(null, '', '/collection'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a tab tapped before its page is ready', () => {
  it('is selected at once, while aria-current stays on the page showing', async () => {
    const { play } = renderApp();
    const header = screen.getByRole('navigation', { name: 'Primary' });
    await tap(tab(bar(), '/play'));

    expect(screen.getByRole('heading', { name: 'Collection page' })).toBeTruthy();
    for (const nav of [bar(), header]) {
      expect(selected(nav)).toEqual(['/play']);
      expect(current(nav)).toEqual(['/collection']);
      expect(spinners(nav)).toBe(1);
    }

    await act(async () => play.arrive());
    await screen.findByRole('heading', { name: 'Play page' });
    expect(selected()).toEqual(['/play']);
    expect(current()).toEqual(['/play']);
    expect(spinners()).toBe(0);
  });

  it('says the wait only once it is long', async () => {
    vi.useFakeTimers();
    renderApp();
    await tap(tab(bar(), '/play'));
    act(() => void vi.advanceTimersByTime(NAV_SLOW_MS - 1));
    expect(said()).toBe('');
    act(() => void vi.advanceTimersByTime(1));
    expect(said()).toBe('Loading Play');
  });

  it('holds the spinner back by the same delay in CSS', () => {
    const read = (name: string) => readFileSync(`src/styles/${name}`, 'utf8');
    expect(read('tokens.css')).toContain(`--motion-patience: ${NAV_SLOW_MS}ms;`);
    expect(read('responsive-nav.css')).toContain('transition: opacity 0s var(--motion-patience);');
  });

  it('keeps the selected tab visible under forced colours', () => {
    const css = readFileSync('src/styles/responsive-nav.css', 'utf8');
    const block = css.slice(css.indexOf('@media (forced-colors: active)'));
    expect(block).toMatch(/\.mobile-tab-bar-link\.active::before,[^{]*{\s*border: 2px solid;/);
    expect(block).toMatch(/\.site-nav-link\.active,[^{]*{\s*text-decoration: underline 2px;/);
  });

  it('follows a second tap, and Back to the page showing', async () => {
    const { decks } = renderApp();
    await tap(tab(bar(), '/play'));
    await tap(tab(bar(), '/decks'));
    expect(selected()).toEqual(['/decks']);
    expect(spinners()).toBe(1);

    await act(async () => {
      window.history.replaceState(null, '', '/collection');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(selected()).toEqual(['/collection']);
    expect(spinners()).toBe(0);
    expect(said()).toBe('');

    // The page left behind arriving later changes nothing.
    await act(async () => decks.arrive());
    expect(screen.getByRole('heading', { name: 'Collection page' })).toBeTruthy();
    expect(selected()).toEqual(['/collection']);
  });

  it('does not stack a history entry when tapped again', async () => {
    renderApp();
    await tap(tab(bar(), '/play'));
    const entries = window.history.length;
    await tap(tab(bar(), '/play'));
    expect(window.history.length).toBe(entries);
  });

  it('keeps the tab of a page that failed to load, with no spinner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { play } = renderApp();
    await tap(tab(bar(), '/play'));
    await act(async () => play.fail(new Error('boom')));
    await screen.findByRole('alert');
    expect(selected()).toEqual(['/play']);
    expect(current()).toEqual(['/play']);
    expect(spinners()).toBe(0);
  });

  it('selects a hub strip tab the same way', async () => {
    renderApp();
    const hub = screen.getByRole('navigation', { name: 'Hub' });
    await tap(tab(hub, '/collection/sets'));
    expect(selected(hub)).toEqual(['/collection/sets']);
    expect(current(hub)).toEqual(['/collection']);
    expect(spinners(hub)).toBe(1);
  });
});
