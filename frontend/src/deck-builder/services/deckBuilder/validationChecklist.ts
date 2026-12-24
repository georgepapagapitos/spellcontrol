import { CASTABLE_FLOOR } from '@/lib/deck-analysis/castability';
import type { WinConditionAnalysis } from '../winConditions/types';
import { bandFor, headlineFor } from './planScore';
import { isBasicLandName } from '@/lib/collection/allocations';
import { isTopHeavyAvgMv } from '@/lib/deck-analysis/average-mana-value';
import type { DeckFormatConfig } from '@/deck-builder/types';
import { getMaxCopies, illegalPairSentence, type IllegalPair } from '@/lib/deck/deck-validation';

/** A single deck-health gate. `fail` = hard rule (legality); `warn` = soft target. */
export type CheckStatus = 'pass' | 'warn' | 'fail' | 'pending';

export interface ValidationCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** A miss on lands, colors or a core role: build health can't read "Dialed in" over it. */
  blocksDialedIn?: boolean;
}

export interface ValidationResult {
  checks: ValidationCheck[];
  passCount: number;
  total: number;
  /** Hard-rule failures (size / sideboard size / identity / singleton / card legality). */
  hardFails: number;
  /** Soft-target shortfalls (role counts / curve). */
  softWarns: number;
  /** The deck should have role targets and none are known (EDHREC unreachable,
   *  no page, still loading): the role counts were not checked at all. */
  rolesUnchecked: boolean;
  /** A foundation check is still being worked out, so no band can be claimed. */
  pending?: boolean;
}

/**
 * The verdict tone vocabulary the roll-up emits. Defined here (not imported from
 * the component layer) so the service stays UI-free; VerdictBadge's `VerdictTone`
 * is a superset, so these values stay assignable to it at the call sites.
 */
export type ValidationTone = 'success' | 'warn' | 'err';

export interface ValidationSummary {
  tone: ValidationTone;
  label: string;
  reason: string;
}

/**
 * Roll the checklist up into one headline verdict: tone + a short label
 * ("All clear" / "N to tune" / "N to fix") + the pass-ratio reason. Shared by the
 * ValidationChecklist chip and the Stats-tab hero so there's one verdict roll-up.
 */
export function summarizeValidation(result: ValidationResult): ValidationSummary {
  const { passCount, total, hardFails, softWarns, rolesUnchecked } = result;
  const reason = `${passCount} of ${total} checks pass.${
    rolesUnchecked ? " Role counts weren't checked." : ''
  }`;
  if (hardFails > 0) {
    return { tone: 'err', label: `${hardFails} to fix`, reason };
  }
  if (softWarns > 0) {
    return { tone: 'warn', label: `${softWarns} to tune`, reason };
  }
  // Unfinished is neither a pass nor clear.
  if (result.pending) return { tone: 'warn', label: 'Checking…', reason };
  // "All clear" would claim the role counts passed when nobody looked.
  if (rolesUnchecked) return { tone: 'warn', label: 'Roles unchecked', reason };
  return { tone: 'success', label: 'All clear', reason };
}

export interface ValidationInput {
  /** The full deck incl. commander(s) — each card's name / type_line / cmc /
   *  color_identity, and the text that lifts its copy limit. */
  cards: Array<{
    name: string;
    oracle_text?: string;
    type_line?: string;
    cmc?: number;
    color_identity?: string[];
  }>;
  /** The deck's legal color identity (commander union). Omit to skip the identity gate. */
  commanderIdentity?: string[];
  roleCounts?: Record<string, number>;
  roleTargets?: Record<string, number>;
  /** True for a deck that gets role targets (it has a commander). */
  expectsRoleTargets?: boolean;
  /** How many of the deck's card-draw cards are tutors: they find one card, not more. */
  drawTutors?: number;
  /** Counterspells, which answer a threat as removal does. */
  counterspells?: number;
  /** The land count the Coach would act on, and the range no screen argues with. */
  lands?: { count: number; range: [number, number] };
  /** Share of games with a spell's colors on its turn, 0 to 1 (the Color panel's read). */
  castableAverage?: number | null;
  /** Colors whose own cards mostly can't be cast, as words ("blue"). */
  starvedColors?: string[];
  /** That read is still running: unknown is neither a pass nor a fail. */
  castablePending?: boolean;
  /** Lands that always enter tapped, out of all lands. */
  taplands?: { tapped: number; lands: number };
  /** Average mana value of the deck (from the mana analysis). */
  averageCmc?: number;
  /** The deck's format rules — total size (commander[s] included) and the
   *  per-name copy limit. Omit to gate as Commander (100 cards, singleton). */
  format?: Pick<DeckFormatConfig, 'deckSize' | 'maxCopies'> & { label?: string };
  /** Names of cards not legal in the format (banned included), from the deck's
   *  legality check. Omit to skip the legality gate. */
  illegalCardNames?: string[];
  /** A command zone pairing the rules refuse (deck-validation's 'invalid-pair'). */
  illegalPair?: IllegalPair | null;
  /** The registered sideboard's card count and the cap the format enforces
   *  (`sideboardLimit`). Omit for a format with no cap: Commander's sideboard
   *  is a holding pile, and Considering never counts. */
  sideboard?: { count: number; limit: number };
}

/** Over this share of lands entering tapped, every turn starts late. */
export const TAPPED_CEILING = 1 / 3;

/**
 * A core role far enough short to hold build health back and reach the Coach:
 * under half its target. Anything closer is a row in the checks, not a verdict:
 * healthy precons sit three short.
 */
export function roleFarShort(role: string, have: number, want: number): boolean {
  return want > 0 && role !== 'boardwipe' && have * 2 < want;
}

/** Does this land enter tapped every time (no "unless", no price to pay)? */
export function alwaysEntersTapped(card: { oracle_text?: string }): boolean {
  const text = (card.oracle_text ?? '').toLowerCase();
  return (
    /\benters (?:the battlefield )?tapped\b/.test(text) &&
    !/\bunless\b|\bif you don't\b|\byou may\b|\bif you control\b/.test(text)
  );
}

/** Counterspells among the nonland cards. */
export function countCounterspells(
  cards: readonly { oracle_text?: string; type_line?: string }[]
): number {
  return cards.filter(
    (c) =>
      !(c.type_line ?? '').split('//')[0].includes('Land') &&
      /\bcounter target [^.]*\bspell\b/i.test(c.oracle_text ?? '')
  ).length;
}

/**
 * The one reading of build health. Every place that words a verdict asks this,
 * so no two of them can disagree. `null` parts are not said: an unfinished or
 * unchecked deck has no verdict, and a high score over a failing row is not
 * "Dialed in".
 */
export function healthVerdict(
  overall: number,
  result: ValidationResult
): { band: string | null; headline: string | null } {
  if (healthHeldBack(result)) return { band: bandFor(0), headline: null };
  if (result.pending || (result.rolesUnchecked && overall >= 90)) {
    return { band: null, headline: null };
  }
  // With a row missed, the most a score says is that a few cards need tuning,
  // and "Dialed in" is not said at all.
  if (result.hardFails + result.softWarns === 0) {
    return { band: bandFor(overall), headline: headlineFor(overall) };
  }
  const said = Math.min(overall, 89);
  const band = bandFor(said) === bandFor(100) ? null : bandFor(said);
  return { band, headline: headlineFor(said) };
}

/** Lands that always enter tapped, out of all lands. */
export function countTaplands(cards: readonly { oracle_text?: string; type_line?: string }[]): {
  tapped: number;
  lands: number;
} {
  const lands = cards.filter((c) => (c.type_line ?? '').split('//')[0].includes('Land'));
  return { tapped: lands.filter(alwaysEntersTapped).length, lands: lands.length };
}

/** A deck that wins with its own board: a wipe works against it, so no screen
 *  leads with one. */
export function coachRoleTargets(
  targets: Record<string, number>,
  winConditions: WinConditionAnalysis | undefined
): Record<string, number> {
  const win = winConditions?.primary?.category;
  if (win !== 'go-wide' && win !== 'combat') return targets;
  return { ...targets, boardwipe: 0 };
}

/** True when a check says the deck can't be called "Dialed in". */
export function healthHeldBack(result: ValidationResult): boolean {
  return result.hardFails > 0 || result.checks.some((c) => c.blocksDialedIn);
}

/** Fallback format rules when no config is passed: Commander (commander[s] + 99). */
const DEFAULT_FORMAT: Required<ValidationInput>['format'] = { deckSize: 100, maxCopies: 1 };

/** Tolerant role lookup — counts/targets share keys but casing varies by source. */
function roleValue(map: Record<string, number> | undefined, ...keys: string[]): number | undefined {
  if (!map) return undefined;
  for (const k of keys) if (typeof map[k] === 'number') return map[k];
  return undefined;
}

/**
 * A pass/fail deck-health checklist for the Stats board: a legality gate
 * (size / sideboard size / color identity / singleton / card legality) plus the soft role + curve targets. Pure —
 * derived from the live card list and the role analysis, no decision logic.
 */
export function buildValidationChecklist(input: ValidationInput): ValidationResult {
  const { cards, commanderIdentity, roleCounts, roleTargets, averageCmc } = input;
  const { deckSize, maxCopies, label: formatLabel = 'Commander' } = input.format ?? DEFAULT_FORMAT;
  const checks: ValidationCheck[] = [];

  // ── Hard rules ──────────────────────────────────────────────────────────
  const size = cards.length;
  checks.push({
    id: 'size',
    label: 'Deck size',
    status: size === deckSize ? 'pass' : 'fail',
    detail: `${size} / ${deckSize} cards`,
  });

  if (input.sideboard) {
    const { count, limit } = input.sideboard;
    checks.push({
      id: 'sideboard-size',
      label: 'Sideboard size',
      status: count <= limit ? 'pass' : 'fail',
      detail: `${count} / ${limit} cards`,
    });
  }

  if (commanderIdentity) {
    const legal = new Set(commanderIdentity);
    const offColor = cards.filter((c) => (c.color_identity ?? []).some((k) => !legal.has(k)));
    checks.push({
      id: 'identity',
      label: 'Commander identity',
      status: offColor.length === 0 ? 'pass' : 'fail',
      detail:
        offColor.length === 0
          ? 'all on-color'
          : `${offColor.length} off-color card${offColor.length === 1 ? '' : 's'}`,
    });
  }

  const nameCounts = new Map<string, number>();
  const limits = new Map<string, number>();
  for (const c of cards) {
    if (isBasicLandName(c.name)) continue; // basics may repeat
    nameCounts.set(c.name, (nameCounts.get(c.name) ?? 0) + 1);
    // Relentless Rats, Nazgûl and friends raise their own limit.
    limits.set(c.name, getMaxCopies({ name: c.name, oracle_text: c.oracle_text }, maxCopies === 1));
  }
  const over = [...nameCounts].filter(([name, n]) => n > limits.get(name)!).length;
  checks.push({
    id: 'singleton',
    label: maxCopies === 1 ? 'Singleton' : 'Copy limit',
    status: over === 0 ? 'pass' : 'fail',
    detail:
      over === 0
        ? maxCopies === 1
          ? 'no duplicates'
          : `max ${maxCopies} copies of a card`
        : maxCopies === 1
          ? `${over} duplicate name${over === 1 ? '' : 's'}`
          : `${over} name${over === 1 ? '' : 's'} over ${maxCopies} copies`,
  });

  if (input.illegalCardNames) {
    const illegal = input.illegalCardNames.length;
    const pair = input.illegalPair;
    const cards =
      illegal === 0
        ? null
        : illegal === 1
          ? `${input.illegalCardNames[0]} isn't legal in ${formatLabel}`
          : `${illegal} cards not legal in ${formatLabel}`;
    checks.push({
      id: 'legal',
      label: 'Card legality',
      status: illegal === 0 && !pair ? 'pass' : 'fail',
      detail:
        [pair ? illegalPairSentence(pair) : null, cards].filter(Boolean).join('; ') || 'all legal',
    });
  }

  // ── Soft targets ────────────────────────────────────────────────────────
  const roleSpecs: Array<{ id: string; label: string; have?: number; want?: number }> = [
    {
      id: 'ramp',
      label: 'Ramp count',
      have: roleValue(roleCounts, 'ramp'),
      want: roleValue(roleTargets, 'ramp'),
    },
    {
      id: 'removal',
      label: 'Removal count',
      have: roleValue(roleCounts, 'singleRemoval', 'removal'),
      want: roleValue(roleTargets, 'singleRemoval', 'removal'),
    },
    {
      id: 'cardDraw',
      label: 'Card draw count',
      have: roleValue(roleCounts, 'cardDraw', 'cardAdvantage'),
      want: roleValue(roleTargets, 'cardDraw', 'cardAdvantage'),
    },
    {
      id: 'boardwipe',
      label: 'Board wipe count',
      have: roleValue(roleCounts, 'boardWipes', 'boardwipe'),
      want: roleValue(roleTargets, 'boardWipes', 'boardwipe'),
    },
  ];
  const rolesUnchecked =
    !!input.expectsRoleTargets && roleSpecs.every((s) => typeof s.want !== 'number');
  for (const spec of roleSpecs) {
    if (typeof spec.want !== 'number') continue; // no target → nothing to gate
    const have = spec.have ?? 0;
    const tutors = spec.id === 'cardDraw' ? (input.drawTutors ?? 0) : 0;
    const counters = spec.id === 'removal' ? (input.counterspells ?? 0) : 0;
    const short = have < spec.want;
    // One count everywhere; what changes its reading is said beside a miss.
    const beside = !short
      ? ''
      : tutors > 0
        ? `, ${tutors === 1 ? '1 is a tutor' : `${tutors} are tutors`}`
        : counters > 0
          ? `, plus ${counters} counterspell${counters === 1 ? '' : 's'}`
          : '';
    checks.push({
      id: spec.id,
      label: spec.label,
      status: short ? 'warn' : 'pass',
      detail: `${have} / ${spec.want}${beside}`,
      blocksDialedIn: short && roleFarShort(spec.id, have - tutors + counters, spec.want),
    });
  }

  if (input.lands) {
    const { count, range } = input.lands;
    const off = count < range[0] || count > range[1];
    checks.push({
      id: 'lands',
      label: 'Land count',
      status: off ? 'warn' : 'pass',
      detail: off ? `${count}, aim for ${range[0]} to ${range[1]}` : `${count}`,
      // Only a real shortage breaks games: a land or three under the range, or
      // a few extra, doesn't. A range starting under 31 is a fast-mana bracket,
      // where a short count is the plan.
      blocksDialedIn: range[0] >= 31 && count < range[0] - 3,
    });
  }

  if (input.castablePending) {
    checks.push({
      id: 'castable',
      label: 'Colors on curve',
      status: 'pending',
      detail: 'Checking…',
    });
  } else if (typeof input.castableAverage === 'number') {
    const starved = input.starvedColors ?? [];
    const short = input.castableAverage < CASTABLE_FLOOR || starved.length > 0;
    checks.push({
      id: 'castable',
      label: 'Colors on curve',
      status: short ? 'warn' : 'pass',
      // The average hides a color only a few cards need: name it.
      detail: starved.length
        ? `short on ${starved.join(' and ')}`
        : `${Math.round(input.castableAverage * 100)}%${short ? ' on average' : ''}`,
      blocksDialedIn: short,
    });
  }

  if (input.taplands && input.taplands.lands > 0) {
    const { tapped, lands } = input.taplands;
    const slow = tapped > lands * TAPPED_CEILING;
    checks.push({
      id: 'tapped',
      label: 'Tapped lands',
      status: slow ? 'warn' : 'pass',
      detail: `${tapped} of ${lands}${slow ? ' always enter tapped' : ''}`,
    });
  }

  if (typeof averageCmc === 'number') {
    checks.push({
      id: 'curve',
      label: 'Curve',
      // Same cutoff as the analysis verdict and the summary (E1078); this was 3.5.
      status: isTopHeavyAvgMv(averageCmc) ? 'warn' : 'pass',
      detail: `Avg mana value ${averageCmc.toFixed(2)}${isTopHeavyAvgMv(averageCmc) ? ', top-heavy' : ''}`,
    });
  }

  const passCount = checks.filter((c) => c.status === 'pass').length;
  const hardFails = checks.filter((c) => c.status === 'fail').length;
  const softWarns = checks.filter((c) => c.status === 'warn').length;
  return {
    checks,
    passCount,
    total: checks.filter((c) => c.status !== 'pending').length,
    hardFails,
    softWarns,
    rolesUnchecked,
    pending: input.castablePending,
  };
}
