// A stack's printing identity and the Row one printing of it stands for.
// Kept out of deck-display-rows.ts so that file stays under its size ceiling;
// `buildRows` groups sub-rows by `printingKeyOf`, and the sub-row menus are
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
