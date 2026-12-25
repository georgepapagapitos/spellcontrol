/**
 * Small pure helpers of the game loop, split out of `./engine.ts` to keep that
 * file under the size ratchet.
 */

import { canPay, type PoolUnit } from './cost';
import type { OpenChoice } from './open-choice';
import type { LandFace, LandSearch, ManaCard, ManaCost, ManaFilter, ManaMask } from './types';

export const karstenBar = (mv: number): number => (89 + Math.min(7, Math.max(1, mv))) / 100;

export const unionOf = (units: readonly ManaMask[]): ManaMask => {
  let m = 0;
  for (const u of units) m |= u;
  return m;
};

/** Every mana type a land card could make once down, a choice left open. */
export const openMask = (face: LandFace): ManaMask =>
  unionOf(face.units) | (face.choice ? face.choice.fixed | face.choice.options : 0);

/** Every mana type a land can supply: what it taps for, what it can choose, what it can fetch. */
export function reachOf(face: LandFace): ManaMask {
  let m = unionOf(face.units);
  if (face.choice) m |= face.choice.fixed | face.choice.options;
  if (face.fetch) m |= face.fetch.types;
  return m;
}

/** Marks a pool unit spent before the pool is compacted. */
export const SPENT: PoolUnit = { mask: 0, spend: 0, source: -1 };

/** Lexicographic "a beats b" over equal-length number tuples. */
export function beats(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** A land on the battlefield. */
export interface LandPerm {
  card: number;
  units: ManaMask[];
  /** First turn it can tap. */
  ready: number;
  /** Played as a land drop (a fetch's land counts); false = put in by a ramp spell. */
  fromDrop: boolean;
  /** Deck page: fetched by a fetch that entered tapped, so only an earlier drop. */
  late?: boolean;
  /** Restricted mana: the source's bit. */
  bit?: number;
  /** Deck page: the colors it could still be, and the choice not yet settled. */
  wide?: ManaMask;
  open?: OpenChoice;
}

/** A rock, dork or other nonland mana permanent. */
export interface SourcePerm {
  units: ManaMask[];
  ready: number;
  oneShot: boolean;
  /** One-shot units not yet spent. */
  left: number;
  /** Restricted mana: the source's bit and the units any other card gets. */
  bit?: number;
  alt?: ManaMask[];
  /** In-play bits its mana waits for (`./gates.ts`). */
  needs?: number;
  /** Deck page: a color named as it entered, as on `LandPerm`. */
  wide?: ManaMask;
  open?: OpenChoice;
  filter?: ManaFilter;
}

/** A fetch in hand, for the re-chosen-drops supply. */
export interface HandFetch {
  mask: ManaMask;
  /** Could be today's drop with an untapped target. */
  now: boolean;
  /** Drawn this turn. */
  today: boolean;
  search: LandSearch;
}

export interface CostStat {
  cost: ManaCost;
  onTurn: number;
  on: number;
  onEnough: number;
  next: number;
  nextEnough: number;
  short: Float64Array;
}

/** Where the lowest `value` sits, `except` skipped; -1 when none is finite. */
export function lowestIndex<T>(
  items: readonly T[],
  except: number,
  value: (item: T) => number
): number {
  let at = -1;
  let low = Infinity;
  items.forEach((item, i) => {
    if (i === except) return;
    const v = value(item);
    if (v < low) {
      low = v;
      at = i;
    }
  });
  return at;
}

/** Karsten's 2022 keep rule for Commander: `lands` of `size` cards kept after bottoming. */
export function karstenKeeps(lands: number, size: number, free: boolean): boolean {
  if (size >= 7) return free ? lands >= 3 && lands <= 5 : lands >= 2 && lands <= 5;
  return lands >= 2 && lands <= 4;
}

/** London bottoming, Karsten's way: aim near three lands, priciest spells and least-needed lands first. */
export function bottomCards(
  seven: number[],
  n: number,
  cards: readonly ManaCard[],
  isPiece: (id: number) => boolean,
  landValue: (id: number) => number
): { kept: number[]; bottomed: number[] } {
  if (n <= 0) return { kept: seven, bottomed: [] };
  const spells = seven.filter((id) => !cards[id].sim.isLand);
  const landIds = seven.filter((id) => cards[id].sim.isLand);
  const targetSpells = seven.length - n >= 5 ? 2 : 1;
  let spellsOut = Math.min(n, Math.max(0, spells.length - targetSpells));
  let landsOut = n - spellsOut;
  if (landsOut > landIds.length) {
    spellsOut += landsOut - landIds.length;
    landsOut = landIds.length;
  }
  spells.sort(
    (a, b) =>
      Number(isPiece(a)) - Number(isPiece(b)) ||
      Number(cards[a].sim.role === 'ramp') - Number(cards[b].sim.role === 'ramp') ||
      cards[b].sim.cmc - cards[a].sim.cmc
  );
  landIds.sort((a, b) => landValue(a) - landValue(b));
  const bottomed = [...spells.slice(0, spellsOut), ...landIds.slice(0, landsOut)];
  const kept = seven.slice();
  for (const id of bottomed) kept.splice(kept.indexOf(id), 1);
  return { kept, bottomed };
}

/**
 * Biggest mana value castable now from hand or command zone with `extra` on top
 * of `base`. Memoized per land-drop phase for zero- and one-unit extras (every
 * fetch target and most land candidates), which is where it is hot.
 */
export function createCastNow(
  cards: readonly ManaCard[],
  commanders: readonly ManaCard[],
  now: {
    hand: () => readonly number[];
    cmdCast: () => readonly boolean[];
    base: () => readonly ManaMask[];
    phase: () => number;
  }
): (extra: readonly ManaMask[]) => number {
  // Slot 64 is "no extra unit"; a slot is valid while its stamp is the phase's.
  const value = new Int32Array(65);
  const stamp = new Int32Array(65);
  const uncached = (extra: readonly ManaMask[]): number => {
    let best = -1;
    const base = now.base();
    for (const id of now.hand()) {
      const c = cards[id];
      if (!c.cost || c.landCard || c.cost.mv <= best) continue;
      if (canPay(c.cost, base, extra)) best = c.cost.mv;
    }
    const cast = now.cmdCast();
    for (let i = 0; i < commanders.length; i++) {
      const cost = commanders[i].cost;
      if (cast[i] || !cost || cost.mv <= best) continue;
      if (canPay(cost, base, extra)) best = cost.mv;
    }
    return best;
  };
  return (extra) => {
    if (extra.length > 1) return uncached(extra);
    const key = extra.length === 0 ? 64 : extra[0];
    const phase = now.phase();
    if (stamp[key] !== phase) {
      value[key] = uncached(extra);
      stamp[key] = phase;
    }
    return value[key];
  };
}

/** `order` with one copy of each id in `ids` taken out, the rest in their order. */
export function withoutOne(order: readonly number[], ids: readonly number[]): number[] {
  const rest = order.slice();
  for (const id of ids) {
    const at = rest.indexOf(id);
    if (at >= 0) rest.splice(at, 1);
  }
  return rest;
}

/**
 * Take one copy of `id` out of `order[from..]`, chosen by `roll` (0 to 1) and
 * not by where it sits. Removing the FIRST copy, the one about to be drawn,
 * made a searched-for basic all but vanish from the next draws. A random copy
 * leaves the rest uniformly ordered, which is what the search's shuffle does.
 */
export function takeCopy(order: number[], from: number, id: number, roll: number): void {
  const at: number[] = [];
  for (let i = order.indexOf(id, from); i >= 0; i = order.indexOf(id, i + 1)) at.push(i);
  order.splice(at[Math.floor(roll * at.length)], 1);
}

/** A fresh counter for one cost measured on one turn. */
export function newCostStat(cost: ManaCost, onTurn: number): CostStat {
  return {
    cost,
    onTurn,
    on: 0,
    onEnough: 0,
    next: 0,
    nextEnough: 0,
    short: new Float64Array(6),
  };
}

/** Mana spent over mana available, per turn and per game (Ertai's "mana curve" of a deck). */
export interface Utilization {
  /** Games measured. */
  games: number;
  /** Turns 1 through this are counted. */
  turns: number;
  /** Mean over games of (mana spent ÷ mana available) across those turns. */
  mean: number;
  /** The median game. */
  median: number;
  /** The 10th-percentile game: the unlucky tenth. */
  p10: number;
}

/**
 * Per-turn and per-game mana bookkeeping for the castability run. A turn's
 * "available" is the pool after the land drop plus every unit a ramp spell
 * cast that turn added; "spent" is the units paid for spells.
 */
export class ManaTally {
  readonly spent: Float64Array;
  readonly available: Float64Array;
  private readonly ratios: number[] = [];
  private gameSpent = 0;
  private gameAvail = 0;

  constructor(
    maxTurn: number,
    private readonly turns: number
  ) {
    this.spent = new Float64Array(maxTurn + 1);
    this.available = new Float64Array(maxTurn + 1);
  }

  turn(turn: number, available: number, spent: number): void {
    this.spent[turn] += spent;
    this.available[turn] += available;
    if (turn <= this.turns) {
      this.gameSpent += spent;
      this.gameAvail += available;
    }
  }

  endGame(): void {
    this.ratios.push(this.gameAvail > 0 ? this.gameSpent / this.gameAvail : 0);
    this.gameSpent = 0;
    this.gameAvail = 0;
  }

  utilization(): Utilization {
    const sorted = [...this.ratios].sort((a, b) => a - b);
    const n = sorted.length;
    const at = (q: number): number => sorted[Math.min(n - 1, Math.floor(n * q))];
    return {
      games: n,
      turns: this.turns,
      mean: sorted.reduce((a, b) => a + b, 0) / n,
      median: at(0.5),
      p10: at(0.1),
    };
  }
}
