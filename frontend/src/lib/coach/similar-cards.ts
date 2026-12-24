/**
 * "Cards like this one": which cards do the focused card's job in THIS deck.
 *
 * `rankByJob` picks them from data the app already ships, with no card search:
 * the card-jobs index (color identity, popularity, oracle tags), card facts
 * (roles, effects, cost) and EDHREC's similar lists. Identity and the deck are
 * filtered before a single card is fetched, so only the rows shown are.
 *
 * A candidate has to earn its place: the same jobs by its tags, or a name EDHREC
 * lists as a substitute, and no more than two mana above the card. When nothing
 * does, the answer is empty, not the nearest wrong card.
 *
 * `scoreSimilarity` below is the older synergy-axis scorer, kept as the baseline
 * scripts/substitute-eval.mjs measures against.
 *
 * Pure: no React, no store, no network.
 */
import type { ScryfallCard } from '@/deck-builder/types';
import { getCardFacts } from '@/deck-builder/services/cardFacts';
import type { CardFacts } from '@/deck-builder/services/cardFacts/schema';
import { RUNTIME_SOURCES, deckProfileFor } from '@/deck-builder/services/substitutes';
import { primaryRole } from '@/deck-builder/services/substitutes/features';
import { SIMILAR_FLOOR, scoreSubstitute } from '@/deck-builder/services/substitutes/ranker';
import { substituteFactors } from '@/deck-builder/services/substitutes/reasons';
import { frontFaceName, getByCardName } from '@/lib/cards/card-text';
import type { CardJob, CardJobsIndex } from './card-jobs';
import type { WhyFactor } from './why-factors';
import type { RoleKey } from '@/deck-builder/services/tagger/client';
import { axisKeys, axisJaccard, sharedAxisNames } from './axis-overlap';
import type { ChangeOwnership } from './deck-change';

/** The focused card the suggestions are "like". */
export interface SimilarTarget {
  card: ScryfallCard;
  /** Tagger role of the target, injected by the caller (`getCardRole`). */
  role?: RoleKey | null;
}

/** One candidate to score against the target. */
export interface SimilarInput {
  card: ScryfallCard;
  /** Live, render-time ownership — drives the owned-first sort. Never cached. */
  ownership?: ChangeOwnership;
  /** Free (unallocated) copies the user owns — for the "N free" badge. */
  freeCount?: number;
  /** EDHREC inclusion % for this commander, if known — a ranking tiebreak. */
  inclusion?: number;
  /** Tagger role of the candidate, injected by the caller (`getCardRole`). */
  role?: RoleKey | null;
}

export interface SimilarCandidate {
  name: string;
  card: ScryfallCard;
  /** Total similarity, 0–1. */
  score: number;
  ownership?: ChangeOwnership;
  freeCount?: number;
  inclusion?: number;
  /** Grounded reasons and tradeoffs, when card facts cover both cards. */
  whyFactors?: WhyFactor[];
}

// ── Layer weights (sum to 1.0) ──
const W_AXIS = 0.5;
const W_ROLE = 0.25;
const W_CMC = 0.15;
const W_TYPE = 0.1;

/**
 * Magic's primary card types, in the order we resolve a card's *single* primary
 * type from its type line (a "Land Creature" reads as Land for curve purposes;
 * lands never count toward the curve).
 */
const PRIMARY_TYPES = [
  'Land',
  'Creature',
  'Planeswalker',
  'Battle',
  'Artifact',
  'Enchantment',
  'Instant',
  'Sorcery',
] as const;

/** The primary type of a card, or '' when none of the known types appear. */
export function primaryType(typeLine: string | undefined): string {
  if (!typeLine) return '';
  // Only the left of the em-dash is the type; the right is subtypes.
  const left = typeLine.split('—')[0] ?? typeLine;
  for (const t of PRIMARY_TYPES) {
    if (left.includes(t)) return t;
  }
  return '';
}

/** CMC-delta → contribution (closer curve = more alike). */
function cmcContribution(a: number | undefined, b: number | undefined): number {
  if (a == null || b == null) return 0;
  const delta = Math.abs(a - b);
  if (delta === 0) return W_CMC;
  if (delta === 1) return W_CMC * (2 / 3); // 0.10
  if (delta === 2) return W_CMC * (1 / 3); // 0.05
  return 0;
}

/**
 * Score one candidate against the target. Pure — pass both tagger roles in.
 * Returns the 0–1 similarity plus the axis names the two cards share.
 */
export function scoreSimilarity(
  target: SimilarTarget,
  candidate: SimilarInput
): { score: number; sharedAxes: string[] } {
  const targetAxes = axisKeys(target.card);
  const candAxes = axisKeys(candidate.card);

  // Layer 1 — synergy-axis Jaccard.
  const shared = sharedAxisNames(targetAxes, candAxes);
  const axisScore = axisJaccard(targetAxes, candAxes) * W_AXIS;

  // Layer 2 — tagger role match.
  const roleScore = target.role && candidate.role && target.role === candidate.role ? W_ROLE : 0;

  // Layer 3 — CMC proximity.
  const cmcScore = cmcContribution(target.card.cmc, candidate.card.cmc);

  // Layer 4 — primary-type match.
  const typeScore =
    primaryType(target.card.type_line) &&
    primaryType(target.card.type_line) === primaryType(candidate.card.type_line)
      ? W_TYPE
      : 0;

  return { score: axisScore + roleScore + cmcScore + typeScore, sharedAxes: shared };
}

// ── Ranking by job ─────────────────────────────────────────────────────────

/** A candidate costing more than this above the card isn't a replacement. */
const MAX_MV_ABOVE = 2;
/** Past this EDHREC rank a card is too rarely played to recommend unprompted. */
const MAX_RANK = 8000;
/** Tag overlap that admits a card by itself, and with a score over the floor. */
const JOB_ALONE = 0.6;
const JOB_WITH_FACTS = 0.4;
/** A row scoring under this share of the best one is filler, not a second answer. */
const KEEP_SHARE = 0.65;
/**
 * Tags that ARE the card: a card carrying one is only replaced by a card that
 * shares one (Zuran Orb by another land outlet, not any outlet).
 */
const DEFINING =
  /^(sacrifice-outlet-.+|typal-(?!creature$).+|alternate-win-condition|token-doubler|trigger-doubler|counter-doubler|overrun|tutor|counterspell|sweeper|anthem|group-slug|landfall|creaturefall|death-trigger|hand-size-increase)$/;

export interface JobRankInput {
  target: { name: string; type_line?: string; cmc?: number; mana_cost?: string };
  index: CardJobsIndex;
  /** Every card in the deck, commanders included: never offered, and the fit's context. */
  deckNames: readonly string[];
  /** Commander color identity: null is unrestricted, [] is colorless. */
  identity: readonly string[] | null;
  /** EDHREC inclusion % by name on this commander's page. */
  inclusionMap: Record<string, number>;
  /** Names the user owns, lower-cased. */
  ownedNames: ReadonlySet<string>;
  /** Rows kept per group, owned and unowned. */
  perList: number;
}

export interface JobRow {
  name: string;
  /** Orders rows; means nothing on its own. */
  score: number;
  whyFactors: WhyFactor[];
}

const isLandType = (typeLine: string | undefined) => /\bLand\b/.test(typeLine ?? '');

/** The share of the target's tag weight the candidate covers, tempered by its own extras. */
function jobOverlap(q: CardJob, c: CardJob, idf: readonly number[]): number {
  if (q.tags.length === 0 || c.tags.length === 0) return 0;
  const mine = new Set(q.tags);
  let shared = 0;
  let theirs = 0;
  let all = 0;
  for (const t of c.tags) {
    theirs += idf[t]!;
    if (mine.has(t)) shared += idf[t]!;
  }
  if (shared === 0) return 0;
  for (const t of q.tags) all += idf[t]!;
  return 0.65 * (shared / all) + 0.35 * (shared / theirs);
}

/** Creature types a card's tags care about ("typal-goblin" → goblin). */
function typesCaredAbout(job: CardJob | undefined, index: CardJobsIndex): string[] {
  const out: string[] = [];
  for (const t of job?.tags ?? []) {
    const m = /^typal-(?!creature$)(.+)$/.exec(index.tags[t]!);
    if (m) out.push(m[1]!);
  }
  return out;
}

const COLOR_WORDS: Record<string, string> = {
  white: 'W',
  plains: 'W',
  blue: 'U',
  island: 'U',
  black: 'B',
  swamp: 'B',
  red: 'R',
  mountain: 'R',
  green: 'G',
  forest: 'G',
};

/**
 * Whether a card's text only rewards colors the deck can't have: a Ruby
 * Medallion is colorless, so identity lets it into a mono-black deck where it
 * discounts nothing.
 */
export function servesOnlyOtherColors(
  oracleText: string | undefined,
  identity: readonly string[] | null
): boolean {
  if (!identity || !oracleText) return false;
  const named = [
    ...oracleText.matchAll(
      /\b(white|blue|black|red|green) (?:spells?|creatures? you control|permanents? you control)|\b(?:snow )?(plains|island|swamp|mountain|forest)s?\b(?: cards?)?/gi
    ),
  ].map((m) => COLOR_WORDS[(m[1] ?? m[2])!.toLowerCase()]!);
  return named.length > 0 && !named.some((c) => identity.includes(c));
}

export function rankByJob(input: JobRankInput): { owned: JobRow[]; discovery: JobRow[] } {
  const { target, index, identity, inclusionMap, ownedNames, perList } = input;
  const q = index.get(target.name);
  const qf = getCardFacts(target.name);
  if (!q && !qf) return { owned: [], discovery: [] };
  const land = isLandType(target.type_line) || !!qf?.types.includes('land');
  const mv = qf?.mv ?? target.cmc ?? null;
  const role = qf ? primaryRole(qf) : null;
  // An X spell's printed cost says nothing about what it is cast for.
  const scales = !!target.mana_cost?.includes('{X}');
  const defining = (q?.tags ?? []).filter((t) => DEFINING.test(index.tags[t]!));
  // A land that makes more than one mana is only replaced by another that does.
  const multiMana = land && (q?.tags ?? []).find((t) => index.tags[t] === 'adds-multiple-mana');

  const lower = (n: string) => frontFaceName(n).toLowerCase();
  const inDeck = new Set([target.name, ...input.deckNames].map(lower));
  const allowed = identity && new Set(identity);
  const deck = deckProfileFor(input.deckNames, target.name);

  // A card that only works with a creature type needs the deck to run it.
  const typeCounts = new Map<string, number>();
  for (const name of input.deckNames) {
    for (const t of typesCaredAbout(index.get(name), index)) {
      typeCounts.set(t, (typeCounts.get(t) ?? 0) + 1);
    }
  }
  const own = new Set(typesCaredAbout(q, index));
  const similar = RUNTIME_SOURCES.similarRank?.(target.name) ?? null;

  const scored: Array<{ row: JobRow; facts?: CardFacts; owned: boolean }> = [];
  for (const c of index.cards) {
    if (allowed && [...c.identity].some((x) => !allowed.has(x))) continue;
    const key = lower(c.name);
    if (inDeck.has(key)) continue;
    const job = q ? jobOverlap(q, c, index.idf) : 0;
    const listed = !!similar && getByCardName(similar, c.name) !== undefined;
    if (job < JOB_WITH_FACTS && !listed) continue;
    if (defining.length > 0 && !defining.some((t) => c.tags.includes(t))) continue;
    if (typeof multiMana === 'number' && !c.tags.includes(multiMana)) continue;
    const owned = ownedNames.has(c.name.toLowerCase()) || ownedNames.has(key);
    const inclusion = inclusionMap[c.name] ?? inclusionMap[frontFaceName(c.name)] ?? 0;
    if (!listed && !inclusion && (c.rank === null || c.rank > MAX_RANK)) continue;
    const facts = getCardFacts(c.name);
    if (facts && facts.types.includes('land') !== land) continue;
    const cmv = facts?.mv ?? null;
    if (!land && !scales && mv !== null && cmv !== null && cmv > mv + MAX_MV_ABOVE) continue;
    if (typesCaredAbout(c, index).some((t) => !own.has(t) && (typeCounts.get(t) ?? 0) < 2)) {
      continue;
    }

    const s = qf && facts ? scoreSubstitute(qf, facts, RUNTIME_SOURCES, { role, deck }) : null;
    const fits = job >= JOB_ALONE || listed || (s !== null && s.score >= SIMILAR_FLOOR);
    if (!fits) continue;

    const popularity = c.rank === null ? 0 : 1 - Math.log(c.rank) / Math.log(40000);
    const dearer = !scales && mv !== null && cmv !== null ? cmv - mv : 0;
    const score =
      12 * job +
      0.7 * (s?.score ?? 0) +
      5 * popularity +
      3 * (inclusion / 100) -
      (dearer > 0 ? 1.5 * dearer : -0.3 * dearer);
    scored.push({
      owned,
      facts,
      row: {
        name: c.name,
        score,
        whyFactors:
          qf && facts && s ? substituteFactors(qf, facts, s, { mana: 'all', edhrec: true }) : [],
      },
    });
  }
  scored.sort((a, b) => b.row.score - a.row.score || a.row.name.localeCompare(b.row.name));
  const floor = KEEP_SHARE * (scored[0]?.row.score ?? 0);
  const top = (owned: boolean) =>
    scored
      .filter((x) => x.owned === owned && x.row.score >= floor)
      .slice(0, perList)
      .map((x) => x.row);
  return { owned: top(true), discovery: top(false) };
}
