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

import { canPayWithDrops, dropShortMask, dropTotal, popcount, type DropSupply } from './cost';
import type { CostStat, HandFetch, LandPerm, SourcePerm } from './engine-helpers';
import { ANY_COLOR, type LandFace, type LandSearch, type ManaCard, type ManaMask } from './types';

type Group = 'early' | 'flex' | 'today';

interface Gated {
  group: Group;
  index: number;
  locked: ManaMask;
  types: ManaMask;
}

interface Enabler {
  group: Group;
  index: number;
  types: ManaMask;
}

/** The engine's live game state, read at build time. */
export interface SupplyState {
  cards: readonly ManaCard[];
  libCount: Int32Array;
  hand: () => readonly number[];
  lands: () => readonly LandPerm[];
  sources: () => readonly SourcePerm[];
  treasures: () => number;
  /** Card types of the permanents cast so far, as `KIND_BITS`. */
  kindsInPlay: () => number;
  /** The land a hand card reads as for the card being measured. */
  landFor: (id: number, profile: number) => LandFace | null;
  /** A card's bit as a restricted source; 0 for any other card. */
  bitOf: (id: number) => number;
  faceOf: (id: number) => LandFace;
  entersUntapped: (face: LandFace, self: number) => boolean;
  matchesOf: (search: LandSearch) => readonly number[];
  fetchReach: (search: LandSearch) => { all: ManaMask; now: ManaMask };
  targetMask: (id: number) => ManaMask;
}

/** A permanent's units as the card being measured (`profile`) can use them. */
const unitsFor = (
  p: { units: ManaMask[]; bit?: number; alt?: ManaMask[] },
  profile: number
): ManaMask[] => (p.bit && !(profile & p.bit) ? (p.alt as ManaMask[]) : p.units);

export function createDropSupply(state: SupplyState) {
  const drop: DropSupply = {
    fixed: [],
    early: [],
    flex: [],
    today: [],
    drops: 0,
    memo: new Int32Array(64),
  };
  const gated: Gated[] = [];
  const enablers: Enabler[] = [];
  /** Land types a land put in by a ramp spell already gives (not re-chosen). */
  let fixedTypes = 0;

  /** Add one re-choosable land, noting a locked color and what it unlocks. */
  const add = (group: Group, mask: ManaMask, face: LandFace | null, types: ManaMask): void => {
    const g = face?.gate;
    if (g && !(fixedTypes & g.types)) {
      gated.push({ group, index: drop[group].length, locked: g.locked, types: g.types });
      mask &= ~g.locked;
    }
    if (types) enablers.push({ group, index: drop[group].length, types });
    drop[group].push(mask);
  };

  /**
   * The re-chosen-drops supply for this turn. `newFrom` is the hand index where
   * this turn's draw starts; `profile` the restricted sources the card being
   * measured can use.
   */
  const build = (turn: number, drops: number, newFrom: number, profile: number): void => {
    const lands = state.lands();
    drop.fixed.length = 0;
    drop.early.length = 0;
    drop.flex.length = 0;
    drop.today.length = 0;
    drop.drops = drops;
    (drop.memo as Int32Array).fill(-1);
    gated.length = 0;
    enablers.length = 0;
    fixedTypes = 0;
    for (const l of lands) if (!l.fromDrop) fixedTypes |= state.faceOf(l.card).types;
    const idle = (f: LandFace): boolean =>
      f.needsKind !== undefined && !(state.kindsInPlay() & f.needsKind);
    for (const s of state.sources()) {
      if (s.ready > turn) continue;
      const units = unitsFor(s, profile);
      const n = s.oneShot ? Math.min(s.left, units.length) : units.length;
      for (let k = 0; k < n; k++) drop.fixed.push(s.oneShot ? units[0] : units[k]);
    }
    for (let k = 0; k < state.treasures(); k++) drop.fixed.push(ANY_COLOR);
    for (const l of lands) {
      const f = state.faceOf(l.card);
      if (f.minLands > lands.length + 1 || idle(f)) continue;
      const units = unitsFor(l, profile);
      if (!l.fromDrop) {
        if (l.ready <= turn) drop.fixed.push(...units);
        continue;
      }
      // A multi-mana land already down keeps its extra mana whatever the order.
      for (let k = 1; k < units.length; k++) drop.fixed.push(units[k]);
      if (units.length === 0) continue;
      add(state.entersUntapped(f, -1) ? 'flex' : 'early', units[0], f, f.types);
    }
    const fetches: HandFetch[] = [];
    const hand = state.hand();
    for (let h = 0; h < hand.length; h++) {
      const id = hand[h];
      const f = state.landFor(id, profile);
      if (!f || f.minLands > lands.length + 1 || idle(f)) continue;
      if (f.fetch) {
        // A fetch counts as one land of every color it can reach,
        // even as today's drop where only its untapped targets could serve
        // (a fetch into a tapped triome). Split the mask by use if it matters.
        const r = state.fetchReach(f.fetch);
        if (r.all)
          fetches.push({ mask: r.all, now: r.now !== 0, today: h >= newFrom, search: f.fetch });
        continue;
      }
      let all = 0;
      for (const u of f.units) all |= u;
      if (f.choice) all |= f.choice.fixed | f.choice.options;
      if (!all) continue;
      const now = !f.bounce && state.entersUntapped(f, id);
      if (h >= newFrom) {
        if (now) add('today', all, f, f.types);
      } else {
        add(now ? 'flex' : 'early', all, f, f.types);
      }
    }
    if (fetches.length > 1) capFetches(fetches);
    for (const x of fetches) {
      if (!x.mask) continue;
      let types = 0;
      for (const t of state.matchesOf(x.search))
        if (state.libCount[t] > 0) types |= state.faceOf(t).types;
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
      for (const t of state.matchesOf(x.search)) if (state.libCount[t] > 0) targets.add(t);
    for (let b = 0; b < 6; b++) {
      const bit = 1 << b;
      let supply = 0;
      for (const t of targets) if (state.targetMask(t) & bit) supply += state.libCount[t];
      const wanting = list.filter((x) => x.mask & bit);
      if (wanting.length <= supply) continue;
      wanting.sort((a, c) => popcount(c.mask) - popcount(a.mask));
      for (let k = 0; k < wanting.length - supply; k++) wanting[k].mask &= ~bit;
    }
  };

  /**
   * The cost paid with the locked colors unlocked: one land of a wanted type is
   * made one of the drops (the rest are re-chosen around it).
   * ponytail: one enabler, so two gates wanting different land types at once
   * read low. Force a pair if a deck runs both kinds.
   */
  const payWithEnabler = (cost: CostStat['cost']): boolean => {
    for (const e of enablers) {
      if (e.group === 'early' && drop.drops === 0) continue;
      if (!gated.some((g) => g.types & e.types)) continue;
      const forced: DropSupply = {
        fixed: drop.fixed.slice(),
        early: drop.early.slice(),
        flex: drop.flex.slice(),
        today: drop.today.slice(),
        drops: e.group === 'early' ? drop.drops - 1 : drop.drops,
        cap: drop.drops,
      };
      for (const g of gated)
        if (g.types & e.types && !(g.group === e.group && g.index === e.index))
          forced[g.group][g.index] |= g.locked;
      forced.fixed.push(forced[e.group][e.index]);
      forced[e.group].splice(e.index, 1);
      if (e.group === 'today') forced.today.length = 0;
      if (canPayWithDrops(cost, forced)) return true;
    }
    return false;
  };

  /** Count one cost in this game against the supply last built. */
  const measure = (s: CostStat, onCurve: boolean): void => {
    if (dropTotal(drop) < s.cost.units) return;
    const ok = canPayWithDrops(s.cost, drop) || (gated.length > 0 && payWithEnabler(s.cost));
    if (onCurve) {
      s.onEnough++;
      if (ok) s.on++;
      else {
        const short = dropShortMask(s.cost, drop);
        for (let b = 0; b < 6; b++) if (short & (1 << b)) s.short[b]++;
      }
    } else {
      s.nextEnough++;
      if (ok) s.next++;
    }
  };

  /**
   * The restricted sources drawn or in play. Costs whose profiles agree on
   * these share a supply, so a game without any builds it once, as before.
   */
  const present = (): number => {
    let bits = 0;
    for (const id of state.hand()) bits |= state.bitOf(id);
    for (const l of state.lands()) bits |= l.bit ?? 0;
    for (const s of state.sources()) bits |= s.bit ?? 0;
    return bits;
  };

  return { build, measure, present };
}
