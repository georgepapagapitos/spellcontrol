// E1061/E1063: which candidates hold a role's open seats, ranked across every
// type pass still to run.
//
// The six type passes run one after another (creature, instant, sorcery,
// artifact, enchantment, planeswalker), and each used to boost every card of an
// under-target role by (deficit / target) * 75. A seat a pass filled was gone
// for the passes after it, so a role was filled by whichever pass ran first:
// Atraxa's creature pass seated ten 9-22% mana creatures at full boost before
// the sorcery and artifact passes ever offered Cultivate (39%) or Everflowing
// Chalice (37%), and a role target that moved by one changed every later boost
// in every role (the cascade behind E1052, E1061 and E1063).
//
// Now a role's open seats (target minus the cards already holding it) go to its
// best candidates wherever they sit, and only those candidates are boosted. A
// candidate's pass decides when it is picked, never whether it holds a seat.
import type { EDHRECCard } from '@/deck-builder/types';
import type { RoleKey } from '@/deck-builder/services/tagger/client';

/** One type pass still to run. */
export interface RoleSeatPass {
  pool: readonly EDHRECCard[];
  /** How many cards the pass seats: it cannot hold more role seats than that. */
  target: number;
  /** Whether the pass could pick this candidate at all (free, legal, the right type). */
  pickable: (card: EDHRECCard) => boolean;
  /** Whether the pass tries this candidate before all of its regular ones (a
   *  staple, a high-synergy card). Those take their slots first, whatever the
   *  role boost says, so a regular candidate holds a seat only in what is left. */
  leads: (card: EDHRECCard) => boolean;
}

export interface RoleSeatInput {
  /** The passes still to run, the current one first. */
  passes: readonly RoleSeatPass[];
  cardRoleMap: ReadonlyMap<string, RoleKey>;
  roleTargets: Readonly<Record<RoleKey, number>>;
  currentRoleCounts: Readonly<Record<RoleKey, number>>;
  /** What the candidate is worth to its role: the pick loop's priority without
   *  any boost that is about something else (a combo, a land face). */
  priorityOf: (card: EDHRECCard) => number;
  /** Breaks an exact tie in priority (EDHREC lift), higher first. */
  tieBreak?: (card: EDHRECCard) => number;
  /** An order between two candidates of ONE role that outranks priority (the
   *  pick loop's board-wipe preferences): negative when `a` goes first. */
  prefer?: (a: EDHRECCard, b: EDHRECCard) => number;
}

interface Candidate {
  card: EDHRECCard;
  priority: number;
  tie: number;
  /** What a seat for this candidate is worth when roles compete for a pass. */
  weight: number;
}

/** The candidates of one role one pass could seat, leading or regular, best first. */
interface Lane {
  role: number;
  bin: number;
  candidates: Candidate[];
  taken: number;
}

/** Higher priority first, then the tie-break, then the name: a total order. */
function byPriority(a: Candidate, b: Candidate): number {
  return (
    b.priority - a.priority ||
    b.tie - a.tie ||
    (a.card.name < b.card.name ? -1 : a.card.name > b.card.name ? 1 : 0)
  );
}

/** Keeps a seat's weights apart by their order, so the order decides a tie. */
const ORDER_EPSILON = 1e-9;

/**
 * The names holding a role seat, each with the index of the pass it sits in:
 * for each role, its `target - current` best candidates over all the passes,
 * by `prefer`, then priority, then tie-break, then name. A card in several
 * pools belongs to the first pass that can pick it.
 *
 * A seat is only worth holding where the pass can honor it. A pass seats
 * `target` cards and its leading candidates come first, so its regular
 * candidates share the slots those leave, over all roles. When the roles want
 * more of a pass than it has, the seats are dealt so that as many as possible
 * are filled over the whole deck, and among those deals the most valuable one:
 * a role whose candidates all sit in one crowded pass (board wipes among the
 * sorceries) keeps its seats there, and a role with candidates elsewhere takes
 * its next best from another pass. A seat no pass has room for is left open:
 * the least valuable one, whatever its role. (Weighting the emptier role up
 * there is the old deficit / target boost again, and it trades a 17% removal
 * spell for a 7% tutor the moment a target moves: E1063.)
 */
export function rankRoleSeats(input: RoleSeatInput): Map<string, number> {
  const { passes, cardRoleMap, roleTargets, currentRoleCounts, priorityOf, tieBreak, prefer } =
    input;

  // Each pass is two bins: its leading slots (bin 2p) and the regular slots
  // those leave (bin 2p + 1).
  const capacity: number[] = [];
  const roles: RoleKey[] = [];
  const perRole: { candidate: Candidate; bin: number }[][] = [];
  const seen = new Set<string>();
  passes.forEach((pass, index) => {
    const slots = Math.max(0, pass.target);
    let leading = 0;
    if (slots > 0) {
      for (const card of pass.pool) {
        if (seen.has(card.name)) continue;
        const role = cardRoleMap.get(card.name);
        const leads = pass.leads(card);
        if ((!role && !leads) || !pass.pickable(card)) continue;
        seen.add(card.name);
        if (leads) leading++;
        if (!role) continue;
        let r = roles.indexOf(role);
        if (r < 0) {
          r = roles.push(role) - 1;
          perRole.push([]);
        }
        perRole[r].push({
          candidate: { card, priority: priorityOf(card), tie: tieBreak?.(card) ?? 0, weight: 0 },
          bin: 2 * index + (leads ? 0 : 1),
        });
      }
    }
    capacity.push(slots, Math.max(0, slots - leading));
  });

  // A role's candidates in its own order. The weights are the role's
  // priorities dealt out in that order, so `prefer` decides who sits first
  // without changing what the role's seats are worth against another role's.
  const lanes: Lane[] = [];
  const open = roles.map((role) =>
    Math.max(0, (roleTargets[role] ?? 0) - (currentRoleCounts[role] ?? 0))
  );
  perRole.forEach((entries, r) => {
    entries.sort(
      (a, b) => prefer?.(a.candidate.card, b.candidate.card) || byPriority(a.candidate, b.candidate)
    );
    const weights = entries.map((e) => e.candidate.priority).sort((a, b) => b - a);
    entries.forEach((entry, place) => {
      entry.candidate.weight = weights[place] - place * ORDER_EPSILON;
      let lane = lanes.find((l) => l.role === r && l.bin === entry.bin);
      if (!lane) {
        lane = { role: r, bin: entry.bin, candidates: [], taken: 0 };
        lanes.push(lane);
      }
      lane.candidates.push(entry.candidate);
    });
  });

  // Seat one candidate at a time along the cheapest way to add a seat: a role
  // with an open seat takes the next candidate of one of its lanes, and where
  // that lane's bin is full, another role gives up its last seat there and
  // takes its next candidate somewhere else (successive shortest paths; each
  // lane is best-first, so this ends at the most valuable full deal).
  const used = roles.map(() => 0);
  const load = capacity.map(() => 0);
  for (;;) {
    // Cheapest cost to reach each role (holding one more seat than it has)
    // and each bin (holding one more card than it has).
    const roleCost = roles.map((_, r) => (used[r] < open[r] ? 0 : Infinity));
    const binCost = capacity.map(() => Infinity);
    const roleVia = roles.map(() => -1);
    const binVia = capacity.map(() => -1);
    for (let round = 0; round <= lanes.length; round++) {
      let moved = false;
      lanes.forEach((lane, l) => {
        if (lane.taken < lane.candidates.length) {
          const cost = roleCost[lane.role] - lane.candidates[lane.taken].weight;
          if (cost < binCost[lane.bin] - ORDER_EPSILON / 2) {
            binCost[lane.bin] = cost;
            binVia[lane.bin] = l;
            moved = true;
          }
        }
        if (lane.taken > 0) {
          const cost = binCost[lane.bin] + lane.candidates[lane.taken - 1].weight;
          if (cost < roleCost[lane.role] - ORDER_EPSILON / 2) {
            roleCost[lane.role] = cost;
            roleVia[lane.role] = l;
            moved = true;
          }
        }
      });
      if (!moved) break;
    }
    let end = -1;
    capacity.forEach((slots, bin) => {
      if (load[bin] < slots && binCost[bin] < (end < 0 ? Infinity : binCost[end])) end = bin;
    });
    if (end < 0) break;
    // Walk the path back: each bin was reached by a lane taking a candidate,
    // each role in the middle by a lane giving one up.
    load[end]++;
    let bin = end;
    // A path visits each lane at most twice; the bound only guards the loop.
    for (let hops = 0; hops <= 2 * lanes.length; hops++) {
      const take = lanes[binVia[bin]];
      take.taken++;
      const giveIndex = roleVia[take.role];
      if (giveIndex < 0) {
        used[take.role]++;
        break;
      }
      const give = lanes[giveIndex];
      give.taken--;
      bin = give.bin;
    }
  }

  const holders = new Map<string, number>();
  for (const lane of lanes) {
    for (const candidate of lane.candidates.slice(0, lane.taken)) {
      holders.set(candidate.card.name, lane.bin >> 1);
    }
  }
  return holders;
}
