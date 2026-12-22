// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/scanner/use-can-scan', () => ({
  useCanScan: vi.fn(() => false),
}));

vi.mock('./CardScanner', () => ({
  CardScanner: ({
    onClose,
    onAddFromList,
  }: {
    onClose: () => void;
    onAddFromList?: () => void;
  }) => (
    <div data-testid="card-scanner">
      <button type="button" onClick={onClose}>
        close-scanner
      </button>
      {onAddFromList && (
        <button type="button" onClick={onAddFromList}>
          Add from list
        </button>
      )}
    </div>
  ),
}));

vi.mock('@/components/import/AddCardsSheet', () => ({
  AddCardsSheet: ({ initialTab, onClose }: { initialTab?: string; onClose: () => void }) => (
    <div data-testid="add-cards-sheet" data-tab={initialTab}>
      <button type="button" onClick={onClose}>
        close-sheet
      </button>
    </div>
  ),
}));

vi.mock('@/lib/overlays/overlay-layer', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/overlays/overlay-layer')>()),
  useAnyOverlayOpen: vi.fn(() => false),
}));

import { useAnyOverlayOpen } from '@/lib/overlays/overlay-layer';
import { useCanScan } from '@/lib/scanner/use-can-scan';
import { ScanFab } from './ScanFab';

function setPhone(phone: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query.includes('max-width: 599px'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function renderFab(path = '/collection', scrollEl?: HTMLElement) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ScanFab scrollEl={scrollEl} />
    </MemoryRouter>
  );
}

beforeEach(() => setPhone(true));
afterEach(() => vi.unstubAllGlobals());

describe('ScanFab', () => {
  it('renders nothing when the device cannot scan', () => {
    vi.mocked(useCanScan).mockReturnValue(false);
    const { container } = renderFab();
    expect(container.firstChild).toBeNull();
  });

  it.each([
    ['/collection', true],
    ['/collection/binders', false],
    ['/collection/binders/b1', false],
    ['/collection/lists', false],
    ['/collection/sets', false],
  ])('marks the button on %s as doubled by Add cards: %s', (path, doubled) => {
    vi.mocked(useCanScan).mockReturnValue(true);
    renderFab(path);
    const button = screen.getByRole('button', { name: 'Scan cards' });
    expect(button.classList.contains('has-add-cards')).toBe(doubled);
  });

  it('renders a single direct Scan action with no speed-dial/menu semantics', () => {
    vi.mocked(useCanScan).mockReturnValue(true);
    renderFab();
    expect(screen.getByRole('button', { name: 'Scan cards' })).toBeTruthy();
    // No NAV_ITEMS-shaped destinations or disclosure-widget semantics remain.
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByLabelText('Open navigation')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('opens CardScanner directly on tap — no intermediate expand step', async () => {
    vi.mocked(useCanScan).mockReturnValue(true);
    renderFab();
    expect(screen.queryByTestId('card-scanner')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Scan cards' }));
    await waitFor(() => expect(screen.getByTestId('card-scanner')).toBeTruthy());
  });

  // Review of #3356: with no camera the scanner said to add from a list and
  // offered only Close. The Scan button hands it the way there.
  it('opens Add cards on its list tab from the scanner, and closes it again', async () => {
    vi.mocked(useCanScan).mockReturnValue(true);
    renderFab();
    fireEvent.click(screen.getByRole('button', { name: 'Scan cards' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add from list' }));
    const sheet = await screen.findByTestId('add-cards-sheet');
    expect(sheet.dataset.tab).toBe('upload');
    expect(screen.queryByTestId('card-scanner')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'close-sheet' }));
    await waitFor(() => expect(screen.queryByTestId('add-cards-sheet')).toBeNull());
  });

  // T135: the collection pages on a phone, and nowhere else.
  it('shows on every collection page, and on no other route', () => {
    vi.mocked(useCanScan).mockReturnValue(true);
    for (const path of ['/collection', '/collection/binders/b1', '/collection/lists']) {
      const { unmount } = renderFab(path);
      expect(screen.queryByRole('button', { name: 'Scan cards' }), path).not.toBeNull();
      unmount();
    }
    for (const path of ['/home', '/decks', '/decks/deck_1', '/play', '/you']) {
      const { container, unmount } = renderFab(path);
      expect(container.firstChild, path).toBeNull();
      unmount();
    }
  });

  it('is phone-only: a tablet reaches the scanner through Add cards', () => {
    vi.mocked(useCanScan).mockReturnValue(true);
    setPhone(false);
    const { container } = renderFab('/collection');
    expect(container.firstChild).toBeNull();
  });

  it('tucks away while the page scrolls down and comes back on the way up', () => {
    vi.mocked(useCanScan).mockReturnValue(true);
    const scroller = document.createElement('div');
    renderFab('/collection', scroller);
    const button = screen.getByRole('button', { name: 'Scan cards' });
    const scrollTo = (y: number) => {
      scroller.scrollTop = y;
      fireEvent.scroll(scroller);
    };
    scrollTo(40); // still near the top
    expect(button.classList.contains('is-tucked')).toBe(false);
    scrollTo(400);
    expect(button.classList.contains('is-tucked')).toBe(true);
    scrollTo(404); // under the slop: no flicker
    expect(button.classList.contains('is-tucked')).toBe(true);
    scrollTo(300);
    expect(button.classList.contains('is-tucked')).toBe(false);
    scrollTo(600);
    scrollTo(20); // back near the top
    expect(button.classList.contains('is-tucked')).toBe(false);
  });

  // The shell reserves room for the button at the end of the scroll region while
  // it is mounted. Unmounting it under an overlay dropped that room, clamped the
  // scroll, and moved the page under the ⋮ menu that had just opened.
  it('stays mounted, only tucked, while an overlay is open', () => {
    vi.mocked(useCanScan).mockReturnValue(true);
    vi.mocked(useAnyOverlayOpen).mockReturnValue(true);
    renderFab('/collection');
    const button = document.querySelector('.scan-fab-btn');
    expect(button).not.toBeNull();
    expect(button!.classList.contains('is-tucked')).toBe(true);
    vi.mocked(useAnyOverlayOpen).mockReturnValue(false);
  });

  // The nightly keyboard walk caught this: with the button kept mounted (hidden)
  // under the scanner, closing it left focus nowhere instead of on the opener.
  it('returns focus to the Scan button when the scanner closes', async () => {
    vi.mocked(useCanScan).mockReturnValue(true);
    renderFab('/collection');
    fireEvent.click(screen.getByRole('button', { name: 'Scan cards' }));
    await waitFor(() => expect(screen.getByTestId('card-scanner')).toBeTruthy());
    fireEvent.click(screen.getByText('close-scanner'));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Scan cards' }))
    );
  });

  it('never tucks while it holds keyboard focus', () => {
    vi.mocked(useCanScan).mockReturnValue(true);
    const scroller = document.createElement('div');
    renderFab('/collection', scroller);
    const button = screen.getByRole('button', { name: 'Scan cards' });
    button.focus();
    scroller.scrollTop = 500;
    fireEvent.scroll(scroller);
    expect(button.classList.contains('is-tucked')).toBe(false);
  });
});
