/**
 * "Had you made your land drops for this card": the mana the lands drawn so
 * far could give it (`DropSupply` in `./cost.ts`), and the measure of one cost
 * against that. Split out of `./engine.ts` to keep it under the size ratchet.
 *
 * The deck page adds three readings (`ClassifyOptions.deckPage`), all absent
 * otherwise: restricted mana is counted per card (`./restricted.ts`), a land
 * whose colors need another land type (Verge, Tainted) needs that land among
 * the drops, and Gaea's Cradle needs its creature. A color chosen as a land
 * came down is chosen for the card being measured (`./open-choice.ts`), a
 * free mana artifact in hand is a source, a filter trades another source's
 * mana for its own, and The World Tree colors every land.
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
import {
  boardMet,
  isDropGate,
  landTypes,
  LEGEND_IN_PLAY,
  LEGEND_COLORS_AT,
  legendMask,
  metInPlay,
  offMask,
} from './gates';
import { createFilteredSupply } from './filter-supply';
import { chosenFor, type OpenChoice } from './open-choice';
import {
  ANY_COLOR,
  type LandFace,
  type LandSearch,
  type ManaFilter,
  type ManaMask,
  type RampEffect,
} from './types';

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

/** A unit in the supply whose color is settled per cost. */
interface Open {
  group: Group | 'fixed';
  index: number;
  open: OpenChoice;
}

/** A filter's place in the supply (a Signet, a filter land, Great Hall of the Citadel). */
interface Filtered {
  group: Group | 'fixed';
  index: number;
  bit: number;
  filter: ManaFilter;
}

/** Filters worked for one cost, at most. */
const FILTER_DEPTH = 2;

/** Every restricted source usable: the supply each card's is made from. */
const EVERY = -1;

/** What the supply reads of the engine; fixed for a run. */
export interface SupplyContext {
  libCount: Int32Array;
  /** `ManaSimOptions.deckPage`: a bounce land already down cost its drop. */
  deckPage: boolean;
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
  /** The mana a card in hand makes once cast (read for a free mana artifact). */
  rockOf: ((id: number) => RampEffect | null) | null;
  /** The deck holds The World Tree. */
  tree: boolean;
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
  const opens: Open[] = [];
  /** The places being settled for one cost, and what they held. */
  const changed: Open[] = [];
  const heldMasks: ManaMask[] = [];
  /** Karoos drawn before this turn, down or in hand (deck page). */
  const inHand: Array<readonly ManaMask[]> = [];
  const filtered: Filtered[] = [];
  const filtering = createFilteredSupply();
  /** Every land's colors once The World Tree has its six lands; 0 without it. */
  let tree = 0;
  /** A variant that dropped units: the places in `opens` and `filtered` no longer hold. */
  let shifted = false;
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
    if (g && !tree) {
      if (!isDropGate(g)) {
        mask = boardMet(g, landCount + 1, inPlay) ? legendMask(g, mask, inPlay) : offMask(g);
      } else if (!(fixedTypes & g.types) && !metInPlay(g, inPlay)) {
        const locked = mask & ~offMask(g);
        mask &= ~locked;
        lockedAll |= locked;
        gated.push({ group, index: drop[group].length, locked, types: g.types, fresh: g.fresh });
      }
      if (!mask) return false;
    }
    if (ctx.dropGates) typesOf[group].push(types);
    const filter = face?.filter;
    drop[group].push((filter ? filter.alone : mask) | tree);
    if (filter) {
      drop.blanks = true;
      filtered.push({ group, index: drop[group].length - 1, bit: 0, filter });
    }
    return true;
  };

  /** Whether a land of a type to send back is down, held or fetchable from the hand. */
  const canSendBack = (at: SupplyTurn, profile: number, types: ManaMask): boolean => {
    for (const l of at.lands) if (ctx.faceOf(l.card).types & types) return true;
    for (let h = 0; h < at.newFrom; h++) {
      const f = ctx.landFor(at.hand[h], profile);
      if (!f) continue;
      if (f.types & types) return true;
      if (f.fetch)
        for (const t of ctx.matchesOf(f.fetch))
          if (ctx.libCount[t] > 0 && ctx.faceOf(t).types & types) return true;
    }
    return false;
  };

  /** A source's mana as the legends in play color it (Mox Amber). */
  const sourceMask = (mask: ManaMask, needs: number | undefined): ManaMask =>
    needs && needs & LEGEND_IN_PLAY ? mask & (inPlay >> LEGEND_COLORS_AT) & 31 : mask;

  /** A restricted land's units as a card it can't pay for gets them; null = build again. */
  const blockedUnits = (id: number, full: LandFace): readonly ManaMask[] | null => {
    const base = ctx.landFor(id, 0) as LandFace;
    const g = base.gate;
    if (base.minLands !== full.minLands || (g && isDropGate(g))) return null;
    if (full.gate && isDropGate(full.gate)) return null;
    if (g && !boardMet(g, landCount + 1, inPlay)) return g.off;
    return g?.legend ? base.units.map((u) => legendMask(g, u, inPlay)) : base.units;
  };

  /**
   * The re-chosen-drops supply for this turn. `profile` is the restricted
   * sources the card being measured can use.
   */
  const build = (at: SupplyTurn, profile: number): void => {
    current = drop;
    builtFor = profile;
    shifted = false;
    swaps.length = 0;
    const { turn, drops, newFrom, lands, hand, sources } = at;
    landCount = lands.length;
    inPlay = at.inPlay;
    drop.fixed.length = 0;
    drop.early.length = 0;
    drop.flex.length = 0;
    drop.today.length = 0;
    drop.drops = drops;
    drop.cap = undefined;
    drop.blanks = false;
    (drop.memo as Int32Array).fill(-1);
    opens.length = 0;
    filtered.length = 0;
    inHand.length = 0;
    tree = 0;
    if (ctx.tree && landCount + 1 >= 6) {
      for (const l of lands) if (ctx.faceOf(l.card).gate?.tree) tree = ctx.faceOf(l.card).units[0];
      for (let h = 0; h < newFrom; h++) {
        const f = ctx.landFor(hand[h], profile);
        if (f?.gate?.tree) tree = f.units[0];
      }
    }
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
      let units = s.bit && !(profile & s.bit) ? (s.alt as ManaMask[]) : s.units;
      if (s.wide !== undefined) units = [s.wide];
      const n = s.oneShot ? Math.min(s.left, units.length) : units.length;
      for (let k = 0; k < n; k++) {
        let mask = sourceMask(s.oneShot ? units[0] : units[k], s.needs);
        if (s.filter && k === 0) {
          drop.blanks = true;
          filtered.push({ group: 'fixed', index: drop.fixed.length, bit: 0, filter: s.filter });
          mask = s.filter.alone;
        } else if (!mask) continue;
        if (s.open) opens.push({ group: 'fixed', index: drop.fixed.length, open: s.open });
        drop.fixed.push(mask);
        if (profile === EVERY && s.bit) {
          const alt = s.alt as ManaMask[];
          swap('fixed', s.bit, (s.oneShot ? (k < alt.length ? alt[0] : 0) : alt[k]) ?? 0);
        }
      }
    }
    for (let k = 0; k < at.treasures; k++) drop.fixed.push(ANY_COLOR);
    // A mana artifact that costs nothing is cast from hand as it is needed.
    for (let h = 0; ctx.rockOf && h < hand.length; h++) {
      const r = ctx.rockOf(hand[h]);
      if (r?.kind !== 'source' || !r.fromHand || (r.needs && !(inPlay & r.needs))) continue;
      for (const u of r.units) {
        const mask = sourceMask(u, r.needs);
        if (mask) drop.fixed.push(mask);
      }
    }
    for (const l of lands) {
      let f = ctx.faceOf(l.card);
      if (f.minLands > landCount + 1) continue;
      let units: readonly ManaMask[] = l.wide !== undefined ? [l.wide] : l.units;
      if (l.bit && !(profile & l.bit)) {
        f = ctx.landFor(l.card, profile) as LandFace;
        units = f.units;
      }
      const g = f.gate;
      if (g && !isDropGate(g) && !tree) {
        if (!boardMet(g, landCount + 1, inPlay)) units = g.off;
        else if (g.legend) units = units.map((u) => legendMask(g, u, inPlay));
      }
      const bit = profile === EVERY ? (l.bit ?? 0) : 0;
      const other = bit ? blockedUnits(l.card, f) : null;
      const otherAt = (k: number): ManaMask => (other ? (other[k] ?? 0) : -1);
      // A Karoo down or in hand is one choice among the drops (`withKaroo`).
      if (ctx.deckPage && f.bounce && l.fromDrop) {
        inHand.push(l.units);
        continue;
      }
      if (!l.fromDrop) {
        if (l.ready <= turn)
          for (let k = 0; k < units.length; k++) {
            if (l.open && k === 0)
              opens.push({ group: 'fixed', index: drop.fixed.length, open: l.open });
            if (f.filter && k === 0) {
              drop.blanks = true;
              filtered.push({ group: 'fixed', index: drop.fixed.length, bit: 0, filter: f.filter });
            }
            drop.fixed.push((f.filter && k === 0 ? f.filter.alone : units[k]) | tree);
            if (bit) swap('fixed', bit, otherAt(k));
          }
        continue;
      }
      // A multi-mana land already down keeps its extra mana whatever the order.
      for (let k = 1; k < units.length; k++) {
        drop.fixed.push(units[k] | tree);
        if (bit) swap('fixed', bit, otherAt(k));
      }
      if (units.length === 0 && !f.filter) continue;
      const group = !l.late && ctx.entersUntapped(f, -1) ? 'flex' : 'early';
      if (!add(group, units[0] ?? 0, f, landTypes(f))) continue;
      if (l.open) opens.push({ group, index: drop[group].length - 1, open: l.open });
      if (bit) swap(group, bit, otherAt(0));
    }
    const fetches: HandFetch[] = [];
    for (let h = 0; h < hand.length; h++) {
      const id = hand[h];
      const f = ctx.landFor(id, profile);
      if (!f || f.minLands > landCount + 1) continue;
      if (ctx.deckPage && f.bounce) {
        if (h < newFrom && (!f.returns || canSendBack(at, profile, f.returns)))
          inHand.push(f.units);
        continue;
      }
      if (f.fetch) {
        // A fetch counts as one land of every color it can reach,
        // even as today's drop where only its untapped targets could serve
        // (a fetch into a tapped triome). Split the mask by use if it matters.
        const r = ctx.fetchReach(f.fetch);
        if (r.all) {
          // A fetch that enters tapped can't be cracked the turn it lands.
          const late = ctx.deckPage && f.entry.kind === 'tapped';
          fetches.push({
            mask: r.all,
            now: !late && r.now !== 0,
            today: h >= newFrom,
            search: f.fetch,
          });
        }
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
        for (const p of filtered)
          if (p.group === group && p.index === drop[group].length - 1) p.bit = bit;
        const other = blockedUnits(id, f);
        swap(group, bit, other ? other.reduce((m, u) => m | u, 0) : -1);
      }
    }
    if (inHand.length > 1) inHand.sort((a, b) => a.join().localeCompare(b.join()));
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
    shifted = false;
    if (!changed) return;
    variant.drops = drop.drops;
    variant.cap = drop.cap;
    variant.blanks = drop.blanks;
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
    shifted = true;
    variant.fixed = variant.fixed.filter(Boolean);
    variant.early = variant.early.filter(Boolean);
    variant.flex = variant.flex.filter(Boolean);
    variant.today = variant.today.filter(Boolean);
  };

  /** `from` with one land made a certain drop, so the rest are re-chosen around it. */
  const forcing = (
    group: Group,
    index: number,
    unlock: (forced: DropSupply) => void,
    from: DropSupply = current
  ): DropSupply => {
    const forced: DropSupply = {
      fixed: from.fixed.slice(),
      early: from.early.slice(),
      flex: from.flex.slice(),
      today: from.today.slice(),
      drops: group === 'early' ? from.drops - 1 : from.drops,
      cap: (from.cap ?? from.drops + 1) - 1,
      memo: undefined,
    };
    unlock(forced);
    forced.fixed.push(forced[group][index]);
    forced[group].splice(index, 1);
    if (group === 'today') forced.today.length = 0;
    return forced;
  };

  /** Whether a filter gets this source's mana: the right type, and some of it. */
  const feeds = (filter: ManaFilter, mask: ManaMask): boolean =>
    mask !== 0 && (filter.feed === 0 || (mask & filter.feed) !== 0);

  /**
   * `cost` paid once filters are worked. A filter takes its own unit and one
   * other from the supply and puts its two mana in as certain ones, so each
   * requirement is recounted with those moved (`filteredSupply`), and nothing
   * is copied.
   * A filter's mana goes in only once its feeder is out, so it can't eat its
   * own, and a later filter may eat an earlier one's.
   * ponytail: two filters a cost (a third or fourth is never worked), and only
   * a later one in `filtered` eats an earlier one's mana. Raise `FILTER_DEPTH`
   * if a deck's costs need more.
   */
  const payFiltered = (cost: CostStat['cost'], profile: number, from: DropSupply): boolean => {
    filtering.reset(from);
    const work = (first: number, depth: number): boolean => {
      for (let n = first; n < filtered.length; n++) {
        const { group, index, bit, filter } = filtered[n];
        if (bit && !(profile & bit)) continue;
        if (!filtering.take(group, index)) continue;
        const paid = filtering.anyOther(
          (mask) => feeds(filter, mask),
          () => {
            for (const out of filter.out) filtering.give(out | tree);
            const ok = filtering.pays(cost) || (depth > 1 && work(n + 1, depth - 1));
            for (let k = 0; k < filter.out.length; k++) filtering.drop();
            return ok;
          }
        );
        filtering.back();
        if (paid) return true;
      }
      return false;
    };
    return work(0, FILTER_DEPTH);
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

  /**
   * `from` with a Karoo as one of the earlier drops: both its mana are there,
   * it sends back a land played before it, and so it takes two of the earlier
   * drops and two of the lands that can be down.
   */
  const withKaroo = (from: DropSupply, units: readonly ManaMask[]): DropSupply | null => {
    if (from.drops < 2) return null;
    return {
      ...from,
      fixed: from.fixed.concat(units),
      drops: from.drops - 2,
      cap: (from.cap ?? from.drops + 1) - 2,
      memo: undefined,
    };
  };

  /**
   * Some supply with one or more of the Karoos passes `test`. `inHand` is
   * sorted, so copies that make the same mana are tried once.
   */
  const anyKaroo = (test: (s: DropSupply) => boolean, from: DropSupply, first = 0): boolean => {
    for (let i = first; i < inHand.length; i++) {
      if (i > first && inHand[i].join() === inHand[i - 1].join()) continue;
      const supply = withKaroo(from, inHand[i]);
      if (supply && (test(supply) || anyKaroo(test, supply, i + 1))) return true;
    }
    return false;
  };

  const fed = (filter: ManaFilter, masks: readonly ManaMask[]): boolean => {
    for (let i = 0; i < masks.length; i++) if (feeds(filter, masks[i])) return true;
    return false;
  };

  /** How many two-mana filters with no mana of their own have some to eat (two at most). */
  const fedSignets = (): number => {
    let n = 0;
    for (let i = 0; i < filtered.length && n < 2; i++) {
      const { filter } = filtered[i];
      if (filter.out.length < 2 || filter.alone !== 0) continue;
      if (
        fed(filter, current.fixed) ||
        fed(filter, current.flex) ||
        fed(filter, current.early) ||
        fed(filter, current.today)
      )
        n++;
    }
    return n;
  };

  /** -1 = not enough mana, 0 = payable, else the types short (`dropShortMask`). */
  const evaluate = (cost: CostStat['cost'], profile: number): number => {
    // A Signet with something to eat adds one to the total. A filter land that
    // taps alone trades mana for mana.
    let total = dropTotal(current);
    if (filtered.length) total += fedSignets();
    if (inHand.length)
      anyKaroo((supply) => {
        total = Math.max(total, dropTotal(supply));
        return false;
      }, current);
    if (total < cost.units) return -1;
    if (canPayWithDrops(cost, current) || (gated.length > 0 && payUnlocked(cost))) return 0;
    if (filtered.length > 0 && !shifted && payFiltered(cost, profile, current)) return 0;
    if (inHand.length) {
      const paysWith = (supply: DropSupply): boolean =>
        canPayWithDrops(cost, supply) ||
        (filtered.length > 0 && !shifted && payFiltered(cost, profile, supply));
      if (anyKaroo(paysWith, current)) return 0;
    }
    return dropShortMask(cost, current);
  };

  /** Whether the candidates pay different pips of `cost`: else the choice can't matter. */
  const matters = (open: OpenChoice, cost: CostStat['cost']): boolean => {
    const [first] = open.candidates;
    for (let i = 1; i < open.candidates.length; i++)
      for (const pip of cost.pips) if (!(open.candidates[i] & pip) !== !(first & pip)) return true;
    return false;
  };

  /**
   * `evaluate` with every open color settled for this cost. Only a cost the open
   * supply can pay is asked again: no choice pays what the union can't.
   */
  const evaluateChosen = (cost: CostStat['cost'], costId: number, profile: number): number => {
    const union = evaluate(cost, profile);
    if (union !== 0 || opens.length === 0 || cost.checks.length < 2 || shifted || tree)
      return union;
    const supply = current;
    let n = 0;
    for (let i = 0; i < opens.length; i++) {
      const o = opens[i];
      if (!matters(o.open, cost)) continue;
      changed[n] = o;
      heldMasks[n++] = supply[o.group][o.index];
    }
    if (n === 0) return union;
    // Paid even with only what every choice gives: no need to choose at all.
    for (let i = 0; i < n; i++)
      supply[changed[i].group][changed[i].index] = heldMasks[i] & changed[i].open.common;
    (supply.memo as Int32Array).fill(-1);
    let short = evaluate(cost, profile);
    if (short !== 0) {
      for (let i = 0; i < n; i++)
        supply[changed[i].group][changed[i].index] =
          heldMasks[i] & chosenFor(changed[i].open, cost, costId);
      (supply.memo as Int32Array).fill(-1);
      short = evaluate(cost, profile);
    }
    for (let i = 0; i < n; i++) supply[changed[i].group][changed[i].index] = heldMasks[i];
    (supply.memo as Int32Array).fill(-1);
    return short;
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
      answer[costId] = evaluateChosen(s.cost, costId, profile);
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
