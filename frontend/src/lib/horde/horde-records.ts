import type { GameRecord } from '@spellcontrol/game-core';
import { HORDE_CATALOG } from '@/lib/horde/catalog';

/** Per-horde co-op tally: how a player's table has fared against one horde
 *  deck across every recorded game (local device or synced from the server). */
export interface HordeRecordRow {
  /** Which horde deck, per `GameRecord.hordeId`. A game recorded without one
   *  (no host-chosen name) groups under this fallback key. */
  hordeId: string;
  won: number;
  lost: number;
  played: number;
  winRate: number;
  lastPlayedAt: number;
}

const UNKNOWN_HORDE = 'Unknown horde';

/**
 * Aggregate co-op win/loss per horde deck. Only `format === 'horde'` games
 * with a recorded `coopOutcome` count — a horde game predating that field, or
 * one still missing an outcome, contributes nothing rather than a false loss.
 */
export function aggregateHordeRecords(history: GameRecord[]): HordeRecordRow[] {
  const byHorde = new Map<string, HordeRecordRow>();
  for (const rec of history) {
    if (rec.format !== 'horde' || !rec.coopOutcome) continue;
    const key = rec.hordeId ?? UNKNOWN_HORDE;
    const cur = byHorde.get(key) ?? {
      hordeId: key,
      won: 0,
      lost: 0,
      played: 0,
      winRate: 0,
      lastPlayedAt: 0,
    };
    cur.played += 1;
    cur.lastPlayedAt = Math.max(cur.lastPlayedAt, rec.endedAt);
    if (rec.coopOutcome === 'won') cur.won += 1;
    else cur.lost += 1;
    byHorde.set(key, cur);
  }
  const rows = Array.from(byHorde.values());
  for (const r of rows) r.winRate = r.played > 0 ? r.won / r.played : 0;
  rows.sort((a, b) => b.played - a.played || b.winRate - a.winRate);
  return rows;
}

/**
 * The short result of a finished co-op Horde game, where a PvP game reads
 * "Maya won". Null for every other format.
 */
export function coopShortLabel(rec: {
  format: string;
  coopOutcome?: 'won' | 'lost' | null;
}): string | null {
  if (rec.format !== 'horde') return null;
  if (!rec.coopOutcome) return 'No result';
  return rec.coopOutcome === 'won' ? 'Survivors won' : 'Horde won';
}

/**
 * The result line a finished co-op Horde game shows in Play history, where a
 * PvP game shows "Winner: …". A co-op game has no winning seat, so a stored one
 * (a table ended by hand before E1204) is never read. Null for any record that
 * isn't a Horde game.
 */
export function coopResultLabel(rec: {
  format: string;
  coopOutcome?: 'won' | 'lost' | null;
  hordeId?: string | null;
}): string | null {
  if (rec.format !== 'horde') return null;
  if (!rec.coopOutcome) return 'No result recorded';
  const name = HORDE_CATALOG.find((h) => h.id === rec.hordeId)?.name;
  const horde = name ? `the ${name} horde` : 'the horde';
  return rec.coopOutcome === 'won' ? `Survivors beat ${horde}` : `Overrun by ${horde}`;
}
