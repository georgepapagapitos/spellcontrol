import type { HordeLogEntry } from '@spellcontrol/game-core';

/**
 * What the table is told about damage dealt during a reveal: the total, and
 * whose it is. "30 damage waits for this reveal (Ana 20, you 10)". Null when
 * nothing waits.
 */
export function heldDamageLine(
  held: readonly HordeLogEntry[] | undefined,
  players: readonly { seat: number; name: string }[],
  mySeat: number | null
): string | null {
  const bySeat = new Map<number, number>();
  for (const e of held ?? []) {
    if (e.k === 'damage') bySeat.set(e.seat, (bySeat.get(e.seat) ?? 0) + e.n);
  }
  if (bySeat.size === 0) return null;
  const who = (seat: number) =>
    seat === mySeat ? 'you' : (players.find((p) => p.seat === seat)?.name ?? 'a teammate');
  const total = [...bySeat.values()].reduce((a, b) => a + b, 0);
  const names = [...bySeat].map(([seat, n]) => (bySeat.size > 1 ? `${who(seat)} ${n}` : who(seat)));
  return `${total} damage waits for this reveal (${names.join(', ')})`;
}
