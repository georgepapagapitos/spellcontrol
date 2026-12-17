// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A binder deep link must survive a device that has never cached the account.
 *
 * The defect (playtest batch 4, 2026-09-15): a full page load at
 * /collection/binders/<real id> landed on /collection/binders instead — in
 * under 0.7s, so a redirect, not a slow render. Proven by A/B with
 * .claude/tools/binder-deeplink.mjs: a cold browser context bounced, the same
 * id clicked in-app opened fine, and after warming the cache once the same
 * direct load worked.
 *
 * Cause: `hydrating` only covers reading IndexedDB. On a fresh browser there
 * is nothing in it, so the flag flips false with an EMPTY store while the
 * account's rows are still arriving from the first pull — and the
 * "no binders / no cards → the index owns those empty states" redirect fired
 * in that window. Real users hit it via a bookmark, a shared link, a new
 * browser, or a reload after clearing site data.
 *
 * No unit test could see it before this one, because every existing test
 * starts with the store already populated. These drive the empty-store window
 * directly.
 */

const syncMock = vi.hoisted(() => ({
  state: 'syncing' as 'idle' | 'syncing' | 'ready',
  error: false,
  pulledOnce: false,
  refreshNow: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/lib/sync', () => ({
  getSyncState: () => syncMock.state,
  hasSyncError: () => syncMock.error,
  hasPullError: () => syncMock.error,
  hasPulledOnce: () => syncMock.pulledOnce,
  refreshNow: syncMock.refreshNow,
  waitForPullQuiescent: () => Promise.resolve(),
  onSyncedChange: () => () => {},
}));

// Keep the page light: this is about the redirect decision, not rendering.
vi.mock('@/lib/collection/allocations', () => ({ useAllocations: () => new Map() }));
vi.mock('@/lib/binder/materialize', () => ({ materializeBinders: () => ({ binders: [] }) }));

import { BinderPage } from './BinderPage';
import { useCollectionStore } from '../store/collection';
import { useAuth } from '../store/auth';

const BINDER_ID = 'binder-abc';

function renderDeepLink() {
  return render(
    <MemoryRouter initialEntries={[`/collection/binders/${BINDER_ID}`]}>
      <Routes>
        <Route path="/collection/binders" element={<div>BINDER INDEX</div>} />
        <Route path="/collection/binders/:id" element={<BinderPage />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  syncMock.state = 'syncing';
  syncMock.error = false;
  syncMock.pulledOnce = false;
  syncMock.refreshNow.mockClear();
  // The state a cold device is in: local cache read (hydrating false) and
  // completely empty, with the account's rows still in flight.
  useCollectionStore.setState({ cards: [], binders: [], hydrating: false });
  useAuth.setState({ status: 'authed' });
});

describe('binder deep link on a device with no cached collection', () => {
  it('waits instead of bouncing to the index while the first pull is in flight', () => {
    renderDeepLink();
    expect(
      screen.queryByText('BINDER INDEX'),
      'a signed-in device whose rows have not arrived yet was sent to the index — ' +
        'the binder deep link is lost for anyone opening it on a new browser or device'
    ).toBeNull();
    expect(screen.getByRole('status')).toBeTruthy();
  });

  it('still bounces once sync has settled and the account really is empty', () => {
    // The redirect's original purpose, which must survive the fix: a genuinely
    // empty account belongs on the index, where the import call-to-action is.
    syncMock.state = 'ready';
    renderDeepLink();
    expect(screen.getByText('BINDER INDEX')).toBeTruthy();
  });

  // E1164 review, item 6: a failed FIRST pull used to bounce here too, onto
  // "No binders yet", a false empty state for an account that has binders.
  // The account is unknown, so the page says it could not load, with Retry.
  it('says the binders could not load when the first pull failed, and Retry pulls again', () => {
    syncMock.state = 'ready';
    syncMock.error = true;
    renderDeepLink();
    expect(screen.queryByText('BINDER INDEX')).toBeNull();
    expect(screen.queryByText(/not found/i)).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Binder' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe("Couldn't load your binders.");
    expect(document.title).toBe('Binder · SpellControl');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(syncMock.refreshNow).toHaveBeenCalledTimes(1);
  });

  it('still bounces when a later pull failed after the account was read once', () => {
    syncMock.state = 'ready';
    syncMock.error = true;
    syncMock.pulledOnce = true;
    renderDeepLink();
    expect(screen.getByText('BINDER INDEX')).toBeTruthy();
  });

  it('does not make a guest wait on a sync that will never run', () => {
    useAuth.setState({ status: 'guest' });
    syncMock.state = 'idle';
    renderDeepLink();
    expect(screen.getByText('BINDER INDEX')).toBeTruthy();
  });
});

// E1164 (P3-6): a link to a binder this account never had used to bounce to
// the index with no word, the same silent redirect sweep-3 ruled out for an
// unknown route. It now reads as the app's one not-found state. A binder that
// goes while it is open (deleted from its own menu) still lands on the index:
// BinderPage.delete.test.tsx.
describe('binder link that names no binder', () => {
  it('says the binder was not found, with one way back to Binders', () => {
    syncMock.state = 'ready';
    useCollectionStore.setState({
      cards: [{ copyId: 'c1', scryfallId: 's1', name: 'Sol Ring' } as never],
      binders: [{ id: 'another-binder', name: 'Another', filterGroups: [], sorts: [] } as never],
      hydrating: false,
    });
    renderDeepLink();
    expect(screen.queryByText('BINDER INDEX')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Binder not found' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to Binders' }).getAttribute('href')).toBe(
      '/collection/binders'
    );
    // The tab says what the page says, never another binder's name (the page
    // used to fall back to the first binder, so the tab read "Another").
    expect(document.title).toBe('Binder not found · SpellControl');
  });
});
