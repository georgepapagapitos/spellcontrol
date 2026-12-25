import type { EnrichedCard } from '@/types/index';
import { finishLabel, gradeLabel, languageLabel } from './copy-kind';
import { formatMoney } from './format-money';

/**
 * Which copies of a stack leave first when it gets smaller (E1224). Every path
 * that removes N of several copies (the edit dialog's quantity, Remove copies,
 * a settled trade) orders them here, so none of them can take a written-on or
 * claimed copy while a plainer one is there.
 */

/** What outside the card row ties a physical copy down. */
export interface CopyClaims {
  /** Copies a deck or physical cube holds (`useAllocations`). */
  allocated: ReadonlyMap<string, { ownerName: string }>;
  /** Copies pinned to a binder. */
  pinned: ReadonlySet<string>;
}

/** Every copy pinned to any binder. */
export function pinnedCopies(binders: { pinnedCopyIds?: string[] }[] = []): Set<string> {
  return new Set(binders.flatMap((b) => b.pinnedCopyIds ?? []));
}

export const NO_CLAIMS: CopyClaims = { allocated: new Map(), pinned: new Set() };

/**
 * How much a removal would lose, most important first; lower leaves first.
 * What can't be replaced (altered, misprint, then a note) outranks what a
 * person can set again (override, pin), and that outranks bookkeeping (paid).
 */
function weight(c: EnrichedCard, claims: CopyClaims): number[] {
  const graded =
    Number(!!c.condition && c.condition !== 'nm') + Number(!!c.language && c.language !== 'en');
  return [
    Number(!!c.altered) + Number(!!c.misprint),
    Number(!!c.notes?.trim()),
    Number(c.priceOverride !== undefined) + Number(claims.pinned.has(c.copyId)),
    Number((c.acquiredPrice ?? 0) > 0),
    Number(claims.allocated.has(c.copyId)),
    // A proxy goes before a real card that carries no more than it does.
    Number(!c.proxy),
    graded,
  ];
}

/** Negative when `a` should leave before `b`. */
export function compareRemoval(a: EnrichedCard, b: EnrichedCard, claims: CopyClaims): number {
  const bw = weight(b, claims);
  for (const [i, n] of weight(a, claims).entries()) {
    if (n !== bw[i]) return n - bw[i];
  }
  return 0;
}

/** The `count` copies to remove; among equals the last in the list goes first. */
export function copiesToRemove(
  copies: EnrichedCard[],
  count: number,
  claims: CopyClaims
): EnrichedCard[] {
  return [...copies]
    .reverse()
    .sort((a, b) => compareRemoval(a, b, claims))
    .slice(0, Math.max(0, count));
}

/** What sets this copy apart, or '' for a plain one. */
function describeCopy(c: EnrichedCard, claims: CopyClaims): string {
  return [
    c.condition && c.condition !== 'nm' ? gradeLabel(c) : null,
    c.language && c.language !== 'en' ? c.language.toUpperCase() : null,
    ...marks(c, claims),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What is recorded about this copy, or ties it down, beyond its kind. */
function marks(c: EnrichedCard, claims: CopyClaims): (string | null)[] {
  const note = c.notes?.trim();
  const holder = claims.allocated.get(c.copyId);
  return [
    c.proxy ? 'proxy' : null,
    c.altered ? 'altered' : null,
    c.misprint ? 'misprint' : null,
    note ? `note “${note.length > 40 ? `${note.slice(0, 40)}…` : note}”` : null,
    (c.acquiredPrice ?? 0) > 0
      ? `paid ${formatMoney(c.acquiredPrice, { currency: c.acquiredCurrency ?? 'USD' })}`
      : null,
    c.priceOverride !== undefined
      ? `market override ${formatMoney(c.priceOverride, { currency: c.priceOverrideCurrency ?? 'USD' })}`
      : null,
    claims.pinned.has(c.copyId) ? 'pinned to a binder' : null,
    holder ? `in ${holder.ownerName}` : null,
  ];
}

/** "2 × …" for each kind of line, in the order given. */
function counted(lines: string[]): string[] {
  const counts = new Map<string, number>();
  for (const text of lines) counts.set(text, (counts.get(text) ?? 0) + 1);
  return [...counts].map(([text, n]) => (n > 1 ? `${n} × ${text}` : text));
}

/** Every copy leaving, plain or not, named in full: card, printing and kind. */
export function leavingLines(leaving: EnrichedCard[], claims: CopyClaims): string[] {
  return counted(
    leaving.map((c) => {
      const printing = [
        c.setCode ? `${c.setCode.toUpperCase()} #${c.collectorNumber}` : null,
        finishLabel(c.finish),
        gradeLabel(c),
        languageLabel(c),
        ...marks(c, claims),
      ];
      return `${c.name}: ${printing.filter(Boolean).join(' · ')}`;
    })
  );
}

/** One line per kind of copy being removed that isn't plain: "2 × LP · altered". */
export function removalLines(removed: EnrichedCard[], claims: CopyClaims): string[] {
  return counted(removed.map((c) => describeCopy(c, claims)).filter(Boolean));
}
