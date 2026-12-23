// @vitest-environment happy-dom
/**
 * E1198: saving with no name put "Name is required" at the bottom of a long
 * scrolling body, and Escape, the backdrop, Back and Close all threw unsaved
 * edits away without a word.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { BinderDef } from '@/types/index';
import { MemoryRouter } from 'react-router-dom';
import { useCollectionStore } from '@/store/collection';
import { BinderEditor } from './BinderEditor';

vi.mock('@/lib/cards/scryfall-catalog', () => ({
  fetchTypeSuggestions: async () => [],
  fetchOracleSuggestions: async () => [],
}));

const binder: BinderDef = {
  id: 'b1',
  name: 'Trade box',
  position: 0,
  filterGroups: [{ filter: {} }],
  sorts: [{ field: 'color', dir: 'asc' }],
  pocketSize: 9,
  doubleSided: false,
  fixedCapacity: null,
  color: '#888',
  createdAt: 1,
  updatedAt: 1,
};

beforeEach(() => {
  // Reduced motion: a Modal close has no exit animation to wait on.
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        matches: query.includes('reduced-motion'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList
  );
  useCollectionStore.setState({
    editingBinder: null,
    editingBinderSeed: null,
    binders: [binder],
    cards: [],
  });
});

function open(id: string) {
  render(
    <MemoryRouter>
      <BinderEditor />
    </MemoryRouter>
  );
  act(() => {
    useCollectionStore.setState({ editingBinder: id });
  });
}

const isOpen = () => useCollectionStore.getState().editingBinder !== null;
const nameField = () => screen.getByLabelText('Binder name') as HTMLInputElement;
const rename = () => fireEvent.change(nameField(), { target: { value: 'Renamed' } });
const prompt = () => screen.queryByRole('dialog', { name: 'Discard changes?' });

const WAYS_OUT: Array<[string, () => void]> = [
  ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  [
    'backdrop',
    () => fireEvent.click(document.querySelector('.binder-editor')!.closest('.modal-backdrop')!),
  ],
  ['Close', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
  ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
  ['browser Back', () => act(() => window.history.back())],
];

describe.each(WAYS_OUT)('leaving the binder editor by %s', (_name, leave) => {
  it('closes at once when nothing changed', () => {
    open('b1');
    leave();
    expect(prompt()).toBeNull();
    expect(isOpen()).toBe(false);
  });

  it('asks first after an edit, and keeps the edit until Discard', async () => {
    open('b1');
    rename();
    leave();
    expect(isOpen()).toBe(true);
    await act(async () => {
      fireEvent.click(within(prompt()!).getByRole('button', { name: 'Keep editing' }));
    });
    expect(nameField().value).toBe('Renamed');

    leave();
    await act(async () => {
      fireEvent.click(within(prompt()!).getByRole('button', { name: 'Discard' }));
    });
    expect(isOpen()).toBe(false);
  });
});

describe('what counts as an unsaved change', () => {
  it('not an edit that was put back', () => {
    open('b1');
    rename();
    fireEvent.change(nameField(), { target: { value: 'Trade box' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(isOpen()).toBe(false);
  });

  it('warns before a reload only while there is one', () => {
    open('b1');
    const reload = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(reload()).toBe(false);
    rename();
    expect(reload()).toBe(true);
  });
});

describe('saving without a name', () => {
  it('says so at the name field and moves focus there', () => {
    open('new');
    fireEvent.click(screen.getByRole('button', { name: /Blank/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Create binder' }));

    const field = nameField();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const error = document.getElementById(field.getAttribute('aria-describedby') ?? '');
    expect(error?.textContent).toBe('Name is required');
    expect(field.parentElement?.contains(error)).toBe(true);
    expect(document.activeElement).toBe(field);

    fireEvent.change(field, { target: { value: 'R' } });
    expect(field.getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByText('Name is required')).toBeNull();
  });
});

/** A real backdrop click blurs the focused field on mousedown unless that is prevented. */
function clickBackdropLikeABrowser() {
  const backdrop = document.querySelector('.binder-editor')!.closest('.modal-backdrop')!;
  if (fireEvent.mouseDown(backdrop)) (document.activeElement as HTMLElement | null)?.blur();
  fireEvent.click(backdrop);
}

describe('Keep editing after a backdrop click', () => {
  it('leaves focus inside the editor', async () => {
    open('b1');
    rename();
    nameField().focus();
    clickBackdropLikeABrowser();
    await act(async () => {
      fireEvent.click(within(prompt()!).getByRole('button', { name: 'Keep editing' }));
    });
    expect(document.activeElement).toBe(nameField());
  });
});

/** The binder changes under the open editor: a sync pull, or an action elsewhere. */
function changeBinderElsewhere(patch: Partial<BinderDef>) {
  act(() => {
    useCollectionStore.setState({ binders: [{ ...binder, ...patch, updatedAt: 2 }] });
  });
}

describe('a binder that changes while its editor is open', () => {
  it('does not overwrite unsaved edits', () => {
    open('b1');
    rename();
    changeBinderElsewhere({ name: 'From another device' });
    expect(nameField().value).toBe('Renamed');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(prompt()).toBeTruthy();
  });

  it('refreshes a form nobody touched, with nothing to discard', () => {
    open('b1');
    changeBinderElsewhere({ name: 'From another device' });
    expect(nameField().value).toBe('From another device');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(isOpen()).toBe(false);
  });
});
