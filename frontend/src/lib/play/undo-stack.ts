/**
 * Undo for the life-counter board.
 *
 * The reducer is shared with the server and never gets an "undo" action.
 * Instead we record what each undoable action actually *changed* (the life,
 * poison or damage it moved, and anyone it knocked out) and, on undo, emit
 * ordinary actions that move those amounts back. Relative on purpose: a
 * change made since, by this device or another, stays. Only the acted seat's
 * totals are written, so an online undo passes the server's own-seat rule.
 *
 * Snapshots live in a module-level map keyed by game id so the stack
 * survives panel re-renders. It is intentionally *not* persisted: undo is
 * for immediate misclicks, not session-spanning time travel.
 */

import {
  applyAction,
  cmdDamageKey,
  joinTeamLife,
  teamOf,
  type GameAction,
  type GameEvent,
  type GamePlayer,
  type GameState,
} from '@spellcontrol/game-core';

/** What one dispatched action changed. Seats are remembered by player id, so a
 *  reshuffled table can't move an undo onto someone else. */
interface Step {
  playerId: string;
  kind: 'life' | 'poison' | 'cmd-dmg' | 'eliminate';
  /** Amount actually applied (after clamping). Unused for `eliminate`. */
  delta: number;
  fromSeat?: number;
  fromPartner?: boolean;
  /** `eliminate` only: the value the action set. */
  out?: boolean;
  /** Players the action knocked out through a loss condition. */
  knockedOut: string[];
  /** Its dispatch failed, so there is nothing to take back. */
  dead?: boolean;
}

interface Entry {
  steps: Step[];
  /** Short human label for the action this entry can undo. */
  label: string;
  /** Kind + target used to coalesce rapid bursts into one undo step. */
  groupKey: string;
  ts: number;
  /** The game this was captured in; a restart drops the stack. */
  startedAt: number | null;
  /**
   * Id of the last event in the log when the entry was made. Handed to the
   * reducer as `undoOf` so the log can flag what was taken back `undone`
   * (otherwise a taken-back mis-tap still reads as first blood in the recap).
   */
  anchor: string | null;
  /** Prefix of the `clientId`s its undo is sent under, the same on every try. */
  uid: string;
  /** Sent once already: it may have landed, so no new steps may join it. */
  tried?: boolean;
}

export interface Undo {
  /** Send as one batch. Empty when there is nothing left to reverse. */
  actions: GameAction[];
  /** Put the entry back, for an undo the server refused or never got. */
  restore: () => void;
}

const MAX_DEPTH = 30;
/** Same-seat, same-kind actions within this window collapse into one undo. */
const GROUP_WINDOW_MS = 1500;

const stacks = new Map<string, Entry[]>();
let suppressed = false;
const noop = () => {};

/** Actions a misclick is plausibly made of — the only ones we record. */
export function isUndoable(action: GameAction): boolean {
  return (
    action.type === 'life' ||
    action.type === 'set-life' ||
    action.type === 'poison' ||
    action.type === 'cmd-dmg' ||
    action.type === 'eliminate'
  );
}

function labelFor(action: GameAction, game: GameState): { label: string; groupKey: string } {
  const seat = 'seat' in action ? action.seat : null;
  const name =
    seat != null ? (game.players.find((p) => p.seat === seat)?.name ?? `Seat ${seat}`) : '';
  switch (action.type) {
    case 'life':
      return { label: `${name} life`, groupKey: `life:${seat}` };
    case 'set-life':
      return { label: `${name} set life`, groupKey: `set:${seat}` };
    case 'poison':
      return { label: `${name} poison`, groupKey: `poison:${seat}` };
    case 'cmd-dmg':
      return { label: `${name} cmdr damage`, groupKey: `cmd:${seat}` };
    case 'eliminate':
      return {
        label: `${name} ${action.eliminated ? 'concede' : 'revive'}`,
        groupKey: `elim:${seat}`,
      };
    default:
      return { label: 'change', groupKey: 'x' };
  }
}

/** What `action` changes against `game`, or null when it changes nothing. */
function stepFor(saved: GameState, action: GameAction): Step | null {
  // Compare against what the reducer starts from, so rejoining a split 2HG
  // total isn't recorded as part of the tap.
  const game = joinTeamLife(saved);
  if (!('seat' in action) || action.seat === null) return null;
  const before = game.players.find((p) => p.seat === action.seat);
  if (!before) return null;
  let after: GameState;
  try {
    after = applyAction(game, action);
  } catch {
    return null;
  }
  const now = after.players.find((p) => p.seat === action.seat)!;
  const flipped = after.players.filter(
    (p) => p.eliminated !== game.players.find((q) => q.seat === p.seat)?.eliminated
  );
  const base = {
    playerId: before.id,
    delta: 0,
    knockedOut: flipped.filter((p) => p.eliminated).map((p) => p.id),
  };
  switch (action.type) {
    case 'life':
    case 'set-life': {
      const delta = now.life - before.life;
      return delta ? { ...base, kind: 'life', delta } : null;
    }
    case 'poison': {
      const delta = now.poison - before.poison;
      return delta ? { ...base, kind: 'poison', delta } : null;
    }
    case 'cmd-dmg': {
      const key = cmdDamageKey(action.fromSeat, action.fromPartner);
      const delta = (now.commanderDamage[key] ?? 0) - (before.commanderDamage[key] ?? 0);
      const { fromSeat, fromPartner } = action;
      return delta ? { ...base, kind: 'cmd-dmg', delta, fromSeat, fromPartner } : null;
    }
    case 'eliminate':
      return flipped.length
        ? { ...base, kind: 'eliminate', out: action.eliminated, knockedOut: [] }
        : null;
    default:
      return null;
  }
}

/**
 * Record what `action` is about to change, if it is undoable. Coalesces a
 * rapid burst of the same kind on the same seat (e.g. tap-holding −1) into one
 * entry, so one Undo reverses the whole burst — matching how the timeline
 * groups them. Returns a function to call if the action never landed.
 */
export function capture(gameId: string, game: GameState, action: GameAction): () => void {
  if (suppressed || !isUndoable(action)) return noop;
  const step = stepFor(game, action);
  if (!step) return noop;
  let stack = stacks.get(gameId) ?? [];
  let top: Entry | undefined = stack[stack.length - 1];
  if (top && top.startedAt !== null && top.startedAt !== game.startedAt) {
    stack = [];
    top = undefined;
  }
  const { label, groupKey } = labelFor(action, game);
  const now = Date.now();
  let entry: Entry;
  if (top && !top.tried && top.groupKey === groupKey && now - top.ts <= GROUP_WINDOW_MS) {
    entry = top;
    entry.ts = now; // extend the burst window
    entry.steps.push(step);
  } else {
    const anchor = game.events.length > 0 ? game.events[game.events.length - 1].id : null;
    // Sent to the server as an id, so it has to be unlikely to repeat anywhere.
    // getRandomValues works on plain http too, where randomUUID doesn't exist.
    const uid = `undo_${crypto.getRandomValues(new Uint32Array(3)).join('-')}`;
    entry = { steps: [step], label, groupKey, ts: now, startedAt: game.startedAt, anchor, uid };
    stack.push(entry);
    if (stack.length > MAX_DEPTH) stack.shift();
  }
  stacks.set(gameId, stack);
  return () => {
    step.dead = true;
    if (entry.steps.every((s) => s.dead)) {
      const live = stacks.get(gameId);
      const i = live?.indexOf(entry) ?? -1;
      if (i >= 0) live!.splice(i, 1);
    }
  };
}

export function canUndo(gameId: string): boolean {
  return (stacks.get(gameId)?.length ?? 0) > 0;
}

export function peekLabel(gameId: string): string | null {
  const stack = stacks.get(gameId);
  return stack && stack.length > 0 ? stack[stack.length - 1].label : null;
}

/** The last elimination or revive the table made for `player` (or their 2HG
 *  team) since `anchor`. What an Undo wrote, or took back, doesn't count. */
function lastCall(
  game: GameState,
  player: GamePlayer,
  anchor: string | null
): GameEvent | undefined {
  const from = game.events.findIndex((e) => e.id === anchor);
  if (from === -1) return undefined;
  const theirs = (seat: number | null) =>
    seat === player.seat ||
    (game.format === '2hg' && seat !== null && teamOf(seat) === teamOf(player.seat));
  return game.events
    .slice(from + 1)
    .filter((e) => (e.kind === 'eliminate' || e.kind === 'revive') && !e.undone && !e.undo)
    .filter((e) => theirs(e.targetSeat))
    .pop();
}

/** Whether no loss condition would put `player` straight back out. */
function canStandUp(game: GameState, player: GamePlayer): boolean {
  const after = applyAction(game, { type: 'eliminate', seat: player.seat, eliminated: false });
  return !after.players.find((p) => p.seat === player.seat)!.eliminated;
}

/**
 * Pop the latest entry and return the actions that reverse it against
 * `current`. The caller dispatches them via the normal path, under
 * `runSuppressed` so the undo itself isn't recorded.
 */
export function popUndo(gameId: string, current: GameState): Undo {
  const stack = stacks.get(gameId);
  const entry = stack?.pop();
  const nothing: Undo = { actions: [], restore: noop };
  if (!stack || !entry) return nothing;
  if (entry.startedAt !== null && entry.startedAt !== current.startedAt) {
    stacks.delete(gameId);
    return nothing;
  }
  const depth = stack.length;
  const steps = entry.steps.filter((s) => !s.dead);
  // An earlier try whose reply was lost did land: this press has nothing to do.
  const sent = `${entry.uid}:`;
  if (entry.tried && current.events.some((e) => e.clientId?.startsWith(sent))) return nothing;
  entry.tried = true;
  const byId = (id: string) => current.players.find((p) => p.id === id);
  const undoOf = entry.anchor ?? undefined;
  const actions: GameAction[] = [];

  // Amounts first, one action per counter however long the burst was.
  const sums = new Map<string, Step>();
  for (const s of steps) {
    if (s.kind === 'eliminate') continue;
    const key = `${s.playerId}:${s.kind}:${s.fromSeat}:${s.fromPartner}`;
    sums.set(key, { ...s, delta: (sums.get(key)?.delta ?? 0) + s.delta });
  }
  // What helps the player goes first. The reducer checks for a loss after each
  // action, so taking damage off one counter before putting it back on another
  // keeps a step partway through from knocking anyone out.
  const helps = (s: Step) => (s.kind === 'life' ? s.delta < 0 : s.delta > 0);
  for (const s of [...sums.values()].sort((a, b) => Number(helps(b)) - Number(helps(a)))) {
    const p = byId(s.playerId);
    if (!p || s.delta === 0) continue;
    const clientId = `${sent}${s.kind}:${p.seat}:${s.fromSeat}:${s.fromPartner}`;
    const common = { seat: p.seat, delta: -s.delta, actorSeat: p.seat, undoOf, clientId };
    if (s.kind === 'cmd-dmg') {
      actions.push({
        type: 'cmd-dmg',
        fromSeat: s.fromSeat!,
        fromPartner: s.fromPartner,
        ...common,
      });
    } else {
      actions.push({ type: s.kind as 'life' | 'poison', ...common });
    }
  }

  // Then eliminations, so a revive lands after the totals are back.
  const flag = (p: GamePlayer, eliminated: boolean) => {
    // One per player, and a 2HG team goes out and comes back as one.
    const done = actions.some(
      (a) =>
        a.type === 'eliminate' &&
        (a.seat === p.seat || (current.format === '2hg' && teamOf(a.seat) === teamOf(p.seat)))
    );
    const clientId = `${sent}eliminate:${p.seat}`;
    if (!done) actions.push({ type: 'eliminate', seat: p.seat, eliminated, undoOf, clientId });
  };
  const manual = steps.filter((s) => s.kind === 'eliminate');
  if (manual.length > 0) {
    const p = byId(manual[0].playerId);
    const was = !manual[0].out;
    // Only if it still reads the way we left it, and isn't already as it was.
    if (p && p.eliminated === manual[manual.length - 1].out && p.eliminated !== was) flag(p, was);
  }
  for (const id of new Set(steps.flatMap((s) => s.knockedOut))) {
    const p = byId(id);
    if (!p?.eliminated) continue;
    const call = lastCall(current, p, entry.anchor);
    // A concede made by hand since is theirs, not ours to lift.
    if (call?.kind !== 'eliminate' || call.message === 'auto') flag(p, false);
  }
  // Someone else's later hit may have been what crossed the line. If only the
  // amounts given back here keep the player out, they come back too.
  const after = actions.reduce(applyAction, current);
  for (const p of current.players) {
    const shares = steps.some((s) => {
      const acted = byId(s.playerId);
      if (!acted) return false;
      return current.format === '2hg'
        ? teamOf(acted.seat) === teamOf(p.seat)
        : acted.seat === p.seat;
    });
    if (!shares || !p.eliminated || lastCall(current, p, entry.anchor)?.message !== 'auto')
      continue;
    if (!canStandUp(current, p) && canStandUp(after, p)) flag(p, false);
  }

  return {
    actions,
    restore: () => {
      const live = stacks.get(gameId);
      if (!live || entry.steps.every((s) => s.dead)) return;
      live.splice(Math.min(depth, live.length), 0, entry);
    },
  };
}

/** Run `fn` with capture suppressed (used while applying an undo). */
export function runSuppressed(fn: () => void): void {
  suppressed = true;
  try {
    fn();
  } finally {
    suppressed = false;
  }
}

export function clearUndo(gameId: string): void {
  stacks.delete(gameId);
}
