// @vitest-environment happy-dom
/**
 * The binder editor's flow (board T139): a new binder starts from a starting
 * point, the rules are the body, the footer states how many cards land, and
 * every setting still persists through the save handler's field whitelist.
 *
 * These render the real BinderEditor against the real collection store, with
 * single actions swapped for spies — a field that toggles fine in local state
 * but never reaches `updateBinder` can only be caught through the save path.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { BinderDef, EnrichedCard } from '@/types/index';
import { useCollectionStore } from '@/store/collection';
import { useToastsStore } from '@/store/toasts';
import { BinderEditor } from './BinderEditor';

// The chooser's "Plan a shelf" lead tile (E496) navigates away from the
// editor entirely, so it needs react-router-dom's useNavigate — not
// otherwise exercised by these tests, which render BinderEditor with no
// Router ancestor.
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn() };
});

// Offline: the Scryfall catalogs and the oracle-tag snapshot are network
// loads the editor starts on open. Neither is what these tests are about.
vi.mock('@/lib/cards/scryfall-catalog', () => ({
  fetchTypeSuggestions: async () => [],
  fetchOracleSuggestions: async () => [],
}));
vi.mock('@/lib/cards/card-tags', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/cards/card-tags')>()),
  useCardTagsReady: () => true,
  useCardTagsError: () => false,
  useCardsWithTags: (cards: EnrichedCard[]) => cards,
}));

/** The footer's answer line, read whole (the number is its own element). */
const landLine = () => screen.getByText(/lands? here/).closest('strong')?.textContent ?? '';

function makeBinderDef(overrides: Partial<BinderDef> = {}): BinderDef {
  const now = Date.now();
  return {
    id: 'b1',
    name: 'Trade box',
    position: 0,
    filterGroups: [{ filter: {} }],
    sorts: [],
    pocketSize: 9,
    doubleSided: false,
    fixedCapacity: null,
    color: '#888',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function card(copyId: string, rarity: string): EnrichedCard {
  return {
    copyId,
    scryfallId: `s-${copyId}`,
    oracleId: `o-${copyId}`,
    name: `Card ${copyId}`,
    setCode: 'CMR',
    setName: 'Commander Legends',
    collectorNumber: copyId,
    rarity,
    purchasePrice: 1,
    sourceCategory: '',
    sourceFormat: 'plain',
    foil: false,
    finish: 'nonfoil',
    typeLine: 'Creature',
  } as EnrichedCard;
}

const RARES = {
  rarities: {
    chips: [
      { value: 'rare', negate: false },
      { value: 'mythic', negate: false },
    ],
    joiners: ['OR' as const],
  },
};

beforeEach(() => {
  useCollectionStore.setState({
    editingBinder: null,
    editingBinderSeed: null,
    binders: [],
    cards: [],
  });
});

/**
 * Mounts CLOSED, then opens via a separate store update — the real lifecycle.
 * The editor hydrates from `existing` on the false→true `isOpen` transition,
 * so seeding `editingBinder` before the first render would skip hydration.
 */
function open(id: string) {
  render(<BinderEditor />);
  act(() => {
    useCollectionStore.setState({ editingBinder: id });
  });
}

describe('a new binder starts from a starting point', () => {
  it('opens on the chooser, and a template names the binder and fills its rule', async () => {
    useCollectionStore.setState({
      cards: [card('1', 'rare'), card('2', 'mythic'), card('3', 'common')],
    });
    open('new');

    expect(screen.getByText('What goes in it?')).toBeTruthy();
    const rares = screen.getByRole('button', { name: /Rares & mythics/ });
    // The tile states its order and, once the idle-queued preview lands, what
    // it would actually land here (E495) — not just how many match.
    expect(within(rares).getByText('Set collection')).toBeTruthy();
    expect(await within(rares).findByText('2 cards · 1 page')).toBeTruthy();

    // The footer/ladder counts are debounced off `groups` (E493) — a
    // collection-wide scan on every keystroke otherwise made typing itself
    // the janky part. Settle it before reading the answer.
    vi.useFakeTimers();
    fireEvent.click(rares);
    expect((screen.getByLabelText('Binder name') as HTMLInputElement).value).toBe(
      'Rares & mythics'
    );
    act(() => {
      vi.advanceTimersByTime(200);
    });
    // The footer states the answer: both rares land in this new binder.
    expect(landLine()).toBe('2 cards land here');
    vi.useRealTimers();
  });

  it('Blank goes to an empty rule, and Back returns to the chooser', () => {
    open('new');
    fireEvent.click(screen.getByRole('button', { name: /Blank/ }));
    expect(screen.getByRole('button', { name: 'Add condition' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to ways to start' }));
    expect(screen.getByText('What goes in it?')).toBeTruthy();
  });

  it('From a list shows only what an import uses', () => {
    open('new');
    fireEvent.click(screen.getByRole('button', { name: /From a list/ }));
    expect(screen.getByLabelText('Card list')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Mark all as proxies' })).toBeTruthy();
    // Membership switches do nothing on a binder of pinned cards.
    expect(screen.queryByRole('switch', { name: /Keep printings together/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Create and import' })).toBeTruthy();
  });

  it('skips the chooser for a seeded "save as a binder"', () => {
    render(<BinderEditor />);
    act(() => {
      useCollectionStore.setState({
        editingBinder: 'new',
        editingBinderSeed: { name: 'From filters', groups: [{ filter: RARES }] },
      });
    });
    expect(screen.queryByText('What goes in it?')).toBeNull();
    expect((screen.getByLabelText('Binder name') as HTMLInputElement).value).toBe('From filters');
  });
});

describe('Offer for trade persists through the save whitelist', () => {
  it('turning it on calls updateBinder with tradeable: true', () => {
    const existing = makeBinderDef({ tradeable: false });
    const updateBinder = vi.fn();
    useCollectionStore.setState({ binders: [existing], updateBinder });
    open(existing.id);

    const toggle = screen.getByRole('switch', { name: 'Offer for trade' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(updateBinder).toHaveBeenCalledWith(
      existing.id,
      expect.objectContaining({ tradeable: true })
    );
  });

  it('saving an unrelated change keeps an existing tradeable: true', () => {
    const existing = makeBinderDef({ tradeable: true });
    const updateBinder = vi.fn();
    useCollectionStore.setState({ binders: [existing], updateBinder });
    open(existing.id);

    fireEvent.change(screen.getByLabelText('Binder name'), {
      target: { value: 'Renamed binder' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    // Save writes only what changed, so the flag is not rewritten at all.
    expect(updateBinder).toHaveBeenCalledWith(existing.id, { name: 'Renamed binder' });
  });
});

describe('Order and Pages are collapsed rows that state their value', () => {
  it('shows the summary closed, and the settings once opened', () => {
    const existing = makeBinderDef({ pocketSize: 12, doubleSided: true, fixedCapacity: 480 });
    useCollectionStore.setState({ binders: [existing] });
    open(existing.id);

    const pages = screen.getByRole('button', { name: /Pages/ });
    expect(pages.getAttribute('aria-expanded')).toBe('false');
    expect(pages.textContent?.replace(/\u00A0/g, ' ')).toMatch(
      /Holds 480 cards \(20 sheets\) · 12-pocket · both sides · New page per section/
    );

    fireEvent.click(pages);
    expect(screen.getByRole('radio', { name: '12-pocket, Zip binders' })).toHaveProperty(
      'checked',
      true
    );
    expect(screen.getByRole('radio', { name: 'Both sides' })).toHaveProperty('checked', true);
    expect(screen.getByRole('radio', { name: /^Keep sections whole/ })).toBeTruthy();
  });

  it('"Choose fields" in Order moves focus to the chain\'s first field picker (E506)', () => {
    const existing = makeBinderDef({ sorts: [{ field: 'rarity', dir: 'asc' }] });
    useCollectionStore.setState({ binders: [existing] });
    open(existing.id);
    fireEvent.click(screen.getByRole('button', { name: /Order/ }));
    fireEvent.click(screen.getByRole('button', { name: /Choose fields/ }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sort 1 field' }));
  });

  it('"Choose fields" on an empty chain lands on "+ Then by", which starts one (E506)', () => {
    const existing = makeBinderDef({ sorts: [] });
    useCollectionStore.setState({ binders: [existing] });
    open(existing.id);
    fireEvent.click(screen.getByRole('button', { name: /Order/ }));
    fireEvent.click(screen.getByRole('button', { name: /Choose fields/ }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ Then by' }));
  });

  it('a pocket change in Pages persists on save', () => {
    const existing = makeBinderDef();
    const updateBinder = vi.fn();
    useCollectionStore.setState({ binders: [existing], updateBinder });
    open(existing.id);

    fireEvent.click(screen.getByRole('button', { name: /Pages/ }));
    fireEvent.click(screen.getByRole('radio', { name: '4-pocket, Toploader pages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateBinder).toHaveBeenCalledWith(
      existing.id,
      expect.objectContaining({ pocketSize: 4 })
    );
  });
});

describe('the zero-landing warning offers the fix', () => {
  it('"Move above" previews the new position and applies it on save', () => {
    const catcher = makeBinderDef({ id: 'lair', name: 'Secret Lair', position: 0 });
    const editing = makeBinderDef({
      id: 'rares',
      name: 'Rares',
      position: 1,
      filterGroups: [{ filter: RARES }],
    });
    const moveBinderAbove = vi.fn();
    useCollectionStore.setState({
      binders: [catcher, editing],
      cards: [card('1', 'rare'), card('2', 'mythic')],
      moveBinderAbove,
      updateBinder: vi.fn(),
    });
    open('rares');

    // The catch-all above takes both rares, so this binder would be empty.
    expect(landLine()).toBe('0 cards land here');
    // One fact, one place (E493): the ladder's own caught-by line carries the
    // fix — no separate amber box duplicating the same "Move above".
    expect(screen.getAllByRole('button', { name: 'Move above Secret Lair' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Move above Secret Lair' }));

    // Previewed immediately, applied only on save.
    expect(landLine()).toBe('2 cards land here');
    expect(screen.getByText(/when you save/)).toBeTruthy();
    expect(moveBinderAbove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(moveBinderAbove).toHaveBeenCalledWith('rares', 'lair');
  });
});

// ── "No conditions" warning waits for interaction on a NEW binder ─────────
// The amber banner used to fire the instant "New binder" opened — before the
// user had typed anything. It now waits until they have authored something:
// a name, a rule edit, or a save attempt. Existing binders with no conditions
// still warn straight away.
describe('empty-rule warning gating', () => {
  const WARNING = /This binder has no conditions/;

  function openBlank() {
    open('new');
    fireEvent.click(screen.getByRole('button', { name: /Blank/ }));
  }

  it('is silent on a fresh blank binder, then fires once the binder is named', () => {
    openBlank();
    expect(screen.queryByText(WARNING)).toBeNull();

    fireEvent.change(screen.getByLabelText('Binder name'), {
      target: { value: 'Bulk rares' },
    });
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it('fires on a save attempt even with nothing typed', () => {
    openBlank();
    fireEvent.click(screen.getByRole('button', { name: 'Create binder' }));
    expect(screen.getByText('Name is required')).toBeTruthy();
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it('fires after a rule edit (adding a rule counts as authoring)', () => {
    openBlank();
    fireEvent.click(screen.getByRole('button', { name: '+ Also take other cards' }));
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it('still warns immediately on an EXISTING binder with no conditions', () => {
    useCollectionStore.setState({ binders: [makeBinderDef({ id: 'b-empty' })] });
    open('b-empty');
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  // Last in line an empty binder is a deliberate catch-all ("Everything else"
  // from the Uncategorized sheet): it gets a plain note, not the amber banner.
  // Above another binder it takes that binder's cards, which does warn.
  it('says what a last-in-line empty binder does without warning', () => {
    useCollectionStore.setState({
      binders: [
        makeBinderDef({ id: 'b-rares', position: 0 }),
        makeBinderDef({ id: 'b-empty', position: 1 }),
      ],
    });
    open('b-empty');
    const note = screen.getByText(WARNING);
    expect(note.closest('.warn-banner')).toBeNull();
    expect(note.textContent).toMatch(/pass on/);
  });

  it('warns when an empty binder sits above another', () => {
    useCollectionStore.setState({
      binders: [
        makeBinderDef({ id: 'b-empty', position: 0 }),
        makeBinderDef({ id: 'b-rares', position: 1 }),
      ],
    });
    open('b-empty');
    expect(screen.getByText(WARNING).closest('.warn-banner')).not.toBeNull();
  });
});

describe('the Color identity rule', () => {
  // The collection's color pips and AND/OR mode, carried into a binder by
  // Save as binder. The old conversion bucketed each card by one color, so a
  // W + U binder held no Azorius card at all.
  it('shows the saved pips and mode, and counts the same cards the collection did', () => {
    const azorius = { ...card('1', 'rare'), colors: ['W', 'U'], colorIdentity: ['W', 'U'] };
    const monoWhite = { ...card('2', 'rare'), colors: ['W'], colorIdentity: ['W'] };
    useCollectionStore.setState({ cards: [azorius, monoWhite] });
    render(<BinderEditor />);
    // The footer/ladder counts are debounced off `groups` (E493) — settle
    // it after each rule change below before reading the answer.
    vi.useFakeTimers();
    act(() => {
      useCollectionStore.setState({
        editingBinder: 'new',
        editingBinderSeed: {
          name: 'Azorius',
          groups: [{ filter: { colorIdentity: { colors: ['W', 'U'], mode: 'all' } } }],
        },
      });
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });

    const pips = screen.getByRole('group', { name: 'Color identity' });
    expect(within(pips).getByRole('button', { name: 'White' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(within(pips).getByRole('button', { name: 'Blue' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(within(pips).getByRole('button', { name: 'Red' }).getAttribute('aria-pressed')).toBe(
      'false'
    );
    expect((screen.getByRole('radio', { name: 'Exactly these' }) as HTMLInputElement).checked).toBe(
      true
    );
    expect(landLine()).toBe('1 card lands here');

    // OR: any card showing white or blue.
    fireEvent.click(screen.getByRole('radio', { name: 'Any of these' }));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByText(/Cards that are white or blue/)).toBeTruthy();
    expect(landLine()).toBe('2 cards land here');

    // Clearing the last pip removes the constraint rather than matching nothing.
    fireEvent.click(within(pips).getByRole('button', { name: 'White' }));
    fireEvent.click(within(pips).getByRole('button', { name: 'Blue' }));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(landLine()).toBe('2 cards land here');
    // …and the row stays where it was, so the next pip is one tap away.
    expect(screen.getByRole('group', { name: 'Color identity' })).toBeTruthy();
    vi.useRealTimers();
  });
});

// The 2026-09-28 task walk: creating a binder was the one mutation with no
// feedback, and the new binder often lands below the fold.
describe('create confirms itself', () => {
  it('toasts Created <name> for a new binder', () => {
    useToastsStore.setState({ toasts: [] });
    open('new');
    fireEvent.click(screen.getByRole('button', { name: /Blank/ }));
    fireEvent.change(screen.getByLabelText('Binder name'), { target: { value: 'Bulk rares' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create binder' }));
    expect(useToastsStore.getState().toasts.map((t) => t.message)).toContain('Created Bulk rares');
  });

  it('an edit happens in front of the user and toasts nothing', () => {
    useToastsStore.setState({ toasts: [] });
    useCollectionStore.setState({ binders: [makeBinderDef({ id: 'b-edit', name: 'Old' })] });
    open('b-edit');
    fireEvent.change(screen.getByLabelText('Binder name'), { target: { value: 'New' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    expect(useToastsStore.getState().toasts).toEqual([]);
  });
});
