import type { Deck, DeckCard } from '@/store/decks';
import type { ScryfallCard } from '@/deck-builder/types';
import { slotPrintingKey } from '@/components/deck/deck-printing-row';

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

/** The owned copy a slot is bound to, as far as the scope needs it. */
export type BoundCopyOf = (copyId: string) => { scryfallId: string; finish?: string } | undefined;

/**
 * Which slot "One copy" changes, best first:
 * 1. a slot holding nothing: no owned copy, not a proxy, not released;
 * 2. a slot bound to a nonfoil copy;
 * 3. anything else (a foil copy, a proxy, a released slot).
 * So splitting a stack spends a missing copy before a sleeved one, and a foil
 * or a deliberate proxy is the last thing it touches. Ties keep deck order.
 */
function oneCopyRank(c: DeckCard, boundCopyOf: BoundCopyOf): number {
  if (c.proxy || c.released) return 2;
  if (!c.allocatedCopyId) return 0;
  const finish = boundCopyOf(c.allocatedCopyId)?.finish;
  return !finish || finish === 'nonfoil' ? 1 : 2;
}

/**
 * Which slots an Edit printing changes, and the choice the dialog offers.
 *
 * - From a printing sub-row: one copy of that printing by default, widened to
 *   every copy on that line or the whole stack. A line is a printing and the
 *   finish of its bound copies (slotPrintingKey), the same grouping the
 *   sub-rows render, so "All k" counts what the line shows.
 * - From a stack of one printing: every copy by default (the old behavior),
 *   or one copy, which is how a uniform stack splits.
 * - From a stack of several printings: every copy, said out loud, since no
 *   one printing speaks for the stack; one printing is edited from its sub-row.
 */
export function editScopeOf(
  deck: Deck,
  slot: EditingSlot,
  boundCopyOf: BoundCopyOf = () => undefined
): EditScope | null {
  const zone = zoneOfSlot(deck, slot.slotId);
  if (!zone) return null;
  const target = zone.find((c) => c.slotId === slot.slotId)!;
  const same = zone.filter((c) => c.card.name === target.card.name);
  const lineOf = (c: DeckCard) =>
    slotPrintingKey(c.card, c.allocatedCopyId ? boundCopyOf(c.allocatedCopyId) : undefined);
  const key = lineOf(target);
  const printing = same.filter((c) => lineOf(c) === key);
  const one = printing.reduce((best, c) =>
    oneCopyRank(c, boundCopyOf) < oneCopyRank(best, boundCopyOf) ? c : best
  ).slotId;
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
  const printings = new Set(same.map(lineOf)).size;
  if (printings > 1) {
    return {
      options: [all],
      initial: 'all',
      note: `Changes all ${same.length} copies. To change one printing, open the stack.`,
    };
  }
  return { options: [all, { value: 'one', label: 'One copy', slotIds: [one] }], initial: 'all' };
}
