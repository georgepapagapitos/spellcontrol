import type { WinConditionAnalysis } from '../winConditions/types';
import { isBasicLandName } from '@/lib/collection/allocations';
import type { DeckFormatConfig } from '@/deck-builder/types';
import { getMaxCopies, illegalPairSentence, type IllegalPair } from '@/lib/deck/deck-validation';

/**
 * One rule of the deck. There is no soft target: a count against a role or
 * curve target is information the Roles and curve panels show, never a miss.
 */
export type CheckStatus = 'pass' | 'fail' | 'pending';

export interface ValidationCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface ValidationResult {
  checks: ValidationCheck[];
  passCount: number;
  total: number;
  /** Rules broken (size / sideboard size / identity / singleton / legality / colors). */
  hardFails: number;
  /** A check is still being worked out, so nothing can be called clear. */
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
 * Roll the checklist up into one line: tone + a short label ("All clear" /
 * "N to fix") + the pass-ratio reason. Shared by the ValidationChecklist chip
 * and the Stats-tab hero so there's one roll-up.
 */
export function summarizeValidation(result: ValidationResult): ValidationSummary {
  const { passCount, total, hardFails } = result;
  const reason = `${passCount} of ${total} checks pass.`;
  if (hardFails > 0) return { tone: 'err', label: `${hardFails} to fix`, reason };
  // Unfinished is neither a pass nor clear.
  if (result.pending) return { tone: 'warn', label: 'Checking…', reason };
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
  /** Colors some spell needs and nothing produces, as words ("blue"). */
  unsourcedColors?: string[];
  /** That read is still running: unknown is neither a pass nor a fail. */
  colorsPending?: boolean;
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

/** Fallback format rules when no config is passed: Commander (commander[s] + 99). */
const DEFAULT_FORMAT: Required<ValidationInput>['format'] = { deckSize: 100, maxCopies: 1 };

/**
 * The deck checks for the Stats board: size, sideboard size, color identity,
 * copy limit, card legality, and that every color a spell needs is produced.
 * Pure — derived from the live card list, no decision logic.
 */
export function buildValidationChecklist(input: ValidationInput): ValidationResult {
  const { cards, commanderIdentity } = input;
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

  if (input.colorsPending) {
    checks.push({ id: 'colors', label: 'Mana colors', status: 'pending', detail: 'Checking…' });
  } else if (input.unsourcedColors) {
    const missing = input.unsourcedColors;
    checks.push({
      id: 'colors',
      label: 'Mana colors',
      status: missing.length ? 'fail' : 'pass',
      detail: missing.length ? `no ${missing.join(' or ')} source` : 'every color has a source',
    });
  }

  const passCount = checks.filter((c) => c.status === 'pass').length;
  const hardFails = checks.filter((c) => c.status === 'fail').length;
  return {
    checks,
    passCount,
    total: checks.filter((c) => c.status !== 'pending').length,
    hardFails,
    pending: input.colorsPending,
  };
}
