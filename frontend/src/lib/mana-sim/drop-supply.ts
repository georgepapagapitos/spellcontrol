/**
 * "Had you made your land drops for this card": the mana the lands drawn so
 * far could give it (`DropSupply` in `./cost.ts`), and the measure of one cost
 * against that. Split out of `./engine.ts` to keep it under the size ratchet.
 *
 * The deck page adds three readings (`ClassifyOptions.deckPage`), all absent
 * otherwise: restricted mana is counted per card (`./restricted.ts`), a land
 * whose colors need another land type (Verge, Tainted) needs that land among
 * the drops, and Gaea's Cradle needs its creature.
 */

import {
  canPayWithDrops,
  dropShort,
  dropShortMask,
  dropTotal,
  popcount,
  type DropSupply,
} from './cost';
import type { CostStat, HandFetch, LandPerm, SourcePerm } from './engine-helpers';
import { boardMet, isDropGate, landTypes, offMask } from './gates';
import { ANY_COLOR, type LandFace, type LandSearch, type ManaMask } from './types';

type Group = 'early' | 'flex' | 'today';

const GROUPS: readonly Group[] = ['early', 'flex', 'today'];

interface Gated {
  group: Group;
  index: number;
  locked: ManaMask;
  types: ManaMask;
  fresh: boolean;
}

/** One unit of restricted mana in the supply, and what it is to a card it can't pay for. */
interface Swap {
  group: Group | 'fixed';
  index: number;
  bit: number;
  /** 0 = nothing; -1 = the supply has to be built again for that card. */
  blocked: ManaMask;
}

/** Every restricted source usable: the supply each card's is made from. */
const EVERY = -1;

/** What the supply reads of the engine; fixed for a run. */
export interface SupplyContext {
  libCount: Int32Array;
  /** The deck holds a land whose color waits on which lands are dropped. */
  dropGates: boolean;
  /** The land a hand card reads as for the card being measured. */
  landFor: (id: number, profile: number) => LandFace | null;
  faceOf: (id: number) => LandFace;
  /** A card's bit as a restricted source; 0 for any other card. */
  bitOf: (id: number) => number;
  entersUntapped: (face: LandFace, self: number) => boolean;
  matchesOf: (search: LandSearch) => readonly number[];
  fetchReach: (search: LandSearch) => { all: ManaMask; now: ManaMask };
  targetMask: (id: number) => ManaMask;
}

/** The turn being measured. */
export interface SupplyTurn {
  turn: number;
  drops: number;
  /** The hand index where this turn's draw starts. */
  newFrom: number;
  hand: readonly number[];
  lands: readonly LandPerm[];
  sources: readonly SourcePerm[];
  treasures: number;
  /** In-play bits of the permanents down (`./gates.ts`). */
  inPlay: number;
}

export function createDropSupply(ctx: SupplyContext) {
  const drop: DropSupply = {
    fixed: [],
    early: [],
    flex: [],
    today: [],
    drops: 0,
    cap: undefined,
    memo: new Int32Array(64),
  };
  const gated: Gated[] = [];
  /** The land types of each re-choosable entry, side by side with `drop`'s groups. */
  const typesOf: Record<Group, ManaMask[]> = { early: [], flex: [], today: [] };
  /** Every color some gated entry is waiting on. */
  let lockedAll = 0;
  const swaps: Swap[] = [];
  const variant: DropSupply = {
    fixed: [],
    early: [],
    flex: [],
    today: [],
    drops: 0,
    cap: undefined,
    memo: new Int32Array(64),
  };
  /** The supply the next measure reads, and the profile `drop` itself was built for. */
  let current = drop;
  let builtFor = EVERY;
  /** Note the unit just put in `group` as restricted. */
  const swap = (group: Swap['group'], bit: number, blocked: ManaMask): void => {
    swaps.push({ group, index: drop[group].length - 1, bit, blocked });
  };
  /** Land types a land put in by a ramp spell already gives (not re-chosen). */
  let fixedTypes = 0;
  let landCount = 0;
  let inPlay = 0;

  /** Add one re-choosable land, noting a color that waits and what unlocks it. */
  const add = (group: Group, mask: ManaMask, face: LandFace | null, types: ManaMask): boolean => {
    const g = face?.gate;
    if (g) {
      if (!isDropGate(g)) {
        if (!boardMet(g, landCount + 1, inPlay)) mask = offMask(g);
      } else if (!(fixedTypes & g.types)) {
        const locked = mask & ~offMask(g);
        mask &= ~locked;
        lockedAll |= locked;
        gated.push({ group, index: drop[group].length, locked, types: g.types, fresh: g.fresh });
      }
      if (!mask) return false;
    }
    if (ctx.dropGates) typesOf[group].push(types);
    drop[group].push(mask);
    return true;
  };

  /** A restricted land's units as a card it can't pay for gets them; null = build again. */
  const blockedUnits = (id: number, full: LandFace): readonly ManaMask[] | null => {
    const base = ctx.landFor(id, 0) as LandFace;
    const g = base.gate;
    if (base.minLands !== full.minLands || (g && isDropGate(g))) return null;
    if (full.gate && isDropGate(full.gate)) return null;
    return g && !boardMet(g, landCount + 1, inPlay) ? g.off : base.units;
  };

  /**
   * The re-chosen-drops supply for this turn. `profile` is the restricted
   * sources the card being measured can use.
   */
  const build = (at: SupplyTurn, profile: number): void => {
    current = drop;
    builtFor = profile;
    swaps.length = 0;
    const { turn, drops, newFrom, lands, hand, sources } = at;
    landCount = lands.length;
    inPlay = at.inPlay;
    drop.fixed.length = 0;
    drop.early.length = 0;
    drop.flex.length = 0;
    drop.today.length = 0;
    drop.drops = drops;
    (drop.memo as Int32Array).fill(-1);
    if (ctx.dropGates) {
      gated.length = 0;
      lockedAll = 0;
      typesOf.early.length = 0;
      typesOf.flex.length = 0;
      typesOf.today.length = 0;
      fixedTypes = 0;
      for (const l of lands) if (!l.fromDrop) fixedTypes |= landTypes(ctx.faceOf(l.card));
    }
    for (const s of sources) {
      if (s.ready > turn || (s.needs && !(inPlay & s.needs))) continue;
      const units = s.bit && !(profile & s.bit) ? (s.alt as ManaMask[]) : s.units;
      const n = s.oneShot ? Math.min(s.left, units.length) : units.length;
      for (let k = 0; k < n; k++) {
        drop.fixed.push(s.oneShot ? units[0] : units[k]);
        if (profile === EVERY && s.bit) {
          const alt = s.alt as ManaMask[];
          swap('fixed', s.bit, (s.oneShot ? (k < alt.length ? alt[0] : 0) : alt[k]) ?? 0);
        }
      }
    }
    for (let k = 0; k < at.treasures; k++) drop.fixed.push(ANY_COLOR);
    for (const l of lands) {
      let f = ctx.faceOf(l.card);
      if (f.minLands > landCount + 1) continue;
      let units: readonly ManaMask[] = l.units;
      if (l.bit && !(profile & l.bit)) {
        f = ctx.landFor(l.card, profile) as LandFace;
        units = f.units;
      }
      const g = f.gate;
      if (g && !isDropGate(g) && !boardMet(g, landCount + 1, inPlay)) units = g.off;
      const bit = profile === EVERY ? (l.bit ?? 0) : 0;
      const other = bit ? blockedUnits(l.card, f) : null;
      const otherAt = (k: number): ManaMask => (other ? (other[k] ?? 0) : -1);
      if (!l.fromDrop) {
        if (l.ready <= turn)
          for (let k = 0; k < units.length; k++) {
            drop.fixed.push(units[k]);
            if (bit) swap('fixed', bit, otherAt(k));
          }
        continue;
      }
      // A multi-mana land already down keeps its extra mana whatever the order.
      for (let k = 1; k < units.length; k++) {
        drop.fixed.push(units[k]);
        if (bit) swap('fixed', bit, otherAt(k));
      }
      if (units.length === 0) continue;
      const group = ctx.entersUntapped(f, -1) ? 'flex' : 'early';
      if (add(group, units[0], f, landTypes(f)) && bit) swap(group, bit, otherAt(0));
    }
    const fetches: HandFetch[] = [];
    for (let h = 0; h < hand.length; h++) {
      const id = hand[h];
      const f = ctx.landFor(id, profile);
      if (!f || f.minLands > landCount + 1) continue;
      if (f.fetch) {
        // A fetch counts as one land of every color it can reach,
        // even as today's drop where only its untapped targets could serve
        // (a fetch into a tapped triome). Split the mask by use if it matters.
        const r = ctx.fetchReach(f.fetch);
        if (r.all)
          fetches.push({ mask: r.all, now: r.now !== 0, today: h >= newFrom, search: f.fetch });
        continue;
      }
      let all = 0;
      for (const u of f.units) all |= u;
      if (f.choice) all |= f.choice.fixed | f.choice.options;
      if (!all) continue;
      const now = !f.bounce && ctx.entersUntapped(f, id);
      if (h >= newFrom && !now) continue;
      const group = h >= newFrom ? 'today' : now ? 'flex' : 'early';
      const bit = profile === EVERY ? ctx.bitOf(id) : 0;
      if (add(group, all, f, landTypes(f)) && bit && ctx.landFor(id, 0) !== f) {
        const other = blockedUnits(id, f);
        swap(group, bit, other ? other.reduce((m, u) => m | u, 0) : -1);
      }
    }
    if (fetches.length > 1) capFetches(fetches);
    for (const x of fetches) {
      if (!x.mask) continue;
      let types = 0;
      if (ctx.dropGates)
        for (const t of ctx.matchesOf(x.search))
          if (ctx.libCount[t] > 0) types |= landTypes(ctx.faceOf(t));
      if (x.today) {
        if (x.now) add('today', x.mask, null, types);
      } else {
        add(x.now ? 'flex' : 'early', x.mask, null, types);
      }
    }
  };

  /**
   * Fetches in hand share one library: no color can be fetched by more of
   * them than there are cards left that make it. The color is stripped from
   * the fetches with the most alternatives first.
   */
  const capFetches = (list: HandFetch[]): void => {
    const targets = new Set<number>();
    for (const x of list)
      for (const t of ctx.matchesOf(x.search)) if (ctx.libCount[t] > 0) targets.add(t);
    for (let b = 0; b < 6; b++) {
      const bit = 1 << b;
      let supply = 0;
      for (const t of targets) if (ctx.targetMask(t) & bit) supply += ctx.libCount[t];
      const wanting = list.filter((x) => x.mask & bit);
      if (wanting.length <= supply) continue;
      wanting.sort((a, c) => popcount(c.mask) - popcount(a.mask));
      for (let k = 0; k < wanting.length - supply; k++) wanting[k].mask &= ~bit;
    }
  };

  /**
   * Set the supply to what a card of this profile can use: the one built with
   * every source, its restricted units swapped. Built again only where a swap
   * would move the lands a drop gate points at.
   */
  const select = (at: SupplyTurn, profile: number): void => {
    if (builtFor !== EVERY) build(at, EVERY);
    let changed = false;
    for (const s of swaps) {
      if (profile & s.bit) continue;
      if (s.blocked < 0 || (s.blocked === 0 && s.group !== 'fixed' && ctx.dropGates)) {
        build(at, profile);
        return;
      }
      changed = true;
    }
    current = changed ? variant : drop;
    if (!changed) return;
    variant.drops = drop.drops;
    variant.fixed = drop.fixed.slice();
    variant.early = drop.early.slice();
    variant.flex = drop.flex.slice();
    variant.today = drop.today.slice();
    (variant.memo as Int32Array).fill(-1);
    let emptied = false;
    for (const s of swaps)
      if (!(profile & s.bit)) {
        variant[s.group][s.index] = s.blocked;
        emptied ||= s.blocked === 0;
      }
    if (!emptied) return;
    variant.fixed = variant.fixed.filter(Boolean);
    variant.early = variant.early.filter(Boolean);
    variant.flex = variant.flex.filter(Boolean);
    variant.today = variant.today.filter(Boolean);
  };

  /** The supply with one land made a certain drop, so the rest are re-chosen around it. */
  const forcing = (
    group: Group,
    index: number,
    unlock: (forced: DropSupply) => void
  ): DropSupply => {
    const forced: DropSupply = {
      fixed: current.fixed.slice(),
      early: current.early.slice(),
      flex: current.flex.slice(),
      today: current.today.slice(),
      drops: group === 'early' ? current.drops - 1 : current.drops,
      cap: current.drops,
      memo: undefined,
    };
    unlock(forced);
    forced.fixed.push(forced[group][index]);
    forced[group].splice(index, 1);
    if (group === 'today') forced.today.length = 0;
    return forced;
  };

  /**
   * The cost paid with the waiting colors unlocked: by a land of a wanted type
   * among the drops, or by the land itself being this turn's drop.
   * ponytail: one unlock, so two gates wanting different land types at once
   * read low. Force a pair if a deck runs both kinds.
   */
  const payUnlocked = (cost: CostStat['cost']): boolean => {
    // No unlocked color can help a shortfall in colors nothing is waiting on.
    for (const c of cost.checks) if (!(c.mask & lockedAll) && dropShort(current, c)) return false;
    for (const group of GROUPS) {
      if (group === 'early' && current.drops === 0) continue;
      const types = typesOf[group];
      for (let index = 0; index < types.length; index++) {
        const type = types[index];
        if (!type || !gated.some((g) => g.types & type)) continue;
        const forced = forcing(group, index, (f) => {
          for (const g of gated)
            if (g.types & type && !(g.group === group && g.index === index))
              f[g.group][g.index] |= g.locked;
        });
        if (canPayWithDrops(cost, forced)) return true;
      }
    }
    return gated.some(
      (g) =>
        g.fresh &&
        g.group !== 'early' &&
        canPayWithDrops(
          cost,
          forcing(g.group, g.index, (f) => {
            f[g.group][g.index] |= g.locked;
          })
        )
    );
  };

  /** -1 = not enough mana, 0 = payable, else the types short (`dropShortMask`). */
  const evaluate = (cost: CostStat['cost']): number => {
    if (dropTotal(current) < cost.units) return -1;
    if (canPayWithDrops(cost, current) || (gated.length > 0 && payUnlocked(cost))) return 0;
    return dropShortMask(cost, current);
  };

  // What each distinct cost came to this turn: cards of one cost read alike
  // unless restricted mana drawn this game tells them apart.
  const answer: number[] = [];
  const askedOn: number[] = [];
  const askedAs: number[] = [];
  let now = 0;
  /** The profile the supply holds; only read once something was asked this turn. */
  let held = 0;
  let holds = false;

  /** Start a turn: nothing is built until a cost asks. */
  const reset = (): void => {
    now++;
    holds = false;
    builtFor = 0;
  };

  /** Count one cost in this game. `costId` is shared by the cards that cost the same. */
  const measure = (
    s: CostStat,
    costId: number,
    profile: number,
    at: SupplyTurn,
    onCurve: boolean
  ): void => {
    if (askedOn[costId] !== now || askedAs[costId] !== profile) {
      if (!holds || held !== profile) select(at, profile);
      holds = true;
      held = profile;
      askedOn[costId] = now;
      askedAs[costId] = profile;
      answer[costId] = evaluate(s.cost);
    }
    const short = answer[costId];
    if (short < 0) return;
    if (onCurve) {
      s.onEnough++;
      if (short === 0) s.on++;
      else for (let b = 0; b < 6; b++) if (short & (1 << b)) s.short[b]++;
    } else {
      s.nextEnough++;
      if (short === 0) s.next++;
    }
  };

  return { reset, measure };
}
