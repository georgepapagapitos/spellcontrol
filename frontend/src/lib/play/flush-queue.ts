/**
 * What becomes of the online dispatch queue: who hears their action was
 * refused, and whether taps queued behind a failed request can still go out.
 */
import {
  applyAction,
  teamOf,
  type GameAction,
  type GamePlayer,
  type GameState,
} from '@spellcontrol/game-core';
import { userMessage } from '@/lib/util/user-error';
import { notLogged } from './client-ids';

/**
 * A dispatcher hears `false` the moment its action is dropped, not when the
 * flush ends, so a lost tap has left the undo stack before anyone can press
 * Undo on it.
 */
export function createRefusals() {
  const refused = new WeakSet<GameAction>();
  const waiting = new Set<() => void>();
  return {
    add(actions: GameAction[]): void {
      for (const a of actions) refused.add(a);
      waiting.forEach((check) => check());
    },
    /** `false` as soon as any of `list` is dropped, else `true` once `flush` ends. */
    answer(list: GameAction[], flush: Promise<void>): Promise<boolean> {
      const taken = () => !list.some((a) => refused.has(a));
      return new Promise((resolve, reject) => {
        const check = () => {
          if (taken()) return;
          waiting.delete(check);
          resolve(false);
        };
        waiting.add(check);
        flush.then(
          () => {
            waiting.delete(check);
            resolve(taken());
          },
          (err) => {
            waiting.delete(check);
            reject(err);
          }
        );
      });
    },
  };
}

type HordeStepAction = Extract<GameAction, { type: 'horde-step' }>;

/** Horde damage and card moves hold wherever the log stands, so they can always be sent again. */
export function commutes(a: GameAction): a is HordeStepAction {
  return a.type === 'horde-step' && (a.step.k === 'damage' || a.step.k === 'move');
}

/**
 * Point each queued damage or card move at the log as it will stand when it
 * arrives: after `confirmed`, which the server holds, and the actions ahead of
 * it. A step sent with an older length changes nothing and is answered 200, so
 * it would vanish. Updates the actions in place, since a dispatcher knows its
 * action by identity.
 */
export function restamp(actions: GameAction[], confirmed: GameState): GameAction[] {
  let state = confirmed;
  for (const a of actions) {
    if (commutes(a) && state.horde) a.at = state.horde.steps.length;
    try {
      state = applyAction(state, a);
    } catch {
      /* refused here, so it changes no length */
    }
  }
  return actions;
}

/** A failed batch that may yet turn out to have landed. */
export interface Unsure {
  batch: GameAction[];
  /** Taps queued behind it were dropped too, so those are lost for certain. */
  alsoLost: boolean;
}

export const PART_LOST = 'Only part of that went through. Check the totals.';
/** For a request that may or may not have reached the server. */
export const MAYBE_LOST = 'That may not have gone through. Check the totals.';
/** A tap refused as behind. It may have been this player's own late tap that moved it. */
export const GAME_MOVED = "That didn't go through. The game changed first, so check the totals.";
export const LEFT_BEHIND = 'Taps at your last table may not have gone through. Check its totals.';

/** How long a lost tap's message stays up, however fast the next taps come. */
export const NOTICE_HOLD_MS = 10_000;

/** A lost tap's message puts itself away after this, long enough to read twice. */
export const NOTICE_EXPIRE_MS = 45_000;

/**
 * The message about lost taps. It outlasts the taps that follow: it goes when
 * a later log shows the tap landed after all, or on the first reply once it
 * has been up for `NOTICE_HOLD_MS`.
 */
export function createNotice(onLoss: () => void = () => {}) {
  let text: string | null = null;
  let unsure: Unsure | null = null;
  let since = 0;
  const say = (next: string | null, open: Unsure | null) => {
    text = next;
    unsure = open;
    since = Date.now();
  };
  return {
    get text(): string | null {
      return text;
    },
    clear: () => say(null, null),
    /** Say `message`; `open` is the batch that may still turn out to have landed. */
    lose(message: string, open: Unsure | null = null): string {
      // With a message already up, one batch landing can't take back all of it.
      say(message, open && text ? { ...open, alsoLost: true } : open);
      onLoss();
      return message;
    },
    /** The message once `fresh` is on screen. */
    seen(fresh: GameState): string | null {
      // All of it: an Undo pressed again is logged on its own, without the rest.
      if (unsure && !notLogged(unsure.batch, fresh).length) {
        say(unsure.alsoLost ? PART_LOST : null, null);
      }
      return text;
    },
    /** The message once the server has answered a tap. */
    answered(fresh: GameState): string | null {
      if (text && Date.now() - since >= NOTICE_HOLD_MS) say(null, null);
      return this.seen(fresh);
    },
  };
}

const isAmount = (a: GameAction) =>
  a.type === 'life' ||
  a.type === 'poison' ||
  a.type === 'cmd-dmg' ||
  ('undoOf' in a && a.undoOf !== undefined);

/** A seat's totals, in a form two states can be compared by. */
const totals = (p: GamePlayer) =>
  JSON.stringify([
    p.id,
    p.life,
    p.poison,
    p.eliminated,
    Object.entries(p.commanderDamage)
      .filter(([, damage]) => damage)
      .sort(),
  ]);

/**
 * Whether `actions`, tapped on `was`, still mean the same on `fresh`: the same
 * game is being played, and every seat they act on, and my own, reads as it did
 * (in Two-Headed Giant, both seats of its team). What other seats did is theirs.
 */
function sameForMe(
  was: GameState,
  fresh: GameState,
  actions: GameAction[],
  me: string | null
): boolean {
  if (
    fresh.status !== 'active' ||
    fresh.id !== was.id ||
    fresh.startedAt !== was.startedAt ||
    fresh.poisonEnabled !== was.poisonEnabled ||
    fresh.commanderDamageEnabled !== was.commanderDamageEnabled
  )
    return false;
  const at = (game: GameState, seat: number) => game.players.find((p) => p.seat === seat);
  const acted = actions.flatMap((a) => ('seat' in a && a.seat !== null ? [a.seat] : []));
  const mine = was.players.filter((p) => me && p.userId === me).map((p) => p.seat);
  const team = (seat: number) => (was.format === '2hg' ? teamOf(seat) : seat);
  const watched = new Set([...acted, ...mine].map(team));
  const unmoved = [...was.players, ...fresh.players]
    .filter((p) => watched.has(team(p.seat)))
    .every((p) => {
      const before = at(was, p.seat);
      const after = at(fresh, p.seat);
      return !!before && !!after && totals(before) === totals(after);
    });
  // Damage stays on the commander that dealt it, so that seat must not be someone new.
  return (
    unmoved &&
    actions.every(
      (a) => a.type !== 'cmd-dmg' || at(was, a.fromSeat)?.id === at(fresh, a.fromSeat)?.id
    )
  );
}

/** Actions that have had their one resend after a conflict. */
const resent = new WeakSet<GameAction>();

/** Conflicts a horde damage or card move rides out: a full table acting at once. */
const HORDE_TRIES = 8;
const hordeTries = new WeakMap<GameAction, number>();

interface Failed {
  batch: GameAction[];
  queued: GameAction[];
  /** What the server held when the batch was tapped; null if that isn't known. */
  base: GameState | null;
  /** What it holds now; null if the refetch failed too. */
  fresh: GameState | null;
  /** The request was refused for being behind, so it did not land. */
  conflict: boolean;
  me: string | null;
}

/**
 * What to send after `batch` failed. Horde damage and card moves are judged
 * apart (`hordeAfterFailure`); everything else by `tapsAfterFailure`.
 */
export function afterFailure(failed: Failed): { keep: GameAction[]; lost: GameAction[] } {
  const { batch, queued, base, fresh } = failed;
  const all = [...batch, ...queued];
  // An Undo, a Done or another horde step tapped ahead of a confirm changes
  // which reveal it meant, and it may be about to be dropped.
  const alone = (a: GameAction) =>
    !all
      .slice(0, all.indexOf(a))
      .some(
        (b) =>
          b.type === 'horde-undo' ||
          b.type === 'horde-done' ||
          (b.type === 'horde-step' && !commutes(b))
      );
  // Judged by the horde rules: damage, moves, and a confirm that still stands.
  const holds = (a: GameAction) =>
    commutes(a) || (!!base && !!fresh && alone(a) && sameReveal(a, base, fresh));
  const rest = (list: GameAction[]) => list.filter((a) => !holds(a));
  const taps = tapsAfterFailure({ ...failed, batch: rest(batch), queued: rest(queued) });
  const horde = hordeAfterFailure(failed, rest(batch), holds);
  return {
    keep: all.filter((a) => taps.keep.includes(a) || horde.keep.includes(a)),
    lost: all.filter((a) => taps.lost.includes(a) || horde.lost.includes(a)),
  };
}

/**
 * A confirm of the very reveal it was tapped on: the log hasn't moved, so what
 * refused it was damage waiting on that reveal (or a seat's life), and it means
 * what it meant.
 */
function sameReveal(a: GameAction, base: GameState, fresh: GameState): boolean {
  if (a.type !== 'horde-step' || a.step.k !== 'confirm') return false;
  const before = base.horde?.steps ?? [];
  const after = fresh.horde?.steps ?? [];
  const was = before[before.length - 1];
  const is = after[after.length - 1];
  return (
    fresh.horde?.phase === 'reveal' &&
    after.length === before.length &&
    was?.k === 'reveal' &&
    is?.ts === was.ts &&
    is.seat === was.seat
  );
}

/**
 * Damage and moves hold wherever the log stands, so only the game has to be the
 * one they were made in. A refused batch goes out again, up to `HORDE_TRIES`
 * times; ones still waiting were never sent. After no reply, or any other
 * answer, the sent ones are not repeated: they have no id to be applied once by.
 */
function hordeAfterFailure(
  { batch, queued, base, fresh, conflict }: Failed,
  taps: GameAction[],
  holds: (a: GameAction) => boolean
): { keep: GameAction[]; lost: GameAction[] } {
  const sent = batch.filter(holds);
  const waiting = queued.filter(holds);
  // Logged taps that rode in the same request: it landed, and these with it.
  const landed = !!taps.length && !notLogged(taps, fresh).length;
  const playing =
    !!base &&
    !!fresh?.horde &&
    fresh.status === 'active' &&
    fresh.id === base.id &&
    fresh.startedAt === base.startedAt;
  const again = playing && conflict && sent.every((a) => (hordeTries.get(a) ?? 0) < HORDE_TRIES);
  if (again) for (const a of sent) hordeTries.set(a, (hordeTries.get(a) ?? 0) + 1);
  return {
    keep: [...(again ? sent : []), ...(playing ? waiting : [])],
    lost: [...(again || landed ? [] : sent), ...(playing ? [] : waiting)],
  };
}

/**
 * What to send after `batch` failed. The queue behind it goes out if the batch
 * landed (only its reply was lost) and, as far as this player is concerned, the
 * table is the one it was tapped on. A batch refused as behind goes out again
 * with the queue, once, on the same terms. Every id is applied once, so neither
 * can count twice. All or nothing, since a later tap was made seeing the
 * earlier, and anything that sets a total or calls a player out is never resent.
 */
function tapsAfterFailure({ batch, queued, base, fresh, conflict, me }: Failed): {
  keep: GameAction[];
  lost: GameAction[];
} {
  const missing = notLogged(batch, fresh);
  const dropped = { keep: [], lost: [...missing, ...queued] };
  const landed = !missing.length;
  const again = conflict && missing.length === batch.length && !batch.some((a) => resent.has(a));
  if (!base || !fresh || !(landed || again)) return dropped;
  // The log is bounded. Unless it still reaches back to the tap, a batch that
  // landed could have been trimmed off it and read as never sent.
  const last = base.events[base.events.length - 1];
  if (last && !fresh.events.some((e) => e.id === last.id)) return dropped;
  const keep = landed ? queued : [...batch, ...queued];
  const was = landed ? batch.reduce(applyAction, base) : base;
  if (!keep.every(isAmount) || !sameForMe(was, fresh, keep, me)) return dropped;
  if (!landed) for (const a of batch) resent.add(a);
  return { keep, lost: [] };
}

/**
 * Everything a failed request settles: what goes out next, what is lost, the
 * words for it, and whether a later log could still show that it landed.
 */
export function settleFailure(
  error: Error & { status?: number },
  failed: Omit<Failed, 'conflict'>
): {
  keep: GameAction[];
  lost: GameAction[];
  /** What to say; null when nothing was lost. */
  message: string | null;
  unsure: Unsure | null;
} {
  const { batch, fresh } = failed;
  const conflict = error.status === 409;
  const { keep, lost } = afterFailure({ ...failed, conflict });
  // Damage and moves carry no id, so the log says nothing about them.
  const taps = batch.filter((a) => !commutes(a));
  const landed = !!fresh && !!taps.length && !notLogged(taps, fresh).length;
  // No answer, or one from a server or proxy that may have acted first.
  const unknown = error.status === undefined || error.status >= 500;
  const refused = userMessage(
    error,
    error.status === 403
      ? "That move isn't allowed right now."
      : "That didn't go through. Try again."
  );
  const words = landed
    ? PART_LOST
    : conflict
      ? GAME_MOVED
      : !unknown
        ? refused
        : error.status === undefined
          ? userMessage(error, MAYBE_LOST)
          : MAYBE_LOST;
  // An unknown request may still be on its way.
  const open = !fresh || (unknown && !landed);
  return {
    keep,
    lost,
    message: lost.length ? words : null,
    unsure: open && lost.length ? { batch, alsoLost: lost.length > batch.length } : null,
  };
}
