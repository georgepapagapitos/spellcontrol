import type { Deck, DeckCard } from '@/store/decks';
import type { ScryfallCard } from '@/deck-builder/types';
import { printingKeyOf } from '@/components/deck/deck-printing-row';

/**
 * The slot Edit printing opened on. `from: 'printing'` is a stack's printing
 * sub-row, which edits one copy of that printing unless the person widens it.
 */
export interface EditingSlot {
  slotId: string;
  card: ScryfallCard;
  from?: 'printing';
}

export type EditScopeId = 'one' | 'printing' | 'all';

export interface EditScopeOption {
  value: EditScopeId;
  label: string;
  slotIds: string[];
}

export interface EditScope {
  options: EditScopeOption[];
  initial: EditScopeId;
  /** Shown in place of a choice when there is only one way to apply it. */
  note?: string;
}

/** The zone list holding a slot, so a sideboard edit stays in the sideboard. */
export function zoneOfSlot(deck: Deck, slotId: string): DeckCard[] | null {
  for (const list of [deck.cards, deck.sideboard, deck.considering ?? [], deck.extras ?? []]) {
    if (list.some((c) => c.slotId === slotId)) return list;
  }
  return null;
}

/**
 * Which slots an Edit printing changes, and the choice the dialog offers.
 *
 * - From a printing sub-row: one copy of that printing by default, widened to
 *   every copy of the printing or the whole stack.
 * - From a stack of one printing: every copy by default (the old behavior),
 *   or one copy, which is how a uniform stack splits.
 * - From a stack of several printings: every copy, said out loud, since no
 *   one printing speaks for the stack; one printing is edited from its sub-row.
 *
 * "One copy" takes a copy with no owned card bound to it when there is one,
 * so splitting a stack doesn't give up a card you sleeved.
 */
export function editScopeOf(deck: Deck, slot: EditingSlot): EditScope | null {
  const zone = zoneOfSlot(deck, slot.slotId);
  if (!zone) return null;
  const target = zone.find((c) => c.slotId === slot.slotId)!;
  const same = zone.filter((c) => c.card.name === target.card.name);
  const key = printingKeyOf(target.card);
  const printing = same.filter((c) => printingKeyOf(c.card) === key);
  const one = (printing.find((c) => !c.allocatedCopyId) ?? target).slotId;
  const all: EditScopeOption = {
    value: 'all',
    label: `All ${same.length} copies`,
    slotIds: same.map((c) => c.slotId),
  };

  if (slot.from === 'printing') {
    const options: EditScopeOption[] = [
      { value: 'one', label: printing.length > 1 ? 'One copy' : 'This copy', slotIds: [one] },
    ];
    if (printing.length > 1)
      options.push({
        value: 'printing',
        label: `All ${printing.length} of this printing`,
        slotIds: printing.map((c) => c.slotId),
      });
    if (same.length > printing.length) options.push(all);
    return { options, initial: 'one' };
  }

  if (same.length === 1) {
    return { options: [{ ...all, label: 'This copy' }], initial: 'all' };
  }
  const printings = new Set(same.map((c) => printingKeyOf(c.card))).size;
  if (printings > 1) {
    return {
      options: [all],
      initial: 'all',
      note: `Changes all ${same.length} copies. To change one printing, open the stack.`,
    };
  }
  return { options: [all, { value: 'one', label: 'One copy', slotIds: [one] }], initial: 'all' };
}
