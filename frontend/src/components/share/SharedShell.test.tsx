// @vitest-environment happy-dom
/**
 * E344: the dead-end states of the public surfaces used to keep the tab title
 * the server shell arrives with — the homepage card. A stranger following a
 * revoked link got a page headed "Deck not found" in a tab that said
 * "SpellControl — Organize MTG binders, build decks & track games", and that is
 * what a bookmark of it kept. The titles live in these two shared views so every
 * caller gets one, so they are tested here.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorView, NotFoundView } from './SharedShell';

const SHELL_TITLE = 'SpellControl — Organize MTG binders, build decks & track games';

beforeEach(() => {
  document.title = SHELL_TITLE;
});
afterEach(() => {
  document.title = SHELL_TITLE;
});

const renderIn = (node: React.ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>);

describe('public dead-end states name themselves in the tab', () => {
  it('titles the default share dead end', () => {
    renderIn(<NotFoundView />);
    expect(document.title).toBe('Link not found · SpellControl');
  });

  it('titles a caller-supplied dead end', () => {
    renderIn(<NotFoundView title="Deck not found" message="This deck isn't public anymore." />);
    expect(document.title).toBe('Deck not found · SpellControl');
  });

  it('titles the error state with what was being opened', () => {
    renderIn(<ErrorView title="Deck" message="The network dropped." onRetry={() => {}} />);
    expect(document.title).toBe('Deck · SpellControl');
  });

  it('puts the shell title back when the dead end unmounts', () => {
    const { unmount } = renderIn(<NotFoundView title="Profile not found" />);
    expect(document.title).toBe('Profile not found · SpellControl');
    unmount();
    expect(document.title).toBe(SHELL_TITLE);
  });
});

describe('the public error state offers a way to ask again', () => {
  // E1164 (P3-18): the app's one failed-load strip under the page heading. The
  // page chrome (app nav or public brand bar) is the way out.
  it('is the page heading over the LoadError strip, and Retry calls back', () => {
    const onRetry = vi.fn();
    renderIn(<ErrorView title="Deck" message="The network dropped." onRetry={onRetry} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Deck' })).toBeTruthy();
    expect(screen.getByRole('alert').parentElement?.className).toContain('load-error');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("the public dead end is the app's one not-found state", () => {
  // E1164 (P3-6): it was a centered `.shared-view--missing` block, a second
  // design beside the in-app 404's EmptyState.
  it('renders the heading, one sentence and one way back', () => {
    renderIn(<NotFoundView />);
    expect(screen.getByRole('heading', { level: 1, name: 'Link not found' })).toBeTruthy();
    expect(screen.getByText('This share link is invalid or has been revoked.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to SpellControl' }).getAttribute('href')).toBe('/');
    expect(document.querySelector('.empty-state')).toBeTruthy();
  });
});
