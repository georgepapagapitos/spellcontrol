// @vitest-environment happy-dom
/**
 * Every not-found host, on the DOM, not by a string scan (E1164 review):
 *
 * 1. The tab says what the page says. `useDocumentTitle` is a stack where the
 *    newest entry wins, and a parent's effect runs after its child's, so a host
 *    that kept its own title while rendering NotFoundState overrode the
 *    "… not found" title (the playtest log read "Log" over "Deck not found").
 * 2. A failed first pull is not "not found". With the account unread, the item
 *    is unknown, so the host shows the account's LoadError with a Retry that
 *    pulls again. The deck editor and binder hosts carry the same pair of
 *    tests next to their other gates (DeckEditorPage.delete, BinderPage.deeplink),
 *    driven through the sync module's real signals.
 */
import 'fake-indexeddb/auto';
import type { ReactElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const account = vi.hoisted(() => ({
  failed: false,
  retry: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/lib/sync/use-account-load', () => ({
  useAccountLoadFailed: () => account.failed,
  retryAccountLoad: () => account.retry(),
}));
vi.mock('@/styles/playtest.css', () => ({}));
vi.mock('../deck-builder/services/scryfall/client', () => ({
  getCardsByNames: vi.fn(() => Promise.resolve(new Map())),
}));

import { ListsPage } from './ListsPage';
import { CubeDetailPage } from './cube/CubeDetailPage';
import { PlaytestLogPage } from './PlaytestLogPage';
import { useCollectionStore } from '../store/collection';
import { useCubeStore } from '../store/cube';
import { useDecksStore } from '../store/decks';

const HOSTS = [
  {
    kind: 'list',
    path: '/collection/lists/gone',
    route: '/collection/lists/:id',
    element: <ListsPage />,
    notFound: 'List not found',
    account: { title: 'List', message: "Couldn't load your lists." },
  },
  {
    kind: 'cube',
    path: '/decks/cube/gone',
    route: '/decks/cube/:id',
    element: <CubeDetailPage />,
    notFound: 'Cube not found',
    account: { title: 'Cube', message: "Couldn't load your cubes." },
  },
  {
    kind: 'playtest log',
    path: '/decks/gone/playtest/log',
    route: '/decks/:id/playtest/log',
    element: <PlaytestLogPage />,
    notFound: 'Deck not found',
    account: { title: 'Deck', message: "Couldn't load your decks." },
  },
];

function mount(path: string, route: string, element: ReactElement) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={route} element={element} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  account.failed = false;
  account.retry.mockClear();
  document.title = 'SpellControl';
  useCollectionStore.setState({ cards: [], lists: [], binders: [], hydrating: false } as never);
  useCubeStore.setState({ saved: [] } as never);
  useDecksStore.setState({ decks: [], hydrated: true } as never);
});

afterEach(() => {
  Reflect.deleteProperty(window, 'opener');
});

describe.each(HOSTS)('$kind host', ({ path, route, element, notFound, account: copy }) => {
  it('names the tab after the not-found heading', () => {
    mount(path, route, element);
    expect(screen.getByRole('heading', { level: 1, name: notFound })).toBeTruthy();
    expect(document.title).toBe(`${notFound} · SpellControl`);
  });

  it('says the account could not load, with Retry, when the first pull failed', () => {
    account.failed = true;
    mount(path, route, element);
    expect(screen.queryByText(notFound)).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: copy.title })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(copy.message);
    expect(document.title).toBe(`${copy.title} · SpellControl`);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(account.retry).toHaveBeenCalledTimes(1);
  });
});

describe('playtest log popout', () => {
  it('offers to close the window, which is what its hint says to do', () => {
    Object.defineProperty(window, 'opener', { value: {}, configurable: true });
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    mount('/decks/gone/playtest/log', '/decks/:id/playtest/log', <PlaytestLogPage />);
    expect(screen.getByText('Open the log from the table again.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Go to Decks' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close window' }));
    expect(close).toHaveBeenCalledTimes(1);
    close.mockRestore();
  });
});
