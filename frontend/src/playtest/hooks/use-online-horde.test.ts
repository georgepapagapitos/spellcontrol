// @vitest-environment happy-dom
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import {
  applyAction,
  createGameState,
  makePlayer,
  type GameAction,
  type GameState,
} from '@spellcontrol/game-core';
import { loadHordeDeck, resolveHordeSettings, type HordeDeckDef } from '@/lib/horde';
import { usePlayStore } from '@/store/play';
import { useAuth } from '@/store/auth';
import { toast } from '@/store/toasts';
import { usePlaytestStore } from '@/playtest/store';
import type { OnlineTable } from './use-online-table';
import { useOnlineHorde } from './use-online-horde';

const MY_DECK = 'deck-mine';

function hordeGame(deckRev = 'test-rev', overrides: Partial<GameState> = {}): GameState {
  let g = createGameState({
    id: 'g1',
    code: 'ABCD',
    mode: 'online',
    hostUserId: 'me-id',
    format: 'horde',
    startingLife: 60,
    commanderDamageEnabled: false,
    poisonEnabled: false,
    players: [
      makePlayer({
        id: 'me-id',
        userId: 'me-id',
        seat: 0,
        name: 'Me',
        startingLife: 60,
        isHost: true,
        deckId: MY_DECK,
      }),
      makePlayer({
        id: 'p1',
        userId: 'u1',
        seat: 1,
        name: 'Maya',
        startingLife: 60,
        deckId: 'their-deck',
      }),
    ],
  });
  g = applyAction(g, {
    type: 'horde-setup',
    hordeId: 'zombies',
    level: 'standard',
    settings: resolveHordeSettings('standard', 2),
    seed: 42,
    deckRev,
  });
  g = applyAction(g, { type: 'start' });
  return { ...g, ...overrides };
}

function fakeOnlineTable(mySeat: number, dispatch: (a: GameAction) => void): OnlineTable {
  return {
    activeSeat: null,
    opponents: [],
    mySeat,
    me: hordeGame().players[mySeat],
    players: hordeGame().players,
    isHost: mySeat === 0,
    phase: undefined,
    poisonEnabled: false,
    commanderDamageEnabled: false,
    mulliganType: 'commander',
    turnTimerEnabled: false,
    turnStartedAt: null,
    designations: { monarch: null, initiative: null },
    dispatch,
  };
}

function signIn(id: string) {
  useAuth.setState({ user: { id, username: id, role: 'user' }, status: 'authed' });
}

function resetStores() {
  usePlayStore.setState({ online: null });
  usePlaytestStore.setState({ deckId: MY_DECK, state: null });
  useAuth.setState({ user: null, status: 'unknown' });
}

describe('useOnlineHorde', () => {
  let def: HordeDeckDef;

  beforeAll(async () => {
    def = await loadHordeDeck('zombies');
  });

  beforeEach(() => {
    resetStores();
    vi.restoreAllMocks();
  });

  it('is null with no online game', () => {
    const dispatch = vi.fn();
    const { result } = renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));
    expect(result.current).toBeNull();
  });

  it('reports team state: who is waiting, whether I am done, and setup', () => {
    signIn('me-id');
    const g = hordeGame();
    usePlayStore.setState({ online: g });
    const dispatch = vi.fn();
    const { result } = renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));
    expect(result.current?.team.inSetup).toBe(true);
    expect(result.current?.team.iAmDone).toBe(false);
    expect(result.current?.team.waitingOn).toEqual(['Me', 'Maya']);
  });

  it('actions.damage dispatches a horde-step at the current log length', () => {
    signIn('me-id');
    const g = hordeGame();
    usePlayStore.setState({ online: g });
    const dispatch = vi.fn();
    const { result } = renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));
    act(() => result.current?.actions.damage(6, null));
    expect(dispatch).toHaveBeenCalledWith({
      type: 'horde-step',
      step: { k: 'damage', n: 6, id: expect.any(String) },
      at: 0,
      actorSeat: 0,
    });
  });

  it('markDone and startWithout dispatch horde-done', () => {
    signIn('me-id');
    usePlayStore.setState({ online: hordeGame() });
    const dispatch = vi.fn();
    const { result } = renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));

    act(() => result.current?.markDone(true));
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'horde-done', actorSeat: 0, done: true });

    act(() => result.current?.startWithout());
    expect(dispatch).toHaveBeenLastCalledWith({
      type: 'horde-done',
      actorSeat: 0,
      done: true,
      force: true,
    });
  });

  it('undoLast dispatches horde-undo at the live log length', () => {
    signIn('me-id');
    const g = hordeGame();
    usePlayStore.setState({ online: g });
    const dispatch = vi.fn();
    const { result } = renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));
    act(() => result.current?.undoLast());
    expect(dispatch).toHaveBeenCalledWith({ type: 'horde-undo', at: 0, actorSeat: 0 });
  });

  // Edge-triggered: the log growing after mount toasts; the table this hook
  // was seeded with at mount must not.
  it('toasts on a NEW take step, but not on the steps already in the log at mount', async () => {
    signIn('me-id');
    const dispatch = vi.fn();
    // A take is only legal once the horde's turn has reached combat — reveal
    // then confirm first, and seed the table with those two steps already
    // on the log (mount must not toast for history).
    let g = hordeGame();
    g = applyAction(g, {
      type: 'horde-step',
      step: { k: 'reveal' },
      at: g.horde!.steps.length,
      actorSeat: 0,
    });
    g = applyAction(g, {
      type: 'horde-step',
      step: { k: 'confirm' },
      at: g.horde!.steps.length,
      actorSeat: 0,
    });
    usePlayStore.setState({ online: g });
    const showSpy = vi.spyOn(toast, 'show');

    renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));
    await waitFor(() => expect(showSpy).not.toHaveBeenCalled());

    // Someone else's take lands on the log.
    g = applyAction(g, {
      type: 'horde-step',
      step: { k: 'take', dealt: 8 },
      at: g.horde!.steps.length,
      actorSeat: 1,
    });
    act(() => usePlayStore.setState({ online: g }));

    await waitFor(() =>
      expect(showSpy).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Maya took 8 for the team.' })
      )
    );
  });

  describe('the damage result', () => {
    /** The hook on a table where dispatches land, as the real store's do. */
    function seated() {
      const dispatch = (a: GameAction) =>
        usePlayStore.setState({ online: applyAction(usePlayStore.getState().online!, a) });
      return renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));
    }
    const logLength = () => usePlayStore.getState().online!.horde!.steps.length;

    beforeEach(() => {
      signIn('me-id');
      usePlayStore.setState({ online: hordeGame(def.rev) });
    });

    async function deal(hook: ReturnType<typeof seated>, n: number) {
      await waitFor(() => expect(hook.result.current?.replay).toBeTruthy());
      act(() => hook.result.current!.actions.damage(n, null));
      await waitFor(() => expect(hook.result.current?.damageResult?.amount).toBe(n));
      act(() => hook.result.current!.actions.clearDamageResult());
      expect(hook.result.current?.damageResult).toBeNull();
    }

    // E1202: the dismissed marker was compared with a 0-based log index, so the
    // sheet stayed on the old result and a seat could damage the horde once.
    it('stays dismissed, then shows the next damage this seat deals', async () => {
      const hook = seated();
      await deal(hook, 1);
      await deal(hook, 2);

      act(() =>
        usePlayStore.setState({
          online: applyAction(usePlayStore.getState().online!, {
            type: 'horde-step',
            step: { k: 'damage', n: 4 },
            at: logLength(),
            actorSeat: 1,
          }),
        })
      );
      expect(hook.result.current?.damageResult).toBeNull();
      await deal(hook, 3);

      act(() => hook.result.current!.undoLast());
      expect(hook.result.current?.damageResult).toBeNull();
      await deal(hook, 5);
    });

    it('is not replayed by a board that mounts after the damage', async () => {
      const first = seated();
      await deal(first, 2);
      first.unmount();

      const again = seated();
      await waitFor(() => expect(again.result.current?.replay).toBeTruthy());
      expect(again.result.current?.damageResult).toBeNull();
    });
  });

  describe('damage waiting on a reveal', () => {
    const online = () => usePlayStore.getState().online!;
    const apply = (a: GameAction) => usePlayStore.setState({ online: applyAction(online(), a) });
    const step = (step: object, seat = 1) =>
      apply({
        type: 'horde-step',
        step,
        at: online().horde!.steps.length,
        actorSeat: seat,
      } as never);

    /** The hook on a table that answers a dispatch only when told to. */
    async function revealing() {
      signIn('me-id');
      usePlayStore.setState({ online: hordeGame(def.rev) });
      let answer!: (ok: boolean) => void;
      const dispatch = (a: GameAction) => {
        apply(a);
        return new Promise<boolean>((resolve) => (answer = resolve));
      };
      const hook = renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));
      await waitFor(() => expect(hook.result.current?.replay).toBeTruthy());
      return { hook, answer: (ok = true) => act(async () => answer(ok)) };
    }

    it('shows no result until the server has the damage', async () => {
      const { hook, answer } = await revealing();
      act(() => hook.result.current!.actions.damage(3, null));
      expect(hook.result.current!.damageSending).toBe(3);
      expect(hook.result.current!.damageResult).toBeNull();
      await answer();
      expect(hook.result.current!.damageSending).toBeNull();
      expect(hook.result.current!.damageResult?.amount).toBe(3);
    });

    it('says it waits, then shows my own result, not the last one released', async () => {
      const { hook, answer } = await revealing();
      act(() => step({ k: 'reveal' }));
      act(() => hook.result.current!.actions.damage(3, null));
      act(() => step({ k: 'damage', n: 5 }));
      await answer();
      expect(hook.result.current!.damageResult).toBeNull();
      expect(hook.result.current!.damageWaiting).toBe(true);
      expect(hook.result.current!.waitingLine).toBe(
        '8 damage waits for this reveal (you 3, Maya 5)'
      );
      expect(hook.result.current!.lastStepLabel).toBe('the reveal, 8 waiting damage applies');

      act(() => step({ k: 'confirm' }));
      expect(hook.result.current!.damageWaiting).toBe(false);
      expect(hook.result.current!.waitingLine).toBeNull();
      expect(hook.result.current!.damageResult?.amount).toBe(3);
      expect(hook.result.current!.lastStepLabel).toBe("the horde's attack, 8 damage waits again");

      // Undo takes the confirm back and the damage waits again: no result.
      act(() => hook.result.current!.undoLast());
      expect(hook.result.current!.damageResult).toBeNull();
      expect(hook.result.current!.damageWaiting).toBe(true);
    });

    it('shows my result when another seat’s Undo shortened the log meanwhile', async () => {
      const { hook, answer } = await revealing();
      act(() => step({ k: 'damage', n: 5 }));
      act(() => hook.result.current!.actions.damage(3, null));
      // Their Undo reached the server first, and mine was sent again after it.
      act(() => {
        const game = online();
        const steps = game.horde!.steps.filter((e) => e.seat === 0);
        usePlayStore.setState({ online: { ...game, horde: { ...game.horde!, steps } } });
      });
      await answer();
      expect(hook.result.current!.damageResult?.amount).toBe(3);
    });

    // A failed reply: the store rolls the optimistic entry back, or a
    // refetch shows the server has it after all.
    const rollBack = (to: GameState) => act(() => usePlayStore.setState({ online: to }));

    it('closes the sheet, not back to the form, when the damage is nowhere', async () => {
      const { hook, answer } = await revealing();
      const before = online();
      act(() => hook.result.current!.actions.damage(3, null));
      const landed = online();
      rollBack(before);
      await answer(false);
      expect(hook.result.current!.damageGone).toBe(true);
      expect(hook.result.current!.damageSending).toBeNull();
      expect(hook.result.current!.damageResult).toBeNull();
      act(() => hook.result.current!.dismissDamageSheet());
      expect(hook.result.current!.damageGone).toBe(false);

      // A lost reply whose damage a later poll shows: the result after all.
      rollBack(landed);
      expect(hook.result.current!.damageResult?.amount).toBe(3);
    });

    it('shows the result of a damage whose reply was lost', async () => {
      const { hook, answer } = await revealing();
      act(() => hook.result.current!.actions.damage(3, null));
      await answer(false);
      expect(hook.result.current!.damageGone).toBe(false);
      expect(hook.result.current!.damageResult?.amount).toBe(3);
    });

    /** A table with several taps out at once. The server stamps its own `ts`
     *  on what lands, so its log never matches the optimistic one by time. */
    async function tapping() {
      signIn('me-id');
      usePlayStore.setState({ online: hordeGame(def.rev) });
      const base = online();
      const taps: { a: GameAction; answer(ok: boolean): void }[] = [];
      const dispatch = (a: GameAction) => {
        apply(a);
        return new Promise<boolean>((answer) => taps.push({ a, answer }));
      };
      const hook = renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));
      await waitFor(() => expect(hook.result.current?.replay).toBeTruthy());
      const tap = (n: number) => act(() => hook.result.current!.actions.damage(n, null));
      /** The log as the server has it after taking these taps, in this order. */
      const serverTook = (...which: number[]) =>
        act(() => {
          let game = base;
          which.forEach((i, at) => {
            game = applyAction(game, { ...taps[i].a, at, ts: 1000 + i } as GameAction);
          });
          usePlayStore.setState({ online: game });
        });
      const answer = (i: number, ok: boolean) => act(async () => taps[i].answer(ok));
      return { hook, tap, serverTook, answer };
    }

    // Refused or lost: the dispatch answers false either way.
    it('shows no earlier result for a second damage of the same amount that failed', async () => {
      const { hook, tap, serverTook, answer } = await tapping();
      tap(1);
      act(() => hook.result.current!.actions.clearDamageResult());
      tap(1);
      serverTook(0);
      await answer(0, true);
      expect(hook.result.current!.damageSending).toBe(1);
      expect(hook.result.current!.damageResult).toBeNull();
      await answer(1, false);
      expect(hook.result.current!.damageResult).toBeNull();
      expect(hook.result.current!.damageGone).toBe(true);
    });

    it('shows the result of the second damage when the first of the same amount failed', async () => {
      const { hook, tap, serverTook, answer } = await tapping();
      tap(1);
      tap(1);
      await answer(0, false);
      serverTook(1);
      await answer(1, true);
      expect(hook.result.current!.damageResult?.amount).toBe(1);
      expect(hook.result.current!.damageGone).toBe(false);
    });

    it('knows the last of three equal damages from the other two, also after an Undo', async () => {
      const { hook, tap, serverTook, answer } = await tapping();
      tap(2);
      tap(2);
      tap(2);
      serverTook(0, 1);
      await answer(2, false);
      expect(hook.result.current!.damageResult).toBeNull();
      expect(hook.result.current!.damageGone).toBe(true);
      // It had landed after all, and the first was undone meanwhile.
      serverTook(1, 2);
      expect(hook.result.current!.damageResult?.amount).toBe(2);
    });

    // A server from before damage had ids strips it: nothing tells mine apart
    // from another of the same amount, so the sheet closes with no result.
    it('closes without a result, never back to the form, when the log carries no ids', async () => {
      const { hook, tap, answer } = await tapping();
      tap(3);
      act(() => {
        const game = online();
        const steps = game.horde!.steps.map((e) =>
          e.k === 'damage' ? { k: e.k, n: e.n, seat: e.seat, ts: 5 } : e
        );
        usePlayStore.setState({ online: { ...game, horde: { ...game.horde!, steps } } });
      });
      await answer(0, true);
      expect(hook.result.current!.damageResult).toBeNull();
      expect(hook.result.current!.damageGone).toBe(true);
    });

    it('closes my result when another seat’s Undo takes the damage back', async () => {
      const { hook, answer } = await revealing();
      const before = online();
      act(() => hook.result.current!.actions.damage(3, null));
      await answer();
      expect(hook.result.current!.damageResult?.amount).toBe(3);
      rollBack(before);
      expect(hook.result.current!.damageGone).toBe(true);
      expect(hook.result.current!.damageResult).toBeNull();
      expect(hook.result.current!.damageSending).toBeNull();
    });

    it('says nothing waits once the game is over', async () => {
      const { hook } = await revealing();
      act(() => step({ k: 'reveal' }));
      act(() => step({ k: 'damage', n: 5 }));
      expect(hook.result.current!.waitingLine).not.toBeNull();
      act(() => usePlayStore.setState({ online: { ...online(), status: 'finished' } }));
      expect(hook.result.current!.waitingLine).toBeNull();
    });

    it('still tells me when waiting damage lands after I closed the sheet', async () => {
      const show = vi.spyOn(toast, 'show');
      const { hook, answer } = await revealing();
      act(() => step({ k: 'reveal' }));
      act(() => hook.result.current!.actions.damage(3, null));
      await answer();
      act(() => hook.result.current!.actions.clearDamageResult());
      act(() => step({ k: 'confirm' }));
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Your 3 damage landed after the reveal.' })
      );
    });
  });

  it('dispatches end{coopOutcome:"won"} once, when the replay reads the horde as beaten', async () => {
    signIn('me-id');
    // An empty library with no horde creatures on the board reads as won
    // (mirrors lib/horde/replay.test.ts's own "reads won" case) — and the
    // deckRev has to be the real loaded def's, or the replay reads skew
    // instead of computing an outcome at all.
    const base = hordeGame(def.rev);
    const g: GameState = {
      ...base,
      horde: { ...base.horde!, settings: { ...base.horde!.settings, librarySize: 0 } },
    };
    usePlayStore.setState({ online: g });
    const dispatch = vi.fn();
    renderHook(() => useOnlineHorde(fakeOnlineTable(0, dispatch), null));

    await waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith({
        type: 'end',
        winnerSeat: null,
        coopOutcome: 'won',
      })
    );
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});
