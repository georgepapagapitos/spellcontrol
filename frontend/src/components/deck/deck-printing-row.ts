// A stack's printing identity and the Row one printing of it stands for.
// Kept out of deck-display-rows.ts so that file stays under its size ceiling;
// `buildRows` groups sub-rows by `slotPrintingKey`, and the sub-row menus are
// built from `printingSubRow`.
import type { ScryfallCard } from '@/deck-builder/types';
import type { PrintingGroup, Row } from './deck-display-rows';

/** A slot's printing identity: set + collector number, else the card id. The
 *  key `buildRows` groups a stack's sub-rows by, and the edit scopes reuse. */
export function printingKeyOf(
  card: Pick<ScryfallCard, 'set' | 'collector_number' | 'id' | 'name'>
): string {
  return card.set && card.collector_number
    ? `${card.set}|${card.collector_number}`
    : card.id || card.name;
}

/**
 * A stack's sub-row identity: the printing, plus the finish of the owned copy
 * bound to the slot when that copy is this printing and not nonfoil. A foil
 * and a nonfoil copy of one printing are different cards on the table, so they
 * are separate lines, and each line's Foil badge is true of every copy in it.
 */
export function slotPrintingKey(
  card: Pick<ScryfallCard, 'set' | 'collector_number' | 'id' | 'name'>,
  bound: { scryfallId: string; finish?: string } | undefined
): string {
  const key = printingKeyOf(card);
  return bound && bound.scryfallId === card.id && bound.finish && bound.finish !== 'nonfoil'
    ? `${key}|${bound.finish}`
    : key;
}

/**
 * The Row one printing of a stack stands for, so the sub-row's ⋮ and
 * right-click menus come out of the same `deckCardActions` as the row's. The
 * per-slot counts are the stack's; the printing-scoped menu offers nothing
 * that reads them.
 */
export function printingSubRow(row: Row, p: PrintingGroup): Row {
  return {
    ...row,
    card: p.card,
    qty: p.qty,
    slotIds: p.slotIds,
    printings: [p],
    price: p.price,
    proxyPrice: p.proxyPrice,
    printingScope: true,
  };
}
