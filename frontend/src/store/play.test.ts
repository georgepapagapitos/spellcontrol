import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  aggregateDeckRecords,
  gameToRematch,
  recordToRematch,
  usePlayStore,
  MAX_PROFILE_NAME_LENGTH,
  type LocalGameSetup,
  type RematchTemplate,
  type TickerItem,
} from './play';
import {
  applyAction,
  createGameState,
  makePlayer,
  type GameRecord,
  type GameState,
  type HordeStep,
} from '@spellcontrol/game-core';
import { resolveHordeSettings } from '../lib/horde';
import { gameElapsed } from '@/lib/play/game-clock';
import type { PublicBoard, TickerEntry } from '../lib/playtest/projection';
import * as gamesBoard from '@/lib/play/games-board';
import { toast } from './toasts';
import { useAuth } from './auth';

// The online flow talks to the games HTTP API; mock it so dispatch/refresh
// branches can be exercised without a server.
vi.mock('@/lib/play/games-api', () => ({
  createGame: vi.fn(),
  getGame: vi.fn(),
  joinGame: vi.fn(),
  leaveGame: vi.fn(),
  patchGame: vi.fn(),
  raiseGameRequest: vi.fn(),
  respondGameRequest: vi.fn(),
  sendGameSignal: vi.fn(),
}));

import {
  createGame,
  getGame,
  joinGame,
  leaveGame,
  patchGame,
  raiseGameRequest,
  respondGameRequest,
  sendGameSignal,
  type GameRequest,
  type GameSignal,
} from '@/lib/play/games-api';

const mockCreate = vi.mocked(createGame);
const mockGet = vi.mocked(getGame);
const mockJoin = vi.mocked(joinGame);
const mockLeave = vi.mocked(leaveGame);
const mockPatch = vi.mocked(patchGame);
const mockRaiseRequest = vi.mocked(raiseGameRequest);
const mockRespondRequest = vi.mocked(respondGameRequest);
const mockSendSignal = vi.mocked(sendGameSignal);

// The long-poll transport wraps its own HTTP loop (see games-longpoll.test.ts
// for that in isolation); here we mock the whole module so store tests can
// drive its handlers directly, the same way the SSE tests below drive a
// FakeEventSource.
vi.mock('@/lib/play/games-longpoll', () => ({
  usesLongPoll: vi.fn(() => false),
  subscribeGameLongPoll: vi.fn(),
}));

import {
  usesLongPoll,
  subscribeGameLongPoll,
  type GameLongPollHandlers,
} from '@/lib/play/games-longpoll';

/** Narrow a feed item to its projected-log form and read its source `seq`.
 *  Throws rather than returning undefined so a chat line accidentally landing
 *  in one of these play-line assertions fails loudly instead of comparing as
 *  a silent `undefined`. */
function playSeq(it: TickerItem): number {
  if (it.kind !== 'play') throw new Error(`expected a play line, got ${it.kind}`);
  return it.entry.seq;
}

const mockUsesLongPoll = vi.mocked(usesLongPoll);
const mockSubscribeLongPoll = vi.mocked(subscribeGameLongPoll);

function resetStore() {
  usePlayStore.setState({
    local: null,
    online: null,
    onlineBoards: {},
    onlineRequests: {},
    onlineSignal: null,
    onlineTicker: [],
    history: [],
    onlineError: null,
    onlinePolling: false,
    boardVisible: true,
    hapticsEnabled: true,
    preferredLayouts: {},
    gameTimerEnabled: true,
    turnTrackerEnabled: true,
    tableProfiles: [],
    hydrated: true,
  });
}

/** One seat of a LocalGameSetup, with only the name filled in. */
function blankSeat(name: string): LocalGameSetup['players'][number] {
  return { name, deckId: null, deckName: null, commander: null, colorIdentity: [] };
}

/** A started (active) online game at the given version. */
function makeOnlineGame(version = 1): GameState {
  const g = createGameState({
    id: 'game_online',
    code: 'ABCD',
    mode: 'online',
    hostUserId: 'u1',
    format: 'commander',
    startingLife: 40,
    commanderDamageEnabled: true,
    poisonEnabled: false,
    players: [
      makePlayer({ id: 'p0', userId: 'u1', seat: 0, name: 'Host', startingLife: 40, isHost: true }),
      makePlayer({ id: 'p1', userId: 'u2', seat: 1, name: 'Guest', startingLife: 40 }),
    ],
  });
  return { ...applyAction(g, { type: 'start' }), version };
}

function httpError(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

/** A started (active) online HORDE game, code ABCD like `makeOnlineGame`. */
function makeHordeGame(version = 1): GameState {
  let g = createGameState({
    id: 'game_horde',
    code: 'ABCD',
    mode: 'online',
    hostUserId: 'u1',
    format: 'horde',
    startingLife: 60,
    commanderDamageEnabled: false,
    poisonEnabled: false,
    players: [
      makePlayer({ id: 'p0', userId: 'u1', seat: 0, name: 'Host', startingLife: 60, isHost: true }),
      makePlayer({ id: 'p1', userId: 'u2', seat: 1, name: 'Maya', startingLife: 60 }),
    ],
  });
  g = applyAction(g, {
    type: 'horde-setup',
    hordeId: 'zombies',
    level: 'standard',
    settings: resolveHordeSettings('standard', 2),
    seed: 42,
    deckRev: 'rev1',
  });
  return { ...applyAction(g, { type: 'start' }), version };
}

/** Appends one logged horde step, dispatched by `actorSeat`. */
function withHordeStep(g: GameState, step: HordeStep, actorSeat: number): GameState {
  return applyAction(g, { type: 'horde-step', step, at: g.horde!.steps.length, actorSeat });
}

function mockGameRequest(overrides: Partial<GameRequest> = {}): GameRequest {
  return {
    id: 'req1',
    code: 'ABCD',
    kind: 'rewind',
    payload: { steps: 2, summary: 'undo two draws' },
    requesterSeat: 0,
    approvals: {},
    status: 'pending',
    createdAt: 0,
    expiresAt: 60_000,
    ...overrides,
  };
}

function mockSignal(overrides: Partial<GameSignal> = {}): GameSignal {
  return { kind: 'reaction', seat: 1, ts: 1000, emote: '🔥', ...overrides };
}

describe('usePlayStore — local game flow', () => {
  beforeEach(() => resetStore());

  it('starts a local game with the given setup', () => {
    usePlayStore.getState().startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
      players: [
        { name: 'Alice', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        { name: 'Bob', deckId: 'd1', deckName: 'Bob deck', commander: 'X', colorIdentity: ['U'] },
      ],
    });
    const local = usePlayStore.getState().local!;
    expect(local).not.toBeNull();
    expect(local.status).toBe('active');
    expect(local.players).toHaveLength(2);
    expect(local.players[1].deckId).toBe('d1');
  });

  it('honors a remembered layout for the table size', () => {
    usePlayStore.getState().setPreferredLayout(2, 'custom-2up');
    usePlayStore.getState().startLocal({
      format: 'standard',
      startingLife: 20,
      commanderDamageEnabled: false,
      poisonEnabled: false,
      players: [
        { name: 'A', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        { name: 'B', deckId: null, deckName: null, commander: null, colorIdentity: [] },
      ],
    });
    expect(usePlayStore.getState().local!.layout).toBe('custom-2up');
  });

  it('carries turnOrder from the setup into the created game, defaulting to unset (clockwise)', () => {
    usePlayStore.getState().startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
      turnOrder: 'counterclockwise',
      players: [
        { name: 'A', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        { name: 'B', deckId: null, deckName: null, commander: null, colorIdentity: [] },
      ],
    });
    expect(usePlayStore.getState().local!.turnOrder).toBe('counterclockwise');

    resetStore();
    usePlayStore.getState().startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
      players: [
        { name: 'A', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        { name: 'B', deckId: null, deckName: null, commander: null, colorIdentity: [] },
      ],
    });
    expect(usePlayStore.getState().local!.turnOrder).toBeUndefined();
  });

  it('dispatches life delta and updates state', () => {
    const s = usePlayStore.getState();
    s.startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: false,
      poisonEnabled: false,
      players: [
        { name: 'A', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        { name: 'B', deckId: null, deckName: null, commander: null, colorIdentity: [] },
      ],
    });
    usePlayStore.getState().dispatchLocal({ type: 'life', seat: 0, delta: -5, actorSeat: 0 });
    expect(usePlayStore.getState().local!.players[0].life).toBe(35);
  });

  it('dispatchLocal is a no-op with no active local game', () => {
    usePlayStore.getState().dispatchLocal({ type: 'life', seat: 0, delta: -5, actorSeat: 0 });
    expect(usePlayStore.getState().local).toBeNull();
  });

  it('appends a record to history when a local game ends', () => {
    const s = usePlayStore.getState();
    s.startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: false,
      poisonEnabled: false,
      players: [
        { name: 'A', deckId: 'da', deckName: 'A deck', commander: null, colorIdentity: [] },
        { name: 'B', deckId: 'db', deckName: 'B deck', commander: null, colorIdentity: [] },
      ],
    });
    usePlayStore.getState().endLocal(0);
    const hist = usePlayStore.getState().history;
    expect(hist).toHaveLength(1);
    expect(hist[0].winnerSeat).toBe(0);
    expect(hist[0].players[0].deckId).toBe('da');
  });

  it('endLocal is a no-op with no active local game', () => {
    usePlayStore.getState().endLocal(0);
    expect(usePlayStore.getState().history).toHaveLength(0);
  });

  it('auto-eliminates and finishes via reducer', () => {
    const s = usePlayStore.getState();
    s.startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: false,
      poisonEnabled: false,
      players: [
        { name: 'A', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        { name: 'B', deckId: null, deckName: null, commander: null, colorIdentity: [] },
      ],
    });
    usePlayStore.getState().dispatchLocal({ type: 'life', seat: 1, delta: -40, actorSeat: 0 });
    const local = usePlayStore.getState().local!;
    expect(local.players[1].eliminated).toBe(true);
    expect(local.status).toBe('finished');
    expect(local.winnerSeat).toBe(0);
    // recordIfFinished should have written the history entry.
    expect(usePlayStore.getState().history).toHaveLength(1);
  });

  it('recordIfFinished does not duplicate a record already in history', () => {
    const s = usePlayStore.getState();
    s.startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: false,
      poisonEnabled: false,
      players: [
        { name: 'A', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        { name: 'B', deckId: null, deckName: null, commander: null, colorIdentity: [] },
      ],
    });
    usePlayStore.getState().endLocal(0);
    expect(usePlayStore.getState().history).toHaveLength(1);
    // A second end on an already-finished game must not re-append.
    usePlayStore.getState().endLocal(0);
    expect(usePlayStore.getState().history).toHaveLength(1);
  });

  it('rematchLocal re-seeds a fresh game from a finished roster', () => {
    const s = usePlayStore.getState();
    s.startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: false,
      poisonEnabled: false,
      players: [
        { name: 'A', deckId: 'da', deckName: 'A deck', commander: null, colorIdentity: [] },
        { name: 'B', deckId: 'db', deckName: 'B deck', commander: null, colorIdentity: [] },
      ],
    });
    const firstId = usePlayStore.getState().local!.id;
    usePlayStore.getState().endLocal(0);
    const template = gameToRematch(usePlayStore.getState().local!);
    usePlayStore.getState().rematchLocal(template);
    const fresh = usePlayStore.getState().local!;
    expect(fresh.id).not.toBe(firstId);
    expect(fresh.status).toBe('active');
    expect(fresh.players.map((p) => p.name)).toEqual(['A', 'B']);
  });

  it('rematchLocal keeps a counterclockwise table counterclockwise', () => {
    const s = usePlayStore.getState();
    s.startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: false,
      poisonEnabled: false,
      turnOrder: 'counterclockwise',
      players: [
        { name: 'A', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        { name: 'B', deckId: null, deckName: null, commander: null, colorIdentity: [] },
      ],
    });
    usePlayStore.getState().endLocal(0);
    const template = gameToRematch(usePlayStore.getState().local!);
    expect(template.turnOrder).toBe('counterclockwise');
    usePlayStore.getState().rematchLocal(template);
    expect(usePlayStore.getState().local!.turnOrder).toBe('counterclockwise');
  });

  it('discardLocal clears the active local game', () => {
    const s = usePlayStore.getState();
    s.startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: false,
      poisonEnabled: false,
      players: [
        { name: 'A', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        { name: 'B', deckId: null, deckName: null, commander: null, colorIdentity: [] },
      ],
    });
    expect(usePlayStore.getState().local).not.toBeNull();
    usePlayStore.getState().discardLocal();
    expect(usePlayStore.getState().local).toBeNull();
    expect(usePlayStore.getState().boardVisible).toBe(true);
  });

  // Reset used to hand the local board back a game in `lobby` — the state the
  // ONLINE flow wants, because its host re-starts from a real lobby screen.
  // The local board has no lobby, so the table was stranded there: the clock
  // had no `startedAt` to derive from and vanished, and (the part nobody would
  // have noticed until someone died and the board shrugged) the reducer only
  // evaluates loss conditions while a game is `active`.
  describe('dispatchLocal — reset restarts the table', () => {
    const start = () =>
      usePlayStore.getState().startLocal({
        format: 'commander',
        startingLife: 40,
        commanderDamageEnabled: false,
        poisonEnabled: false,
        players: [
          { name: 'A', deckId: null, deckName: null, commander: null, colorIdentity: [] },
          { name: 'B', deckId: null, deckName: null, commander: null, colorIdentity: [] },
        ],
      });

    it('leaves the game running, with a clock to read', () => {
      start();
      usePlayStore.getState().dispatchLocal({ type: 'reset' });

      const after = usePlayStore.getState().local!;
      expect(after.status).toBe('active');
      expect(after.startedAt).not.toBeNull();
      expect(gameElapsed(after, Date.now())).not.toBeNull();
      // The reset itself still did its job: life is back to the starting total.
      expect(after.players.every((p) => p.life === 40)).toBe(true);
    });

    it('still eliminates a player who dies after the reset', () => {
      start();
      usePlayStore.getState().dispatchLocal({ type: 'reset' });
      usePlayStore.getState().dispatchLocal({ type: 'life', seat: 1, delta: -40, actorSeat: 1 });

      const after = usePlayStore.getState().local!;
      expect(after.players.find((p) => p.seat === 1)!.eliminated).toBe(true);
      expect(after.winnerSeat).toBe(0);
    });
  });
});

describe('usePlayStore — board / haptics / layout', () => {
  beforeEach(() => resetStore());

  it('hideBoard / showBoard toggle board visibility', () => {
    usePlayStore.getState().hideBoard();
    expect(usePlayStore.getState().boardVisible).toBe(false);
    usePlayStore.getState().showBoard();
    expect(usePlayStore.getState().boardVisible).toBe(true);
  });

  it('setHaptics updates the persisted flag', () => {
    usePlayStore.getState().setHaptics(false);
    expect(usePlayStore.getState().hapticsEnabled).toBe(false);
    usePlayStore.getState().setHaptics(true);
    expect(usePlayStore.getState().hapticsEnabled).toBe(true);
  });

  it('setPreferredLayout stores and clears a layout per seat count', () => {
    usePlayStore.getState().setPreferredLayout(3, 'triangle');
    expect(usePlayStore.getState().preferredLayouts[3]).toBe('triangle');
    usePlayStore.getState().setPreferredLayout(3, null);
    expect(usePlayStore.getState().preferredLayouts[3]).toBeUndefined();
  });

  it('setGameTimerEnabled and setTurnTrackerEnabled update their own persisted flag', () => {
    usePlayStore.getState().setGameTimerEnabled(false);
    expect(usePlayStore.getState().gameTimerEnabled).toBe(false);
    expect(usePlayStore.getState().turnTrackerEnabled).toBe(true);
    usePlayStore.getState().setTurnTrackerEnabled(false);
    expect(usePlayStore.getState().turnTrackerEnabled).toBe(false);
    usePlayStore.getState().setGameTimerEnabled(true);
    usePlayStore.getState().setTurnTrackerEnabled(true);
    expect(usePlayStore.getState().gameTimerEnabled).toBe(true);
    expect(usePlayStore.getState().turnTrackerEnabled).toBe(true);
  });
});

describe('usePlayStore — clock position (per-device board preference)', () => {
  it('starts at "seat" on a fresh install, and an older saved blob (no key) keeps that', () => {
    expect(usePlayStore.getInitialState().clockPosition).toBe('seat');
  });

  it('setClockPosition changes only the position, and the choice is persisted', () => {
    usePlayStore.getState().setClockPosition('top');
    expect(usePlayStore.getState().clockPosition).toBe('top');
    expect(usePlayStore.getState().gameTimerEnabled).toBe(true);
    const { partialize } = (
      usePlayStore as unknown as {
        persist: {
          getOptions: () => { partialize: (s: unknown) => Record<string, unknown> };
        };
      }
    ).persist.getOptions();
    expect(partialize(usePlayStore.getState()).clockPosition).toBe('top');
    usePlayStore.getState().setClockPosition('seat');
  });

  it('an unknown value reads as the default, so a hand-edited blob cannot strand the board', () => {
    usePlayStore.getState().setClockPosition('sideways' as never);
    expect(usePlayStore.getState().clockPosition).toBe('seat');
  });
});

describe('usePlayStore — persisted store migration (v1 → v2)', () => {
  // The store's `persist` config isn't exported, so this exercises `migrate`
  // as a plain function the way zustand's persist middleware calls it: with
  // the raw JSON-parsed object it read from storage and the version stamped
  // on it, before anything is merged onto the live store.
  function migrate(state: Record<string, unknown>, fromVersion: number) {
    const options = (
      usePlayStore as unknown as {
        persist: { getOptions: () => { migrate: (s: unknown, v: number) => unknown } };
      }
    ).persist.getOptions();
    return options.migrate(state, fromVersion) as Record<string, unknown>;
  }

  it('splits a legacy showClock: true into both new flags, and drops the old key', () => {
    const migrated = migrate({ showClock: true }, 1);
    expect(migrated.gameTimerEnabled).toBe(true);
    expect(migrated.turnTrackerEnabled).toBe(true);
    expect(migrated.showClock).toBeUndefined();
  });

  it('splits a legacy showClock: false the same way', () => {
    const migrated = migrate({ showClock: false }, 1);
    expect(migrated.gameTimerEnabled).toBe(false);
    expect(migrated.turnTrackerEnabled).toBe(false);
  });

  it('a pre-preference row with no showClock at all defaults both to on', () => {
    const migrated = migrate({}, 0);
    expect(migrated.gameTimerEnabled).toBe(true);
    expect(migrated.turnTrackerEnabled).toBe(true);
  });

  it('leaves an already-current row alone', () => {
    const migrated = migrate({ gameTimerEnabled: false, turnTrackerEnabled: true }, 2);
    expect(migrated.gameTimerEnabled).toBe(false);
    expect(migrated.turnTrackerEnabled).toBe(true);
  });
});

describe('usePlayStore — persisted store migration (v2 → v3)', () => {
  function migrate(state: Record<string, unknown>, fromVersion: number) {
    const options = (
      usePlayStore as unknown as {
        persist: { getOptions: () => { migrate: (s: unknown, v: number) => unknown } };
      }
    ).persist.getOptions();
    return options.migrate(state, fromVersion) as Record<string, unknown>;
  }

  it('a v2 row with none of the new fields gets the documented defaults', () => {
    const migrated = migrate({ gameTimerEnabled: true, turnTrackerEnabled: true }, 2);
    expect(migrated.lowLifeWarningEnabled).toBe(true);
    expect(migrated.underlineSixNine).toBe(false);
    expect(migrated.minimalistMode).toBe(false);
    expect(migrated.startingLifeTwoPlayer).toBeNull();
    expect(migrated.startingLifeMultiplayer).toBeNull();
  });

  it('leaves an already-current row alone', () => {
    const migrated = migrate(
      {
        lowLifeWarningEnabled: false,
        underlineSixNine: true,
        minimalistMode: true,
        startingLifeTwoPlayer: 30,
        startingLifeMultiplayer: 40,
      },
      3
    );
    expect(migrated.lowLifeWarningEnabled).toBe(false);
    expect(migrated.underlineSixNine).toBe(true);
    expect(migrated.minimalistMode).toBe(true);
    expect(migrated.startingLifeTwoPlayer).toBe(30);
    expect(migrated.startingLifeMultiplayer).toBe(40);
  });
});

describe('usePlayStore — table profiles', () => {
  beforeEach(() => resetStore());

  const setup = (over: Partial<LocalGameSetup> = {}): LocalGameSetup => ({
    format: 'commander',
    startingLife: 40,
    commanderDamageEnabled: true,
    poisonEnabled: false,
    players: [blankSeat('Alice'), blankSeat('Bo')],
    ...over,
  });

  it('saves a named profile carrying the whole setup', () => {
    usePlayStore.getState().saveTableProfile('Thursday pod', setup({ counters: ['Energy'] }));
    const [row] = usePlayStore.getState().tableProfiles;
    expect(row.name).toBe('Thursday pod');
    expect(row.setup.players.map((p) => p.name)).toEqual(['Alice', 'Bo']);
    expect(row.setup.counters).toEqual(['Energy']);
    expect(row.savedAt).toBeGreaterThan(0);
  });

  it('overwrites by name rather than creating a second row for the same table', () => {
    const store = usePlayStore.getState();
    store.saveTableProfile('Thursday pod', setup());
    const firstId = usePlayStore.getState().tableProfiles[0].id;
    store.saveTableProfile('  thursday   POD ', setup({ startingLife: 20 }));
    const rows = usePlayStore.getState().tableProfiles;
    expect(rows).toHaveLength(1);
    // Same row, updated in place — the id is what a UI keys off.
    expect(rows[0].id).toBe(firstId);
    expect(rows[0].setup.startingLife).toBe(20);
    expect(rows[0].name).toBe('thursday POD');
  });

  it('keeps distinct names as separate profiles', () => {
    const store = usePlayStore.getState();
    store.saveTableProfile('Thursday pod', setup());
    store.saveTableProfile('Sunday two-player', setup());
    expect(usePlayStore.getState().tableProfiles).toHaveLength(2);
  });

  it('ignores a blank name instead of saving an unidentifiable row', () => {
    usePlayStore.getState().saveTableProfile('   ', setup());
    expect(usePlayStore.getState().tableProfiles).toEqual([]);
  });

  it('truncates an over-long name', () => {
    usePlayStore.getState().saveTableProfile('x'.repeat(200), setup());
    expect(usePlayStore.getState().tableProfiles[0].name).toHaveLength(MAX_PROFILE_NAME_LENGTH);
  });

  it('deletes by id and leaves the rest alone', () => {
    const store = usePlayStore.getState();
    store.saveTableProfile('A', setup());
    store.saveTableProfile('B', setup());
    const [a] = usePlayStore.getState().tableProfiles;
    store.deleteTableProfile(a.id);
    expect(usePlayStore.getState().tableProfiles.map((p) => p.name)).toEqual(['B']);
  });
});

describe('startLocal — starting counters', () => {
  beforeEach(() => resetStore());

  it("seeds every seat with the profile's counters at zero", () => {
    usePlayStore.getState().startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
      counters: ['Energy', 'Experience'],
      players: [blankSeat('Alice'), blankSeat('Bo')],
    });
    for (const p of usePlayStore.getState().local!.players) {
      expect(p.counters).toEqual({ Energy: 0, Experience: 0 });
    }
  });

  it('normalizes and de-duplicates counter names from a stored profile', () => {
    usePlayStore.getState().startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
      counters: ['  Energy ', 'Energy', 'Rad  counters'],
      players: [blankSeat('Alice')],
    });
    expect(usePlayStore.getState().local!.players[0].counters).toEqual({
      Energy: 0,
      'Rad counters': 0,
    });
  });

  it('drops an unnamed counter rather than failing the game start', () => {
    usePlayStore.getState().startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
      counters: ['   ', 'Energy'],
      players: [blankSeat('Alice')],
    });
    expect(usePlayStore.getState().local).not.toBeNull();
    expect(usePlayStore.getState().local!.players[0].counters).toEqual({ Energy: 0 });
  });

  it('leaves counters empty when the setup names none', () => {
    usePlayStore.getState().startLocal({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
      players: [blankSeat('Alice')],
    });
    expect(usePlayStore.getState().local!.players[0].counters).toEqual({});
  });
});

describe('usePlayStore — history mutations', () => {
  beforeEach(() => resetStore());

  function rec(id: string): GameRecord {
    return {
      id,
      code: '',
      format: 'commander',
      startingLife: 40,
      mode: 'local',
      startedAt: 1,
      endedAt: 2,
      durationMs: 1,
      winnerSeat: 0,
      players: [],
    };
  }

  it('setHistory replaces the whole history list', () => {
    usePlayStore.getState().setHistory([rec('a'), rec('b')]);
    expect(usePlayStore.getState().history.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('removeHistory drops the matching record', () => {
    usePlayStore.getState().setHistory([rec('a'), rec('b')]);
    usePlayStore.getState().removeHistory('a');
    expect(usePlayStore.getState().history.map((r) => r.id)).toEqual(['b']);
  });
});

describe('usePlayStore — online flow', () => {
  beforeEach(() => {
    resetStore();
    vi.clearAllMocks();
  });

  afterEach(() => {
    // Resets module-level pollTimer / pendingActions / serverCode / serverVersion.
    usePlayStore.getState().clearOnline();
  });

  it('hostOnline stores the game and starts polling', async () => {
    const game = makeOnlineGame(1);
    mockCreate.mockResolvedValue(game);
    const returned = await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    expect(returned).toBe(game);
    expect(usePlayStore.getState().online).toBe(game);
    expect(usePlayStore.getState().onlinePolling).toBe(true);
  });

  it('joinOnline upper-cases the code before calling the API', async () => {
    const game = makeOnlineGame(2);
    mockJoin.mockResolvedValue(game);
    await usePlayStore.getState().joinOnline('abcd', { name: 'Guest' });
    expect(mockJoin).toHaveBeenCalledWith('ABCD', { name: 'Guest' });
    expect(usePlayStore.getState().online).toBe(game);
  });

  it('watchOnline opens the table without taking a seat', async () => {
    const game = makeOnlineGame(2);
    mockGet.mockResolvedValue(game);
    const returned = await usePlayStore.getState().watchOnline('abcd');
    // No join call at all: watching is a read, and the seat count is untouched.
    expect(mockJoin).not.toHaveBeenCalled();
    expect(mockGet).toHaveBeenCalledWith('ABCD');
    expect(returned).toBe(game);
    expect(usePlayStore.getState().online).toBe(game);
    expect(usePlayStore.getState().onlinePolling).toBe(true);
  });

  // E449: the server writes the canonical row for a finished online game to
  // the seated players; a spectator watching it end must not get a local row.
  it('a spectator watching an online game finish gets no history row, a seated player does', async () => {
    const finished = (version: number): GameState => ({
      ...makeOnlineGame(version),
      status: 'finished',
      endedAt: 5,
      winnerSeat: 0,
    });
    try {
      useAuth.setState({ user: { id: 'spectator', username: 's', role: 'user' } } as never);
      mockGet.mockResolvedValue(makeOnlineGame(2));
      await usePlayStore.getState().watchOnline('abcd');
      mockGet.mockResolvedValue(finished(3));
      await usePlayStore.getState().refreshOnline();
      expect(usePlayStore.getState().online?.status).toBe('finished');
      expect(usePlayStore.getState().history).toHaveLength(0);

      resetStore();
      useAuth.setState({ user: { id: 'u2', username: 'guest', role: 'user' } } as never);
      mockGet.mockResolvedValue(makeOnlineGame(2));
      await usePlayStore.getState().watchOnline('abcd');
      mockGet.mockResolvedValue(finished(3));
      await usePlayStore.getState().refreshOnline();
      expect(usePlayStore.getState().history).toHaveLength(1);
    } finally {
      usePlayStore.getState().stopPolling();
      useAuth.setState({ user: null } as never);
    }
  });

  it('watchOnline refuses a table that answered as if it were not there', async () => {
    mockGet.mockResolvedValue(null);
    await expect(usePlayStore.getState().watchOnline('ZZZZ')).rejects.toThrow();
    expect(usePlayStore.getState().online).toBe(null);
  });

  it('refreshOnline is a no-op when there is no joined game', async () => {
    await usePlayStore.getState().refreshOnline();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('refreshOnline skips a server snapshot that is not newer', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(3));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    const before = usePlayStore.getState().online;
    mockGet.mockResolvedValue(makeOnlineGame(3));
    await usePlayStore.getState().refreshOnline();
    expect(usePlayStore.getState().online).toBe(before);
  });

  it('refreshOnline adopts a newer server snapshot', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    const fresh = makeOnlineGame(7);
    mockGet.mockResolvedValue(fresh);
    await usePlayStore.getState().refreshOnline();
    expect(usePlayStore.getState().online).toBe(fresh);
  });

  // E430: mid-game nothing else on screen changes when the table is handed
  // to you, so the new host is told once, and nobody else is.
  it('tells this device when the table is handed to it, and only then', async () => {
    const show = vi.spyOn(toast, 'show').mockImplementation(() => 'id');
    useAuth.setState({ user: { id: 'u2', username: 'guest', role: 'user' } } as never);
    try {
      mockCreate.mockResolvedValue(makeOnlineGame(1));
      await usePlayStore.getState().hostOnline({
        format: 'commander',
        startingLife: 40,
        commanderDamageEnabled: true,
        poisonEnabled: false,
      });
      mockGet.mockResolvedValue(makeOnlineGame(2));
      await usePlayStore.getState().refreshOnline();
      expect(show).not.toHaveBeenCalled();

      mockGet.mockResolvedValue({ ...makeOnlineGame(3), hostUserId: 'u2' });
      await usePlayStore.getState().refreshOnline();
      expect(show).toHaveBeenCalledWith({ message: "You're the host now.", tone: 'info' });

      mockGet.mockResolvedValue({ ...makeOnlineGame(4), hostUserId: 'u2' });
      await usePlayStore.getState().refreshOnline();
      expect(show).toHaveBeenCalledTimes(1);
    } finally {
      show.mockRestore();
      useAuth.setState({ user: null } as never);
    }
  });

  describe('host change notice', () => {
    const input = {
      format: 'commander' as const,
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    };
    const as = (id: string) =>
      useAuth.setState({ user: { id, username: id, role: 'user' } } as never);
    let show: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      localStorage.clear();
      show = vi.spyOn(toast, 'show').mockImplementation(() => 'id');
    });
    afterEach(() => {
      show.mockRestore();
      useAuth.setState({ user: null } as never);
    });

    it('tells a returning old host who took over, once', async () => {
      as('u1');
      mockCreate.mockResolvedValue(makeOnlineGame(1));
      await usePlayStore.getState().hostOnline(input);
      mockGet.mockResolvedValue({ ...makeOnlineGame(2), hostUserId: 'u2' });
      await usePlayStore.getState().refreshOnline();
      expect(show).toHaveBeenCalledTimes(1);
      expect(show).toHaveBeenCalledWith({ message: 'Guest took over as host.', tone: 'info' });
      mockGet.mockResolvedValue({ ...makeOnlineGame(3), hostUserId: 'u2' });
      await usePlayStore.getState().refreshOnline();
      expect(show).toHaveBeenCalledTimes(1);
    });

    it('tells the old host on load from the remembered host, after a reload', async () => {
      as('u1');
      mockCreate.mockResolvedValue(makeOnlineGame(1));
      await usePlayStore.getState().hostOnline(input);
      resetStore(); // the in-memory game is gone; localStorage still knows u1 hosted ABCD
      mockGet.mockResolvedValue({ ...makeOnlineGame(5), hostUserId: 'u2' });
      await usePlayStore.getState().watchOnline('abcd');
      expect(show).toHaveBeenCalledWith({ message: 'Guest took over as host.', tone: 'info' });
    });

    it('tells another seated player who the host is now', async () => {
      as('u3');
      const game = (v: number, host: string) => ({
        ...makeOnlineGame(v),
        hostUserId: host,
        players: [
          ...makeOnlineGame(v).players,
          makePlayer({ id: 'p2', userId: 'u3', seat: 2, name: 'Third', startingLife: 40 }),
        ],
      });
      mockGet.mockResolvedValue(game(1, 'u1'));
      await usePlayStore.getState().watchOnline('ABCD');
      mockGet.mockResolvedValue(game(2, 'u2'));
      await usePlayStore.getState().refreshOnline();
      expect(show).toHaveBeenCalledTimes(1);
      expect(show).toHaveBeenCalledWith({ message: 'Guest is the host now.', tone: 'info' });
    });

    it('stays silent on the first load of a game this device never saw', async () => {
      as('u2');
      mockGet.mockResolvedValue({ ...makeOnlineGame(1), hostUserId: 'u1' });
      await usePlayStore.getState().watchOnline('ABCD');
      expect(show).not.toHaveBeenCalled();
    });

    it('gives the claimant only their own toast', async () => {
      as('u2');
      mockCreate.mockResolvedValue(makeOnlineGame(1));
      await usePlayStore.getState().hostOnline(input);
      mockGet.mockResolvedValue({ ...makeOnlineGame(2), hostUserId: 'u2' });
      await usePlayStore.getState().refreshOnline();
      expect(show).toHaveBeenCalledTimes(1);
      expect(show).toHaveBeenCalledWith({ message: "You're the host now.", tone: 'info' });
    });
  });

  it('refreshOnline clears the game and stops polling on a 404', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockGet.mockRejectedValue(httpError('gone', 404));
    await usePlayStore.getState().refreshOnline();
    expect(usePlayStore.getState().online).toBeNull();
    expect(usePlayStore.getState().onlineError).toBe('Game ended.');
    expect(usePlayStore.getState().onlinePolling).toBe(false);
  });

  it('refreshOnline’s 404 path is a full teardown: boards/requests cleared, publish canceled', async () => {
    const cancelSpy = vi.spyOn(gamesBoard, 'cancelBoardPublish');
    try {
      mockCreate.mockResolvedValue(makeOnlineGame(1));
      await usePlayStore.getState().hostOnline({
        format: 'commander',
        startingLife: 40,
        commanderDamageEnabled: true,
        poisonEnabled: false,
      });
      // Seed the records the old 404 handler left behind (see the bug this
      // test guards: onlineBoards/onlineRequests/onlineSignal survived a 404).
      usePlayStore.setState({
        onlineBoards: { 1: { seat: 1, turn: 3 } as unknown as PublicBoard },
        onlineRequests: { 1: mockGameRequest({ requesterSeat: 1 }) },
        onlineSignal: { seq: 1, signal: mockSignal() },
      });

      mockGet.mockRejectedValue(httpError('gone', 404));
      await usePlayStore.getState().refreshOnline();

      expect(usePlayStore.getState().onlineBoards).toEqual({});
      expect(usePlayStore.getState().onlineRequests).toEqual({});
      expect(usePlayStore.getState().onlineSignal).toBeNull();
      expect(usePlayStore.getState().boardVisible).toBe(true);
      expect(usePlayStore.getState().onlineError).toBe('Game ended.');
      expect(cancelSpy).toHaveBeenCalled();
    } finally {
      cancelSpy.mockRestore();
    }
  });

  it('dispatchOnline is a no-op with no active online game', async () => {
    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'life', seat: 0, delta: -1, actorSeat: 0 });
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('dispatchOnline applies optimistically and adopts the server reply', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    const confirmed = { ...makeOnlineGame(2) };
    confirmed.players[0].life = 35;
    mockPatch.mockResolvedValue({ game: confirmed });
    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'life', seat: 0, delta: -5, actorSeat: 0 });
    expect(mockPatch).toHaveBeenCalledOnce();
    expect(usePlayStore.getState().online).toBe(confirmed);
    expect(usePlayStore.getState().onlineError).toBeNull();
  });

  it('dispatchOnline tells the caller whether the server took the action', async () => {
    const game = makeOnlineGame(1);
    mockCreate.mockResolvedValue(game);
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    const hit = { type: 'life', seat: 0, delta: -1, actorSeat: 0 } as const;
    const refused = Object.assign(new Error('no'), { status: 409 });
    mockPatch.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);
    mockGet.mockResolvedValue(game);
    await expect(usePlayStore.getState().dispatchOnline(hit)).resolves.toBe(false);

    mockPatch.mockResolvedValueOnce({ game: applyAction(game, { ...hit }) });
    await expect(usePlayStore.getState().dispatchOnline({ ...hit })).resolves.toBe(true);

    // The reply was lost but the refetched log shows the action: it landed.
    mockPatch.mockImplementationOnce(async (_code, _version, actions) => {
      mockGet.mockResolvedValue({ ...applyAction(game, actions[0]), version: 9 });
      throw new Error('network');
    });
    await expect(usePlayStore.getState().dispatchOnline({ ...hit })).resolves.toBe(true);
    expect(usePlayStore.getState().onlineError).toBe(
      "That didn't go through. The game changed first, so check the totals."
    );
  });

  it('dispatchOnline surfaces an invalid action without calling the API', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'life', seat: 99, delta: -1, actorSeat: 0 });
    expect(mockPatch).not.toHaveBeenCalled();
    expect(usePlayStore.getState().onlineError).toContain('seat 99');
  });

  it('dispatchOnline recovers from a 409 race by refetching', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockPatch.mockRejectedValue(httpError('conflict', 409));
    const fresh = makeOnlineGame(9);
    mockGet.mockResolvedValue(fresh);
    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'life', seat: 0, delta: -1, actorSeat: 0 });
    expect(usePlayStore.getState().online).toBe(fresh);
    expect(usePlayStore.getState().onlineError).toBe(
      "That didn't go through. The game changed first, so check the totals."
    );
  });

  it('dispatchOnline re-sends a commutable horde damage step after a 409, rebased to the fresh log length', async () => {
    const hosted = makeHordeGame(1);
    mockCreate.mockResolvedValue(hosted);
    await usePlayStore.getState().hostOnline({
      format: 'horde',
      startingLife: 60,
      commanderDamageEnabled: false,
      poisonEnabled: false,
    });

    mockPatch.mockRejectedValueOnce(httpError('conflict', 409));
    // Maya's damage landed first — the log the refetch adopts is one step in.
    // (applyAction bumps `version` by 1 per action, so the base 5 lands at 6.)
    const fresh = withHordeStep({ ...hosted, version: 5 }, { k: 'damage', n: 2 }, 1);
    expect(fresh.version).toBe(6);
    mockGet.mockResolvedValue(fresh);
    const resent = { ...withHordeStep(fresh, { k: 'damage', n: 6 }, 0), version: 7 };
    mockPatch.mockResolvedValueOnce({ game: resent });

    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'horde-step', step: { k: 'damage', n: 6 }, at: 0, actorSeat: 0 });

    expect(mockPatch).toHaveBeenCalledTimes(2);
    expect(mockPatch).toHaveBeenNthCalledWith(2, 'ABCD', 6, [
      { type: 'horde-step', step: { k: 'damage', n: 6 }, at: 1, actorSeat: 0 },
    ]);
    expect(usePlayStore.getState().online).toBe(resent);
    expect(usePlayStore.getState().online?.horde?.steps).toHaveLength(2);
  });

  it('dispatchOnline drops a non-commutable horde step after a 409, naming what the fresh log already did', async () => {
    mockCreate.mockResolvedValue(makeHordeGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'horde',
      startingLife: 60,
      commanderDamageEnabled: false,
      poisonEnabled: false,
    });

    mockPatch.mockRejectedValueOnce(httpError('conflict', 409));
    const fresh = withHordeStep(makeHordeGame(4), { k: 'reveal' }, 1);
    mockGet.mockResolvedValue(fresh);

    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'horde-step', step: { k: 'reveal' }, at: 0, actorSeat: 0 });

    // No re-send attempted for a non-commutable step.
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(usePlayStore.getState().onlineError).toBe("Maya already started the horde's turn.");
  });

  it('dispatchOnline drops a rejected horde-done, naming the fresh log actor for a take/confirm/reveal', async () => {
    mockCreate.mockResolvedValue(makeHordeGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'horde',
      startingLife: 60,
      commanderDamageEnabled: false,
      poisonEnabled: false,
    });

    mockPatch.mockRejectedValueOnce(httpError('conflict', 409));
    const fresh = withHordeStep(
      withHordeStep(makeHordeGame(4), { k: 'reveal' }, 1),
      { k: 'confirm' },
      1
    );
    mockGet.mockResolvedValue(fresh);

    await usePlayStore.getState().dispatchOnline({ type: 'horde-done', actorSeat: 0, done: true });

    expect(usePlayStore.getState().onlineError).toBe('Maya already confirmed the reveal.');
  });

  // E1037: a passing confirm lands as two steps (confirm, take 0). The seat
  // that lost the race to it is told the reveal was confirmed, never that
  // someone "took the hit" when nothing attacked.
  it('dispatchOnline names a passed turn as a confirm, not a hit, after losing the confirm race', async () => {
    mockCreate.mockResolvedValue(makeHordeGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'horde',
      startingLife: 60,
      commanderDamageEnabled: false,
      poisonEnabled: false,
    });

    mockPatch.mockRejectedValueOnce(httpError('conflict', 409));
    const fresh = withHordeStep(
      withHordeStep(makeHordeGame(4), { k: 'reveal' }, 1),
      { k: 'confirm', pass: true },
      1
    );
    expect(fresh.horde!.steps.map((e) => e.k)).toEqual(['reveal', 'confirm', 'take']);
    mockGet.mockResolvedValue(fresh);

    await usePlayStore.getState().dispatchOnline({
      type: 'horde-step',
      step: { k: 'confirm', pass: true },
      at: 1,
      actorSeat: 0,
    });

    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(usePlayStore.getState().onlineError).toBe('Maya already confirmed the reveal.');
  });

  it('dispatchOnline still names a real Skip after a plain confirm as the hit', async () => {
    mockCreate.mockResolvedValue(makeHordeGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'horde',
      startingLife: 60,
      commanderDamageEnabled: false,
      poisonEnabled: false,
    });

    mockPatch.mockRejectedValueOnce(httpError('conflict', 409));
    let fresh = withHordeStep(makeHordeGame(4), { k: 'reveal' }, 1);
    fresh = withHordeStep(withHordeStep(fresh, { k: 'confirm' }, 1), { k: 'take', dealt: 0 }, 1);
    mockGet.mockResolvedValue(fresh);

    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'horde-step', step: { k: 'take', dealt: 0 }, at: 2, actorSeat: 0 });

    expect(usePlayStore.getState().onlineError).toBe('Maya already took the hit.');
  });

  it('dispatchOnline falls back to the generic 409 copy when the log\'s last step has no "already did X" phrasing', async () => {
    mockCreate.mockResolvedValue(makeHordeGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'horde',
      startingLife: 60,
      commanderDamageEnabled: false,
      poisonEnabled: false,
    });

    mockPatch.mockRejectedValueOnce(httpError('conflict', 409));
    const fresh = withHordeStep(makeHordeGame(4), { k: 'damage', n: 3 }, 1);
    mockGet.mockResolvedValue(fresh);

    await usePlayStore.getState().dispatchOnline({ type: 'horde-done', actorSeat: 0, done: true });

    expect(usePlayStore.getState().onlineError).toBe(
      "That didn't go through. The game changed first, so check the totals."
    );
  });

  it('dispatchOnline surfaces a 403 and refetches authoritative state', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockPatch.mockRejectedValue(httpError('Not your turn.', 403));
    mockGet.mockResolvedValue(makeOnlineGame(5));
    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'life', seat: 0, delta: -1, actorSeat: 0 });
    expect(usePlayStore.getState().onlineError).toBe('Not your turn.');
  });

  it('dispatchOnline surfaces a generic patch failure', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockPatch.mockRejectedValue(new Error('network down'));
    mockGet.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'life', seat: 0, delta: -1, actorSeat: 0 });
    expect(usePlayStore.getState().onlineError).toBe('network down');
  });

  // The optimistic apply already happened, and the batch is spliced out of the
  // pending queue before the request — so a rejected patch left the board
  // showing a move the server never accepted, with nothing to undo it. The
  // poller cannot help: it only adopts server state when
  // `fresh.version > serverVersion`, which a *failed* patch never advances.
  it('dispatchOnline reconciles from the server after a generic patch failure', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    const before = usePlayStore.getState().online!.players[0].life;

    mockPatch.mockRejectedValue(new Error('server exploded'));
    const authoritative = makeOnlineGame(1);
    mockGet.mockResolvedValue(authoritative);

    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'life', seat: 0, delta: -5, actorSeat: 0 });

    // Refetched, and the rejected -5 is gone rather than left on screen.
    expect(mockGet).toHaveBeenCalled();
    expect(usePlayStore.getState().online).toBe(authoritative);
    expect(usePlayStore.getState().online!.players[0].life).toBe(before);
    expect(usePlayStore.getState().onlineError).toBe('server exploded');
  });

  it('still surfaces the error when the reconciling refetch also fails', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockPatch.mockRejectedValue(new Error('offline'));
    mockGet.mockRejectedValue(new Error('offline'));
    await usePlayStore
      .getState()
      .dispatchOnline({ type: 'life', seat: 0, delta: -1, actorSeat: 0 });
    expect(usePlayStore.getState().onlineError).toBe('offline');
  });

  it('leaveOnline tells the server, clears state, and stops polling', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockLeave.mockResolvedValue(undefined as never);
    await usePlayStore.getState().leaveOnline();
    expect(mockLeave).toHaveBeenCalledWith('ABCD');
    expect(usePlayStore.getState().online).toBeNull();
    expect(usePlayStore.getState().onlinePolling).toBe(false);
  });

  it('leaveOnline is a no-op with no active online game', async () => {
    await usePlayStore.getState().leaveOnline();
    expect(mockLeave).not.toHaveBeenCalled();
  });

  it('leaveOnline still clears local state when the API call fails', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockLeave.mockRejectedValue(new Error('offline'));
    await usePlayStore.getState().leaveOnline();
    expect(usePlayStore.getState().online).toBeNull();
  });

  it('startPolling does not stack a second timer', async () => {
    vi.useFakeTimers();
    try {
      mockCreate.mockResolvedValue(makeOnlineGame(1));
      await usePlayStore.getState().hostOnline({
        format: 'commander',
        startingLife: 40,
        commanderDamageEnabled: true,
        poisonEnabled: false,
      });
      usePlayStore.getState().startPolling();
      mockGet.mockResolvedValue(makeOnlineGame(1));
      vi.advanceTimersByTime(2500);
      expect(mockGet).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('raiseGameRequest calls the API and stores the result under the requester seat', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    const created = mockGameRequest({ requesterSeat: 0 });
    mockRaiseRequest.mockResolvedValue(created);
    const result = await usePlayStore
      .getState()
      .raiseGameRequest('rewind', { steps: 2, summary: 'undo two draws' });
    expect(result).toEqual(created);
    expect(mockRaiseRequest).toHaveBeenCalledWith('ABCD', 'rewind', {
      steps: 2,
      summary: 'undo two draws',
    });
    expect(usePlayStore.getState().onlineRequests[0]).toEqual(created);
  });

  it('raiseGameRequest rejects with no active online game, without calling the API', async () => {
    await expect(
      usePlayStore.getState().raiseGameRequest('rewind', { steps: 1, summary: 'x' })
    ).rejects.toThrow();
    expect(mockRaiseRequest).not.toHaveBeenCalled();
  });

  it('respondGameRequest calls the API and stores the resolved request', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    const resolved = mockGameRequest({ requesterSeat: 1, status: 'approved' });
    mockRespondRequest.mockResolvedValue(resolved);
    const result = await usePlayStore.getState().respondGameRequest('req1', true);
    expect(result).toEqual(resolved);
    expect(mockRespondRequest).toHaveBeenCalledWith('ABCD', 'req1', true);
    expect(usePlayStore.getState().onlineRequests[1]).toEqual(resolved);
  });

  it('respondGameRequest rejects with no active online game, without calling the API', async () => {
    await expect(usePlayStore.getState().respondGameRequest('req1', true)).rejects.toThrow();
    expect(mockRespondRequest).not.toHaveBeenCalled();
  });

  it('sendSignal posts to the API and echoes the server-stamped result into onlineSignal at seq 1', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    const signal = mockSignal({ seat: 0, ts: 500 });
    mockSendSignal.mockResolvedValue(signal);
    await usePlayStore.getState().sendSignal({ kind: 'reaction', emote: '🔥' });
    expect(mockSendSignal).toHaveBeenCalledWith('ABCD', { kind: 'reaction', emote: '🔥' });
    expect(usePlayStore.getState().onlineSignal).toEqual({ seq: 1, signal });
  });

  it('a chat signal also lands in the ticker feed as a readable chat line', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    const signal = mockSignal({ kind: 'chat', seat: 1, ts: 500, emote: undefined, text: 'hold' });
    mockSendSignal.mockResolvedValue(signal);
    await usePlayStore.getState().sendSignal({ kind: 'chat', text: 'hold' });

    // Both destinations: the transient layer sees it like any other signal,
    // and the feed keeps it readable instead of flashing it past.
    expect(usePlayStore.getState().onlineSignal).toEqual({ seq: 1, signal });
    expect(usePlayStore.getState().onlineTicker).toEqual([
      { id: expect.any(Number), seat: 1, kind: 'chat', text: 'hold' },
    ]);
  });

  it('a non-chat signal adds nothing to the ticker feed', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockSendSignal.mockResolvedValue(mockSignal({ seat: 0, ts: 500 }));
    await usePlayStore.getState().sendSignal({ kind: 'reaction', emote: '🔥' });
    expect(usePlayStore.getState().onlineTicker).toEqual([]);
  });

  it('the same chat signal delivered twice is adopted once, even with another signal between', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    // The sender gets its own message back twice — once as the POST-response
    // echo, once over the transport. An unrelated signal landing between the
    // two used to push the first out of the old "compare to previous" check
    // and let the duplicate through, which for chat means the message
    // appearing in the feed twice.
    const chat = mockSignal({ kind: 'chat', seat: 1, ts: 500, emote: undefined, text: 'hold' });
    mockSendSignal.mockResolvedValue(chat);
    await usePlayStore.getState().sendSignal({ kind: 'chat', text: 'hold' });

    mockSendSignal.mockResolvedValue(mockSignal({ seat: 2, ts: 501 }));
    await usePlayStore.getState().sendSignal({ kind: 'reaction', emote: '🔥' });

    mockSendSignal.mockResolvedValue(chat);
    await usePlayStore.getState().sendSignal({ kind: 'chat', text: 'hold' });

    expect(usePlayStore.getState().onlineTicker).toHaveLength(1);
  });

  it('sendSignal is a no-op with no active online game, without calling the API', async () => {
    await usePlayStore.getState().sendSignal({ kind: 'reaction', emote: '🔥' });
    expect(mockSendSignal).not.toHaveBeenCalled();
    expect(usePlayStore.getState().onlineSignal).toBeNull();
  });

  it('sendSignal swallows an API failure — ephemeral and best-effort, nothing thrown or surfaced', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockSendSignal.mockRejectedValue(new Error('network'));
    await expect(
      usePlayStore.getState().sendSignal({ kind: 'roll', die: 'd6' })
    ).resolves.toBeUndefined();
    expect(usePlayStore.getState().onlineSignal).toBeNull();
    expect(usePlayStore.getState().onlineError).toBeNull();
  });

  it('leaveOnline clears onlineSignal along with the rest of the online slice', async () => {
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockSendSignal.mockResolvedValue(mockSignal());
    await usePlayStore.getState().sendSignal({ kind: 'reaction', emote: '🔥' });
    expect(usePlayStore.getState().onlineSignal).not.toBeNull();
    mockLeave.mockResolvedValue(undefined as never);
    await usePlayStore.getState().leaveOnline();
    expect(usePlayStore.getState().onlineSignal).toBeNull();
  });

  it('clearOnline resets onlineSignal, whether or not there is an active online game', async () => {
    // Branch 1: an active game — resetOnlineState's path.
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    mockSendSignal.mockResolvedValue(mockSignal());
    await usePlayStore.getState().sendSignal({ kind: 'reaction', emote: '🔥' });
    expect(usePlayStore.getState().onlineSignal).not.toBeNull();
    usePlayStore.getState().clearOnline();
    expect(usePlayStore.getState().onlineSignal).toBeNull();

    // Branch 2: no active game (a stale value some other path left behind) —
    // clearOnline's own else branch.
    usePlayStore.setState({ onlineSignal: { seq: 1, signal: mockSignal() } });
    usePlayStore.getState().clearOnline();
    expect(usePlayStore.getState().onlineSignal).toBeNull();
  });

  it('hostOnline/joinOnline start a fresh session with onlineSignal cleared, even if a stale one was left over', async () => {
    usePlayStore.setState({ onlineSignal: { seq: 3, signal: mockSignal() } });
    mockCreate.mockResolvedValue(makeOnlineGame(1));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    expect(usePlayStore.getState().onlineSignal).toBeNull();

    usePlayStore.setState({ onlineSignal: { seq: 3, signal: mockSignal() } });
    mockJoin.mockResolvedValue(makeOnlineGame(2));
    await usePlayStore.getState().joinOnline('ABCD', {});
    expect(usePlayStore.getState().onlineSignal).toBeNull();
  });
});

/**
 * Minimal `EventSource` stand-in — Node has no global `EventSource`, so
 * `startSSE` (store/play.ts) no-ops outside a browser unless one is stubbed
 * in. See lib/play/games-sse.test.ts for the client wrapper's own unit tests;
 * these cover how the store reconciles pushes with the poll fallback.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  private listeners: Record<string, Array<(ev: { data?: string }) => void>> = {};
  constructor(_url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, cb: (ev: { data?: string }) => void): void {
    (this.listeners[type] ??= []).push(cb);
  }
  emit(type: string, ev: { data?: string } = {}): void {
    for (const cb of this.listeners[type] ?? []) cb(ev);
  }
  close(): void {
    this.closed = true;
  }
}

describe('usePlayStore — SSE primary transport / poll fallback', () => {
  beforeEach(() => {
    resetStore();
    vi.clearAllMocks();
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource);
  });

  afterEach(() => {
    usePlayStore.getState().clearOnline();
    vi.unstubAllGlobals();
  });

  async function hostAndGetStream(version = 1): Promise<FakeEventSource> {
    mockCreate.mockResolvedValue(makeOnlineGame(version));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
    return FakeEventSource.instances[0];
  }

  it('hosting another table moves the stream to it', async () => {
    const first = await hostAndGetStream();
    await hostAndGetStream();
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('startPolling opens an SSE stream for the joined game', async () => {
    await hostAndGetStream();
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('a poll tick is skipped while the SSE stream is healthy', async () => {
    vi.useFakeTimers();
    try {
      const es = await hostAndGetStream();
      es.emit('open');
      mockGet.mockResolvedValue(makeOnlineGame(1));
      vi.advanceTimersByTime(2500);
      expect(mockGet).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the poll resumes on the very next tick once the stream errors', async () => {
    vi.useFakeTimers();
    try {
      const es = await hostAndGetStream();
      es.emit('open');
      es.emit('error');
      mockGet.mockResolvedValue(makeOnlineGame(1));
      vi.advanceTimersByTime(2500);
      expect(mockGet).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a pushed state event adopts a newer version through the same guard as a poll', async () => {
    const es = await hostAndGetStream(1);
    const pushed = makeOnlineGame(9);
    es.emit('state', { data: JSON.stringify(pushed) });
    expect(usePlayStore.getState().online).toEqual(pushed);
  });

  it('a pushed state event with a stale version is ignored', async () => {
    const es = await hostAndGetStream(5);
    const before = usePlayStore.getState().online;
    const stale = makeOnlineGame(2);
    es.emit('state', { data: JSON.stringify(stale) });
    expect(usePlayStore.getState().online).toBe(before);
  });

  it('a pushed state event is skipped while a patch is in flight', async () => {
    const es = await hostAndGetStream(1);
    let resolvePatch!: (v: { game: GameState }) => void;
    mockPatch.mockReturnValue(
      new Promise((resolve) => {
        resolvePatch = resolve;
      })
    );
    const dispatchPromise = usePlayStore
      .getState()
      .dispatchOnline({ type: 'life', seat: 0, delta: -1, actorSeat: 0 });

    // A push arrives mid-flight — must not clobber the optimistic state or
    // the in-flight flusher's eventual adoption of the server's own reply.
    const pushed = makeOnlineGame(9);
    es.emit('state', { data: JSON.stringify(pushed) });
    expect(usePlayStore.getState().online).not.toEqual(pushed);

    resolvePatch({ game: makeOnlineGame(2) });
    await dispatchPromise;
    expect(usePlayStore.getState().online?.version).toBe(2);
  });

  it('stopPolling (leaveOnline) closes the SSE connection', async () => {
    const es = await hostAndGetStream();
    mockLeave.mockResolvedValue(undefined as never);
    await usePlayStore.getState().leaveOnline();
    expect(es.closed).toBe(true);
  });

  it('a pushed board event lands in onlineBoards under its seat', async () => {
    const es = await hostAndGetStream();
    const board = { seat: 1, turn: 3 } as unknown as PublicBoard;
    es.emit('board', { data: JSON.stringify({ seat: 1, board }) });
    expect(usePlayStore.getState().onlineBoards[1]).toEqual(board);
  });

  it('leaveOnline clears onlineBoards along with the rest of the online slice', async () => {
    const es = await hostAndGetStream();
    es.emit('board', { data: JSON.stringify({ seat: 1, board: { seat: 1 } }) });
    expect(usePlayStore.getState().onlineBoards[1]).toBeDefined();
    mockLeave.mockResolvedValue(undefined as never);
    await usePlayStore.getState().leaveOnline();
    expect(usePlayStore.getState().onlineBoards).toEqual({});
  });

  it('a pushed request event lands in onlineRequests under its requester seat', async () => {
    const es = await hostAndGetStream();
    const req = mockGameRequest({ requesterSeat: 1 });
    es.emit('request', { data: JSON.stringify(req) });
    expect(usePlayStore.getState().onlineRequests[1]).toEqual(req);
  });

  it('leaveOnline clears onlineRequests along with the rest of the online slice', async () => {
    const es = await hostAndGetStream();
    es.emit('request', { data: JSON.stringify(mockGameRequest({ requesterSeat: 1 })) });
    expect(usePlayStore.getState().onlineRequests[1]).toBeDefined();
    mockLeave.mockResolvedValue(undefined as never);
    await usePlayStore.getState().leaveOnline();
    expect(usePlayStore.getState().onlineRequests).toEqual({});
  });

  it('a pushed signal event lands in onlineSignal at seq 1', async () => {
    const es = await hostAndGetStream();
    const signal = mockSignal({ seat: 1, ts: 10 });
    es.emit('signal', { data: JSON.stringify(signal) });
    expect(usePlayStore.getState().onlineSignal).toEqual({ seq: 1, signal });
  });

  it('a distinct signal increments seq', async () => {
    const es = await hostAndGetStream();
    es.emit('signal', { data: JSON.stringify(mockSignal({ seat: 1, ts: 10 })) });
    const second = mockSignal({ seat: 1, ts: 20 });
    es.emit('signal', { data: JSON.stringify(second) });
    expect(usePlayStore.getState().onlineSignal).toEqual({ seq: 2, signal: second });
  });

  // The sender sees this same frame twice — once as the POST response's
  // instant local echo (sendSignal), once as the transport's re-delivery of
  // the broadcast — and both must collapse into a single moment, not two.
  it('the SSE re-delivery of a signal this client already echoed is deduped by (seat, ts) — applies once, seq increments once', async () => {
    await hostAndGetStream();
    const signal = mockSignal({ seat: 0, ts: 500 });
    mockSendSignal.mockResolvedValue(signal);
    await usePlayStore.getState().sendSignal({ kind: 'reaction', emote: '🔥' });
    expect(usePlayStore.getState().onlineSignal).toEqual({ seq: 1, signal });

    const es = FakeEventSource.instances[0];
    es.emit('signal', { data: JSON.stringify(signal) });
    expect(usePlayStore.getState().onlineSignal).toEqual({ seq: 1, signal });
  });

  it('leaveOnline clears onlineSignal along with the rest of the online slice', async () => {
    const es = await hostAndGetStream();
    es.emit('signal', { data: JSON.stringify(mockSignal()) });
    expect(usePlayStore.getState().onlineSignal).not.toBeNull();
    mockLeave.mockResolvedValue(undefined as never);
    await usePlayStore.getState().leaveOnline();
    expect(usePlayStore.getState().onlineSignal).toBeNull();
  });

  // Regression cover for the sweepStale gap (E-fix, client half): a swept
  // session's SSE stream can look "healthy" forever if this client's
  // subscriber never received the server's deletion broadcast (see the
  // `subscribers` map's cross-machine caveat in routes/games.ts) — the old
  // `if (realtimeHealthy) return` skipped every tick with no other way to
  // ever notice. The fix makes the interval poll force an occasional real
  // check regardless of `realtimeHealthy`.
  it('an occasional liveness check runs even while the SSE stream reports healthy, and clears a game the transport never noticed was gone', async () => {
    vi.useFakeTimers();
    try {
      const es = await hostAndGetStream();
      es.emit('open');
      const notFound = new Error('Game not found.') as Error & { status?: number };
      notFound.status = 404;
      mockGet.mockRejectedValue(notFound);

      // Well under one liveness-check interval (30s): still skipped, exactly
      // like the plain "skipped while healthy" test above.
      await vi.advanceTimersByTimeAsync(27_500);
      expect(mockGet).not.toHaveBeenCalled();

      // Crossing the interval: the occasional recheck fires despite
      // realtimeHealthy never having flipped false.
      await vi.advanceTimersByTimeAsync(2_500);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(usePlayStore.getState().online).toBeNull();
      expect(usePlayStore.getState().onlineError).toBe('Game ended.');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('usePlayStore — play-ticker feed (ingestTicker)', () => {
  beforeEach(() => {
    // clearOnline (no active game branch) resets the module-level per-seat
    // seq cursors alongside the store slice — without it the cursor map
    // leaks across tests in this file and every window reads as stale.
    usePlayStore.getState().clearOnline();
    resetStore();
    vi.clearAllMocks();
  });

  function tickerWindow(seqs: number[], seat = 1): TickerEntry[] {
    return seqs.map((seq) => ({ seq, kind: 'play' as const, text: `line ${seat}:${seq}` }));
  }

  it('appends a seat window as feed items, in order', () => {
    usePlayStore.getState().ingestTicker(1, tickerWindow([1, 2, 3]));
    const feed = usePlayStore.getState().onlineTicker;
    expect(feed.map((it) => playSeq(it))).toEqual([1, 2, 3]);
    expect(feed.every((it) => it.seat === 1)).toBe(true);
    expect(new Set(feed.map((it) => it.id)).size).toBe(3);
  });

  it('re-delivering the same window is a no-op (poll snapshots re-ship boards constantly)', () => {
    usePlayStore.getState().ingestTicker(1, tickerWindow([1, 2, 3]));
    const before = usePlayStore.getState().onlineTicker;
    usePlayStore.getState().ingestTicker(1, tickerWindow([1, 2, 3]));
    expect(usePlayStore.getState().onlineTicker).toBe(before);
  });

  it('an overlapping window ingests only lines past the seat cursor', () => {
    usePlayStore.getState().ingestTicker(1, tickerWindow([1, 2, 3]));
    usePlayStore.getState().ingestTicker(1, tickerWindow([2, 3, 4, 5]));
    expect(usePlayStore.getState().onlineTicker.map((it) => playSeq(it))).toEqual([1, 2, 3, 4, 5]);
  });

  it('seat cursors are independent — two seats interleave by arrival', () => {
    usePlayStore.getState().ingestTicker(1, tickerWindow([1, 2], 1));
    usePlayStore.getState().ingestTicker(2, tickerWindow([1], 2));
    usePlayStore.getState().ingestTicker(1, tickerWindow([1, 2, 3], 1));
    expect(usePlayStore.getState().onlineTicker.map((it) => `${it.seat}:${playSeq(it)}`)).toEqual([
      '1:1',
      '1:2',
      '2:1',
      '1:3',
    ]);
  });

  it('a seat max-seq moving backward (log restarted) adopts the whole new window', () => {
    usePlayStore.getState().ingestTicker(1, tickerWindow([40, 41, 42]));
    usePlayStore.getState().ingestTicker(1, tickerWindow([1, 2]));
    const seqs = usePlayStore.getState().onlineTicker.map((it) => playSeq(it));
    expect(seqs).toEqual([40, 41, 42, 1, 2]);
  });

  it('the feed caps at 60 items, oldest dropped', () => {
    usePlayStore
      .getState()
      .ingestTicker(1, tickerWindow(Array.from({ length: 50 }, (_, i) => i + 1)));
    usePlayStore.getState().ingestTicker(
      2,
      tickerWindow(
        Array.from({ length: 20 }, (_, i) => i + 1),
        2
      )
    );
    const feed = usePlayStore.getState().onlineTicker;
    expect(feed).toHaveLength(60);
    expect(feed[0]).toMatchObject({ seat: 1, entry: expect.objectContaining({ seq: 11 }) });
  });

  it('an absent or empty ticker is a no-op (boards from pre-ticker clients)', () => {
    usePlayStore.getState().ingestTicker(1, undefined);
    usePlayStore.getState().ingestTicker(1, []);
    expect(usePlayStore.getState().onlineTicker).toEqual([]);
  });

  it('a pushed board event feeds the ticker, and leaveOnline clears feed + cursors', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource);
    try {
      mockCreate.mockResolvedValue(makeOnlineGame(1));
      await usePlayStore.getState().hostOnline({
        format: 'commander',
        startingLife: 40,
        commanderDamageEnabled: true,
        poisonEnabled: false,
      });
      const es = FakeEventSource.instances[0];
      const board = { seat: 1, ticker: tickerWindow([1, 2]) } as unknown as PublicBoard;
      es.emit('board', { data: JSON.stringify({ seat: 1, board }) });
      expect(usePlayStore.getState().onlineTicker.map((it) => playSeq(it))).toEqual([1, 2]);

      mockLeave.mockResolvedValue(undefined as never);
      await usePlayStore.getState().leaveOnline();
      expect(usePlayStore.getState().onlineTicker).toEqual([]);

      // Cursor cleared too: the same window re-adopts in the next session.
      usePlayStore.getState().ingestTicker(1, tickerWindow([1, 2]));
      expect(usePlayStore.getState().onlineTicker.map((it) => playSeq(it))).toEqual([1, 2]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('usePlayStore — long-poll transport (native)', () => {
  beforeEach(() => {
    resetStore();
    vi.clearAllMocks();
    mockUsesLongPoll.mockReturnValue(true);
    // Realistic default teardown fn — individual tests override with
    // mockImplementation when they need to capture/drive the handlers.
    mockSubscribeLongPoll.mockReturnValue(vi.fn());
  });

  afterEach(() => {
    usePlayStore.getState().clearOnline();
  });

  async function hostOnline(version = 1) {
    mockCreate.mockResolvedValue(makeOnlineGame(version));
    await usePlayStore.getState().hostOnline({
      format: 'commander',
      startingLife: 40,
      commanderDamageEnabled: true,
      poisonEnabled: false,
    });
  }

  it('startPolling subscribes via long-poll instead of opening SSE when usesLongPoll() is true', async () => {
    await hostOnline();
    expect(mockSubscribeLongPoll).toHaveBeenCalledTimes(1);
    expect(mockSubscribeLongPoll.mock.calls[0][0]).toBe('ABCD');
  });

  it('a poll tick is skipped once the long-poll reports healthy', async () => {
    let handlers: GameLongPollHandlers | undefined;
    mockSubscribeLongPoll.mockImplementation((_c, _s, h) => {
      handlers = h;
      return vi.fn();
    });
    vi.useFakeTimers();
    try {
      await hostOnline();
      handlers?.onHealthy?.();
      mockGet.mockResolvedValue(makeOnlineGame(1));
      vi.advanceTimersByTime(2500);
      expect(mockGet).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the 2.5s poll resumes immediately once the long-poll errors', async () => {
    let handlers: GameLongPollHandlers | undefined;
    mockSubscribeLongPoll.mockImplementation((_c, _s, h) => {
      handlers = h;
      return vi.fn();
    });
    vi.useFakeTimers();
    try {
      await hostOnline();
      handlers?.onHealthy?.();
      handlers?.onError?.();
      mockGet.mockResolvedValue(makeOnlineGame(1));
      vi.advanceTimersByTime(2500);
      expect(mockGet).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('backs off before retrying a failed long-poll instead of hot-looping', async () => {
    let handlers: GameLongPollHandlers | undefined;
    mockSubscribeLongPoll.mockImplementation((_c, _s, h) => {
      handlers = h;
      return vi.fn();
    });
    vi.useFakeTimers();
    try {
      await hostOnline();
      expect(mockSubscribeLongPoll).toHaveBeenCalledTimes(1);
      handlers?.onError?.();
      // Well short of the backoff — must not have reconnected yet.
      vi.advanceTimersByTime(1000);
      expect(mockSubscribeLongPoll).toHaveBeenCalledTimes(1);
      // Past the backoff — exactly one retry.
      vi.advanceTimersByTime(4500);
      expect(mockSubscribeLongPoll).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a state pushed via the long-poll adopts a newer version through the same guard as SSE', async () => {
    let handlers: GameLongPollHandlers | undefined;
    mockSubscribeLongPoll.mockImplementation((_c, _s, h) => {
      handlers = h;
      return vi.fn();
    });
    await hostOnline(1);
    const pushed = makeOnlineGame(9);
    handlers?.onState(pushed);
    expect(usePlayStore.getState().online).toEqual(pushed);
  });

  it('a state pushed via the long-poll with a stale version is ignored', async () => {
    let handlers: GameLongPollHandlers | undefined;
    mockSubscribeLongPoll.mockImplementation((_c, _s, h) => {
      handlers = h;
      return vi.fn();
    });
    await hostOnline(5);
    const before = usePlayStore.getState().online;
    handlers?.onState(makeOnlineGame(2));
    expect(usePlayStore.getState().online).toBe(before);
  });

  it('stopPolling (leaveOnline) tears down the long-poll subscription', async () => {
    const teardown = vi.fn();
    mockSubscribeLongPoll.mockReturnValue(teardown);
    await hostOnline();
    mockLeave.mockResolvedValue(undefined as never);
    await usePlayStore.getState().leaveOnline();
    expect(teardown).toHaveBeenCalledOnce();
  });

  it('a board pushed via the long-poll lands in onlineBoards under its seat', async () => {
    let handlers: GameLongPollHandlers | undefined;
    mockSubscribeLongPoll.mockImplementation((_c, _s, h) => {
      handlers = h;
      return vi.fn();
    });
    await hostOnline();
    const board = { seat: 1, turn: 2 } as unknown as PublicBoard;
    handlers?.onBoard?.(1, board);
    expect(usePlayStore.getState().onlineBoards[1]).toEqual(board);
  });

  it('a request pushed via the long-poll lands in onlineRequests under its requester seat', async () => {
    let handlers: GameLongPollHandlers | undefined;
    mockSubscribeLongPoll.mockImplementation((_c, _s, h) => {
      handlers = h;
      return vi.fn();
    });
    await hostOnline();
    const req = mockGameRequest({ requesterSeat: 1 });
    handlers?.onRequest?.(req);
    expect(usePlayStore.getState().onlineRequests[1]).toEqual(req);
  });

  it('a signal pushed via the long-poll lands in onlineSignal at seq 1', async () => {
    let handlers: GameLongPollHandlers | undefined;
    mockSubscribeLongPoll.mockImplementation((_c, _s, h) => {
      handlers = h;
      return vi.fn();
    });
    await hostOnline();
    const signal = mockSignal({ seat: 1, ts: 10 });
    handlers?.onSignal?.(signal);
    expect(usePlayStore.getState().onlineSignal).toEqual({ seq: 1, signal });
  });

  // Same dedupe contract as the SSE transport — the sender's own echo
  // (sendSignal) and the long-poll's re-delivery of the same (seat, ts) frame
  // must collapse into one moment.
  it('the long-poll re-delivery of a signal this client already echoed is deduped — applies once, seq increments once', async () => {
    let handlers: GameLongPollHandlers | undefined;
    mockSubscribeLongPoll.mockImplementation((_c, _s, h) => {
      handlers = h;
      return vi.fn();
    });
    await hostOnline();
    const signal = mockSignal({ seat: 0, ts: 500 });
    mockSendSignal.mockResolvedValue(signal);
    await usePlayStore.getState().sendSignal({ kind: 'reaction', emote: '🔥' });
    expect(usePlayStore.getState().onlineSignal).toEqual({ seq: 1, signal });

    handlers?.onSignal?.(signal);
    expect(usePlayStore.getState().onlineSignal).toEqual({ seq: 1, signal });
  });
});

describe('usePlayStore — rehydration', () => {
  beforeEach(() => resetStore());

  it('marks hydrated and seeds online polling identity from the snapshot', async () => {
    const online = makeOnlineGame(4);
    localStorage.setItem(
      'mtg-play',
      JSON.stringify({
        state: {
          local: null,
          online,
          history: [],
          boardVisible: true,
          hapticsEnabled: false,
          preferredLayouts: {},
        },
        version: 1,
      })
    );
    await usePlayStore.persist.rehydrate();
    expect(usePlayStore.getState().hydrated).toBe(true);
    expect(usePlayStore.getState().hapticsEnabled).toBe(false);
    expect(usePlayStore.getState().online?.code).toBe('ABCD');
    usePlayStore.getState().clearOnline();
  });
});

describe('gameToRematch / recordToRematch', () => {
  it('gameToRematch carries roster and rule toggles from a live game', () => {
    const game = makeOnlineGame(1);
    const t = gameToRematch(game);
    expect(t.format).toBe('commander');
    expect(t.commanderDamageEnabled).toBe(true);
    expect(t.players.map((p) => p.name)).toEqual(['Host', 'Guest']);
  });

  it('gameToRematch carries partner and colorIdentity per seat', () => {
    const game = makeOnlineGame(1);
    const withPartner = applyAction(game, {
      type: 'update-player',
      seat: 1,
      patch: { partner: 'Silas Renn', colorIdentity: ['U', 'B'] },
    });
    const t = gameToRematch(withPartner);
    expect(t.players[0].partner).toBeNull();
    expect(t.players[0].colorIdentity).toEqual([]);
    expect(t.players[1].partner).toBe('Silas Renn');
    expect(t.players[1].colorIdentity).toEqual(['U', 'B']);
  });

  it('gameToRematch carries turnOrder, including a counterclockwise table', () => {
    const cw = makeOnlineGame(1);
    expect(gameToRematch(cw).turnOrder).toBeUndefined();
    const ccw = { ...cw, turnOrder: 'counterclockwise' as const };
    expect(gameToRematch(ccw).turnOrder).toBe('counterclockwise');
  });

  it('recordToRematch reads a legacy record (no turnOrder) as clockwise', () => {
    const rec: GameRecord = {
      id: 'g',
      code: '',
      format: 'commander',
      startingLife: 40,
      mode: 'local',
      startedAt: 1,
      endedAt: 2,
      durationMs: 1,
      winnerSeat: 0,
      players: [
        {
          seat: 0,
          userId: null,
          name: 'A',
          deckId: 'd1',
          deckName: 'D1',
          commander: 'Cmd',
          finalLife: 1,
          eliminated: false,
        },
      ],
    };
    expect(recordToRematch(rec).turnOrder).toBeUndefined();
  });

  it('recordToRematch carries a counterclockwise record forward', () => {
    const rec: GameRecord = {
      id: 'g',
      code: '',
      format: 'commander',
      startingLife: 40,
      mode: 'local',
      startedAt: 1,
      endedAt: 2,
      durationMs: 1,
      winnerSeat: 0,
      turnOrder: 'counterclockwise',
      players: [
        {
          seat: 0,
          userId: null,
          name: 'A',
          deckId: 'd1',
          deckName: 'D1',
          commander: 'Cmd',
          finalLife: 1,
          eliminated: false,
        },
      ],
    };
    expect(recordToRematch(rec).turnOrder).toBe('counterclockwise');
  });

  it('recordToRematch infers commander damage from a commander record', () => {
    const rec: GameRecord = {
      id: 'g',
      code: '',
      format: 'commander',
      startingLife: 40,
      mode: 'local',
      startedAt: 1,
      endedAt: 2,
      durationMs: 1,
      winnerSeat: 0,
      players: [
        {
          seat: 0,
          userId: null,
          name: 'A',
          deckId: 'd1',
          deckName: 'D1',
          commander: 'Cmd',
          finalLife: 1,
          eliminated: false,
        },
      ],
    };
    const t: RematchTemplate = recordToRematch(rec);
    expect(t.commanderDamageEnabled).toBe(true);
    expect(t.poisonEnabled).toBe(false);
    expect(t.players[0].colorIdentity).toEqual([]);
    expect(t.players[0].partner).toBeNull();
  });

  it('recordToRematch carries the rule toggles, partner and colorIdentity forward when the record has them', () => {
    const rec: GameRecord = {
      id: 'g',
      code: '',
      format: 'commander',
      startingLife: 40,
      mode: 'local',
      startedAt: 1,
      endedAt: 2,
      durationMs: 1,
      winnerSeat: 0,
      commanderDamageEnabled: false,
      poisonEnabled: true,
      players: [
        {
          seat: 0,
          userId: null,
          name: 'A',
          deckId: 'd1',
          deckName: 'D1',
          commander: 'Cmd',
          partner: 'Silas Renn',
          colorIdentity: ['U', 'B'],
          finalLife: 1,
          eliminated: false,
        },
      ],
    };
    const t = recordToRematch(rec);
    expect(t.commanderDamageEnabled).toBe(false);
    expect(t.poisonEnabled).toBe(true);
    expect(t.players[0].partner).toBe('Silas Renn');
    expect(t.players[0].colorIdentity).toEqual(['U', 'B']);
  });

  it('recordToRematch leaves commander damage off for non-commander formats', () => {
    const rec: GameRecord = {
      id: 'g',
      code: '',
      format: 'standard',
      startingLife: 20,
      mode: 'local',
      startedAt: 1,
      endedAt: 2,
      durationMs: 1,
      winnerSeat: null,
      players: [],
    };
    expect(recordToRematch(rec).commanderDamageEnabled).toBe(false);
  });
});

describe('aggregateDeckRecords', () => {
  it('counts wins/losses per deck for the given user (online)', () => {
    const records: GameRecord[] = [
      {
        id: 'g1',
        code: 'AAAA',
        format: 'commander',
        startingLife: 40,
        mode: 'online',
        startedAt: 1,
        endedAt: 2,
        durationMs: 1,
        winnerSeat: 0,
        players: [
          {
            seat: 0,
            userId: 'u1',
            name: 'me',
            deckId: 'd1',
            deckName: 'D1',
            commander: null,
            finalLife: 1,
            eliminated: false,
          },
          {
            seat: 1,
            userId: 'u2',
            name: 'them',
            deckId: 'd9',
            deckName: 'D9',
            commander: null,
            finalLife: 0,
            eliminated: true,
          },
        ],
      },
      {
        id: 'g2',
        code: 'BBBB',
        format: 'commander',
        startingLife: 40,
        mode: 'online',
        startedAt: 3,
        endedAt: 4,
        durationMs: 1,
        winnerSeat: 1,
        players: [
          {
            seat: 0,
            userId: 'u1',
            name: 'me',
            deckId: 'd1',
            deckName: 'D1',
            commander: null,
            finalLife: 0,
            eliminated: true,
          },
          {
            seat: 1,
            userId: 'u2',
            name: 'them',
            deckId: 'd9',
            deckName: 'D9',
            commander: null,
            finalLife: 5,
            eliminated: false,
          },
        ],
      },
    ];
    const rows = aggregateDeckRecords(records, 'u1');
    expect(rows).toHaveLength(1);
    expect(rows[0].deckId).toBe('d1');
    expect(rows[0].played).toBe(2);
    expect(rows[0].wins).toBe(1);
    expect(rows[0].losses).toBe(1);
    expect(rows[0].winRate).toBe(0.5);
  });

  it('attributes local games by deck (not user)', () => {
    const records: GameRecord[] = [
      {
        id: 'g1',
        code: '',
        format: 'commander',
        startingLife: 40,
        mode: 'local',
        startedAt: 1,
        endedAt: 2,
        durationMs: 1,
        winnerSeat: 0,
        players: [
          {
            seat: 0,
            userId: null,
            name: 'A',
            deckId: 'd1',
            deckName: 'D1',
            commander: null,
            finalLife: 5,
            eliminated: false,
          },
          {
            seat: 1,
            userId: null,
            name: 'B',
            deckId: 'd2',
            deckName: 'D2',
            commander: null,
            finalLife: 0,
            eliminated: true,
          },
        ],
      },
    ];
    const rows = aggregateDeckRecords(records, 'someone');
    expect(rows.map((r) => r.deckId).sort()).toEqual(['d1', 'd2']);
  });

  it('counts a draw as played but neither win nor loss', () => {
    const records: GameRecord[] = [
      {
        id: 'g1',
        code: '',
        format: 'commander',
        startingLife: 40,
        mode: 'local',
        startedAt: 1,
        endedAt: 2,
        durationMs: 1,
        winnerSeat: null,
        players: [
          {
            seat: 0,
            userId: null,
            name: 'A',
            deckId: 'd1',
            deckName: 'D1',
            commander: null,
            finalLife: 5,
            eliminated: false,
          },
        ],
      },
    ];
    const rows = aggregateDeckRecords(records, null);
    expect(rows[0].played).toBe(1);
    expect(rows[0].wins).toBe(0);
    expect(rows[0].losses).toBe(0);
    expect(rows[0].winRate).toBe(0);
  });

  it('ignores horde (co-op) games — no deck win rate from a self-running opponent', () => {
    const records: GameRecord[] = [
      {
        id: 'g1',
        code: '',
        format: 'horde',
        startingLife: 40,
        mode: 'local',
        startedAt: 1,
        endedAt: 2,
        durationMs: 1,
        winnerSeat: null,
        coopOutcome: 'won',
        players: [
          {
            seat: 0,
            userId: null,
            name: 'A',
            deckId: 'd1',
            deckName: 'D1',
            commander: null,
            finalLife: 5,
            eliminated: false,
          },
        ],
      },
    ];
    expect(aggregateDeckRecords(records, null)).toEqual([]);
  });
});
