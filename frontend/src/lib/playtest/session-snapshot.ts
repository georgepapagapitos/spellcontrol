/**
 * Device-local playtest session persistence (E137). A page refresh, back-swipe,
 * or app switch used to lose the whole in-progress game — this snapshots the
 * session to `localStorage` so `/decks/:id/playtest` can offer a resume.
 *
 * Deliberately NOT the sync path: this is scratch/ephemeral play state, not
 * synced user data, so it never touches IndexedDB or the mutation queue (see
 * `project_offline_vs_sync_caches`). One key per deck, pruned to the most
 * recently-played `MAX_DECKS` decks so a long play history doesn't leak
 * localStorage forever.
 *
 * The reducer's `past` undo stack (up to 50 full snapshots) is deliberately
 * excluded — too big to persist every debounce tick. Undo history not
 * surviving a reload/resume is an accepted tradeoff.
 */

import { playtestLifeConfig } from './life-config';
import type { BattlefieldCard, PlaytestCard, PlaytestState } from './types';
import type { GameLogEntry } from './game-log';
import {
  RESISTANCE_LEVELS,
  type ResistanceLevel,
  type ResistanceOptions,
  type ResistanceState,
} from '@/playtest/lib/resistance';
import type { Deck } from '@/store/decks';
import type { SoloHordeState } from '@/playtest/lib/horde-solo';
import { warnSaveFailed } from '@/lib/util/save-warning';

/** Mirrors `PlaytestPhase` in `@/playtest/store` (kept local to avoid a cycle). */
export type PlaytestSnapshotPhase = 'opening' | 'mulligan-bottom' | 'playing';

export interface PlaytestSnapshot {
  /** `${deck.updatedAt}:${deck.cards.length}` — invalidates the snapshot if the deck changed since. */
  fingerprint: string;
  savedAt: number;
  phase: PlaytestSnapshotPhase;
  mulliganCount: number;
  /** E142: difficulty level. A snapshot saved before this field existed carries a
   *  legacy `resistance: boolean` instead — see `normalizeResistanceLevel`. */
  resistanceLevel: ResistanceLevel;
  resistanceState: ResistanceState | null;
  /** E533: the player's timing and answer choices. Optional on the wire: a
   *  snapshot saved before it resumes on `LEGACY_RESISTANCE_OPTIONS` (the
   *  store's `hydrate` does the normalizing, field by field). */
  resistanceOptions?: ResistanceOptions;
  /** Reducer state minus `past` (the undo stack — too big, not persisted). */
  state: Omit<PlaytestState, 'past'>;
  /** Event journal (E140). Optional on the wire — a snapshot saved before this
   *  field existed loads with an empty log rather than failing validation. */
  gameLog: GameLogEntry[];
  /** Solo Horde (E387 PR 5). Optional on the wire — a snapshot saved before
   *  this field existed loads with no horde rather than failing validation,
   *  and a present-but-malformed one is dropped the same way (see
   *  `sanitizeHorde`) rather than failing the whole snapshot. */
  horde?: SoloHordeState | null;
  /** The online game this board sat at, if any. A save from another game at the
   *  table (the one before a rematch) is not offered back. */
  tableGameId?: string;
}

const KEY_PREFIX = 'spellcontrol:playtest:';
const INDEX_KEY = 'spellcontrol:playtest:index';
const MAX_DECKS = 3;

export function fingerprintDeck(deck: Pick<Deck, 'updatedAt' | 'cards'>): string {
  return `${deck.updatedAt}:${deck.cards.length}`;
}

/** Simple, honest "is this game worth offering to resume" check: past the
 *  opening hand, or a turn has passed, or something is already in play. */
export function isResumeWorthy(snapshot: Pick<PlaytestSnapshot, 'phase' | 'state'>): boolean {
  return (
    snapshot.phase !== 'opening' || snapshot.state.turn > 1 || snapshot.state.battlefield.length > 0
  );
}

function isValidSnapshot(v: unknown): v is PlaytestSnapshot {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  if (
    typeof s.fingerprint !== 'string' ||
    typeof s.savedAt !== 'number' ||
    typeof s.phase !== 'string' ||
    typeof s.mulliganCount !== 'number' ||
    !s.state ||
    typeof s.state !== 'object'
  ) {
    return false;
  }
  const state = s.state as Record<string, unknown>;
  if (
    typeof state.turn !== 'number' ||
    typeof state.rngSeed !== 'number' ||
    !Array.isArray(state.battlefield) ||
    !state.zones ||
    typeof state.zones !== 'object'
  ) {
    return false;
  }
  // Life fields (E138) are optional here — an OLDER snapshot predates them
  // entirely and gets backfilled by `migrateSnapshotState` below. But if
  // present at all, they must be well-formed (a half-corrupt shape is
  // rejected outright rather than fed to the reducer).
  if (state.life !== undefined && typeof state.life !== 'number') return false;
  // Designation fields are optional the same way — an older snapshot predates
  // them and gets backfilled to `false` in `usePlaytestStore.hydrate`.
  if (state.monarch !== undefined && typeof state.monarch !== 'boolean') return false;
  if (state.initiative !== undefined && typeof state.initiative !== 'boolean') return false;
  if (state.citysBlessing !== undefined && typeof state.citysBlessing !== 'boolean') return false;
  // Player counters are optional-by-design (absent === no counters), so an
  // older snapshot needs no backfill at all — but a present-and-malformed bag
  // is rejected rather than handed to the reducer, same as the fields above.
  if (
    state.playerCounters !== undefined &&
    (typeof state.playerCounters !== 'object' ||
      state.playerCounters === null ||
      Array.isArray(state.playerCounters))
  ) {
    return false;
  }
  return true;
}

/** A snapshot saved before battlefield coordinates became 0..1
 *  fractions (see BattlefieldCard.x/y) stored raw pixels with no fixed
 *  container size recorded alongside them, so the original box can't be
 *  recovered exactly. Assumes the same ~800×540 "reasonable default"
 *  battlefield box `auto-place.ts`'s `FALLBACK_RECT` falls back to when it
 *  can't measure the real one — close enough for a one-time resume, and a
 *  wrong assumption just clamps a card to an edge rather than corrupting
 *  anything. Ceiling: this is a single fixed guess, not per-device; upgrade
 *  path is dropping it entirely once no pre-fraction snapshot can still be
 *  sitting in a user's localStorage (this only ever fires once per legacy
 *  snapshot — it re-saves in fraction space immediately after). */
const LEGACY_BATTLEFIELD_W = 800;
const LEGACY_BATTLEFIELD_H = 540;

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

/** A pre-fraction snapshot's x/y were unclamped pixels — any value outside
 *  [0, 1] can only be that older shape, since every fraction-space writer
 *  (the reducer) has clamped to [0, 1] from day one of this format. */
function isLegacyPixelCoord(b: BattlefieldCard): boolean {
  return b.x < 0 || b.x > 1 || b.y < 0 || b.y > 1;
}

function migrateBattlefieldCoords(battlefield: BattlefieldCard[]): BattlefieldCard[] {
  if (!battlefield.some(isLegacyPixelCoord)) return battlefield;
  return battlefield.map((b) => ({
    ...b,
    x: clamp01(b.x / LEGACY_BATTLEFIELD_W),
    y: clamp01(b.y / LEGACY_BATTLEFIELD_H),
  }));
}

/**
 * Backfills fields older snapshot shapes predate: pre-fraction battlefield
 * pixel coordinates (see `migrateBattlefieldCoords`), and the life/opponents
 * fields (E138), using the same format-aware defaults a fresh game would get.
 * Both checks are no-ops on an already-current snapshot (the common case).
 * Never throws — worst case a snapshot that's missing `deck` context falls
 * back to the generic 1v1/20-life config.
 */
/**
 * `PlaytestCard.manaCost` (the hand fan's cost badge) postdates most saved
 * sessions, so a resumed game showed the bare mana value where a fresh deal
 * shows the real pips. The deck still knows every card's cost; fill the gap
 * by name on resume and leave cards that already carry one alone. Pure.
 */
export function backfillManaCost<S extends Pick<PlaytestState, 'zones' | 'battlefield'>>(
  state: S,
  deck: Pick<Deck, 'cards' | 'commander' | 'partnerCommander'> | undefined
): S {
  if (!deck) return state;
  const costs = new Map<string, string>();
  for (const slot of deck.cards) {
    if (slot.card.mana_cost) costs.set(slot.card.name, slot.card.mana_cost);
  }
  for (const c of [deck.commander, deck.partnerCommander]) {
    if (c?.mana_cost) costs.set(c.name, c.mana_cost);
  }
  if (costs.size === 0) return state;
  const fill = (card: PlaytestCard): PlaytestCard => {
    if (card.manaCost !== undefined) return card;
    const cost = costs.get(card.name);
    return cost === undefined ? card : { ...card, manaCost: cost };
  };
  const zones = Object.fromEntries(
    Object.entries(state.zones).map(([zone, cards]) => [zone, cards.map(fill)])
  ) as S['zones'];
  const battlefield = state.battlefield.map((bf) => {
    const card = fill(bf.card);
    return card === bf.card ? bf : { ...bf, card };
  });
  return { ...state, zones, battlefield };
}

export function migrateSnapshotState(
  state: Omit<PlaytestState, 'past'>,
  deck: Pick<Deck, 'format'> | undefined
): Omit<PlaytestState, 'past'> {
  const battlefield = migrateBattlefieldCoords(state.battlefield);
  let withCoords = battlefield === state.battlefield ? state : { ...state, battlefield };
  // The sideboard zone postdates most saved games. A resumed one gets an empty
  // sideboard rather than a crash; the next fresh deal brings the deck's.
  if (!withCoords.zones.sideboard) {
    withCoords = { ...withCoords, zones: { ...withCoords.zones, sideboard: [] } };
  }
  if (typeof withCoords.life === 'number') return withCoords;
  const cfg = playtestLifeConfig(deck?.format);
  return { ...withCoords, life: cfg.life, startingLife: cfg.life };
}

/**
 * E142: a snapshot saved before difficulty presets shipped carries a legacy
 * `resistance: boolean` instead of `resistanceLevel`. Maps `true` → the old
 * always-on behavior (`'standard'`, byte-identical to the removed constants)
 * and `false`/absent → `'off'`. A snapshot that already has a valid
 * `resistanceLevel` passes through unchanged.
 */
function normalizeResistanceLevel(v: unknown): ResistanceLevel {
  const raw = v as { resistanceLevel?: unknown; resistance?: unknown };
  if (RESISTANCE_LEVELS.includes(raw.resistanceLevel as ResistanceLevel)) {
    return raw.resistanceLevel as ResistanceLevel;
  }
  return raw.resistance === true ? 'standard' : 'off';
}

/** A present-but-malformed horde (no `board`, or a board with no `zones`)
 *  is dropped rather than failing the whole snapshot — the rest of the game
 *  is still worth resuming. Anything else (including absent) passes through
 *  unchanged; `usePlaytestStore.hydrate` is what actually restores it. */
function sanitizeHorde(v: unknown): SoloHordeState | null {
  if (!v || typeof v !== 'object') return null;
  const board = (v as { board?: unknown }).board;
  if (!board || typeof board !== 'object') return null;
  const zones = (board as { zones?: unknown }).zones;
  if (!zones || typeof zones !== 'object') return null;
  const horde = v as SoloHordeState;
  // The horde's board keeps no undo stack; saves from before that carry up to 50.
  return horde.board.past?.length ? { ...horde, board: { ...horde.board, past: [] } } : horde;
}

function readIndex(): string[] {
  try {
    const raw = localStorage.getItem(INDEX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function savePlaytestSnapshot(deckId: string, snapshot: PlaytestSnapshot): void {
  try {
    localStorage.setItem(KEY_PREFIX + deckId, JSON.stringify(snapshot));
  } catch {
    warnSaveFailed();
    return;
  }
  const ids = [deckId, ...readIndex().filter((id) => id !== deckId)];
  for (const stale of ids.slice(MAX_DECKS)) {
    try {
      localStorage.removeItem(KEY_PREFIX + stale);
    } catch {
      /* ignore */
    }
  }
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(ids.slice(0, MAX_DECKS)));
  } catch {
    /* ignore */
  }
}

/** Loads a snapshot for `deckId` if it exists, is well-formed, and matches
 *  `fingerprint`. Any corruption or staleness silently discards it. */
export function loadPlaytestSnapshot(deckId: string, fingerprint: string): PlaytestSnapshot | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY_PREFIX + deckId);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isValidSnapshot(parsed) || parsed.fingerprint !== fingerprint) {
      clearPlaytestSnapshot(deckId);
      return null;
    }
    // Snapshots saved before E140 have no `gameLog` — load them with an empty one.
    // Snapshots saved before E142 have `resistance: boolean` instead of a level.
    // Snapshots saved before E387 PR 5 have no `horde` at all.
    const snapshot = {
      ...parsed,
      gameLog: Array.isArray(parsed.gameLog) ? parsed.gameLog : [],
      resistanceLevel: normalizeResistanceLevel(parsed),
      horde: sanitizeHorde(parsed.horde),
    };
    // Shrink an oversized save as soon as it is read: it may be what is
    // keeping every other write on this device from fitting.
    if ((parsed.horde as SoloHordeState | null | undefined)?.board?.past?.length) {
      savePlaytestSnapshot(deckId, snapshot);
    }
    return snapshot;
  } catch {
    clearPlaytestSnapshot(deckId);
    return null;
  }
}

export function clearPlaytestSnapshot(deckId: string): void {
  try {
    localStorage.removeItem(KEY_PREFIX + deckId);
  } catch {
    /* ignore */
  }
}
