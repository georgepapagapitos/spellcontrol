// @vitest-environment happy-dom
/**
 * F10: the board is a fixed full-screen overlay that isn't portaled, so
 * without a focus trap Tab walks past its last control into whatever the
 * board covers (the app's nav links, the Play page's own tabs). This pins
 * `useBackgroundInert` (lib/overlays/use-background-inert.ts) doing that job for both
 * GameBoard itself and the win celebration it renders on top of its own
 * seats. Mock harness mirrors GameBoard.hub.test.tsx.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GamePlayer, GameState } from '@spellcontrol/game-core';
import { createGameState, makePlayer } from '@spellcontrol/game-core';

function seat(n: number, name: string, over: Partial<GamePlayer> = {}): GamePlayer {
  return {
    ...makePlayer({ id: `p${n}`, userId: null, seat: n, name, startingLife: 40 }),
    ...over,
  };
}

function makeTestState(players: GamePlayer[], over: Partial<GameState> = {}): GameState {
  const state = createGameState({
    id: 'game-inert',
    code: '',
    mode: 'local',
    hostUserId: null,
    format: 'commander',
    startingLife: 40,
    commanderDamageEnabled: true,
    poisonEnabled: true,
    players,
  });
  return { ...state, status: 'active', startedAt: Date.now() - 60_000, ...over };
}

vi.mock('../../store/play', () => {
  const getState = vi.fn(() => ({ stopPolling: vi.fn(), startPolling: vi.fn() }));
  const usePlayStore = (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      hapticsEnabled: false,
      setHaptics: vi.fn(),
      preferredLayouts: {},
      setPreferredLayout: vi.fn(),
      gameTimerEnabled: true,
      turnTrackerEnabled: true,
      setGameTimerEnabled: vi.fn(),
      setTurnTrackerEnabled: vi.fn(),
    });
  usePlayStore.getState = getState;
  return { usePlayStore };
});

vi.mock('@/lib/util/haptics', () => ({
  haptics: { tap: vi.fn(), lethal: vi.fn(), warning: vi.fn(), success: vi.fn(), bump: vi.fn() },
}));

vi.mock('@/lib/util/use-wake-lock', () => ({ useWakeLock: vi.fn() }));

vi.mock('@/lib/play/undo-stack', () => ({
  capture: vi.fn(),
  clearUndo: vi.fn(),
  peekLabel: vi.fn(() => null),
  popUndo: vi.fn(() => ({ actions: [], restore: vi.fn() })),
  runSuppressed: vi.fn((fn: () => void) => fn()),
}));

vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));

vi.mock('@/lib/play/game-tools', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/play/game-tools')>();
  return { ...actual, highRoll: vi.fn() };
});

import { GameBoard } from './GameBoard';

const pair = () => [seat(0, 'Alice'), seat(1, 'Bob')];

/** The nearest ancestor (or self) with `inert` set, read as the property the
 *  hook sets, so the check can't pass just because an attribute isn't
 *  reflected. */
function inertAncestor(el: Element | null): Element | null {
  for (let n = el as HTMLElement | null; n; n = n.parentElement) if (n.inert) return n;
  return null;
}

beforeEach(() => {
  localStorage.setItem('sc-board-gestures-seen', '1');
  sessionStorage.clear();
});

describe('the app shell is inert while the board is mounted', () => {
  it('inerts a sibling outside the board, and clears it on unmount', () => {
    const { unmount } = render(
      <div>
        <button data-testid="outside">Outside nav link</button>
        <GameBoard game={makeTestState(pair())} dispatch={vi.fn()} canControlAll />
      </div>
    );
    const outside = screen.getByTestId('outside');
    expect(outside.inert).toBe(true);

    unmount();
    expect(outside.inert).toBe(false);
  });

  it('leaves an exempted sibling (the toast viewport) reachable', () => {
    render(
      <div>
        <div data-testid="toasts" data-inert-exempt>
          Notifications
        </div>
        <GameBoard game={makeTestState(pair())} dispatch={vi.fn()} canControlAll />
      </div>
    );
    expect(screen.getByTestId('toasts').inert).toBe(false);
  });

  it("doesn't inert the board's own dialogs (a hub sheet, restart confirm)", () => {
    render(<GameBoard game={makeTestState(pair())} dispatch={vi.fn()} canControlAll />);
    fireEvent.click(screen.getByRole('button', { name: /^Game menu/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }));
    // Rendered is not enough: a dialog inside an inert ancestor renders fine
    // and still can't be focused or clicked.
    const sheet = document.querySelector('.board-sheet');
    expect(sheet).toBeTruthy();
    expect(inertAncestor(sheet)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: /^Game menu/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restart' }));
    const confirm = screen.getByRole('button', { name: 'Restart' });
    expect(inertAncestor(confirm)).toBeNull();
  });
});

describe('the win celebration makes the seats behind it inert', () => {
  it('inerts the seat grid while showing, and clears it once dismissed', () => {
    const game = makeTestState(pair(), { status: 'finished', winnerSeat: 0 });
    render(
      <div>
        <button data-testid="outside">Outside nav link</button>
        <GameBoard game={game} dispatch={vi.fn()} canControlAll />
      </div>
    );
    const grid = document.querySelector('.game-board-grid') as HTMLElement;
    expect(grid.inert).toBe(true);
    // The board-level inert (F10 above) still holds too.
    expect(screen.getByTestId('outside').inert).toBe(true);

    const overlay = screen.getByRole('dialog', { name: 'Alice wins' });
    fireEvent.click(overlay.parentElement!);
    expect(grid.inert).toBe(false);
    // Dismissing the celebration doesn't unmount the board — its own
    // background-inert (the nav link) is untouched by this.
    expect(screen.getByTestId('outside').inert).toBe(true);
  });
});
