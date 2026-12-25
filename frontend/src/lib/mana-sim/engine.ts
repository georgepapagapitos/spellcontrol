/**
 * The goldfish game loop. See `./index.ts` for the model; this file is the
 * mechanics.
 */

import {
  beats,
  bottomCards,
  createCastNow,
  karstenKeeps,
  lowestIndex,
  ManaTally,
  newCostStat,
  reachOf,
  openMask,
  SPENT,
  takeCopy,
  unionOf,
  withoutOne,
  type CostStat,
  type LandPerm,
  type SourcePerm,
} from './engine-helpers';
import { castabilityOf } from './engine-results';
import { cavernsStart, createBoardChoices } from './board-choices';
import { createDropSupply, type SupplyTurn } from './drop-supply';
import { createEntryRule } from './land-entry';
import {
  gatedUnits,
  inPlayBits,
  isDropGate,
  landTypes,
  LEGEND_IN_PLAY,
  LEGEND_COLORS_AT,
} from './gates';
import { createGoalPlay } from './goal';
import { createRestrictions, drawnSources, masksFor, usableBy } from './restricted';
import { isKeepableHand, librarySeed } from './opening-hand-sim';
import { summarizeTurns, type TurnDistribution } from './turn-distribution';
import { mulberry32, shuffle } from '../playtest/rng';
import { gameSeed } from './game-seed';
import { createSpendRoll } from './spend';
import { allocate, canPay, type PoolUnit } from './cost';
import {
  ANY_COLOR,
  type ManaGoal,
  type LandFace,
  type LandSearch,
  type ManaCard,
  type ManaChoice,
  type ManaCost,
  type ManaDeck,
  type ManaMask,
  type ManaSimOptions,
  type ManaSimResult,
} from './types';

/** Flood is judged at the end of this turn. */
export const FLOOD_TURN = 6;
/** Land cards stuck in hand at FLOOD_TURN that count as surplus. */
export const FLOOD_SURPLUS = 2;

export function simulateManaDeck(deck: ManaDeck, options: ManaSimOptions = {}): ManaSimResult {
  return runGames(deck, options, null) as ManaSimResult;
}

/**
 * On which turn is the goal met and paid for, across many games? The same
 * goldfish as `simulateManaDeck` (colors, land quality, ramp, mulligans) with a
 * goal in place of the castability bookkeeping (`./goal.ts`): each turn it
 * spends mana on ramp, then the goal's pieces, tutors and draw, and a run ends
 * the turn any one option is fully cast. Null when no option's pieces are in
 * the library. `options.games` is the run count; `maxTurn` is ignored (a run
 * ends when the library is drawn out).
 */
export function simulateGoal(
  deck: ManaDeck,
  goal: ManaGoal,
  options: ManaSimOptions = {}
): TurnDistribution | null {
  const turns = simulateGoalTurns(deck, goal, options);
  return turns && summarizeTurns(turns, goal.horizon);
}

/**
 * The turn each game met the goal on, for games `firstGame` to `firstGame +
 * games - 1`. Every game draws its own random stream from (seed, game index),
 * so a run split into slices and concatenated is the run done at once: a caller
 * can yield to the browser between slices and get the same numbers.
 */
export function simulateGoalTurns(
  deck: ManaDeck,
  goal: ManaGoal,
  options: ManaSimOptions = {}
): number[] | null {
  return runGames(deck, options, goal) as number[] | null;
}

function runGames(
  deck: ManaDeck,
  options: ManaSimOptions,
  goal: ManaGoal | null
): ManaSimResult | number[] | null {
  const run = playGames(deck, options, goal);
  for (;;) {
    const step = run.next();
    if (step.done) return step.value;
  }
}

/**
 * `simulateGoalTurns` as a generator that hands control back between turns
 * once `options.budget.until` has passed (a `performance.now()` time), so a
 * caller can sit between steps and let the browser paint. Games are not
 * affected: each draws its stream from (seed, game index), and a yield changes
 * no state, so the finished list equals the one `simulateGoalTurns` returns.
 * The longest stretch between yields is one turn of one game.
 */
export function* simulateGoalSteps(
  deck: ManaDeck,
  goal: ManaGoal,
  options: ManaSimOptions = {}
): Generator<void, number[] | null> {
  return (yield* playGames(deck, options, goal)) as number[] | null;
}

/** `simulateManaDeck` as a generator that yields between turns once `options.budget` has passed. */
export function* simulateManaDeckSteps(
  deck: ManaDeck,
  options: ManaSimOptions = {}
): Generator<void, ManaSimResult> {
  return (yield* playGames(deck, options, null)) as ManaSimResult;
}

/** Any run as a generator, for a caller that slices it and reads `options.onGame`. */
export function* simulateGamesSteps(
  deck: ManaDeck,
  goal: ManaGoal | null,
  options: ManaSimOptions
): Generator<void> {
  yield* playGames(deck, options, goal);
}

function* playGames(
  deck: ManaDeck,
  options: ManaSimOptions,
  goal: ManaGoal | null
): Generator<void, ManaSimResult | number[] | null> {
  const budget = options.budget;
  const games = Math.max(1, Math.floor(options.games ?? 1000));
  const capped = goal?.horizon !== undefined && goal.horizon < deck.library.length;
  const maxTurn = goal
    ? Math.max(1, capped ? (goal.horizon as number) : deck.library.length)
    : Math.max(1, Math.floor(options.maxTurn ?? 10));
  const mode = options.mulligan ?? 'app';
  const freeMulligan = options.freeMulligan ?? true;
  const depth = Math.max(0, Math.floor(options.mulliganDepth ?? (mode === 'karsten' ? 3 : 2)));
  const drawOnTurnOne = options.drawOnTurnOne ?? true;
  const opponents = options.opponents ?? 3;
  const seed =
    options.seed ??
    librarySeed([...deck.commanders, ...deck.library].map((c) => ({ name: c.name })));

  // ── Card table: distinct cards by name, the library as ids ────────────────
  const cards: ManaCard[] = [];
  const idByName = new Map<string, number>();
  const idOf = (c: ManaCard): number => {
    let id = idByName.get(c.name);
    if (id === undefined) {
      id = cards.length;
      cards.push(c);
      idByName.set(c.name, id);
    }
    return id;
  };
  const libraryIds = deck.library.map(idOf);
  const commanders = [...deck.commanders];
  // The readings without restricted mana: the card table is rewritten per game.
  const baseCommanders = deck.commanders;
  const opening = options.opening;
  const openingIds = (opening?.hand ?? [])
    .map((n) => idByName.get(n))
    .filter((id): id is number => id !== undefined);
  const copies = new Map<number, number>();
  for (const id of libraryIds) copies.set(id, (copies.get(id) ?? 0) + 1);
  const baseCards = cards.slice();
  const isSpell = (c: ManaCard): boolean => c.cost !== null && !c.landCard;

  // Which library cards each search can find: fixed per deck.
  const searchMatches = new Map<LandSearch, number[]>();
  const matchesOf = (search: LandSearch): number[] => {
    let ids = searchMatches.get(search);
    if (!ids) {
      ids = [];
      for (const [id] of copies) {
        const f = cards[id].land;
        if (!cards[id].landCard || !f) continue;
        if (search.basicOnly && !f.basic) continue;
        if (search.types !== ANY_COLOR && !(f.types & search.types)) continue;
        ids.push(id);
      }
      searchMatches.set(search, ids);
    }
    return ids;
  };

  // Restricted mana card by card on the deck page: which sources pay for whom.
  const deckPage = options.deckPage === true && !goal;
  const restrictions = deckPage ? createRestrictions(cards, deck) : null;
  const profileOf = (c: ManaCard, commander: boolean): number =>
    restrictions?.profileOf(c, commander) ?? 0;
  const cardProfile = cards.map((c) => profileOf(c, false));
  const commanderProfile = commanders.map((c) => profileOf(c, true));
  const restrictedBit = cards.map((c) => restrictions?.bitOf(c.name) ?? 0);

  // Costs to measure: every distinct cost among library spells and commanders,
  // apart again where different restricted mana pays for it.
  const costStats: CostStat[] = [];
  const costProfile: number[] = [];
  /** By cost id: an id shared by the entries that differ only in profile. */
  const costKey: number[] = [];
  const keys = new Map<string, number>();
  const costIdByKey = new Map<string, number>();
  const costIdOf = (cost: ManaCost, profile = 0): number => {
    const key = `${cost.key}#${profile}`;
    let id = costIdByKey.get(key);
    if (id === undefined) {
      id = costStats.length;
      costIdByKey.set(key, id);
      costStats.push(newCostStat(cost, Math.max(1, cost.mv)));
      costProfile[id] = profile;
      if (!keys.has(cost.key)) keys.set(cost.key, keys.size);
      costKey[id] = keys.get(cost.key) as number;
    }
    return id;
  };
  const cardCost = cards.map((c, i) =>
    isSpell(c) ? costIdOf(c.cost as ManaCost, cardProfile[i]) : -1
  );
  const commanderCost = commanders.map((c, i) =>
    c.cost ? costIdOf(c.cost, commanderProfile[i]) : -1
  );
  // Probes are measured like any other cost but belong to no card in the deck.
  const probeCost = (options.probes ?? []).map((cost, i) => {
    const card = options.probeCards?.[i];
    return costIdOf(cost, card ? profileOf(card, false) : 0);
  });
  // The typical spell, measured on every turn: the tipping point's curve.
  const tipIds: number[] = [];
  if (options.typicalCost && !goal) {
    for (let t = 1; t <= maxTurn; t++) {
      tipIds.push(costStats.length);
      costProfile[costStats.length] = 0;
      // One cost on every turn: its entries share an id of their own.
      costKey[costStats.length] = keys.size;
      costStats.push(newCostStat(options.typicalCost, t));
    }
  }
  const onAt: number[][] = Array.from({ length: maxTurn + 1 }, () => []);
  const nextAt: number[][] = Array.from({ length: maxTurn + 1 }, () => []);
  if (!goal) {
    costStats.forEach((s, i) => {
      if (options.holdCommanders && !commanderCost.includes(i)) return;
      if (s.onTurn <= maxTurn) onAt[s.onTurn].push(i);
      if (s.onTurn + 1 <= maxTurn) nextAt[s.onTurn + 1].push(i);
    });
    // One supply per profile and turn: keep each profile's costs together.
    for (const list of [...onAt, ...nextAt]) list.sort((a, b) => costProfile[a] - costProfile[b]);
  }

  // Deck color demand: pips weighted toward early costs (the manabaseMath
  // earliness curve), commanders counted twice since they are always in reach.
  const demand = new Float64Array(6);
  const addPips = (target: Float64Array, cost: ManaCost, weight: number): void => {
    for (const p of cost.pips) {
      let n = 0;
      for (let b = 0; b < 6; b++) if (p & (1 << b)) n++;
      for (let b = 0; b < 6; b++) if (p & (1 << b)) target[b] += weight / n;
    }
  };
  const earliness = (cost: ManaCost): number => 1 + 0.1 * Math.max(0, 5 - cost.mv);
  for (const id of libraryIds) {
    const cost = cards[id].cost;
    if (cardCost[id] >= 0 && cost) addPips(demand, cost, earliness(cost));
  }
  for (const c of commanders) if (c.cost) addPips(demand, c.cost, 2 * earliness(c.cost));
  const demandSum = demand.reduce((a, b) => a + b, 0);
  if (demandSum > 0) for (let b = 0; b < 6; b++) demand[b] /= demandSum;
  const anyColor = demand.reduce((m, d, b) => (d > 0 && b < 5 ? m | (1 << b) : m), 0) || ANY_COLOR;

  const landReach = cards.map((c) => (c.land ? reachOf(c.land) : 0));
  // Restricted or costly mana: each game picks a reading per card and commander (spend.ts).
  const rollSpend = createSpendRoll(cards, commanders, deck, seed, deckPage);

  const deckCount = new Int32Array(cards.length);
  for (const id of libraryIds) deckCount[id]++;
  /** Per-card stamp: tried as a land candidate in this land-drop phase. */
  const tried = new Int32Array(cards.length);
  const pipVector = cards.map((c) => {
    const v = new Float64Array(6);
    if (c.cost && !c.landCard) addPips(v, c.cost, 1);
    return v;
  });

  // ── Accumulators ──────────────────────────────────────────────────────────
  const T = maxTurn + 1;
  const hit = new Float64Array(T);
  const onCurveDrops = new Float64Array(T);
  const landsInPlaySum = new Float64Array(T);
  const manaSum = new Float64Array(T);
  const manaAtLeast = new Float64Array(T);
  const tally = new ManaTally(maxTurn, Math.min(maxTurn, options.utilTurns ?? 8));
  let keep7 = 0;
  let keptSizeSum = 0;
  const keptSizes: Record<number, number> = {};
  let missed3 = 0;
  let missed4 = 0;
  let floodCount = 0;
  let surplusCount = 0;

  // ── Per-game state ────────────────────────────────────────────────────────
  let order: number[] = [];
  let ptr = 0;
  const libCount = new Int32Array(cards.length);
  let hand: number[] = [];
  let lands: LandPerm[] = [];
  let sources: SourcePerm[] = [];
  let treasures = 0;
  let cmdCast: boolean[] = [];
  let legendaryInPlay = false;
  /** In-play bits of the permanents down (`./gates.ts`), kept only if something waits on them. */
  let inPlay = 0;
  const waits = cards.some(
    (c) => c.land?.gate?.inPlay || (c.ramp?.kind === 'source' && c.ramp.needs)
  );
  const srcCount = new Float64Array(6);
  const handPips = new Float64Array(6);
  /** The pool's masks before the land drop: what `castNow` pays from. */
  let base: ManaMask[] = [];

  const addHandPips = (id: number, sign: 1 | -1): void => {
    const v = pipVector[id];
    for (let b = 0; b < 6; b++) handPips[b] += sign * v[b];
  };
  const need = (b: number): number => (demand[b] + 0.05 * handPips[b]) / (1 + srcCount[b]);
  const colourValue = (m: ManaMask): number => {
    let v = 0;
    for (let b = 0; b < 6; b++) if (m & (1 << b)) v += need(b);
    return v;
  };
  const noteSource = (units: readonly ManaMask[], sign: 1 | -1): void => {
    const m = unionOf(units);
    for (let b = 0; b < 6; b++) if (m & (1 << b)) srcCount[b] += sign;
  };

  const faceOf = (id: number): LandFace => cards[id].land as LandFace;

  const entersUntapped = createEntryRule({
    cards,
    faceOf,
    opponents,
    lands: () => lands,
    hand: () => hand,
    legendaryInPlay: () => legendaryInPlay,
  });

  const searchUntapped = (search: LandSearch, target: number): boolean =>
    (!search.tapped || (search.untapAtLands > 0 && lands.length + 1 >= search.untapAtLands)) &&
    entersUntapped(faceOf(target), target);

  const targetMask = (id: number): ManaMask => openMask(faceOf(id));

  /** Mana types a fetch in hand could reach: all targets, and those usable this turn. */
  const fetchReach = (search: LandSearch): { all: ManaMask; now: ManaMask } => {
    let all = 0;
    let now = 0;
    for (const t of matchesOf(search)) {
      if (libCount[t] <= 0) continue;
      const m = targetMask(t);
      all |= m;
      if (searchUntapped(search, t) && faceOf(t).minLands <= lands.length + 1) now |= m;
    }
    return { all, now };
  };

  /** Whether a gated land's wanted type is down on another land, or it entered just now. */
  const typed = (face: LandFace, self: LandPerm | null, fresh: boolean): boolean => {
    const g = face.gate;
    if (!g || !isDropGate(g)) return false;
    return (
      (g.fresh && fresh) || lands.some((l) => l !== self && landTypes(faceOf(l.card)) & g.types)
    );
  };

  /** Units a land in hand gives THIS turn if played now (a choice stays open: one flexible unit). */
  const unitsIfPlayed = (id: number): ManaMask[] => {
    const f = faceOf(id);
    if (f.fetch) {
      // Deck page: a fetch that enters tapped is cracked next turn.
      const now = deckPage && f.entry.kind === 'tapped' ? 0 : fetchReach(f.fetch).now;
      return now ? [now] : [];
    }
    if (f.bounce || !entersUntapped(f, id) || f.minLands > lands.length + 1) return [];
    if (f.choice) return [f.choice.fixed | f.choice.options];
    return gatedUnits(f, f.units, lands.length + 1, inPlay, typed(f, null, true)).slice();
  };

  const resolveChoice = (units: readonly ManaMask[], choice: ManaChoice | null): ManaMask[] => {
    if (!choice) return units.slice();
    let best = 0;
    let bestV = -1;
    for (let b = 0; b < 6; b++) {
      if (!(choice.options & (1 << b))) continue;
      const v = need(b);
      if (v > bestV) {
        bestV = v;
        best = 1 << b;
      }
    }
    return [choice.fixed | best];
  };

  const castNow = createCastNow(cards, commanders, {
    hand: () => hand,
    cmdCast: () => cmdCast,
    base: () => base,
    phase: () => phase,
  });
  let phase = 0;

  /**
   * Take a searched-for card out of the library. The search's shuffle is not
   * repeated: a card picked by what it is (not where it sits) leaves the rest
   * of a uniformly shuffled library uniformly ordered, so the shuffle would
   * spend random numbers without changing any distribution.
   */
  // The deck page's searches draw from their own stream, not the shuffles'.
  let searchRand: (() => number) | null = null;
  const removeFromLibrary = (id: number): void => {
    if (searchRand) takeCopy(order, ptr, id, searchRand());
    else order.splice(order.indexOf(id, ptr), 1);
    libCount[id]--;
  };

  const turns: number[] = [];
  const londonBottom = (seven: number[], n: number) =>
    bottomCards(
      seven,
      n,
      cards,
      (id) => goalPlay?.isPiece(id) ?? false,
      (id) => colourValue(landReach[id])
    );
  const goalPlay = goal
    ? createGoalPlay(goal, cards, idByName, {
        get hand() {
          return hand;
        },
        get order() {
          return order;
        },
        get ptr() {
          return ptr;
        },
        set ptr(v: number) {
          ptr = v;
        },
        libCount,
        get landsInPlay() {
          return lands.length;
        },
        addHandPips,
        removeFromLibrary,
      })
    : null;
  if (goal && !goalPlay) return null;
  // Every piece in the command zone (a zero-need option): online before the first draw.
  if (goalPlay?.immediate) return new Array<number>(games).fill(1);

  const putLand = (id: number, ready: number, fromDrop: boolean, via?: LandSearch): LandPerm => {
    const f = faceOf(id);
    const units = resolveChoice(f.units, f.choice);
    // Every field from the start: one shape for the supply's hot loop.
    const perm: LandPerm = {
      card: id,
      units,
      ready,
      fromDrop,
      bit: 0,
      wide: undefined,
      open: undefined,
      late: false,
    };
    if (restrictions) Object.assign(perm, restrictions.permOf(cards[id], baseCards[id]));
    if (via) choices?.searched(perm, via);
    else choices?.landDown(perm, id);
    lands.push(perm);
    if (waits) inPlay |= inPlayBits(cards[id]);
    goalPlay?.played(id);
    noteSource(units, 1);
    return perm;
  };

  /**
   * The best search target. A fetch cracked for the land drop weighs what it
   * lets you cast this turn first; a ramp spell's search (its mana already
   * spent) goes straight to the most-needed colors. Untapped breaks ties.
   */
  const pickTarget = (search: LandSearch, forDrop: boolean): number => {
    let best = -1;
    let bestKey = [-2, -1, -1];
    for (const t of matchesOf(search)) {
      if (libCount[t] <= 0) continue;
      const untapped = searchUntapped(search, t);
      const f = faceOf(t);
      const key = [
        forDrop && untapped && f.minLands <= lands.length + 1
          ? castNow(f.units)
          : forDrop
            ? castNow([])
            : 0,
        colourValue(landReach[t]),
        untapped ? 1 : 0,
      ];
      if (beats(key, bestKey)) {
        best = t;
        bestKey = key;
      }
    }
    return best;
  };

  /** Resolve a ramp spell's search. Returns the units ready this turn. */
  const resolveSearch = (search: LandSearch, turn: number): ManaMask[] => {
    const now: ManaMask[] = [];
    for (let k = 0; k < search.count; k++) {
      const t = pickTarget(search, false);
      if (t < 0) break;
      const untapped = searchUntapped(search, t);
      removeFromLibrary(t);
      const perm = putLand(t, untapped ? turn : turn + 1, false, search);
      if (untapped && faceOf(t).minLands <= lands.length) now.push(...perm.units);
    }
    for (let k = 0; k < search.toHand; k++) {
      const t = pickTarget(search, false);
      if (t < 0) break;
      removeFromLibrary(t);
      hand.push(t);
    }
    return now;
  };

  /**
   * Least useful land on the battlefield other than index `except` (Karoo
   * bounce, Harrow), of one of `types` when any are asked for.
   */
  const worstLand = (except: number, types: ManaMask = 0): number =>
    lowestIndex(lands, except, (l) =>
      types && !(faceOf(l.card).types & types) ? Infinity : colourValue(unionOf(l.units))
    );

  const sourceUnit = (s: SourcePerm, k: number, spend: 0 | 2, source: number): PoolUnit => {
    const mask = s.units[s.oneShot ? 0 : k];
    return s.bit ? { mask, spend, source, bit: s.bit, alt: s.alt?.[k] } : { mask, spend, source };
  };

  const buildPool = (turn: number): PoolUnit[] => {
    const pool: PoolUnit[] = [];
    for (const l of lands) {
      const f = faceOf(l.card);
      if (l.ready > turn || f.minLands > lands.length) continue;
      const units = f.gate
        ? gatedUnits(f, l.units, lands.length, inPlay, typed(f, l, l.ready === turn))
        : l.units;
      if (!l.bit) {
        for (const u of units) pool.push({ mask: u, spend: 0, source: -1 });
        continue;
      }
      // What a card its restricted mana can't pay for gets from it instead.
      const base = baseCards[l.card].land as LandFace;
      const alt = gatedUnits(base, base.units, lands.length, inPlay, typed(base, l, false));
      for (let k = 0; k < units.length; k++)
        pool.push({ mask: units[k], spend: 0, source: -1, bit: l.bit, alt: alt[k] });
    }
    sources.forEach((s, i) => {
      if (s.ready > turn || (s.needs && !(inPlay & s.needs))) return;
      if (s.needs && s.needs & LEGEND_IN_PLAY && !((inPlay >> LEGEND_COLORS_AT) & 31)) return;
      if (s.oneShot) {
        for (let k = 0; k < s.left; k++) pool.push(sourceUnit(s, k, 2, i));
      } else {
        for (let k = 0; k < s.units.length; k++) pool.push(sourceUnit(s, k, 0, -1));
      }
    });
    for (let k = 0; k < treasures; k++) pool.push({ mask: ANY_COLOR, spend: 1, source: -1 });
    return pool;
  };

  const choices = deckPage
    ? createBoardChoices({
        cards,
        faceOf,
        libCount,
        lands: () => lands,
        sources: () => sources,
        hand: () => hand,
        matchesOf,
        targetMask,
        searchUntapped,
        entersUntapped,
        fetchAll: (search) => fetchReach(search).all,
      })
    : null;

  const supply = createDropSupply({
    libCount,
    deckPage,
    dropGates: cards.some((c) => c.land?.gate && isDropGate(c.land.gate)),
    landFor: (id, profile) =>
      (restrictedBit[id] && !(profile & restrictedBit[id]) ? baseCards : cards)[id].land,
    faceOf,
    entersUntapped,
    matchesOf,
    fetchReach,
    targetMask,
    bitOf: (id) => restrictedBit[id],
    // Null where no card could matter, so the supply doesn't look each turn.
    rockOf: cards.some((c) => c.ramp?.kind === 'source' && c.ramp.fromHand)
      ? (id) => cards[id].ramp
      : null,
    tree: cards.some((c) => c.land?.gate?.tree),
  });

  /**
   * Measure these costs. `drawn` is the restricted sources this game has drawn:
   * costs whose profiles agree on them share one answer.
   */
  const measureAll = (ids: readonly number[], onCurve: boolean, at: SupplyTurn, drawn: number) => {
    for (const sid of ids)
      supply.measure(costStats[sid], costKey[sid], costProfile[sid] & drawn, at, onCurve);
  };

  // ── Opening hand ─────────────────────────────────────────────────────────
  const firstGame = Math.max(0, Math.floor(options.firstGame ?? 0));
  for (let g = firstGame; g < firstGame + games; g++) {
    if (budget && performance.now() >= budget.until) yield;
    // One stream per game, so decks a slot apart share games (game-seed.ts).
    const rand = mulberry32(gameSeed(seed, g));
    if (deckPage) searchRand = mulberry32((gameSeed(seed, g) ^ 0x5ea2c4) >>> 0);
    for (const id of rollSpend(g)) landReach[id] = cards[id].land ? reachOf(cards[id].land) : 0;
    lands = [];
    sources = [];
    treasures = 0;
    cmdCast = commanders.map(() => false);
    legendaryInPlay = false;
    inPlay = 0;
    srcCount.fill(0);
    handPips.fill(0);
    goalPlay?.reset();
    let onlineTurn = capped ? maxTurn + 1 : maxTurn;

    // Mulligans: a free one first (multiplayer), then counted ones.
    let mulls = 0;
    let freeLeft = freeMulligan;
    for (let attempt = 0; ; attempt++) {
      order = shuffle(libraryIds, rand);
      // The rest is shuffled on its own: taking the dealt cards out of an
      // already-shuffled order would leave every other card early.
      if (openingIds.length)
        order = [...openingIds, ...shuffle(withoutOne(libraryIds, openingIds), rand)];
      const seven = order.slice(0, 7);
      const last = mulls >= depth;
      let kept: number[];
      let bottomed: number[];
      let keeps: boolean;
      if (opening) {
        keeps = true;
        ({ kept, bottomed } = londonBottom(seven, opening.bottom ?? 0));
      } else if (mode === 'app') {
        keeps = last || isKeepableHand(seven.map((id) => cards[id].sim));
        ({ kept, bottomed } = londonBottom(seven, keeps ? mulls : 0));
      } else {
        ({ kept, bottomed } = londonBottom(seven, mulls));
        const n = kept.filter((id) => cards[id].sim.isLand).length;
        keeps = last || karstenKeeps(n, kept.length, freeLeft && attempt === 0);
      }
      if (keeps) {
        hand = kept;
        order = [...order.slice(7), ...bottomed];
        ptr = 0;
        if (attempt === 0) keep7++;
        break;
      }
      if (freeLeft) freeLeft = false;
      else mulls++;
    }
    keptSizeSum += hand.length;
    keptSizes[hand.length] = (keptSizes[hand.length] ?? 0) + 1;
    libCount.set(deckCount);
    for (const id of hand) {
      libCount[id]--;
      addHandPips(id, 1);
    }
    const luck = deckPage && cavernsStart(cards, hand, opponents, seed, g);
    if (luck) {
      const id = hand[luck.at];
      for (const i of [luck.at, luck.exile].filter((i) => i >= 0).sort((a, b) => b - a))
        addHandPips(hand.splice(i, 1)[0], -1);
      putLand(id, 1, false).wide = anyColor;
    }
    let [drops, casts] = [0, 0];
    const row = options.onGame && { casts: [0], drops: [0], online: 0 };

    for (let turn = 1; turn <= maxTurn; turn++) {
      if (budget && performance.now() >= budget.until) yield;
      const newFrom = hand.length;
      if ((turn > 1 || drawOnTurnOne) && ptr < order.length) {
        const id = order[ptr++];
        libCount[id]--;
        hand.push(id);
        addHandPips(id, 1);
      }
      goalPlay?.drawEngines();

      // Castability of every cost whose turn this is, held hypothetically.
      if (onAt[turn].length || nextAt[turn].length) {
        const at = { turn, drops, newFrom, hand, lands, sources, treasures, inPlay };
        const drawn = restrictions ? drawnSources(hand, restrictedBit, lands, sources) : 0;
        supply.reset();
        measureAll(onAt[turn], true, at, drawn);
        measureAll(nextAt[turn], false, at, drawn);
      }

      // The land drop: a real land if one is in hand; an MDFC only when no real
      // land is and its spell side can't be cast this turn anyway. Best is
      // what it lets you cast now, then a tapland when that costs nothing,
      // then the colors the deck needs most.
      // One-turn greedy sequencing, no plan for next turn's curve.
      // It moves the mana and screw stats, never the per-card castability
      // (that re-chooses the drops). Add lookahead if the mana curve reads low.
      let pool = buildPool(turn);
      base = pool.map((u) => u.mask);
      phase++;
      const hasRealLand = hand.some((id) => cards[id].landCard);
      const hasOtherThanKaroo = hand.some((id) => cards[id].landCard && !faceOf(id).bounce);
      let choice = -1;
      let bestKey = [-3, -1, -1];
      for (const id of hand) {
        const c = cards[id];
        if (!c.land || tried[id] === phase) continue;
        tried[id] = phase;
        if (!c.landCard && (hasRealLand || (c.cost && canPay(c.cost, base)))) continue;
        // A Karoo with nothing to return returns itself; the deck page holds it.
        if (c.land.bounce && lands.length === 0 && (hasOtherThanKaroo || deckPage)) continue;
        // Coral Atoll with no Island to send back is sacrificed: held too.
        const returns = c.land.returns;
        if (returns && !lands.some((l) => faceOf(l.card).types & returns)) continue;
        const units = unitsIfPlayed(id);
        const key = [
          castNow(units),
          units.length === 0 && landReach[id] !== 0 ? 1 : 0,
          colourValue(landReach[id]) + (c.land.entry.kind === 'fast' && units.length ? 0.001 : 0),
        ];
        if (beats(key, bestKey)) {
          choice = id;
          bestKey = key;
        }
      }

      let returned: readonly ManaMask[] = [];
      if (choice >= 0) {
        hand.splice(hand.indexOf(choice), 1);
        addHandPips(choice, -1);
        drops++;
        hit[turn]++;
        const face = faceOf(choice);
        if (face.fetch) {
          const t = pickTarget(face.fetch, true);
          if (t >= 0) {
            const untapped =
              !(deckPage && face.entry.kind === 'tapped') && searchUntapped(face.fetch, t);
            removeFromLibrary(t);
            putLand(t, untapped ? turn : turn + 1, true, face.fetch).late = deckPage && !untapped;
          }
        } else {
          const untapped = !face.bounce && entersUntapped(face, choice);
          putLand(choice, untapped ? turn : turn + 1, true);
          if (face.bounce) {
            // A Karoo returns a land: the least useful other one, else itself.
            const other = worstLand(lands.length - 1, face.returns);
            const back = other >= 0 ? other : lands.length - 1;
            noteSource(lands[back].units, -1);
            hand.push(lands[back].card);
            const [gone] = lands.splice(back, 1);
            // Deck page: a player taps it for mana before it goes back.
            // One that has to go back untapped (Coral Atoll) can't be.
            if (deckPage && !face.returns && other >= 0 && gone.ready <= turn)
              returned = gone.units;
          }
        }
        pool = buildPool(turn);
        for (const mask of returned) pool.push({ mask, spend: 0, source: -1 });
      }

      manaSum[turn] += pool.length;
      let availableNow = pool.length;
      let spentNow = 0;
      if (pool.length >= turn) manaAtLeast[turn]++;

      // Spend: ramp first (cheapest), then the commanders, then the biggest spell.
      // Casting a spell does nothing but spend mana in the castability
      // numbers: card draw is not modeled there, so a draw-heavy deck's land
      // drops read low. A goal run (`simulateGoal`) draws what the cards say.
      for (;;) {
        const work = pool.map((u) => u.mask);
        let pick = -1;
        let pickRank = Infinity;
        if (goalPlay) pick = goalPlay.pick(work);
        else {
          for (let h = 0; h < hand.length; h++) {
            const c = cards[hand[h]];
            if (!c.cost || c.landCard) continue;
            const rank = c.ramp ? c.cost.units : 1000 - c.cost.mv;
            if (
              rank < pickRank &&
              canPay(c.cost, restrictions ? masksFor(pool, cardProfile[hand[h]], work) : work)
            ) {
              pick = h;
              pickRank = rank;
            }
          }
        }
        let pickCmd = -1;
        if (!goalPlay && !options.holdCommanders && pickRank >= 1000) {
          for (let i = 0; i < commanders.length && pickCmd < 0; i++) {
            const cost = commanders[i].cost;
            if (
              !cmdCast[i] &&
              cost &&
              canPay(cost, restrictions ? masksFor(pool, commanderProfile[i], work) : work)
            )
              pickCmd = i;
          }
        }
        if (pick < 0 && pickCmd < 0) break;
        const card = pickCmd >= 0 ? commanders[pickCmd] : cards[hand[pick]];
        const castCost = goalPlay && pickCmd < 0 ? goalPlay.costOf(hand[pick]) : card.cost;
        if (castCost) {
          spentNow += castCost.units;
          const profile = pickCmd >= 0 ? commanderProfile[pickCmd] : cardProfile[hand[pick]];
          const view = restrictions && usableBy(pool, profile);
          const paid = allocate(castCost, view ? view.units : pool) as number[];
          for (const u of view ? paid.map((i) => view.at[i]) : paid) {
            if (pool[u].spend === 1) treasures--;
            else if (pool[u].spend === 2) sources[pool[u].source].left--;
            pool[u] = SPENT;
          }
          let kept = 0;
          for (const u of pool) if (u !== SPENT) pool[kept++] = u;
          pool.length = kept;
        }
        const castId = pickCmd >= 0 ? -1 : hand[pick];
        casts++;
        if (pickCmd >= 0) cmdCast[pickCmd] = true;
        else {
          addHandPips(hand[pick], -1);
          hand.splice(pick, 1);
        }
        if (card.legendaryCreature) legendaryInPlay = true;
        if (waits) inPlay |= inPlayBits(card);
        if (castId >= 0) goalPlay?.cast(castId);
        // A ritual's mana is for this turn only: it joins the pool and is gone with it.
        if (goalPlay && card.ritual) {
          for (const mask of card.ritual) pool.push({ mask, spend: 0, source: -1 });
          continue;
        }

        const ramp = card.ramp;
        if (!ramp) continue;
        if (ramp.kind === 'source') {
          const units = resolveChoice(ramp.units, ramp.choice);
          const idx = sources.length;
          const source: SourcePerm = {
            units,
            ready: turn + ramp.delay,
            oneShot: ramp.oneShot,
            left: units.length,
            bit: 0,
            alt: undefined,
            needs: ramp.needs ?? 0,
            filter: ramp.filter,
            wide: undefined,
            open: undefined,
          };
          if (ramp.choice) choices?.rockDown(source, ramp.choice.fixed, ramp.choice.options);
          if (restrictions) {
            const base = pickCmd >= 0 ? baseCommanders[pickCmd] : baseCards[castId];
            Object.assign(source, restrictions.permOf(card, base));
          }
          sources.push(source);
          noteSource(units, 1);
          if (ramp.delay === 0 && !(ramp.needs && !(inPlay & ramp.needs))) {
            availableNow += units.length;
            const spend = ramp.oneShot ? 2 : 0;
            for (let k = 0; k < units.length; k++) {
              const unit = { mask: units[k], spend, source: idx } as const;
              pool.push(source.bit ? { ...unit, bit: source.bit, alt: source.alt?.[k] } : unit);
            }
          }
        } else if (ramp.kind === 'search') {
          if (ramp.sacrificeLand && lands.length > 0) {
            const gone = worstLand(-1);
            noteSource(lands[gone].units, -1);
            lands.splice(gone, 1);
          }
          for (const u of resolveSearch(ramp.search, turn)) {
            availableNow++;
            pool.push({ mask: u, spend: 0, source: -1 });
          }
        } else {
          treasures += ramp.count;
          availableNow += ramp.count;
          for (let k = 0; k < ramp.count; k++) pool.push({ mask: ANY_COLOR, spend: 1, source: -1 });
        }
      }

      tally.turn(turn, availableNow, spentNow);
      row?.casts.push(casts);
      row?.drops.push(drops);
      if (goalPlay?.done()) {
        if (row) row.online ||= turn;
        else {
          onlineTurn = turn;
          break;
        }
      }
      landsInPlaySum[turn] += lands.length;
      if (drops >= turn) onCurveDrops[turn]++;
      if (turn === 3 && drops < 3) missed3++;
      if (turn === 4 && drops < 4) missed4++;
      if (turn === FLOOD_TURN) {
        const stuck = hand.filter((id) => cards[id].landCard).length;
        if (stuck >= FLOOD_SURPLUS) {
          surplusCount++;
          if (!hand.some((id) => isSpell(cards[id]))) floodCount++;
        }
      }
    }
    if (!goalPlay) tally.endGame();
    if (row) options.onGame?.({ ...row, online: row.online || maxTurn + 1 });
    if (goalPlay) turns.push(onlineTurn);
  }
  if (goalPlay) return turns;

  // ── Results ───────────────────────────────────────────────────────────────
  const perTurn = (a: Float64Array): number[] => Array.from(a, (v, i) => (i === 0 ? 0 : v / games));
  const { rows, probes, commanderRows, castability } = castabilityOf({
    costStats,
    cards,
    copies,
    cardCost,
    commanders,
    commanderCost,
    probes: options.probes ?? [],
    probeCost,
    games,
    maxTurn,
  });

  const keptSizeShare: Record<number, number> = {};
  for (const [size, n] of Object.entries(keptSizes)) keptSizeShare[Number(size)] = n / games;

  return {
    games,
    seed,
    maxTurn,
    mulligan: { keepRate7: keep7 / games, avgKeptSize: keptSizeSum / games, keptSizeShare },
    landDrops: {
      hitRate: perTurn(hit),
      onCurveRate: perTurn(onCurveDrops),
      avgLandsInPlay: perTurn(landsInPlaySum),
    },
    screw: { missedDropBy3: missed3 / games, missedDropBy4: missed4 / games },
    flood: { rate: floodCount / games, surplusLands: surplusCount / games },
    mana: {
      average: perTurn(manaSum),
      atLeastTurn: perTurn(manaAtLeast),
      spent: perTurn(tally.spent),
      available: perTurn(tally.available),
    },
    utilization: tally.utilization(),
    tipping: options.typicalCost ? [0, ...tipIds.map((id) => costStats[id].on / games)] : null,
    castability,
    commanders: commanderRows,
    cards: rows,
    probes,
  };
}
