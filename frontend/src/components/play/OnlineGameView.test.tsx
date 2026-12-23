// @vitest-environment happy-dom
/**
 * OnlineGameView (T99) — the per-device online surface that replaced
 * GameBoard for online games. Mock harness mirrors GameBoard's own test
 * suites (haptics stubbed so no real vibration path runs); the
 * store mocks follow PlayPage.board-door.test.tsx's simple selector style
 * since this component reads `usePlayStore`/`useAuth` directly rather than
 * taking them as props.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameAction, GamePhase, GamePlayer, GameState } from '@spellcontrol/game-core';
import { createGameState, makePlayer } from '@spellcontrol/game-core';
import type { GameRequest } from '@/lib/play/games-api';
import { loadHordeDeck, resolveHordeSettings } from '../../lib/horde';

const dispatchOnline = vi.fn(async (_actions: GameAction | GameAction[]) => true);
const dismissOnlineError = vi.fn();
const mockLosses = vi.hoisted(() => ({ current: 0 }));
const raiseGameRequest = vi.fn();
const cancelGameRequest = vi.fn();
let mockOnlineRequests: Record<number, GameRequest> = {};

vi.mock('../../store/play', () => ({
  usePlayStore: <T,>(
    selector: (s: {
      dispatchOnline: typeof dispatchOnline;
      dismissOnlineError: typeof dismissOnlineError;
      onlineLosses: number;
      onlineRequests: Record<number, GameRequest>;
      raiseGameRequest: typeof raiseGameRequest;
      cancelGameRequest: typeof cancelGameRequest;
    }) => T
  ): T =>
    selector({
      dispatchOnline,
      dismissOnlineError,
      onlineLosses: mockLosses.current,
      onlineRequests: mockOnlineRequests,
      raiseGameRequest,
      cancelGameRequest,
    }),
}));

const mockAuthUserId: { current: string | null } = { current: 'user_1' };
vi.mock('../../store/auth', () => ({
  useAuth: <T,>(selector: (s: { user: { id: string } | null }) => T): T =>
    selector({ user: mockAuthUserId.current ? { id: mockAuthUserId.current } : null }),
}));

const getHostClaimable = vi.fn(async (_code: string) => false);
const claimHost = vi.fn(async (_code: string) => ({}));
vi.mock('@/lib/play/games-api', async (orig) => ({
  ...(await orig<typeof import('@/lib/play/games-api')>()),
  getHostClaimable: (code: string) => getHostClaimable(code),
  claimHost: (code: string) => claimHost(code),
}));

vi.mock('@/lib/util/haptics', () => ({
  haptics: { tap: vi.fn(), lethal: vi.fn(), warning: vi.fn(), success: vi.fn(), bump: vi.fn() },
}));

// Undo wiring — mocked like GameBoard.ux321.test.tsx so each undo test
// controls capture/peekLabel/popUndo directly instead of depending on the
// real module-level stack (which is keyed by game id and would otherwise
// leak state between tests since every test here reuses id 'game-test').
vi.mock('@/lib/play/undo-stack', () => ({
  capture: vi.fn(() => vi.fn()),
  peekLabel: vi.fn(() => null),
  popUndo: vi.fn(() => ({ actions: [], restore: vi.fn() })),
  runSuppressed: vi.fn((fn: () => void) => fn()),
}));

import { OnlineGameView } from './OnlineGameView';
import { capture, peekLabel, popUndo } from '@/lib/play/undo-stack';

function makeTestPlayer(overrides: Partial<GamePlayer> = {}): GamePlayer {
  return {
    ...makePlayer({
      id: overrides.id ?? 'p',
      userId: 'user_x',
      seat: 0,
      name: 'X',
      startingLife: 40,
    }),
    ...overrides,
  };
}

function makeTestGame(
  players: GamePlayer[],
  opts: {
    status?: GameState['status'];
    winnerSeat?: number | null;
    activeSeat?: number | null;
    commanderDamageEnabled?: boolean;
    poisonEnabled?: boolean;
    phase?: GamePhase;
    hostUserId?: string;
  } = {}
): GameState {
  const state = createGameState({
    id: 'game-test',
    code: 'ABCD',
    mode: 'online',
    hostUserId: opts.hostUserId ?? 'user_1',
    format: 'commander',
    startingLife: 40,
    commanderDamageEnabled: opts.commanderDamageEnabled ?? true,
    poisonEnabled: opts.poisonEnabled ?? true,
    players,
  });
  return {
    ...state,
    status: opts.status ?? 'active',
    winnerSeat: opts.winnerSeat ?? null,
    activeSeat: opts.activeSeat ?? null,
    ...(opts.phase !== undefined ? { phase: opts.phase } : {}),
  };
}

function makeRequest(overrides: Partial<GameRequest> = {}): GameRequest {
  return {
    id: 'req_1',
    code: 'ABCD',
    kind: 'hold',
    payload: { summary: '' },
    requesterSeat: 1,
    approvals: {},
    status: 'pending',
    createdAt: Date.now(),
    expiresAt: Date.now() + 90_000,
    ...overrides,
  };
}

const restore = vi.fn();
const undoOf = (actions: GameAction[]) => ({ actions, restore });

beforeEach(() => {
  restore.mockClear();
  dispatchOnline.mockClear();
  dismissOnlineError.mockClear();
  raiseGameRequest.mockReset();
  cancelGameRequest.mockReset();
  mockOnlineRequests = {};
  mockAuthUserId.current = 'user_1';
  vi.mocked(capture).mockClear();
  vi.mocked(popUndo).mockClear().mockReturnValue(undoOf([]));
  vi.mocked(peekLabel).mockClear().mockReturnValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

/** The life ± controls carry the shared `useTapAndHold` gesture (pointer
 *  events, not click) — mirrors how GameBoard's own tests fire a plain tap:
 *  pointerDown immediately followed by pointerUp at the same point, well
 *  under the hold dwell so it resolves as a single tap. */
let nextPointerId = 1;
function tap(el: HTMLElement) {
  const pointerId = nextPointerId++;
  fireEvent.pointerDown(el, { clientX: 10, clientY: 10, pointerId });
  fireEvent.pointerUp(el, { clientX: 10, clientY: 10, pointerId });
}

describe('Your panel', () => {
  it('says a lost tap inside your panel, by the life buttons, and can be put away', () => {
    render(
      <OnlineGameView
        game={makeTestGame([makeTestPlayer({ userId: 'user_1' })])}
        errorMessage="That may not have gone through."
      />
    );
    const you = screen.getByRole('region', { name: 'Your seat' });
    const alert = within(you).getByRole('alert');
    const plus = within(you).getByRole('button', { name: '+1 life' });
    expect(plus.compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(dismissOnlineError).toHaveBeenCalledOnce();
    // Not left on <body> when the button goes with the message.
    expect(document.activeElement).toBe(within(you).getByRole('button', { name: '-1 life' }));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('shows a second identical loss as a new alert, and a successful tap as none', () => {
    const game = makeTestGame([makeTestPlayer({ userId: 'user_1' })]);
    const view = () => <OnlineGameView game={game} errorMessage="Lost." />;
    mockLosses.current = 1;
    const { rerender } = render(view());
    const first = screen.getByRole('alert');
    rerender(view());
    expect(screen.getByRole('alert')).toBe(first);
    mockLosses.current = 2;
    rerender(view());
    expect(screen.getByRole('alert')).not.toBe(first);
    mockLosses.current = 0;
  });

  it('drops the running count beside the button when the tap is lost', async () => {
    let lose!: () => void;
    dispatchOnline.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (lose = () => resolve(false)))
    );
    const { container } = render(
      <OnlineGameView game={makeTestGame([makeTestPlayer({ userId: 'user_1' })])} />
    );
    tap(screen.getByRole('button', { name: '-1 life' }));
    expect(container.querySelector('.ogv-life-step-count')?.textContent).toBe('1');
    await act(async () => lose());
    expect(container.querySelector('.ogv-life-step-count')).toBeNull();
  });

  it('dispatches only your own seat on a life tap', () => {
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
    ]);
    render(<OnlineGameView game={game} />);

    const you = screen.getByRole('region', { name: 'Your seat' });
    tap(within(you).getByRole('button', { name: '+1 life' }));

    expect(dispatchOnline).toHaveBeenCalledWith({
      type: 'life',
      seat: 0,
      delta: 1,
      actorSeat: 0,
    });
  });
});

describe('Opponent tiles', () => {
  it('render no life controls for a real user seat', () => {
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
    ]);
    render(<OnlineGameView game={game} />);

    const opponents = screen.getByRole('list', { name: 'Opponents' });
    const bobTile = within(opponents).getByText('Bob').closest('li')!;
    expect(within(bobTile).queryByRole('button', { name: '+1 life' })).toBeNull();
    expect(within(bobTile).queryByRole('button', { name: '-1 life' })).toBeNull();
  });

  it('render editable life controls for a guest seat', () => {
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: null, seat: 1, name: 'Guest' }),
    ]);
    render(<OnlineGameView game={game} />);

    const opponents = screen.getByRole('list', { name: 'Opponents' });
    // "Guest" appears twice (seat name + the guest badge) — scope to the tile.
    const guestTile = within(opponents).getAllByText('Guest')[0].closest('li')!;
    const plus = within(guestTile).getByRole('button', { name: '+1 life' });
    tap(plus);

    expect(dispatchOnline).toHaveBeenCalledWith({
      type: 'life',
      seat: 1,
      delta: 1,
      actorSeat: 1,
    });
    expect(within(guestTile).getByTitle('Guest seat')).toBeTruthy();
  });
});

describe('Commander damage entry', () => {
  it('sends seat = you, fromSeat = attacker', () => {
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob', commander: 'Atraxa' }),
    ]);
    render(<OnlineGameView game={game} />);

    const you = screen.getByRole('region', { name: 'Your seat' });
    fireEvent.click(within(you).getByRole('button', { name: /Commander damage/ }));
    fireEvent.click(within(you).getByRole('button', { name: '+1 commander damage from Atraxa' }));

    expect(dispatchOnline).toHaveBeenCalledWith({
      type: 'cmd-dmg',
      seat: 0,
      fromSeat: 1,
      fromPartner: false,
      delta: 1,
      actorSeat: 0,
    });
  });
});

describe('Finished state', () => {
  it('shows the winner and the recap', () => {
    const game = makeTestGame(
      [
        makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
        makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
      ],
      { status: 'finished', winnerSeat: 0 }
    );
    render(<OnlineGameView game={game} onRematch={vi.fn()} onLeave={vi.fn()} />);

    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.getByText('wins the game')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Rematch/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('shows the draw variant when winnerSeat is null', () => {
    const game = makeTestGame(
      [
        makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
        makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
      ],
      { status: 'finished', winnerSeat: null }
    );
    render(<OnlineGameView game={game} />);

    expect(screen.getByText('Game over. No winner.')).toBeTruthy();
  });

  // E446: a co-op Horde table has no winning seat, so every finished one
  // read "No winner" to anyone viewing it here, a spectator included.
  it('names a co-op Horde result instead of "No winner"', () => {
    const players = [
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
    ];
    const won: GameState = {
      ...makeTestGame(players, { status: 'finished', winnerSeat: null }),
      format: 'horde',
      coopOutcome: 'won',
      hordeId: 'zombies',
    };
    const { unmount } = render(<OnlineGameView game={won} />);
    expect(screen.getByText('Survivors beat the Zombies horde')).toBeTruthy();
    expect(screen.queryByText('Game over. No winner.')).toBeNull();
    unmount();

    render(<OnlineGameView game={{ ...won, coopOutcome: 'lost' }} />);
    expect(screen.getByText('Overrun by the Zombies horde')).toBeTruthy();
  });
});

describe('Undo (T100)', () => {
  const soloGame = () =>
    makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
    ]);
  const compensation: GameAction[] = [{ type: 'life', seat: 0, delta: -1, actorSeat: 0 }];

  it('dispatches the exact compensating action batch as one call, and captures the tap that preceded it', () => {
    vi.mocked(peekLabel).mockReturnValue('Alice life');
    vi.mocked(popUndo).mockReturnValue(undoOf(compensation));
    const game = soloGame();
    render(<OnlineGameView game={game} />);

    const you = screen.getByRole('region', { name: 'Your seat' });
    tap(within(you).getByRole('button', { name: '+1 life' }));
    expect(capture).toHaveBeenCalledWith(
      game.id,
      game,
      expect.objectContaining({ type: 'life', seat: 0 })
    );

    fireEvent.click(screen.getByRole('button', { name: /Undo Alice life/ }));
    expect(dispatchOnline).toHaveBeenLastCalledWith(compensation);
    // Exactly one dispatchOnline call for the whole restore, not one per action.
    expect(dispatchOnline).toHaveBeenCalledTimes(2); // the tap + the batched undo
  });

  it('the button is absent with an empty stack and labeled when armed', () => {
    vi.mocked(peekLabel).mockReturnValue(null);
    const { rerender } = render(<OnlineGameView game={soloGame()} />);
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();

    vi.mocked(peekLabel).mockReturnValue('Alice life');
    rerender(<OnlineGameView game={soloGame()} />);
    expect(screen.getByRole('button', { name: 'Undo Alice life' })).toBeTruthy();
  });

  it('Cmd/Ctrl+Z fires the same undo path, guarded while a text input has focus', () => {
    vi.mocked(peekLabel).mockReturnValue('Alice life');
    vi.mocked(popUndo).mockReturnValue(undoOf(compensation));
    render(<OnlineGameView game={soloGame()} />);

    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(dispatchOnline).toHaveBeenLastCalledWith(compensation);

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    dispatchOnline.mockClear();
    fireEvent.keyDown(input, { key: 'z', metaKey: true });
    expect(dispatchOnline).not.toHaveBeenCalled();
    document.body.removeChild(input);
  });

  it('undone actions are not re-captured — a second undo with an empty stack is a no-op', () => {
    vi.mocked(peekLabel).mockReturnValue('Alice life');
    vi.mocked(popUndo).mockReturnValueOnce(undoOf(compensation)).mockReturnValue(undoOf([]));
    render(<OnlineGameView game={soloGame()} />);

    const undoBtn = screen.getByRole('button', { name: 'Undo Alice life' });
    fireEvent.click(undoBtn);
    expect(dispatchOnline).toHaveBeenCalledTimes(1);
    expect(dispatchOnline).toHaveBeenLastCalledWith(compensation);

    fireEvent.click(undoBtn);
    // popUndo returned [] the second time, so onUndo bailed before dispatching.
    expect(dispatchOnline).toHaveBeenCalledTimes(1);
    // Neither undo click ever routed through dispatchTracked, so capture never fired.
    expect(capture).not.toHaveBeenCalled();
  });

  it('a refused undo says so and goes back on the stack', async () => {
    vi.mocked(peekLabel).mockReturnValue('Alice life');
    vi.mocked(popUndo).mockReturnValue(undoOf(compensation));
    dispatchOnline.mockResolvedValueOnce(false);
    render(<OnlineGameView game={soloGame()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Undo Alice life' }));
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't undo. Try again.");
    expect(restore).toHaveBeenCalledTimes(1);

    // Trying again is the same button, and clears the message.
    fireEvent.click(screen.getByRole('button', { name: 'Undo Alice life' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(dispatchOnline).toHaveBeenCalledTimes(2);
  });

  it('a change the server refuses is dropped from the stack, and the rest stays', async () => {
    const drop = vi.fn();
    vi.mocked(capture).mockReturnValueOnce(drop);
    dispatchOnline.mockResolvedValueOnce(false);
    render(
      <OnlineGameView game={soloGame()} errorMessage="Someone else moved first. Refreshed." />
    );

    const you = screen.getByRole('region', { name: 'Your seat' });
    tap(within(you).getByRole('button', { name: '+1 life' }));
    await waitFor(() => expect(drop).toHaveBeenCalledTimes(1));
  });
});

describe('Presence + status render states', () => {
  it('flags a disconnected opponent', () => {
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob', connected: false }),
    ]);
    render(<OnlineGameView game={game} />);

    const opponents = screen.getByRole('list', { name: 'Opponents' });
    const bobTile = within(opponents).getByText('Bob').closest('li')!;
    expect(within(bobTile).getByText('Offline')).toBeTruthy();
  });

  it('flags an eliminated opponent as Out', () => {
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob', eliminated: true }),
    ]);
    render(<OnlineGameView game={game} />);

    const opponents = screen.getByRole('list', { name: 'Opponents' });
    const bobTile = within(opponents).getByText('Bob').closest('li')!;
    expect(within(bobTile).getByText('Out')).toBeTruthy();
  });

  it('renders a waiting state for a pending (lobby) game', () => {
    const game = makeTestGame(
      [
        makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
        makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
      ],
      { status: 'lobby' }
    );
    render(<OnlineGameView game={game} />);

    // The viewer is the host: they get the Start control, not a waiting pill.
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    expect(dispatchOnline).toHaveBeenCalledWith({ type: 'start' });
    expect(screen.queryByText(/Waiting for/)).toBeNull();
    // No active-turn label yet — activeSeat is null until the game starts.
    expect(screen.queryByText(/'s turn/)).toBeNull();
  });

  it('tells a guest who they are waiting for in the lobby', () => {
    mockAuthUserId.current = 'user_2';
    const game = makeTestGame(
      [
        makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
        makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
      ],
      { status: 'lobby' }
    );
    render(<OnlineGameView game={game} />);

    expect(screen.getByText('Waiting for Alice to start')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start game' })).toBeNull();
  });
});

describe('host-only controls follow hostUserId (E451)', () => {
  const seats = () => [
    makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
    makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
  ];

  it('gives Start to the new host and takes it from the old one', () => {
    const lobby = (hostUserId: string) => makeTestGame(seats(), { status: 'lobby', hostUserId });
    mockAuthUserId.current = 'user_1';
    const { unmount } = render(<OnlineGameView game={lobby('user_2')} />);
    expect(screen.queryByRole('button', { name: 'Start game' })).toBeNull();
    expect(screen.getByText('Waiting for Bob to start')).toBeTruthy();
    unmount();

    mockAuthUserId.current = 'user_2';
    render(<OnlineGameView game={lobby('user_2')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    expect(dispatchOnline).toHaveBeenCalledWith({ type: 'start' });
  });
});

describe('Leave confirmation (OGV-01)', () => {
  // E430: with anyone holding an account still seated, the host hands the
  // table on, and the dialog names who takes it (game-core's nextHostSeat,
  // the same rule the server applies).
  it('names who becomes host when the host leaves, and only leaves on confirm', () => {
    const onLeave = vi.fn();
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
    ]);
    render(<OnlineGameView game={game} onLeave={onLeave} />);

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(onLeave).not.toHaveBeenCalled();
    expect(screen.getByText('Leave the table?')).toBeTruthy();
    expect(screen.getByText('Bob becomes host.')).toBeTruthy();
    expect(screen.queryByText('End the table for everyone?')).toBeNull();

    // The header's Leave opened it; the dialog's own Leave (rendered last) confirms.
    fireEvent.click(screen.getAllByRole('button', { name: 'Leave' }).at(-1)!);
    expect(onLeave).toHaveBeenCalledOnce();
  });

  it('ends the table when only guests are left to take it', () => {
    const onLeave = vi.fn();
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: null, seat: 1, name: 'Bob' }),
    ]);
    render(<OnlineGameView game={game} onLeave={onLeave} />);

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(screen.getByText('End the table for everyone?')).toBeTruthy();
    expect(screen.getByText(/ends the table for the other player still seated/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'End table' }));
    expect(onLeave).toHaveBeenCalledOnce();
  });

  it('dismisses without leaving on cancel', () => {
    const onLeave = vi.fn();
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
    ]);
    render(<OnlineGameView game={game} onLeave={onLeave} />);

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onLeave).not.toHaveBeenCalled();
    expect(screen.queryByText('End the table for everyone?')).toBeNull();
  });

  it('a non-host leaves immediately, no confirmation', () => {
    mockAuthUserId.current = 'user_2';
    const onLeave = vi.fn();
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
    ]);
    render(<OnlineGameView game={game} onLeave={onLeave} />);

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(onLeave).toHaveBeenCalledOnce();
    expect(screen.queryByText('End the table for everyone?')).toBeNull();
  });

  it('names the count of others seated when more than one', () => {
    const onLeave = vi.fn();
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: null, seat: 1, name: 'Bob' }),
      makeTestPlayer({ id: 'p2', userId: null, seat: 2, name: 'Carol' }),
    ]);
    render(<OnlineGameView game={game} onLeave={onLeave} />);

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(screen.getByText(/ends the table for all 2 other players still seated/)).toBeTruthy();
  });

  // E449: a spectator never sat at this table; its Rematch would seat
  // strangers' names in a local game on the spectator's own device.
  it('offers Rematch on a finished table to a seated player, not to a spectator', () => {
    const game = makeTestGame(
      [
        makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
        makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
      ],
      { status: 'finished', winnerSeat: 0 }
    );
    const { unmount } = render(
      <OnlineGameView game={game} onRematch={vi.fn()} onLeave={vi.fn()} />
    );
    expect(screen.getByRole('button', { name: /Rematch/ })).toBeTruthy();
    unmount();

    mockAuthUserId.current = 'user_watching';
    render(<OnlineGameView game={game} onRematch={vi.fn()} onLeave={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Rematch/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });
});

describe('Phase clock (T101)', () => {
  const twoPlayers = () => [
    makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
    makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
  ];

  it('shows the start affordance only for the active seat’s own owner', () => {
    const game = makeTestGame(twoPlayers(), { activeSeat: 0 });
    render(<OnlineGameView game={game} />);
    expect(screen.getByRole('button', { name: 'Start the phase clock' })).toBeTruthy();
  });

  it('renders nothing phase-related when phase is absent and the viewer is not the active seat', () => {
    const game = makeTestGame(twoPlayers(), { activeSeat: 1 });
    render(<OnlineGameView game={game} />);
    expect(screen.queryByRole('button', { name: 'Start the phase clock' })).toBeNull();
    expect(screen.queryByLabelText(/^Phase:/)).toBeNull();
  });

  it('renders the phase chip for every seat once the clock is running', () => {
    const game = makeTestGame(twoPlayers(), { activeSeat: 1, phase: 'combat' });
    render(<OnlineGameView game={game} />);
    expect(screen.getByLabelText('Phase: Combat')).toBeTruthy();
    // Not the active seat's own device — display only, not a tap target.
    expect(screen.queryByRole('button', { name: /^Phase:/ })).toBeNull();
  });

  it('advance dispatches the next phase and only renders for the active owner', () => {
    const game = makeTestGame(twoPlayers(), { activeSeat: 0, phase: 'beginning' });
    render(<OnlineGameView game={game} />);
    const advance = screen.getByRole('button', { name: 'Phase: Beginning. Tap to advance.' });
    fireEvent.click(advance);
    expect(dispatchOnline).toHaveBeenCalledWith({ type: 'phase', phase: 'main1', actorSeat: 0 });
  });

  it('disables the advance affordance at the end phase — turn-passing resets it, not another tap', () => {
    const game = makeTestGame(twoPlayers(), { activeSeat: 0, phase: 'end' });
    render(<OnlineGameView game={game} />);
    expect(screen.getByRole('button', { name: 'Phase: End' }).hasAttribute('disabled')).toBe(true);
  });
});

describe('Hold (T101)', () => {
  const twoPlayers = () => [
    makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
    makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
  ];

  it('raises a hold and flips to the release control', async () => {
    const pendingHold = makeRequest({ id: 'req_hold', kind: 'hold', requesterSeat: 0 });
    raiseGameRequest.mockImplementation(async () => {
      mockOnlineRequests = { 0: pendingHold };
      return pendingHold;
    });
    const game = makeTestGame(twoPlayers());
    const { rerender } = render(<OnlineGameView game={game} />);

    const you = screen.getByRole('region', { name: 'Your seat' });
    fireEvent.click(within(you).getByRole('button', { name: 'Hold' }));
    expect(raiseGameRequest).toHaveBeenCalledWith('hold', { summary: '' });

    await act(() => Promise.resolve());
    rerender(<OnlineGameView game={game} />);

    expect(
      within(screen.getByRole('region', { name: 'Your seat' })).getByRole('button', {
        name: 'Release hold',
      })
    ).toBeTruthy();
  });

  it('surfaces the already-pending 409 inline', async () => {
    raiseGameRequest.mockRejectedValue(new Error('A request is already pending for this seat.'));
    const game = makeTestGame(twoPlayers());
    render(<OnlineGameView game={game} />);

    const you = screen.getByRole('region', { name: 'Your seat' });
    fireEvent.click(within(you).getByRole('button', { name: 'Hold' }));

    const alert = await within(you).findByRole('alert');
    expect(alert.textContent).toBe('A request is already pending for this seat.');
  });

  it('renders another seat’s hold as a banner with no release control', () => {
    mockOnlineRequests = { 1: makeRequest({ id: 'req_bob', requesterSeat: 1 }) };
    const game = makeTestGame(twoPlayers());
    render(<OnlineGameView game={game} />);

    const banner = screen.getByText(/has the table on hold/).closest('div')!;
    expect(within(banner).getByText('Bob')).toBeTruthy();
    expect(within(banner).queryByRole('button')).toBeNull();
  });

  it('self-dismisses the banner at expiresAt, with no server frame ever arriving', () => {
    vi.useFakeTimers();
    mockOnlineRequests = {
      1: makeRequest({ id: 'req_bob', requesterSeat: 1, expiresAt: Date.now() + 1000 }),
    };
    const game = makeTestGame(twoPlayers());
    render(<OnlineGameView game={game} />);
    expect(screen.getByText(/has the table on hold/)).toBeTruthy();

    // 1000ms to the deadline + the 2000ms grace window.
    act(() => {
      vi.advanceTimersByTime(3001);
    });

    expect(screen.queryByText(/has the table on hold/)).toBeNull();
  });
});

describe('Spectator horde', () => {
  let hordeRev: string;

  beforeAll(async () => {
    hordeRev = (await loadHordeDeck('zombies')).rev;
  });

  function makeHordeGame(players: GamePlayer[], deckRev = hordeRev): GameState {
    const game = makeTestGame(players);
    return {
      ...game,
      format: 'horde',
      horde: {
        hordeId: 'zombies',
        level: 'standard',
        settings: resolveHordeSettings('standard', 2),
        seed: 42,
        deckRev,
        phase: 'survivors',
        survivorTurn: 4,
        hordeTurn: 0,
        done: [],
        steps: [],
      },
    };
  }

  it('shows the horde read-only, above the tiles, to an unseated watcher', async () => {
    mockAuthUserId.current = 'watcher';
    const game = makeHordeGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
    ]);
    render(<OnlineGameView game={game} />);
    expect(screen.getByRole('region', { name: 'The horde' })).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Survivors' team turn 4 · Watching/)).toBeTruthy());
  });

  it('does not show the horde section to a seated survivor', () => {
    mockAuthUserId.current = 'user_1';
    const game = makeHordeGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
      makeTestPlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Bob' }),
    ]);
    render(<OnlineGameView game={game} />);
    expect(screen.queryByRole('region', { name: 'The horde' })).toBeNull();
  });

  it('does not show the horde section for a non-horde game, even unseated', () => {
    mockAuthUserId.current = 'watcher';
    const game = makeTestGame([
      makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' }),
    ]);
    render(<OnlineGameView game={game} />);
    expect(screen.queryByRole('region', { name: 'The horde' })).toBeNull();
  });

  it('shows the skew message and a Reload button once loaded, when the deck rev does not match', async () => {
    mockAuthUserId.current = 'watcher';
    const game = makeHordeGame(
      [makeTestPlayer({ id: 'p0', userId: 'user_1', seat: 0, name: 'Alice' })],
      'some-other-build-rev'
    );
    render(<OnlineGameView game={game} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy());
  });
});

describe('Take over as host (E451)', () => {
  function table(userId: string | null) {
    mockAuthUserId.current = userId;
    const game = createGameState({
      id: 'game-test',
      code: 'ABCD',
      mode: 'online',
      hostUserId: 'host_1',
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: true,
      players: [
        {
          ...makePlayer({ id: 'p0', userId: 'host_1', seat: 0, name: 'Maya', startingLife: 40 }),
          isHost: true,
        },
        makePlayer({ id: 'p1', userId: 'user_2', seat: 1, name: 'Ren', startingLife: 40 }),
      ],
    });
    return game;
  }

  beforeEach(() => {
    getHostClaimable.mockReset();
    getHostClaimable.mockResolvedValue(false);
    claimHost.mockClear();
  });

  afterEach(() => {
    mockAuthUserId.current = 'user_1';
  });

  it('shows the button to a seated non-host when the server says the host is away', async () => {
    getHostClaimable.mockResolvedValue(true);
    render(<OnlineGameView game={table('user_2')} />);
    expect(await screen.findByText('Maya has been away for a while.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Take over as host' }));
    await waitFor(() => expect(claimHost).toHaveBeenCalledWith('ABCD'));
  });

  it('shows nothing while the host is present', async () => {
    render(<OnlineGameView game={table('user_2')} />);
    await waitFor(() => expect(getHostClaimable).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Take over as host' })).toBeNull();
  });

  it('never asks, or shows it, for the host or a spectator', async () => {
    getHostClaimable.mockResolvedValue(true);
    const { unmount } = render(<OnlineGameView game={table('host_1')} />);
    unmount();
    render(<OnlineGameView game={table('stranger')} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(getHostClaimable).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Take over as host' })).toBeNull();
  });
});
