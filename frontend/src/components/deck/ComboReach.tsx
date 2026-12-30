import './ComboReach.css';
import { type JSX, useEffect, useMemo, useRef, useState } from 'react';
import { REACH_GAMES, REACH_HORIZON, reachTurns, type ReachPlan } from '@/lib/mana-sim/combo-reach';
import type { ClockCard } from '@/lib/mana-sim/opening-hand-sim';
import { useAssemblyClock } from '@/lib/mana-sim/use-assembly-clock';

const pct = (x: number): number => Math.round(x * 100);

/** "61% by turn 6, 77% by turn 8, 85% by turn 10." */
function byTurn(clock: NonNullable<ReturnType<typeof useAssemblyClock>['clock']>): string {
  return `${reachTurns(clock)
    .map((t) => `${pct(t.p)}% by turn ${t.turn}`)
    .join(', ')}.`;
}

/** What the odds are read from, for a row's opened details. */
export function reachScope(tutors: readonly string[]): string {
  const outs =
    tutors.length > 0
      ? `${tutors.length} ${tutors.length === 1 ? 'tutor' : 'tutors'} counted as extra outs`
      : 'no tutors in the deck';
  return `Odds of having it assembled and castable, from ${REACH_GAMES.toLocaleString('en-US')} games, ${outs}.`;
}

/** True once the element has been on screen. Without IntersectionObserver it is true at once. */
function useSeen(ref: React.RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (seen || !el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setSeen(true);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, seen]);
  return seen;
}

const REASONS: Record<'templates' | 'sideboard', string> = {
  templates: 'Not timed: it needs a card the combo only describes.',
  sideboard: 'Not timed: one piece is in the sideboard.',
};

/**
 * How often a combo in the deck is assembled by turns 6, 8 and 10, in one line
 * of words (the games behind it are `reachScope`). Runs only once the row has been on screen, after paint, and
 * shares its result with every other ask for the same deck (the clock's cache).
 * The placeholder holds the line, so the row does not move.
 */
export function ComboReach({
  plan,
  library,
  tutors,
  onSeen,
}: {
  plan: ReachPlan;
  /** The deck's library for the clock; null until some row has been seen. */
  library: readonly ClockCard[] | null;
  /** Non-land tutors in the deck: extra outs. */
  tutors: readonly string[];
  /** Called when this row first scrolls into view, so the panel can build `library`. */
  onSeen: () => void;
}): JSX.Element | null {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useSeen(ref);
  useEffect(() => {
    if (seen) onSeen();
  }, [seen, onSeen]);

  const path = useMemo(() => (plan.kind === 'timed' && seen ? [plan.option] : null), [plan, seen]);
  const opts = useMemo(
    () => ({ iterations: REACH_GAMES, horizon: REACH_HORIZON, wildcards: [...tutors] }),
    [tutors]
  );
  const { clock, pending } = useAssemblyClock(library, path, opts);

  if (plan.kind === 'none') return null;
  if (plan.kind === 'untimed') return <p className="combo-reach-note">{REASONS[plan.reason]}</p>;

  const waiting = !clock && (pending || !library || !seen);
  if (!clock && !waiting)
    return <p className="combo-reach-note">Not timed: a piece isn't in the deck.</p>;

  return (
    <div
      ref={ref}
      className="combo-reach"
      aria-busy={!clock}
      role="group"
      aria-label="Chance this combo is assembled and castable"
    >
      {clock ? byTurn(clock) : 'Working out the odds…'}
    </div>
  );
}

/**
 * Redundancy: how often at least one of the deck's timed combos is assembled
 * by each turn, from one run with every combo as an option. Only shown with two
 * or more combos to choose between.
 */
export function ComboReachAny({
  options,
  library,
  tutors,
  onSeen,
}: {
  options: ReadonlyArray<{ names: string[]; need: number }>;
  library: readonly ClockCard[] | null;
  tutors: readonly string[];
  onSeen: () => void;
}): JSX.Element | null {
  const ref = useRef<HTMLParagraphElement>(null);
  const seen = useSeen(ref);
  useEffect(() => {
    if (seen) onSeen();
  }, [seen, onSeen]);
  const path = useMemo(() => (seen && options.length > 1 ? options : null), [seen, options]);
  const opts = useMemo(
    () => ({ iterations: REACH_GAMES, horizon: REACH_HORIZON, wildcards: [...tutors] }),
    [tutors]
  );
  const { clock } = useAssemblyClock(library, path, opts);
  if (options.length < 2) return null;
  return (
    <p ref={ref} className="combo-reach-any" aria-busy={!clock}>
      At least one of them: {clock ? byTurn(clock) : '…'}
    </p>
  );
}
