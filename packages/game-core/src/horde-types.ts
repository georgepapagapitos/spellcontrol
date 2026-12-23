// Horde table types, split out of index.ts (which re-exports them) to keep
// the reducer file under its size ceiling.

/**
 * Horde mode: 1-4 survivors share one life total against a self-running horde
 * deck (no hand, no lands, no decisions — the app does bookkeeping). The
 * horde itself is never a seat anyone drives; game-core stores its resolved
 * settings, a seed, and an append-only LOG of horde steps, and every device
 * rebuilds the same horde board by replaying that log through the frontend's
 * horde engine. game-core never sees cards — a step names a card only by its
 * opaque id (`HordeStep`'s `move.cardId`).
 */

/** Horde mode difficulty presets (see docs/board.json E-horde / PR series). */
export type HordeLevel = 'casual' | 'standard' | 'brutal';

export type HordeRevealMode =
  /** Reveal until the first nontoken card, inclusive — one wave. */
  | { kind: 'until-nontoken' }
  /** That same wave, repeated `perTurn` times each horde turn. */
  | { kind: 'waves'; perTurn: number }
  /** Waves per horde turn, cycling through `pattern` by horde-turn index. */
  | { kind: 'waves-pattern'; pattern: number[] }
  /** Battle the Horde style: a flat count, +1 per horde artifact if set. */
  | { kind: 'fixed'; count: number; plusPerArtifact?: boolean };

export type HordeSafeZone = 'full' | 'reduced' | 'off';

export interface HordeSettings {
  /** 1..4. */
  survivors: number;
  /** Survivors' shared starting life. */
  life: number;
  /** Cards in this game's library — bosses are held out separately. */
  librarySize: number;
  /** Survivor turns before the horde's first turn. */
  setupTurns: number;
  reveal: HordeRevealMode;
  /** Fractions of the library gone at which a boss enters (1 = library empty). */
  bossTicks: number[];
  safeZone: HordeSafeZone;
}

/**
 * One step in the horde's replayable log. game-core only records WHAT
 * happened at the table-bookkeeping level — the frontend's horde engine (a
 * later lane) is what actually plans a reveal or resolves which cards a
 * `damage` step mills, using the seeded RNG + `deckRev`'d card list every
 * device already has.
 */
export type HordeStep =
  /** Start the horde's turn; the replay plans the reveal. */
  | { k: 'reveal' }
  /** The reveal goes onto the battlefield / spells to the graveyard.
   *  `pass`: the confirming device's replay found no creature for the horde
   *  to attack with, so the reducer also logs the `take 0` Skip would, and the
   *  turn passes without a combat stop (E1037). game-core never sees cards,
   *  so this is the device's word, the same as `take.dealt` is. A server that
   *  predates it strips the flag and stops on combat, as before. */
  | { k: 'confirm'; pass?: true }
  /** The attack resolved; lowers shared life. */
  | { k: 'take'; dealt: number }
  /** Survivors hit the horde; the replay mills and deals bosses. `id` is the
   *  dealing device's, so it can tell its own damage from another of the same
   *  amount. Optional: older clients send none and older servers strip it. */
  | { k: 'damage'; n: number; id?: string }
  | { k: 'move'; cardId: string; to: 'graveyard' | 'exile' | 'library' };

/**
 * A logged `HordeStep`, stamped with who dispatched it and when. `waited` marks
 * damage a confirm released from `held`: undoing puts it back to waiting with
 * the confirm, never on its own. Logs from before it have none.
 */
export type HordeLogEntry = HordeStep & { seat: number; ts: number; waited?: true };

export type HordePhase = 'survivors' | 'reveal' | 'combat';

export interface HordeTable {
  hordeId: string;
  level: HordeLevel;
  /** Resolved by the host's device at Start. */
  settings: HordeSettings;
  /** Rolled on the host's device at Start. */
  seed: number;
  /** Hash of the horde deck's data; a device with another rev must not
   *  replay this log against its own copy of the deck. */
  deckRev: string;
  phase: HordePhase;
  /** Team turns, 1-based. */
  survivorTurn: number;
  /** Horde turns taken, 0 before the first. */
  hordeTurn: number;
  /** Seats that have ended the current team turn. */
  done: number[];
  steps: HordeLogEntry[];
  /**
   * Damage dealt while a reveal waited. The revealed cards are still on top of
   * the library in a replay, so milling then would take them, and the confirm
   * would bring them back. It joins `steps` as soon as the reveal is over, so
   * the log every device replays never holds damage inside a reveal. Absent
   * when nothing waits.
   */
  held?: HordeLogEntry[];
}
