// @vitest-environment happy-dom
/**
 * A failed first pull is not "none yet" (E1164 review, round 3). On a device
 * that never cached the account, GET /api/sync at 503 left every store empty,
 * and the index pages said "No decks yet." and "No binders yet." to someone
 * with decks and binders. With the account unread and the page's own store
 * empty, each index shows the account's LoadError, whose Retry pulls again.
 * Rows the device already cached still show, and the "yet" state is unchanged
 * once a pull has succeeded.
 */
import 'fake-indexeddb/auto';
import type { ReactElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const account = vi.hoisted(() => ({
  failed: false,
  retry: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/lib/sync/use-account-load', () => ({
  useAccountLoadFailed: () => account.failed,
  retryAccountLoad: () => account.retry(),
}));
vi.mock('../deck-builder/services/scryfall/client', () => ({
  getCardsByNames: vi.fn(() => Promise.resolve(new Map())),
}));

import { DecksIndexPage } from './DecksIndexPage';
import { BindersIndexPage } from './BindersIndexPage';
import { ListsPage } from './ListsPage';
import { CubeIndexPage } from './CubeIndexPage';
import { CollectionPage } from './CollectionPage';
import { useCollectionStore } from '../store/collection';
import { useCubeStore } from '../store/cube';
import { useDecksStore } from '../store/decks';

const PAGES: {
  kind: string;
  path: string;
  element: ReactElement;
  message: string;
  empty: RegExp;
}[] = [
  {
    kind: 'decks',
    path: '/decks',
    element: <DecksIndexPage />,
    message: "Couldn't load your decks.",
    empty: /No decks yet/,
  },
  {
    kind: 'binders',
    path: '/collection/binders',
    element: <BindersIndexPage />,
    message: "Couldn't load your binders.",
    empty: /No binders yet/,
  },
  {
    kind: 'lists',
    path: '/collection/lists',
    element: <ListsPage />,
    message: "Couldn't load your lists.",
    empty: /No lists yet/,
  },
  {
    kind: 'cubes',
    path: '/decks/cube',
    element: <CubeIndexPage />,
    message: "Couldn't load your cubes.",
    empty: /No cubes yet|Build your first cube|No saved cubes/i,
  },
  {
    kind: 'collection',
    path: '/collection',
    element: <CollectionPage />,
    message: "Couldn't load your collection.",
    empty: /./,
  },
];

function mount(path: string, element: ReactElement) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={path} element={element} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  account.failed = false;
  account.retry.mockClear();
  useCollectionStore.setState({ cards: [], lists: [], binders: [], hydrating: false } as never);
  useCubeStore.setState({ saved: [] } as never);
  useDecksStore.setState({ decks: [], hydrated: true } as never);
});

describe.each(PAGES)('$kind index', ({ path, element, message, empty }) => {
  it('shows the account LoadError, not an empty state, when the first pull failed', () => {
    account.failed = true;
    mount(path, element);
    expect(screen.getByRole('alert').textContent).toBe(message);
    if (path !== '/collection') expect(screen.queryByText(empty)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(account.retry).toHaveBeenCalledTimes(1);
  });

  it('keeps its empty state once the account has loaded', () => {
    mount(path, element);
    expect(screen.queryByRole('alert')).toBeNull();
    if (path !== '/collection') expect(screen.getAllByText(empty).length).toBeGreaterThan(0);
  });
});

describe('a warm cache still shows its rows after a failed pull', () => {
  it('lists', () => {
    account.failed = true;
    useCollectionStore.setState({
      lists: [{ id: 'l1', name: 'Wishlist', entries: [], createdAt: 1, updatedAt: 1 }],
    } as never);
    mount('/collection/lists', <ListsPage />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByText('Wishlist').length).toBeGreaterThan(0);
  });
});
