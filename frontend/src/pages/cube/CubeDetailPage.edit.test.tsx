// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCubeStore, type SavedCube } from '../../store/cube';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore } from '../../store/decks';
import { useToastsStore } from '../../store/toasts';
import {
  resetSuggestionLabelsForTests,
  setSuggestionLabelsEnabled,
} from '@/lib/util/suggestion-labels';
import type { GeneratedCube, Pick } from '../../lib/cube/generate';
import type { CubeCard } from '../../lib/cube/core';

const downloaded = vi.hoisted(() => [] as { text: string; name: string }[]);
vi.mock('@/lib/import-export/collection-export', () => ({
  downloadText: (text: string, name: string) => downloaded.push({ text, name }),
}));

vi.mock('../../deck-builder/services/scryfall/client', () => ({
  getCardsByNames: vi.fn(() => Promise.resolve(new Map())),
}));

const sent = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('@/lib/util/analytics', () => ({
  sendBeaconPayload: (p: Record<string, unknown>) => sent.push(p),
  normalizePath: (p: string) => p,
}));

const { SWAP_POOL } = vi.hoisted(() => ({
  SWAP_POOL: [
    {
      name: 'Monastery Swiftspear',
      oracleId: 'oracle-Monastery Swiftspear',
      colors: ['R'],
      cmc: 1,
      typeLine: 'Creature',
      role: null,
    },
  ],
}));
vi.mock('../../lib/cube/use-owned-pool', () => ({
  useOwnedCubePool: () => ({
    pool: SWAP_POOL,
    uniqueNames: [],
    hidden: {
      basics: 0,
      sameCard: 0,
      committed: 0,
      singles: 0,
      rarity: 0,
      price: 0,
      unpriced: 0,
      commanderOnly: 0,
      politics: 0,
    },
    loading: false,
    error: '',
    load: vi.fn(async () => SWAP_POOL),
  }),
}));

const { generateCubeAsyncMock } = vi.hoisted(() => ({ generateCubeAsyncMock: vi.fn() }));
vi.mock('../../lib/cube/generate-async', () => ({
  generateCubeAsync: generateCubeAsyncMock,
}));

import { CubeDetailPage } from './CubeDetailPage';

function card(name: string, over: Partial<CubeCard> = {}): CubeCard {
  return {
    name,
    oracleId: `oracle-${name}`,
    colors: ['R'],
    cmc: 1,
    typeLine: 'Instant',
    role: null,
    ...over,
  };
}
function pick(name: string, over: Partial<CubeCard> = {}): Pick {
  return { card: card(name, over), bucket: 'R', reason: 'goodstuff' };
}

function makeCube(picks: Pick[]): GeneratedCube {
  const byBucket = {
    W: 0,
    U: 0,
    B: 0,
    R: picks.length,
    G: 0,
    multicolor: 0,
    colorless: 0,
    land: 0,
  } as const;
  return {
    size: 180,
    format: 'limited',
    picks,
    byBucket: { ...byBucket },
    targetByBucket: { ...byBucket },
    gaps: [],
    shortfall: 0,
    poolSize: picks.length,
  };
}

function saved(over: Partial<SavedCube> = {}): SavedCube {
  return {
    id: 'cube-1',
    name: 'Vintage 540',
    size: 180,
    cube: makeCube([pick('Lightning Bolt')]),
    picks: [],
    isPhysical: false,
    savedAt: Date.now(),
    ...over,
  };
}

const writeText = vi.fn(async () => {});

beforeEach(() => {
  useCubeStore.setState({ size: 540, result: null, loadedId: null, saved: [] });
  useCollectionStore.setState({ cards: [] });
  useDecksStore.setState({ decks: [] });
  useToastsStore.setState({ toasts: [] });
  localStorage.clear();
  sent.length = 0;
  resetSuggestionLabelsForTests();
  writeText.mockClear();
  generateCubeAsyncMock.mockReset();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/decks/cube/:id" element={<CubeDetailPage />} />
      </Routes>
    </MemoryRouter>
  );
}

async function switchToList() {
  await waitFor(() => expect(screen.getByText('Color balance')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'List view (with reasons)' }));
}

describe('CubeDetailPage — lock', () => {
  it('toggles and shows "Locked" on the row', async () => {
    useCubeStore.setState({ saved: [saved()] });
    renderAt('/decks/cube/cube-1');
    await switchToList();

    const lockBtn = screen.getByRole('button', { name: 'Lock Lightning Bolt' });
    expect(lockBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(lockBtn);

    expect(screen.getByText('Locked')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Unlock Lightning Bolt' }).getAttribute('aria-pressed')
    ).toBe('true');
    expect(useCubeStore.getState().saved[0].locked).toEqual(['oracle-Lightning Bolt']);
  });
});

describe('CubeDetailPage — swap', () => {
  it('lists candidates and applying one replaces the card', async () => {
    useCubeStore.setState({ saved: [saved({ cube: makeCube([pick('Goblin Guide')]) })] });
    renderAt('/decks/cube/cube-1');
    await switchToList();

    fireEvent.click(screen.getByRole('button', { name: 'Swap Goblin Guide' }));
    expect(await screen.findByRole('heading', { name: 'Swap Goblin Guide' })).toBeTruthy();

    const useBtn = await screen.findByRole('button', { name: 'Use' });
    fireEvent.click(useBtn);

    await waitFor(() => {
      const names = useCubeStore.getState().saved[0].cube.picks.map((p) => p.card.name);
      expect(names).toContain('Monastery Swiftspear');
      expect(names).not.toContain('Goblin Guide');
    });
  });
});

describe('CubeDetailPage — swap suggestion labels', () => {
  const openSwap = async () => {
    useCubeStore.setState({
      saved: [saved({ id: 'cube-secret-1', cube: makeCube([pick('Goblin Guide')]) })],
    });
    renderAt('/decks/cube/cube-secret-1');
    await switchToList();
    fireEvent.click(screen.getByRole('button', { name: 'Swap Goblin Guide' }));
    return screen.findByRole('button', { name: 'Use' });
  };

  it('counts the list once and labels the picked candidate with its rank, with no commander or cube id', async () => {
    fireEvent.click(await openSwap());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent).toEqual([
      expect.objectContaining({ surface: 'cube-swap', action: 'shown', n: 1 }),
      expect.objectContaining({
        surface: 'cube-swap',
        action: 'accept',
        rank: 1,
        reason: 'red',
        cardIn: 'Monastery Swiftspear',
        cardOut: 'Goblin Guide',
      }),
    ]);
    const body = JSON.stringify(sent);
    expect(body).not.toContain('cube-secret-1');
    expect(sent.every((p) => !('cmdr' in p) && !('cmdrName' in p))).toBe(true);
  });

  it('labels closing the sheet without a pick as a dismiss of the card kept', async () => {
    await openSwap();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(sent).toEqual([
      expect.objectContaining({ action: 'shown', n: 1 }),
      expect.objectContaining({
        surface: 'cube-swap',
        action: 'dismiss',
        cardOut: 'Goblin Guide',
      }),
    ]);
    expect(sent[1]).not.toHaveProperty('cardIn');
  });

  it('records no dismiss when the sheet listed nothing to choose', async () => {
    const counterspell: Pick = {
      card: card('Counterspell', { colors: ['U'] }),
      bucket: 'U',
      reason: 'goodstuff',
    };
    useCubeStore.setState({ saved: [saved({ id: 'cube-2', cube: makeCube([counterspell]) })] });
    renderAt('/decks/cube/cube-2');
    await switchToList();
    fireEvent.click(screen.getByRole('button', { name: 'Swap Counterspell' }));
    expect(await screen.findByText('Nothing in your collection fits this slot.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(sent).toEqual([]);
  });

  it('sends nothing when the player opted out', async () => {
    setSuggestionLabelsEnabled(false);
    fireEvent.click(await openSwap());
    await waitFor(() =>
      expect(useCubeStore.getState().saved[0].cube.picks[0].card.name).toBe('Monastery Swiftspear')
    );
    expect(sent).toEqual([]);
  });
});

describe('CubeDetailPage — ban', () => {
  it('confirms and moves the card to banned', async () => {
    useCubeStore.setState({ saved: [saved()] });
    renderAt('/decks/cube/cube-1');
    await switchToList();

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Lightning Bolt' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ban from this cube…' }));
    expect(screen.getByRole('heading', { name: 'Ban Lightning Bolt?' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Ban card' }));

    expect(useCubeStore.getState().saved[0].banned).toEqual(['oracle-Lightning Bolt']);
    expect(useCubeStore.getState().saved[0].cube.picks).toHaveLength(0);
  });
});

describe('CubeDetailPage — the cube changes under an open sheet', () => {
  const names = () => useCubeStore.getState().saved[0].cube.picks.map((p) => p.card.name);
  /** As another tab or device would: the same cards in another order. */
  const reorder = () =>
    act(() => {
      useCubeStore.setState({
        saved: useCubeStore
          .getState()
          .saved.map((c) => ({ ...c, cube: { ...c.cube, picks: [...c.cube.picks].reverse() } })),
      });
    });
  const open = async () => {
    useCubeStore.setState({
      saved: [saved({ cube: makeCube([pick('Goblin Guide'), pick('Lightning Bolt')]) })],
    });
    renderAt('/decks/cube/cube-1');
    await switchToList();
  };

  it('swaps the card the sheet names', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Swap Goblin Guide' }));
    const use = await screen.findByRole('button', { name: 'Use' });
    reorder();
    expect(screen.getByRole('heading', { name: 'Swap Goblin Guide' })).toBeTruthy();
    fireEvent.click(use);
    await waitFor(() => expect(names()).toContain('Monastery Swiftspear'));
    expect(names()).toContain('Lightning Bolt');
    expect(names()).not.toContain('Goblin Guide');
  });

  it('bans the card the dialog names', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Goblin Guide' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ban from this cube…' }));
    reorder();
    fireEvent.click(screen.getByRole('button', { name: 'Ban card' }));
    expect(useCubeStore.getState().saved[0].banned).toEqual(['oracle-Goblin Guide']);
    expect(names()).toEqual(['Lightning Bolt']);
  });
});

describe('CubeDetailPage — rebuild', () => {
  it('keeps locked cards and respects bans, passing both to the generator', async () => {
    generateCubeAsyncMock.mockImplementation(
      async (_pool: CubeCard[], _size: number, options: { locked: CubeCard[]; banned: string[] }) =>
        makeCube([
          ...options.locked
            .map((c) => pick(c.name).card)
            .map((c) => ({ card: c, bucket: 'R' as const, reason: 'kept' })),
          pick('Fresh Pick'),
        ])
    );
    const cube = saved({
      cube: makeCube([pick('Lightning Bolt'), pick('Goblin Guide')]),
      locked: ['oracle-Lightning Bolt'],
      banned: ['oracle-Old Card'],
    });
    useCubeStore.setState({ saved: [cube] });
    renderAt('/decks/cube/cube-1');
    await waitFor(() => expect(screen.getByText('Color balance')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Rebuild the rest' }));
    // Singular: exactly one locked card in the cube.
    expect(await screen.findByText(/Your locked card stays\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));

    await waitFor(() => expect(generateCubeAsyncMock).toHaveBeenCalled());
    const options = generateCubeAsyncMock.mock.calls[0][2] as {
      locked: CubeCard[];
      banned: string[];
    };
    expect(options.locked.map((c) => c.oracleId)).toEqual(['oracle-Lightning Bolt']);
    expect(options.banned).toEqual(['oracle-Old Card']);

    await waitFor(() => {
      const names = useCubeStore.getState().saved[0].cube.picks.map((p) => p.card.name);
      expect(names).toContain('Fresh Pick');
    });
    await waitFor(() => {
      const toasts = useToastsStore.getState().toasts;
      expect(
        toasts.some((t) => t.message === 'Rebuilt "Vintage 540". Your locked card stayed.')
      ).toBe(true);
    });
  });

  it('pluralizes the locked-card count when rebuilding with more than one locked', async () => {
    generateCubeAsyncMock.mockImplementation(
      async (_pool: CubeCard[], _size: number, options: { locked: CubeCard[]; banned: string[] }) =>
        makeCube([
          ...options.locked
            .map((c) => pick(c.name).card)
            .map((c) => ({ card: c, bucket: 'R' as const, reason: 'kept' })),
          pick('Fresh Pick'),
        ])
    );
    const cube = saved({
      cube: makeCube([pick('Lightning Bolt'), pick('Goblin Guide'), pick('Third Card')]),
      locked: ['oracle-Lightning Bolt', 'oracle-Goblin Guide'],
    });
    useCubeStore.setState({ saved: [cube] });
    renderAt('/decks/cube/cube-1');
    await waitFor(() => expect(screen.getByText('Color balance')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Rebuild the rest' }));
    expect(await screen.findByText(/Your 2 locked cards stay\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));

    await waitFor(() => expect(generateCubeAsyncMock).toHaveBeenCalled());
    await waitFor(() => {
      const toasts = useToastsStore.getState().toasts;
      expect(
        toasts.some((t) => t.message === 'Rebuilt "Vintage 540". Your 2 locked cards stayed.')
      ).toBe(true);
    });
  });
});

describe('CubeDetailPage — header actions', () => {
  it('Copy cube list moved into the header overflow menu', async () => {
    useCubeStore.setState({ saved: [saved()] });
    renderAt('/decks/cube/cube-1');
    await waitFor(() => expect(screen.getByText('Color balance')).toBeTruthy());

    expect(screen.queryByRole('button', { name: 'Copy cube list' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    const copyItem = screen.getByRole('menuitem', { name: 'Copy cube list' });
    fireEvent.click(copyItem);

    await waitFor(() => expect(writeText).toHaveBeenCalled());
  });

  it('downloads the Draftmancer and CubeCobra CSV files from the overflow menu', async () => {
    downloaded.length = 0;
    useCubeStore.setState({ saved: [saved()] });
    renderAt('/decks/cube/cube-1');
    await waitFor(() => expect(screen.getByText('Color balance')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download for Draftmancer' }));
    expect(downloaded[0].name).toMatch(/-draftmancer\.txt$/);
    expect(downloaded[0].text.startsWith('[Settings]\n')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download CubeCobra CSV' }));
    expect(downloaded[1].name).toMatch(/-cubecobra\.csv$/);
    expect(downloaded[1].text.startsWith('name,CMC,Type,Color,Set,Collector Number')).toBe(true);
  });
});

// E1199: "Rebuild the rest" silently turned a 1,080-card paste into 720 and a
// 45-card one into 180, with no way back.
describe('CubeDetailPage — rebuild keeps the count and can be undone', () => {
  const names = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => pick(`${prefix} ${i}`));

  async function openConfirm(cube: SavedCube) {
    useCubeStore.setState({ saved: [cube] });
    renderAt('/decks/cube/cube-1');
    await waitFor(() => expect(screen.getByText('Color balance')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild the rest' }));
    return screen.findByRole('dialog');
  }

  it('states the counts before and after, and changes nothing until confirmed', async () => {
    generateCubeAsyncMock.mockImplementation(async (_p, size: number) =>
      makeCube(names(size, 'New'))
    );
    const dialog = await openConfirm(saved({ cube: makeCube(names(45, 'Old')) }));
    expect(dialog.textContent).toContain('goes from 45 cards to 180 cards. 180 of them are new.');
    // Nothing changes until the confirm.
    expect(useCubeStore.getState().saved[0].cube.picks[0].card.name).toBe('Old 0');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(useCubeStore.getState().saved[0].cube.picks[0].card.name).toBe('Old 0');
  });

  it('says so when the collection cannot fill the count', async () => {
    generateCubeAsyncMock.mockResolvedValue(makeCube(names(30, 'New')));
    const dialog = await openConfirm(saved({ cube: makeCube(names(45, 'Old')) }));
    expect(dialog.textContent).toContain('goes from 45 cards to 30 cards.');
    expect(dialog.textContent).toContain('too few eligible cards to reach 180.');
  });

  it('undo restores the exact previous cube, reservations included', async () => {
    generateCubeAsyncMock.mockResolvedValue(makeCube([pick('Fresh Pick')]));
    useCollectionStore.setState({
      cards: [
        { copyId: 'c-bolt', name: 'Lightning Bolt' },
        { copyId: 'c-fresh', name: 'Fresh Pick' },
      ] as ReturnType<typeof useCollectionStore.getState>['cards'],
    });
    const cube = makeCube([pick('Lightning Bolt')]);
    const before = saved({
      cube,
      isPhysical: true,
      locked: ['oracle-Gone'],
      picks: [
        {
          slotId: '0',
          card: cube.picks[0].card,
          allocatedCopyId: 'c-bolt',
          printingFinishKey: 'sf:nonfoil',
        },
      ],
    });
    await openConfirm(before);
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
    expect(useCubeStore.getState().saved[0].picks[0].allocatedCopyId).toBe('c-fresh');

    const toast = useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo');
    toast!.onAction!();
    expect(useCubeStore.getState().saved[0]).toEqual(before);
  });
});

// E1199: undoing a removal relabeled the card "Added from your collection" and
// moved it to the end.
describe('CubeDetailPage — undoing a removal', () => {
  it('puts the card back where it was, with its own reason and reserved copy', async () => {
    useCollectionStore.setState({
      cards: [
        { copyId: 'c-old', name: 'Lightning Bolt' },
        { copyId: 'c-other', name: 'Lightning Bolt' },
      ] as ReturnType<typeof useCollectionStore.getState>['cards'],
    });
    const cube = makeCube([pick('Lightning Bolt'), pick('Goblin Guide')]);
    useCubeStore.setState({
      saved: [
        saved({
          cube,
          isPhysical: true,
          picks: cube.picks.map((p, i) => ({
            slotId: `${i}`,
            card: p.card,
            allocatedCopyId: i === 0 ? 'c-other' : null,
            printingFinishKey: null,
          })),
        }),
      ],
    });
    renderAt('/decks/cube/cube-1');
    await switchToList();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Lightning Bolt' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from cube' }));
    useToastsStore.getState().toasts.find((t) => t.actionLabel === 'Undo')!.onAction!();

    const after = useCubeStore.getState().saved[0];
    expect(after.cube.picks).toEqual(cube.picks);
    expect(after.picks[0].allocatedCopyId).toBe('c-other');
  });
});
