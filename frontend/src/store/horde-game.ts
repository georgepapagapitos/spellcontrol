import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { safeStorage } from '@/lib/util/safe-local-storage';
import { warnSaveFailed } from '@/lib/util/save-warning';
import { type PlaytestCard, type PlaytestState } from '@/lib/playtest';
import { type Rect } from '@/playtest/lib/auto-place';
import {
  attackOf,
  attackSummary,
  bossTickPhrase,
  buildHordeLibrary,
  applyHordeAction,
  createHordeBoard,
  withoutHistory,
  dealDueBosses,
  hordeOutcome,
  hordeTurnActions,
  loadHordeDeck,
  millForDamage,
  planHordeTurn,
  resolveActions,
  hordeSettingsFor,
  type HordeBossArrival,
  type HordeDamageResult,
  type HordeLevel,
  type HordePendingAttack,
  type HordeReveal,
  type HordeSettings,
} from '@/lib/horde';
import { toast } from '@/store/toasts';
import {
  createGameState,
  gameToRecord,
  makePlayer,
  type GameRecord,
  type GameState,
} from '@spellcontrol/game-core';
import { usePlayStore } from '@/store/play';

export interface HordeSurvivor {
  name: string;
  deckId: string | null;
  deckName: string | null;
  /** Optional: a game persisted before these fields existed has none, and
   *  still needs to load and post. Mirrors `makePlayer`'s own optionality. */
  commander?: string | null;
  partner?: string | null;
  colorIdentity?: string[];
}

export interface HordeConfig {
  hordeId: string;
  hordeName: string;
  level: HordeLevel;
  settings: HordeSettings;
  survivors: HordeSurvivor[];
}

export type HordePhase = 'setup' | 'live' | 'reveal' | 'combat' | 'ended';

export type { HordeBossArrival, HordeDamageResult, HordePendingAttack, HordeReveal };

export interface HordeFinishedRecord {
  id: string;
  hordeId: string;
  hordeName: string;
  level: HordeLevel;
  survivors: string[];
  outcome: 'won' | 'lost';
  survivorTurns: number;
  hordeTurns: number;
  damageTaken: number;
  cardsMilledByDamage: number;
  bossesBeaten: number;
  finishedAt: number;
}

interface PendingStart {
  hordeId: string;
  level: HordeLevel;
  overrides?: Partial<HordeSettings>;
  survivors: HordeSurvivor[];
}

/** Every field that gets snapshotted for undo — the whole game EXCEPT the
 *  undo stack and the cross-game history, which are never themselves undone. */
interface HordeData {
  config: HordeConfig | null;
  /** Mirrors the local game's minimize/resume — leaving the full-screen table
   *  without ending the game (see GameBoard's `onMinimize`). */
  boardVisible: boolean;
  status: 'idle' | 'loading' | 'error';
  loadError: string | null;
  pendingStart: PendingStart | null;
  seed: number;
  survivorsLife: number;
  board: PlaytestState | null;
  librarySizeAtStart: number;
  bossesRemaining: number;
  bossTicksCrossed: number[];
  survivorTurn: number;
  hordeTurn: number;
  phase: HordePhase;
  pendingReveal: HordeReveal | null;
  pendingAttack: HordePendingAttack | null;
  lastDamageResult: HordeDamageResult | null;
  attackingIds: string[];
  outcome: 'won' | 'lost' | null;
  startedAt: number | null;
  cardsMilledByDamage: number;
  damageTaken: number;
  /** The last horde turn passed with no creature to attack, so it never
   *  stopped on the combat total (E1035). Only the status line reads it. */
  nothingAttacked: boolean;
}

const MAX_HORDE_UNDO = 30;

function initialData(): HordeData {
  return {
    config: null,
    boardVisible: true,
    status: 'idle',
    loadError: null,
    pendingStart: null,
    seed: 0,
    survivorsLife: 0,
    board: null,
    librarySizeAtStart: 0,
    bossesRemaining: 0,
    bossTicksCrossed: [],
    survivorTurn: 1,
    hordeTurn: 0,
    phase: 'setup',
    pendingReveal: null,
    pendingAttack: null,
    lastDamageResult: null,
    attackingIds: [],
    outcome: null,
    startedAt: null,
    cardsMilledByDamage: 0,
    damageTaken: 0,
    nothingAttacked: false,
  };
}

function isCreature(card: PlaytestCard): boolean {
  return (card.typeLine ?? '').toLowerCase().includes('creature');
}

function creatureIds(board: PlaytestState): string[] {
  return board.battlefield.filter((b) => isCreature(b.card)).map((b) => b.card.id);
}

interface HordeStore extends HordeData {
  past: HordeData[];
  finished: HordeFinishedRecord[];

  /** Async: fetches the horde's deck JSON, builds the library and starts the
   *  game. Sets `status: 'error'` on failure — the setup screen shows a retry. */
  startHorde(
    hordeId: string,
    level: HordeLevel,
    overrides: Partial<HordeSettings> | undefined,
    survivors: HordeSurvivor[]
  ): Promise<void>;
  retryLoad(): void;
  /** Rematch a finished Horde game from Play history: the same horde, the
   *  same difficulty (from this device's own `finished` list when it has the
   *  game, Standard otherwise; Customize values aren't recorded) and the same
   *  survivors with their decks. Replaces any game in progress, so the page
   *  asks first. */
  rematch(rec: GameRecord): Promise<void>;
  /** Advances the survivor-turn counter without a horde turn — the only way
   *  to move through the setup turns before the horde can act. */
  endSurvivorTurn(): void;
  /** Plans a horde turn (reveal) off the current library. `rect` is the
   *  table's live battlefield box, for `autoPlace`. */
  startHordeTurn(rect?: Rect | null): void;
  /** Confirms the open reveal: permanents onto the battlefield, resolved
   *  spells to the graveyard, then combat. */
  /** `rect` is the table's live battlefield box, for placing a boss the reveal deals (E436). */
  confirmReveal(rect?: Rect | null): void;
  /** Applies (or skips, at 0) the horde's attack to shared life. */
  resolveAttack(damageDealt: number): void;
  damageHorde(amount: number, rect?: Rect | null): void;
  clearLastDamageResult(): void;
  /** Moves one horde permanent off the battlefield — the survivors' own
   *  removal/combat kills, since this board never simulates their side. */
  moveHordeCard(cardId: string, to: 'graveyard' | 'exile' | 'library'): void;
  undo(): void;
  /** Concede — counts as a loss, same as running out of life. */
  /** The table calls the game by hand: who won. */
  endGame(outcome: 'won' | 'lost'): void;
  /** Clears the whole game and returns to setup. */
  leaveGame(): void;
  /** Leaves the full-screen table without ending the game. */
  hideBoard(): void;
  showBoard(): void;
}

function captureData(s: HordeStore): HordeData {
  return {
    config: s.config,
    boardVisible: s.boardVisible,
    status: s.status,
    loadError: s.loadError,
    pendingStart: s.pendingStart,
    seed: s.seed,
    survivorsLife: s.survivorsLife,
    board: s.board,
    librarySizeAtStart: s.librarySizeAtStart,
    bossesRemaining: s.bossesRemaining,
    bossTicksCrossed: s.bossTicksCrossed,
    survivorTurn: s.survivorTurn,
    hordeTurn: s.hordeTurn,
    phase: s.phase,
    pendingReveal: s.pendingReveal,
    pendingAttack: s.pendingAttack,
    lastDamageResult: s.lastDamageResult,
    attackingIds: s.attackingIds,
    outcome: s.outcome,
    startedAt: s.startedAt,
    cardsMilledByDamage: s.cardsMilledByDamage,
    damageTaken: s.damageTaken,
    nothingAttacked: s.nothingAttacked,
  };
}

/** What `resolveAttack(0)` (Skip) writes, for a horde turn with no creature
 *  to attack: no life lost, back to the survivors, the next survivor turn. */
function passedTurn(s: HordeStore, outcome: 'won' | 'lost' | null): Partial<HordeData> {
  return {
    pendingReveal: null,
    attackingIds: [],
    pendingAttack: null,
    phase: outcome ? 'ended' : 'live',
    survivorTurn: s.survivorTurn + 1,
    outcome,
    nothingAttacked: !outcome,
  };
}

function announceBosses(bosses: readonly HordeBossArrival[]): void {
  for (const boss of bosses) {
    toast.show({ message: `${bossTickPhrase(boss.tick)} ${boss.name} joins the battlefield.` });
  }
}

/**
 * Builds the shared-shape `GameState` a finished Horde game posts through —
 * the same durable local-result path a real local game uses (see
 * `store/play.ts`'s `recordIfFinished`): queued into `pendingResults` if
 * offline/signed out, flushed when possible, and idempotent on `id`. Built
 * directly with `status: 'finished'` rather than dispatched through `start`/
 * `end` — this record is a fact about a game that already happened on this
 * board, not one this app will keep playing through the online reducer.
 */
function buildHordeGameState(s: HordeStore, id: string, outcome: 'won' | 'lost'): GameState {
  const config = s.config!;
  const now = Date.now();
  const players = config.survivors.map((survivor, i) =>
    makePlayer({
      id: `local_${i}`,
      userId: null,
      seat: i,
      name: survivor.name,
      deckId: survivor.deckId,
      deckName: survivor.deckName,
      commander: survivor.commander ?? null,
      partner: survivor.partner ?? null,
      colorIdentity: survivor.colorIdentity ?? [],
      startingLife: config.settings.life,
      isHost: i === 0,
    })
  );
  // Every survivor shares one life total — the shared pool at the moment the
  // game ended, on every seat, since the row builder reads life per player.
  for (const p of players) p.life = s.survivorsLife;
  const base = createGameState({
    id,
    code: '',
    mode: 'local',
    hostUserId: null,
    format: 'horde',
    startingLife: config.settings.life,
    commanderDamageEnabled: false,
    poisonEnabled: false,
    players,
    ts: s.startedAt ?? now,
  });
  return {
    ...base,
    status: 'finished',
    startedAt: s.startedAt,
    endedAt: now,
    updatedAt: now,
    winnerSeat: null,
    coopOutcome: outcome,
    hordeId: config.hordeId,
  };
}

/** A game finished again replaces its result, built from the setup: keep the
 *  decks as Play history has them now, which may be a correction (E1236). */
function keepDeckCorrections(game: GameState): void {
  const { pendingResults, history } = usePlayStore.getState();
  // A game still waiting to post carries the whole correction, colors included.
  const earlier =
    pendingResults.find((g) => g.id === game.id) ?? history.find((r) => r.id === game.id);
  if (!earlier) return;
  for (const p of game.players) {
    const was = earlier.players.find((x) => x.seat === p.seat);
    if (!was || was.deckId === p.deckId) continue;
    p.deckId = was.deckId;
    p.deckName = was.deckName;
    p.commander = was.commander;
    p.partner = was.partner ?? null;
    p.colorIdentity = was.colorIdentity ?? [];
    p.deckVersion = was.deckVersion ?? null;
  }
}

/** Posts a finished Horde game into Play history the same way a real local
 *  game does: a record in `usePlayStore.history` plus a queued/flushed
 *  `pendingResults` entry. Both are keyed on `id`, so finishing the same game
 *  again replaces them, and the server takes the later finish too. */
function postHordeResult(s: HordeStore, id: string, outcome: 'won' | 'lost'): void {
  const game = buildHordeGameState(s, id, outcome);
  keepDeckCorrections(game);
  usePlayStore.setState((p) => ({
    history: [gameToRecord(game, game.endedAt!), ...p.history.filter((r) => r.id !== id)].slice(
      0,
      500
    ),
    pendingResults: [...p.pendingResults.filter((g) => g.id !== id), game],
  }));
  void usePlayStore.getState().flushPendingResults();
}

/** Records the finished game and returns the `finished` list to store. */
function recordFinished(s: HordeStore, outcome: 'won' | 'lost'): Partial<HordeStore> {
  if (!s.config || !s.board) return {};
  const bossesBeaten = s.board.zones.graveyard.filter((c) => c.id.startsWith('horde-boss-')).length;
  // Named for the game, not for this finishing of it: a game rewound (a reload
  // after a failed save, Undo) and finished again replaces its result. A game
  // recorded before ids came from the game is found by when it started.
  const earlier = usePlayStore
    .getState()
    .history.find((r) => r.hordeId === s.config!.hordeId && r.startedAt === s.startedAt);
  const id = (s.startedAt != null && earlier?.id) || `horde_${s.startedAt ?? 0}_${s.seed}`;
  postHordeResult(s, id, outcome);
  const record: HordeFinishedRecord = {
    id,
    hordeId: s.config.hordeId,
    hordeName: s.config.hordeName,
    level: s.config.level,
    survivors: s.config.survivors.map((p) => p.name),
    outcome,
    survivorTurns: s.survivorTurn,
    hordeTurns: s.hordeTurn,
    damageTaken: s.damageTaken,
    cardsMilledByDamage: s.cardsMilledByDamage,
    bossesBeaten,
    finishedAt: Date.now(),
  };
  return { finished: [record, ...s.finished.filter((f) => f.id !== id)].slice(0, 20) };
}

export const useHordeGameStore = create<HordeStore>()(
  persist(
    (set, get) => ({
      ...initialData(),
      past: [],
      finished: [],

      async startHorde(hordeId, level, overrides, survivors) {
        set({
          status: 'loading',
          loadError: null,
          pendingStart: { hordeId, level, overrides, survivors },
        });
        try {
          const def = await loadHordeDeck(hordeId);
          const settings = hordeSettingsFor(hordeId, level, survivors.length, overrides);
          const startSeed = Math.floor(Math.random() * 0xffffffff) >>> 0;
          const { library, bosses, seed } = buildHordeLibrary(def, settings, startSeed);
          const board = createHordeBoard(library, bosses, seed);
          set({
            ...initialData(),
            status: 'idle',
            pendingStart: null,
            config: { hordeId, hordeName: def.name, level, settings, survivors },
            seed,
            survivorsLife: settings.life,
            board,
            librarySizeAtStart: library.length,
            bossesRemaining: bosses.length,
            phase: settings.setupTurns > 0 ? 'setup' : 'live',
            startedAt: Date.now(),
          });
        } catch (err) {
          set({
            status: 'error',
            loadError: err instanceof Error ? err.message : "Couldn't load that horde.",
          });
        }
      },

      rematch(rec) {
        const level = get().finished.find((f) => f.id === rec.id)?.level ?? 'standard';
        const survivors: HordeSurvivor[] = rec.players.map((p) => ({
          name: p.name,
          deckId: p.deckId,
          deckName: p.deckName,
          commander: p.commander,
        }));
        return get().startHorde(rec.hordeId ?? 'zombies', level, undefined, survivors);
      },

      retryLoad() {
        const pending = get().pendingStart;
        if (!pending) return;
        void get().startHorde(pending.hordeId, pending.level, pending.overrides, pending.survivors);
      },

      endSurvivorTurn() {
        const s = get();
        if (!s.board || s.phase !== 'setup') return;
        const past = [...s.past, captureData(s)].slice(-MAX_HORDE_UNDO);
        const nextTurn = s.survivorTurn + 1;
        const setupTurns = s.config?.settings.setupTurns ?? 0;
        set({
          past,
          survivorTurn: nextTurn,
          phase: nextTurn > setupTurns ? 'live' : 'setup',
          nothingAttacked: false,
        });
      },

      startHordeTurn(rect) {
        const s = get();
        if (!s.board || !s.config || s.phase !== 'live') return;
        const past = [...s.past, captureData(s)].slice(-MAX_HORDE_UNDO);
        const nextHordeTurn = s.hordeTurn + 1;
        const hordeArtifacts = s.board.battlefield.filter((b) =>
          (b.card.typeLine ?? '').toLowerCase().includes('artifact')
        ).length;
        const { revealed } = planHordeTurn(
          s.board.zones.library,
          s.config.settings,
          nextHordeTurn,
          hordeArtifacts
        );

        if (revealed.length === 0) {
          // Nothing left to reveal — the horde still attacks with whatever it
          // already controls.
          const attackingIds = creatureIds(s.board);
          if (attackingIds.length === 0) {
            const outcome = hordeOutcome(s.board, s.survivorsLife);
            set({ past, hordeTurn: nextHordeTurn, ...passedTurn(s, outcome) });
            if (outcome) {
              set(recordFinished(get(), outcome));
            }
            return;
          }
          set({
            past,
            hordeTurn: nextHordeTurn,
            phase: 'combat',
            pendingReveal: null,
            attackingIds,
            pendingAttack: attackSummary(s.board.battlefield),
            nothingAttacked: false,
          });
          return;
        }

        const { toBattlefield, toResolve } = hordeTurnActions(revealed, s.board.battlefield, rect);
        const lastNontoken = [...revealed].reverse().find((c) => !c.isToken);
        const waveEndId = lastNontoken?.id ?? revealed[revealed.length - 1]?.id ?? null;
        set({
          past,
          hordeTurn: nextHordeTurn,
          phase: 'reveal',
          pendingReveal: { revealed, toBattlefield, toResolve, waveEndId },
          nothingAttacked: false,
        });
      },

      confirmReveal(rect) {
        const s = get();
        if (!s.board || !s.config || !s.pendingReveal || s.phase !== 'reveal') return;
        const past = [...s.past, captureData(s)].slice(-MAX_HORDE_UNDO);
        let board = s.board;
        for (const action of s.pendingReveal.toBattlefield) board = applyHordeAction(board, action);
        for (const action of resolveActions(s.pendingReveal.toResolve))
          board = applyHordeAction(board, action);

        // The reveal itself can shrink the library past a boss tick, not just
        // damage — deal any boss that's due before combat is figured, so it
        // both attacks this turn and shows up in the meter (E436).
        const dealt = dealDueBosses(
          board,
          s.librarySizeAtStart,
          s.config.settings.bossTicks,
          s.bossTicksCrossed,
          rect
        );
        board = dealt.board;

        const outcome = hordeOutcome(board, s.survivorsLife);
        const attackingIds = outcome ? [] : creatureIds(board);
        const bossFields = {
          bossTicksCrossed: dealt.crossed,
          bossesRemaining: Math.max(0, s.bossesRemaining - dealt.bossesEntered.length),
        };
        if (!outcome && attackingIds.length === 0) {
          // Nothing can attack, so there is no combat to resolve: the turn
          // passes in this same undo step, exactly as Skip would.
          set({ past, board, ...bossFields, ...passedTurn(s, null) });
          announceBosses(dealt.bossesEntered);
          return;
        }
        const pendingAttack = outcome ? null : attackSummary(board.battlefield);
        set({
          past,
          board,
          phase: outcome ? 'ended' : 'combat',
          pendingReveal: null,
          attackingIds,
          pendingAttack,
          ...bossFields,
          outcome,
        });
        announceBosses(dealt.bossesEntered);
        if (outcome) {
          set(recordFinished(get(), outcome));
        }
      },

      resolveAttack(damageDealt) {
        const s = get();
        if (!s.board || !s.config || s.phase !== 'combat') return;
        const past = [...s.past, captureData(s)].slice(-MAX_HORDE_UNDO);
        const dealt = Math.max(0, Math.floor(damageDealt));
        const nextLife = Math.max(0, s.survivorsLife - dealt);
        const outcome = hordeOutcome(s.board, nextLife);
        set({
          past,
          survivorsLife: nextLife,
          damageTaken: s.damageTaken + dealt,
          attackingIds: [],
          pendingAttack: null,
          phase: outcome ? 'ended' : 'live',
          survivorTurn: s.survivorTurn + 1,
          outcome,
          nothingAttacked: false,
        });
        if (outcome) {
          set(recordFinished(get(), outcome));
        }
      },

      damageHorde(amount, rect) {
        const s = get();
        if (!s.board || !s.config) return;
        const past = [...s.past, captureData(s)].slice(-MAX_HORDE_UNDO);
        const clamped = Math.max(0, Math.floor(amount));
        const before = s.board.zones.library.length;
        let board = applyHordeAction(s.board, millForDamage(clamped));
        const after = board.zones.library.length;
        const movedCount = before - after;
        const milled = board.zones.graveyard.slice(board.zones.graveyard.length - movedCount);

        const dealt = dealDueBosses(
          board,
          s.librarySizeAtStart,
          s.config.settings.bossTicks,
          s.bossTicksCrossed,
          rect
        );
        board = dealt.board;

        const outcome = hordeOutcome(board, s.survivorsLife);
        set({
          past,
          board,
          cardsMilledByDamage: s.cardsMilledByDamage + milled.length,
          bossTicksCrossed: dealt.crossed,
          bossesRemaining: Math.max(0, s.bossesRemaining - dealt.bossesEntered.length),
          lastDamageResult: {
            amount: clamped,
            before,
            after,
            milled,
            bossesEntered: dealt.bossesEntered,
          },
          outcome,
          phase: outcome ? 'ended' : s.phase,
        });
        if (outcome) {
          set(recordFinished(get(), outcome));
        }
      },

      clearLastDamageResult() {
        set({ lastDamageResult: null });
      },

      moveHordeCard(cardId, to) {
        const s = get();
        if (!s.board) return;
        const past = [...s.past, captureData(s)].slice(-MAX_HORDE_UNDO);
        const board = applyHordeAction(s.board, {
          type: 'MOVE_TO_ZONE',
          cardId,
          to,
          toIndex: to === 'library' ? 0 : undefined,
        });
        const outcome = hordeOutcome(board, s.survivorsLife);
        const attackingIds = s.attackingIds.filter((id) => id !== cardId);
        set({
          past,
          board,
          attackingIds,
          pendingAttack: s.phase === 'combat' ? attackOf(board, attackingIds) : s.pendingAttack,
          outcome,
          phase: outcome ? 'ended' : s.phase,
        });
        if (outcome) {
          set(recordFinished(get(), outcome));
        }
      },

      undo() {
        const s = get();
        const prev = s.past[s.past.length - 1];
        if (!prev) return;
        set({ ...prev, past: s.past.slice(0, -1) });
      },

      endGame(outcome) {
        const s = get();
        if (!s.board || !s.config) return;
        set({ outcome, phase: 'ended' });
        set(recordFinished(get(), outcome));
      },

      leaveGame() {
        set({ ...initialData(), past: [] });
      },

      hideBoard() {
        set({ boardVisible: false });
      },

      showBoard() {
        set({ boardVisible: true });
      },
    }),
    {
      name: 'spellcontrol-horde-game',
      version: 1,
      storage: createJSONStorage(() => safeStorage(warnSaveFailed)),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        // An interrupted load (reload mid-fetch) leaves no game to resume —
        // land back on setup rather than a stuck spinner.
        if (state.status === 'loading' && !state.config) {
          state.status = 'idle';
        }
        // A game saved before undo stopped being persisted still carries its
        // stack; drop it so a resumed game behaves like any other reload.
        state.past = [];
        // Saves used to carry the board's own undo stack. Dropped here rather
        // than by a version bump, which would make an older tab discard the
        // whole save. The write-back waits for `create` to have returned.
        if (state.board?.past?.length) {
          state.board = withoutHistory(state.board);
          queueMicrotask(() => useHordeGameStore.setState({}));
        }
      },
      // `pendingStart` (retry-only) is kept across a reload so a mid-game
      // refresh resumes exactly where it was. `past` (undo) is NOT: each entry
      // is a full copy of the board, every card with its image URL, so 30 of
      // them passed localStorage's ~5M-character quota after a 14-turn game
      // and every later write threw. Undo not surviving a reload is the same
      // trade the playtest board's own session snapshot makes.
      partialize: (s) => ({
        config: s.config,
        boardVisible: s.boardVisible,
        status: s.status,
        loadError: s.loadError,
        pendingStart: s.pendingStart,
        seed: s.seed,
        survivorsLife: s.survivorsLife,
        board: s.board,
        librarySizeAtStart: s.librarySizeAtStart,
        bossesRemaining: s.bossesRemaining,
        bossTicksCrossed: s.bossTicksCrossed,
        survivorTurn: s.survivorTurn,
        hordeTurn: s.hordeTurn,
        phase: s.phase,
        pendingReveal: s.pendingReveal,
        pendingAttack: s.pendingAttack,
        lastDamageResult: s.lastDamageResult,
        attackingIds: s.attackingIds,
        outcome: s.outcome,
        startedAt: s.startedAt,
        cardsMilledByDamage: s.cardsMilledByDamage,
        damageTaken: s.damageTaken,
        finished: s.finished,
      }),
    }
  )
);
