// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConflictPanel } from './ConflictPanel';
import { conflictQueue, useConflictsStore, type DeckConflict } from '@/store/conflicts';
import { setSettledOwner } from '@/lib/sync/settled-owner';
import { useDecksStore, type Deck } from '@/store/decks';
import { useToastsStore } from '@/store/toasts';
import type { ScryfallCard } from '@/deck-builder/types';

const card = (name: string): ScryfallCard => ({ oracle_id: name, name }) as unknown as ScryfallCard;

const deck = (id: string, name: string, cards: Deck['cards'] = []): Deck =>
  ({
    id,
    name,
    format: 'commander',
    source: 'manual',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards,
    sideboard: [],
    considering: [],
    generationContext: null,
    color: '#000',
    createdAt: 0,
    updatedAt: 0,
  }) as Deck;

const makeConflict = (id = 'd-1'): DeckConflict => ({
  id,
  localDeck: deck(id, 'My Deck', [
    { slotId: 's1', card: card('Sol Ring'), allocatedCopyId: null, addedAt: 0 },
  ]),
  serverDeck: deck(id, 'My Deck', []),
  serverRev: 1,
  detectedAt: 0,
});

function renderPanel() {
  return render(
    <MemoryRouter>
      <ConflictPanel />
    </MemoryRouter>
  );
}

beforeEach(() => {
  setSettledOwner('u1');
  useConflictsStore.setState({ queue: [] });
  useDecksStore.setState({ decks: [], hydrated: true });
  useToastsStore.setState({ toasts: [] });
});

describe('ConflictPanel', () => {
  it('renders nothing when the conflict queue is empty', () => {
    const { container } = renderPanel();
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the conflicting deck name, the card diff, and no "more waiting" note for a single conflict', () => {
    useConflictsStore.getState().push([makeConflict('d-1')]);
    renderPanel();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText(/My Deck.*changed on another device/)).toBeTruthy();
    expect(screen.getByText('Sync conflict')).toBeTruthy();
    expect(screen.getByText(/Only in your edit \(discarded\)/)).toBeTruthy();
    expect(screen.getByText('Sol Ring')).toBeTruthy();
  });

  it('shows a "more decks waiting" indicator when multiple conflicts are queued', () => {
    useConflictsStore.getState().push([makeConflict('d-1'), makeConflict('d-2')]);
    renderPanel();
    expect(screen.getByText(/1 more deck waiting/)).toBeTruthy();
  });

  it('"Keep server version" dismisses the current conflict and advances the queue', () => {
    useConflictsStore.getState().push([makeConflict('d-1'), makeConflict('d-2')]);
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Keep server version' }));
    expect(useConflictsStore.getState().queue.map((c) => c.id)).toEqual(['d-2']);
  });

  it('"Restore my changes" replaces the deck with the captured local snapshot, toasts, and dismisses', () => {
    useDecksStore.setState({ decks: [deck('d-1', 'server name', [])], hydrated: true });
    useConflictsStore.getState().push([makeConflict('d-1')]);
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Restore my changes' }));

    const restored = useDecksStore.getState().decks.find((d) => d.id === 'd-1');
    expect(restored?.cards).toHaveLength(1);
    expect(restored?.cards[0].card.name).toBe('Sol Ring');
    expect(useConflictsStore.getState().queue).toHaveLength(0);
    expect(
      useToastsStore.getState().toasts.some((t) => /Restored your changes/.test(t.message))
    ).toBe(true);
  });

  it('focuses its heading on open, so a stray Enter answers nothing', () => {
    useConflictsStore.getState().push([makeConflict('d-1')]);
    renderPanel();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 }));
  });

  it('is described by its body text', () => {
    useConflictsStore.getState().push([makeConflict('d-1')]);
    renderPanel();
    const id = screen.getByRole('dialog').getAttribute('aria-describedby')!;
    expect(document.getElementById(id)?.textContent).toMatch(/^Another device saved/);
  });

  it('stays open on Escape and on a tap outside', () => {
    // Reduced motion closes without waiting for an exit animation.
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce') })) as never;
    useConflictsStore.getState().push([makeConflict('d-1')]);
    renderPanel();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(document.querySelector('.modal-backdrop')!);
    window.matchMedia = real;
    expect(useConflictsStore.getState().queue).toHaveLength(1);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows what differs in a clash about name, notes and format only', () => {
    const conflict = makeConflict('d-1');
    conflict.localDeck = { ...deck('d-1', 'Mine'), primer: 'Attack early', format: 'commander' };
    conflict.serverDeck = { ...deck('d-1', 'Theirs'), primer: '', format: 'modern' };
    useConflictsStore.getState().push([conflict]);
    renderPanel();
    expect(screen.getByText('Name: yours "Mine", kept "Theirs"')).toBeTruthy();
    expect(screen.getByText('Notes: yours "Attack early", kept none')).toBeTruthy();
    expect(screen.getByText(/^Format: yours .*Commander.*, kept .*Modern/)).toBeTruthy();
    expect(screen.getByText('No card differences.')).toBeTruthy();
  });

  it('keeps what was read when a newer offer arrives, and shows it on request', () => {
    useConflictsStore.getState().push([makeConflict('d-1')]);
    renderPanel();
    const newer = makeConflict('d-1');
    newer.serverDeck = deck('d-1', 'Renamed since');
    act(() => conflictQueue.push([newer, makeConflict('d-2')]));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toMatch(/My Deck/);
    expect(screen.getByText('This deck changed again')).toBeTruthy();
    // Either choice shows it first; a double click's second press does nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Keep server version' }), { detail: 2 });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toMatch(/My Deck/);
    fireEvent.click(screen.getByRole('button', { name: 'Keep server version' }));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toMatch(/Renamed since/);
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 }));
    expect(useConflictsStore.getState().queue.map((c) => c.id)).toEqual(['d-1', 'd-2']);
    expect(useDecksStore.getState().decks).toEqual([]);
    expect(screen.getByRole('button', { name: 'Restore my changes' })).toBeTruthy();
  });

  it('says the deck was deleted when it is deleted while the panel is open', () => {
    useConflictsStore.getState().push([makeConflict('d-1')]);
    renderPanel();
    act(() => conflictQueue.follow('d-1', null, 5));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toMatch(/changed on another/);
    fireEvent.click(screen.getByRole('button', { name: 'Show newest version' }));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toMatch(/was deleted/);
  });
});
