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

const stored = () => useCollectionStore.getState().binders.find((b) => b.id === 'b1')!;
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

describe('Save writes only what was changed here', () => {
  it('keeps what changed elsewhere while a rename was in progress', () => {
    open('b1');
    rename();
    changeBinderElsewhere({ color: '#ff0000', pocketSize: 4, tradeable: true });
    save();
    expect(stored()).toMatchObject({
      name: 'Renamed',
      color: '#ff0000',
      pocketSize: 4,
      tradeable: true,
    });
  });

  it('treats the rules as one field', () => {
    open('b1');
    rename();
    const rules = [{ name: 'Theirs', filter: { cmcMin: 3 } }];
    changeBinderElsewhere({ filterGroups: rules });
    save();
    expect(stored().filterGroups).toEqual(rules);
  });

  it('lets a form that was edited and put back follow the binder', () => {
    open('b1');
    rename();
    changeBinderElsewhere({ name: 'From another device' });
    fireEvent.change(nameField(), { target: { value: 'Trade box' } });
    expect(nameField().value).toBe('From another device');
    save();
    expect(stored().name).toBe('From another device');
  });
});

describe('a binder deleted elsewhere while its editor is open', () => {
  const remove = () => act(() => useCollectionStore.setState({ binders: [] }));

  it('keeps the edit, says so, and saves it as a new binder with its pins', () => {
    useCollectionStore.setState({
      binders: [{ ...binder, mode: 'manual', pinnedCopyIds: ['c1', 'c2'] }],
    });
    open('b1');
    rename();
    remove();
    expect(nameField().value).toBe('Renamed');
    expect(screen.getByText(/binder has been deleted/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create binder' }));
    expect(useCollectionStore.getState().binders).toEqual([
      expect.objectContaining({ name: 'Renamed', pinnedCopyIds: ['c1', 'c2'] }),
    ]);
  });
});

describe('typed values that used to wait for blur', () => {
  it('counts a capacity as soon as it is typed', () => {
    useCollectionStore.setState({ binders: [{ ...binder, fixedCapacity: 100 }] });
    open('b1');
    fireEvent.click(screen.getByRole('button', { name: /Pages/ }));
    const field = screen.getByLabelText('Capacity in cards') as HTMLInputElement;
    field.focus();
    fireEvent.change(field, { target: { value: '777' } });
    clickBackdropLikeABrowser();
    expect(prompt()).toBeTruthy();
  });

  it('leaves a half-typed capacity alone', () => {
    useCollectionStore.setState({ binders: [{ ...binder, fixedCapacity: 100 }] });
    open('b1');
    fireEvent.click(screen.getByRole('button', { name: /Pages/ }));
    const field = screen.getByLabelText('Capacity in cards') as HTMLInputElement;
    // Passing through a size sold as a chip must not take the field away.
    for (const value of ['', '3', '36', '360', '3600']) {
      fireEvent.change(screen.getByLabelText('Capacity in cards'), { target: { value } });
      expect((screen.getByLabelText('Capacity in cards') as HTMLInputElement).value).toBe(value);
    }
    expect(field.isConnected).toBe(true);
  });

  it('counts text left in a condition field', () => {
    const typeChips = { chips: [{ value: 'Goblin', negate: false }], joiners: [] };
    useCollectionStore.setState({
      binders: [{ ...binder, filterGroups: [{ filter: { typeChips } }] }],
    });
    open('b1');
    const box = screen.getByRole('combobox', { name: 'Type line' }) as HTMLInputElement;
    box.focus();
    fireEvent.change(box, { target: { value: 'Elf' } });
    clickBackdropLikeABrowser();
    expect(prompt()).toBeTruthy();
  });
});

describe('low findings from review', () => {
  it('keeps the cover card of a binder re-created after a delete elsewhere', () => {
    useCollectionStore.setState({ binders: [{ ...binder, coverScryfallId: 'cover-1' }] });
    open('b1');
    rename();
    act(() => useCollectionStore.setState({ binders: [] }));
    fireEvent.click(screen.getByRole('button', { name: 'Create binder' }));
    expect(useCollectionStore.getState().binders[0].coverScryfallId).toBe('cover-1');
  });

  // It may have been deleted in this very browser.
  it('does not claim the delete happened on another device', () => {
    open('b1');
    rename();
    act(() => useCollectionStore.setState({ binders: [] }));
    expect(screen.getByText(/binder was deleted|binder has been deleted/).textContent).not.toMatch(
      /device/
    );
  });

  it('reads 1e3 as a thousand, before and after blur', () => {
    useCollectionStore.setState({ binders: [{ ...binder, fixedCapacity: 100 }] });
    open('b1');
    fireEvent.click(screen.getByRole('button', { name: /Pages/ }));
    const field = () => screen.getByLabelText('Capacity in cards') as HTMLInputElement;
    fireEvent.change(field(), { target: { value: '1e3' } });
    fireEvent.blur(field());
    expect(field().value).toBe('1000');
  });

  it('re-plans volumes once typing pauses, not on every key', () => {
    vi.useFakeTimers();
    const cards = Array.from({ length: 30 }, (_, i) => ({
      copyId: `c${i}`,
      scryfallId: `s${i}`,
      name: `Card ${i}`,
      setCode: 'TST',
      setName: 'Test',
      collectorNumber: `${i}`,
      rarity: 'common',
      purchasePrice: 1,
      sourceCategory: '',
      sourceFormat: 'plain',
      foil: false,
      finish: 'nonfoil',
    }));
    useCollectionStore.setState({
      cards: cards as never,
      binders: [{ ...binder, fixedCapacity: 100 }],
    });
    open('b1');
    act(() => void vi.advanceTimersByTime(1000));
    fireEvent.click(screen.getByRole('button', { name: /Pages/ }));
    const answer = () => document.querySelector('.binder-editor-volumes-answer');
    fireEvent.change(screen.getByLabelText('Capacity in cards'), { target: { value: '9' } });
    act(() => void vi.advanceTimersByTime(350));
    expect(answer()).toBeNull();
    // The pause, then the preview's own debounce.
    act(() => void vi.advanceTimersByTime(600));
    act(() => void vi.advanceTimersByTime(300));
    expect(answer()).not.toBeNull();
    vi.useRealTimers();
  });
});
