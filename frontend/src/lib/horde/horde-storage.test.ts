// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHordeGameStore } from '@/store/horde-game';
import { usePlayStore } from '@/store/play';
import { toast } from '@/store/toasts';
import {
  loadPlaytestSnapshot,
  savePlaytestSnapshot,
  type PlaytestSnapshot,
} from '@/lib/playtest/session-snapshot';
import { applyAction, createPlaytestState } from '@/lib/playtest';
import { ZOMBIE_HORDE_FIXTURE } from './deck.fixtures';

const KEY = 'spellcontrol-horde-game';
const survivors = ['A', 'B'].map((name) => ({
  name,
  deckId: null,
  deckName: null,
  commander: null,
}));
const saved = () => JSON.parse(localStorage.getItem(KEY)!).state;

/** A board with a real reducer history, as every horde board used to carry. */
function boardWithHistory() {
  const library = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, name: 'Zombie' }));
  let board = createPlaytestState({ library, seed: 1, openingHandSize: 0 });
  for (let i = 0; i < 3; i++) board = applyAction(board, { type: 'DRAW', n: 1 });
  return board;
}

beforeAll(() => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(ZOMBIE_HORDE_FIXTURE)));
});

beforeEach(() => {
  localStorage.clear();
  useHordeGameStore.getState().leaveGame();
  useHordeGameStore.setState({ finished: [] });
  usePlayStore.setState({ history: [], pendingResults: [] });
});

/** Runs horde turns until the horde has put permanents on the board. */
async function playAFewTurns() {
  await useHordeGameStore.getState().startHorde('zombies', 'standard', undefined, survivors);
  useHordeGameStore.setState({ phase: 'live' });
  for (let i = 0; i < 4; i++) {
    const s = useHordeGameStore.getState();
    s.startHordeTurn();
    useHordeGameStore.getState().confirmReveal();
    useHordeGameStore.getState().resolveAttack(0);
  }
}

// E1204: the board's own undo stack was saved with it, up to 50 whole boards,
// until the save no longer fit and a reload went back several turns.
describe('the paper Horde save', () => {
  it('keeps no board history, in memory or saved, and Undo still works', async () => {
    await playAFewTurns();
    const s = useHordeGameStore.getState();
    expect(s.board!.battlefield.length).toBeGreaterThan(0);
    expect(s.board!.past).toEqual([]);
    expect(saved().board.past).toEqual([]);
    const turn = s.survivorTurn;
    s.undo();
    s.undo();
    expect(useHordeGameStore.getState().survivorTurn).toBeLessThan(turn);
  });

  it('shrinks an oversized save when it reads it', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ version: 1, state: { board: boardWithHistory(), phase: 'live' } })
    );
    await useHordeGameStore.persist.rehydrate();
    expect(useHordeGameStore.getState().board!.past).toEqual([]);
    expect(saved().board.past).toEqual([]);
  });

  it('records a game once, even when it is finished again after a rewind', async () => {
    await playAFewTurns();
    const before = useHordeGameStore.getState();
    useHordeGameStore.getState().concede();
    // The reload that goes back to before the end.
    useHordeGameStore.setState({ ...before, finished: useHordeGameStore.getState().finished });
    useHordeGameStore.getState().concede();
    expect(useHordeGameStore.getState().finished).toHaveLength(1);
    expect(usePlayStore.getState().history).toHaveLength(1);
  });

  it('says a save did not fit, once', async () => {
    const show = vi.spyOn(toast, 'show');
    await useHordeGameStore.getState().startHorde('zombies', 'standard', undefined, survivors);
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    useHordeGameStore.getState().hideBoard();
    useHordeGameStore.getState().showBoard();
    savePlaytestSnapshot('deck-1', {} as PlaytestSnapshot);
    setItem.mockRestore();
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0][0].message).toContain("Couldn't save this game");
  });
});

describe('the solo Horde save', () => {
  it('shrinks an oversized save when it reads it', () => {
    const { past: _past, ...state } = createPlaytestState({ library: [], seed: 1 });
    const snapshot = {
      fingerprint: 'f',
      savedAt: 1,
      phase: 'playing',
      mulliganCount: 0,
      resistanceLevel: 'off',
      resistanceState: null,
      gameLog: [],
      state,
      horde: { board: boardWithHistory() },
    } as unknown as PlaytestSnapshot;
    localStorage.setItem('spellcontrol:playtest:deck-1', JSON.stringify(snapshot));
    expect(loadPlaytestSnapshot('deck-1', 'f')?.horde?.board.past).toEqual([]);
    const stored = JSON.parse(localStorage.getItem('spellcontrol:playtest:deck-1')!);
    expect(stored.horde.board.past).toEqual([]);
  });
});
