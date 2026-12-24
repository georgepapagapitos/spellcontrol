/**
 * Pure deck-analysis utilities — composition, role classification, and
 * format-aware deficit / excess detection. Distinct from the deck-builder's
 * `deckAnalyzer` (which is bound to the generator's pacing model and assumes
 * generator metadata is present). This module works on any deck the user
 * has in front of them by reading ScryfallCard payloads + the global tagger.
 */

import type { ScryfallCard, DeckFormat } from '@/deck-builder/types';
import { Archetype } from '@/deck-builder/types';
import {
  averageNonlandMv,
  isTopHeavyAvgMv,
  LOW_CURVE_AVG_MV,
} from '@/lib/deck-analysis/average-mana-value';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { deckMainboardSize } from '@/lib/deck/deck-validation';
import { computeAutoLandCount } from '@/deck-builder/services/deckBuilder/targetCounts';
import {
  getCardRole,
  getCardDrawSubtype,
  getAllCardRoles,
  type RoleKey,
} from '@/deck-builder/services/tagger/client';
import { bracketReference } from '@/deck-builder/services/deckBuilder/roleBasis';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';

export type RoleStatus = 'low' | 'ok' | 'high';

export interface RoleHealth {
  /** Stable identifier — used as React keys + i18n labels. */
  key: RoleKey | 'lands';
  label: string;
  count: number;
  /** Recommended range [min, max] given the deck's format. */
  range: [number, number];
  status: RoleStatus;
  /** Short verdict the user can read at a glance, e.g. "Add 3-5 more". */
  message: string;
  /** Slot ids contributing to this count, in deck order. */
  contributingSlotIds: string[];
  /** Lands row only: the curve-derived suggested land count (Karsten's
   *  formula — the same model the generator's auto land count uses — fed
   *  the deck's REAL nonland average MV and ramp count). Present only when
   *  computable: commander-like format, tagger loaded, and a stable nonland
   *  sample; the static format band applies otherwise. */
  suggested?: number;
  /** Lands row only: `count` plus half of each spell // land card, what the range is read against. */
  effective?: number;
  /** Lands row only: what `suggested` is for, as copy ("this curve"). */
  basis?: string;
}

export interface CurveBucket {
  /** Bucketed CMC. `7` is the open-ended "7+" bucket. */
  cmc: number;
  count: number;
}

export interface CurveAnalysis {
  buckets: CurveBucket[];
  averageCmc: number;
  /** Average of the rounded, capped-at-7 buckets. Only the AI prompt reads it, so its
   *  value stays what it was before E1078; screens use `averageCmc`. */
  promptAverageCmc: number;
  /** Max non-land CMC; informs the verdict. */
  peak: number;
  verdict: 'top-heavy' | 'curve-ok' | 'low-curve';
  message: string;
}

export interface TypeBreakdown {
  creatures: number;
  instants: number;
  sorceries: number;
  artifacts: number;
  enchantments: number;
  planeswalkers: number;
  battles: number;
  lands: number;
  other: number;
}

export interface ColorIdentityCheck {
  commanderColors: string[];
  offColorCards: { slotId: string; cardName: string; offColors: string[] }[];
}

export interface DeckAnalysisInput {
  format: DeckFormat;
  commander: ScryfallCard | null;
  partnerCommander: ScryfallCard | null;
  mainboard: { slotId: string; card: ScryfallCard }[];
  /** The deck's bracket: land advice stays quiet inside its reference range. */
  bracket?: number | null;
}

export interface DeckAnalysisResult {
  totalNonCommander: number;
  expectedSize: number;
  sizeDelta: number; // negative = under, positive = over
  types: TypeBreakdown;
  curve: CurveAnalysis;
  roles: RoleHealth[];
  colorIdentity: ColorIdentityCheck;
  /** True when tagger data is loaded; role counts use the tagger.
   *  When false, only lands / curve / types are meaningful. */
  taggerReady: boolean;
}

/**
 * Recommended role ranges by format. Numbers reflect the conventional
 * Commander deckbuilding advice (e.g. 8–12 ramp / 8–12 draw / 5–8 spot
 * removal / 2–4 wipes) and scale down for 60-card formats.
 */
function getRoleTargets(format: DeckFormat): Record<RoleKey | 'lands', [number, number]> {
  const cfg = DECK_FORMAT_CONFIGS[format];
  const isCommanderLike = cfg.hasCommander && cfg.mainboardSize >= 99;
  if (isCommanderLike) {
    return {
      lands: cfg.landRange ?? [35, 38],
      ramp: [8, 12],
      cardDraw: [8, 12],
      removal: [5, 8],
      boardwipe: [2, 4],
    };
  }
  // 60-card formats (standard / pauper / brawl)
  return {
    lands: cfg.landRange ?? [22, 26],
    ramp: [0, 4],
    cardDraw: [4, 8],
    removal: [3, 6],
    boardwipe: [1, 3],
  };
}

// Canonical role labels. `cardDraw` standardizes on "Card advantage" to match
// lib/deck-analysis/role-badges.ts ROLE_TITLES (the app-wide source of truth) — see the
// deck-analysis IA redesign. `removal`/`boardwipe` keep the analysis-specific
// "Spot removal"/"Board wipes" wording, which is deliberately more precise here
// than the generic ROLE_TITLES labels.
const ROLE_LABELS: Record<RoleKey | 'lands', string> = {
  lands: 'Lands',
  ramp: 'Ramp',
  cardDraw: 'Card advantage',
  removal: 'Spot removal',
  boardwipe: 'Board wipes',
};

function statusFor(count: number, range: [number, number]): RoleStatus {
  if (count < range[0]) return 'low';
  if (count > range[1]) return 'high';
  return 'ok';
}

/** Landfall decks run lands past what a curve needs; never told to trim below this. */
const LANDFALL_LAND_CEILING = 42;

/** Card list → is landfall one of its engines. Reading every card's text for it
 *  on each land count of every screen is the same answer several times over. */
const landfallByList = new Map<string, boolean>();

function isLandfallDeck(mainboard: DeckAnalysisInput['mainboard']): boolean {
  const key = [...new Set(mainboard.map((m) => m.card.name))].sort().join('|');
  let answer = landfallByList.get(key);
  if (answer === undefined) {
    answer = analyzeDeckSynergy(mainboard.map((m) => m.card)).invested.includes('landfall');
    if (landfallByList.size >= 8)
      landfallByList.delete(landfallByList.keys().next().value as string);
    landfallByList.set(key, answer);
  }
  return answer;
}

/**
 * The land counts no screen argues with: within one of the curve's own figure,
 * widened to the bracket's measured range (`bracketReference`), so advice can't
 * contradict the range the Roles panel prints for the same deck.
 */
export function landRangeFor(
  suggested: number,
  bracket: number | null | undefined,
  landfall: boolean
): [number, number] {
  let [lo, hi] = [suggested - 1, suggested + 1];
  if (bracket) {
    const [refLo, refHi] = bracketReference(bracket as 1 | 2 | 3 | 4 | 5)
      .lands.split(' to ')
      .map(Number);
    lo = Math.min(lo, refLo);
    hi = Math.max(hi, refHi);
  }
  return [lo, landfall ? Math.max(hi, LANDFALL_LAND_CEILING) : hi];
}

/** Nonland cards needed before the curve average is stable enough to trust
 *  Karsten's formula — below this the static format band applies (a mid-build
 *  deck's average MV swings too hard per card to coach a precise count). */
const MIN_LAND_SUGGESTION_SAMPLE = 40;

/** Lands-row copy when the curve-derived (Karsten) suggestion applies.
 *  Deltas are stated against the suggestion itself so the advice matches the
 *  Next-Best-Move hero ("Add 3" here means the same 3 there). */
function landsMessageFor(
  count: number,
  range: [number, number],
  suggested: number,
  avgCmc: number,
  rampCount: number,
  goal: string
): string {
  const basis = `avg mana value ${avgCmc.toFixed(1)}, ${rampCount} ramp`;
  if (count < range[0]) {
    return `Add ${suggested - count} to reach ~${suggested} for ${goal} (${basis}).`;
  }
  if (count > range[1]) {
    return `${count - suggested} over the ~${suggested} ${goal} needs (${basis}). Swap for spells.`;
  }
  return `In range of the ~${suggested} ${goal} needs (${basis}).`;
}

function messageFor(role: string, count: number, range: [number, number]): string {
  const [lo, hi] = range;
  if (count < lo) {
    const delta = lo - count;
    if (role === 'lands') {
      return `${delta} below the floor of ${lo} for this format.`;
    }
    return `Add ${delta}${count + 1 < hi ? `–${hi - count}` : ''} more. ${lo}–${hi} is healthy.`;
  }
  if (count > hi) {
    return `${count - hi} over the typical ceiling of ${hi}. Trim for flex slots.`;
  }
  return `In the healthy ${lo}–${hi} range.`;
}

/**
 * Classify the type line into a single primary bucket. Honors split / DFC
 * cards by reading the front face only — Scryfall's `type_line` already
 * joins faces with " // ".
 */
function bucketType(card: ScryfallCard): keyof TypeBreakdown {
  const front = (card.type_line ?? '').split('//')[0].toLowerCase();
  if (front.includes('land')) return 'lands';
  if (front.includes('creature')) return 'creatures';
  if (front.includes('planeswalker')) return 'planeswalkers';
  if (front.includes('battle')) return 'battles';
  if (front.includes('instant')) return 'instants';
  if (front.includes('sorcery')) return 'sorceries';
  if (front.includes('artifact')) return 'artifacts';
  if (front.includes('enchantment')) return 'enchantments';
  return 'other';
}

function isLand(card: ScryfallCard): boolean {
  return bucketType(card) === 'lands';
}

/**
 * Bucket a card's CMC into the curve. Lands are excluded entirely (their
 * cmc is 0 but it doesn't reflect tempo). MDFCs land-flipping spells are
 * still counted by CMC since you'll usually cast them.
 */
function curveCmc(card: ScryfallCard): number | null {
  if (isLand(card)) return null;
  const raw = card.cmc;
  if (raw == null || Number.isNaN(raw)) return null;
  const rounded = Math.round(raw);
  return rounded > 7 ? 7 : Math.max(0, rounded);
}

function buildCurve(cards: ScryfallCard[]): CurveAnalysis {
  const buckets: CurveBucket[] = Array.from({ length: 8 }, (_, cmc) => ({ cmc, count: 0 }));
  let peak = 0;
  let bucketTotal = 0;
  let bucketWeighted = 0;
  for (const card of cards) {
    const cmc = curveCmc(card);
    if (cmc == null) continue;
    buckets[cmc].count += 1;
    bucketTotal += 1;
    bucketWeighted += cmc;
    if (cmc > peak) peak = cmc;
  }
  // Uncapped and unrounded (E1078): the buckets above are display-only.
  const averageCmc = averageNonlandMv(cards.filter((c) => !isLand(c)));
  // Verdict: bucket the average against rough thresholds. These match the
  // common rule of thumb that EDH curves should average ~3.0–3.5; below
  // ~2.5 suggests a fast deck (or a misclassified land base), above ~3.8
  // suggests a top-heavy deck likely to brick on opening hands.
  let verdict: CurveAnalysis['verdict'] = 'curve-ok';
  let message = `Average mana value ${averageCmc.toFixed(2)}: comfortable middle.`;
  if (isTopHeavyAvgMv(averageCmc)) {
    verdict = 'top-heavy';
    message = `Average mana value ${averageCmc.toFixed(2)}: top-heavy. Expect slow starts.`;
  } else if (averageCmc > 0 && averageCmc < LOW_CURVE_AVG_MV) {
    verdict = 'low-curve';
    message = `Average mana value ${averageCmc.toFixed(2)}: fast deck. Make sure threats stay relevant late.`;
  }
  const promptAverageCmc = bucketTotal > 0 ? bucketWeighted / bucketTotal : 0;
  return { buckets, averageCmc, promptAverageCmc, peak, verdict, message };
}

function buildTypes(cards: ScryfallCard[]): TypeBreakdown {
  const out: TypeBreakdown = {
    creatures: 0,
    instants: 0,
    sorceries: 0,
    artifacts: 0,
    enchantments: 0,
    planeswalkers: 0,
    battles: 0,
    lands: 0,
    other: 0,
  };
  for (const card of cards) {
    out[bucketType(card)] += 1;
  }
  return out;
}

function buildColorIdentityCheck(input: DeckAnalysisInput): ColorIdentityCheck {
  const commanderColors = new Set<string>();
  for (const c of input.commander?.color_identity ?? []) commanderColors.add(c);
  for (const c of input.partnerCommander?.color_identity ?? []) commanderColors.add(c);
  const colors = [...commanderColors];
  // No commander → no constraint to check.
  if (colors.length === 0) {
    return { commanderColors: colors, offColorCards: [] };
  }
  const offColorCards: ColorIdentityCheck['offColorCards'] = [];
  for (const { slotId, card } of input.mainboard) {
    const ci = card.color_identity ?? [];
    const off = ci.filter((c) => !commanderColors.has(c));
    if (off.length > 0) {
      offColorCards.push({ slotId, cardName: card.name, offColors: off });
    }
  }
  return { commanderColors: colors, offColorCards };
}

/**
 * Compute deck role health using the tagger. Each non-land card is counted
 * once per role it matches (so a "Beast Within"-style ramp+removal hybrid
 * shows up in both buckets). Lands get their own dedicated count.
 */
function buildRoles(
  input: DeckAnalysisInput,
  taggerReady: boolean,
  curve: CurveAnalysis
): RoleHealth[] {
  const targets = getRoleTargets(input.format);
  const slotsByRole: Record<RoleKey | 'lands', string[]> = {
    lands: [],
    ramp: [],
    cardDraw: [],
    removal: [],
    boardwipe: [],
  };
  for (const { slotId, card } of input.mainboard) {
    if (isLand(card)) {
      slotsByRole.lands.push(slotId);
      continue;
    }
    if (!taggerReady) continue;
    for (const role of getAllCardRoles(card.name)) {
      slotsByRole[role].push(slotId);
    }
  }
  // Curve-derived land suggestion: Karsten's formula (shared with the
  // generator's auto land count) fed the REAL deck — actual nonland average
  // MV and actual ramp count — instead of the generator's pre-build EDHREC
  // estimates. Gated on tagger readiness (ramp count needs it) and a stable
  // nonland sample; the wide static format band covers the rest.
  const cfg = DECK_FORMAT_CONFIGS[input.format];
  const isCommanderLike = cfg.hasCommander && cfg.mainboardSize >= 99;
  const nonlandSample = curve.buckets.reduce((n, b) => n + b.count, 0);
  // Karsten counts cheap card draw beside ramp, and a spell // land card as
  // part of a land; without both, cantrip and MDFC decks were told to add lands.
  const cheapDraw = !taggerReady
    ? 0
    : input.mainboard.filter(
        ({ card }) =>
          !isLand(card) &&
          (card.cmc ?? 0) <= 2 &&
          getCardRole(card.name) === 'cardDraw' &&
          getCardDrawSubtype(card.name) !== 'tutor'
      ).length;
  const modalLands = input.mainboard.filter(
    ({ card }) => !isLand(card) && card.card_faces?.some((face) => face.type_line?.includes('Land'))
  ).length;
  const suggestedLands =
    isCommanderLike && taggerReady && nonlandSample >= MIN_LAND_SUGGESTION_SAMPLE
      ? computeAutoLandCount(
          Archetype.GOODSTUFF,
          slotsByRole.ramp.length + cheapDraw,
          curve.averageCmc
        )
      : null;
  const order: (RoleKey | 'lands')[] = ['lands', 'ramp', 'cardDraw', 'removal', 'boardwipe'];
  return order.map((key) => {
    const contributingSlotIds = slotsByRole[key];
    const count = contributingSlotIds.length;
    if (key === 'lands' && suggestedLands != null) {
      const range = landRangeFor(suggestedLands, input.bracket, isLandfallDeck(input.mainboard));
      const effective = count + Math.round(modalLands / 2);
      // With a bracket the move is to the nearest edge of its range: a curve
      // figure past it told a 22-land cEDH deck to add 16.
      const inside = effective >= range[0] && effective <= range[1];
      const edge = Math.min(range[1], Math.max(range[0], effective));
      const suggested = input.bracket && !inside ? edge : suggestedLands;
      const basis = suggested === suggestedLands ? 'this curve' : `a bracket ${input.bracket} deck`;
      return {
        key,
        label: ROLE_LABELS[key],
        count,
        range,
        status: statusFor(effective, range),
        message: landsMessageFor(
          effective,
          range,
          suggested,
          curve.averageCmc,
          slotsByRole.ramp.length,
          basis
        ),
        contributingSlotIds,
        suggested,
        effective,
        basis,
      };
    }
    const range = targets[key];
    return {
      key,
      label: ROLE_LABELS[key],
      count,
      range,
      status: statusFor(count, range),
      message: messageFor(key, count, range),
      contributingSlotIds,
    };
  });
}

export function analyzeDeck(input: DeckAnalysisInput, taggerReady: boolean): DeckAnalysisResult {
  const cards = input.mainboard.map((m) => m.card);
  const cfg = DECK_FORMAT_CONFIGS[input.format];
  const expectedSize = deckMainboardSize(cfg, input);
  const curve = buildCurve(cards);
  return {
    totalNonCommander: cards.length,
    expectedSize,
    sizeDelta: cards.length - expectedSize,
    types: buildTypes(cards),
    curve,
    roles: buildRoles(input, taggerReady, curve),
    colorIdentity: buildColorIdentityCheck(input),
    taggerReady,
  };
}

/** Helper for the suggestions panel — returns the role keys the deck is
 *  *short* on, ordered by severity (largest deficit first). Excludes
 *  lands since EDHREC land recs are noisy without color-fixing info. */
export function getRoleDeficits(analysis: DeckAnalysisResult): (RoleKey | 'lands')[] {
  return analysis.roles
    .filter((r) => r.status === 'low' && r.key !== 'lands')
    .sort((a, b) => b.range[0] - b.count - (a.range[0] - a.count))
    .map((r) => r.key);
}

/**
 * Filter a candidate card name to the role buckets the deck most needs.
 * Used by the suggestions panel to surface a "Top picks for what you lack"
 * list. Returns the matched role key or null.
 */
export function classifyCandidate(cardName: string): RoleKey | null {
  return getCardRole(cardName);
}
