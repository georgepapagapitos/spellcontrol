/**
 * A stack's printing sub-row gets a menu built the same way as the row's,
 * scoped to that printing's slots: Edit printing (opening on one copy),
 * remove, and the zone moves. The card-level actions stay on the stack row.
 */
import { describe, it, expect, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { deckCardActions, type DeckCardActionCtx } from './deck-card-actions';
import type { PrintingGroup, Row } from './deck-display-rows';
import { printingSubRow } from './deck-printing-row';

const card = (id: string, set: string, cn: string) =>
  ({ id, name: 'Mountain', set, collector_number: cn, type_line: 'Basic Land' }) as ScryfallCard;
const DMU = card('m-dmu', 'dmu', '263');
const FDN = card('m-fdn', 'fdn', '279');

const group = (c: ScryfallCard, slotIds: string[]): PrintingGroup =>
  ({
    key: `${c.set}|${c.collector_number}`,
    card: c,
    qty: slotIds.length,
    slotIds,
    price: 0,
    proxyPrice: 0,
    setCode: c.set,
    collectorNumber: c.collector_number,
    foil: false,
    finish: 'nonfoil',
  }) as PrintingGroup;

const stack = {
  name: 'Mountain',
  qty: 5,
  card: DMU,
  slotIds: ['a', 'b', 'c', 'd', 'e'],
  printings: [group(DMU, ['a', 'b']), group(FDN, ['c', 'd', 'e'])],
  tags: ['Lands'],
  allocatedQty: 2,
  claimedElsewhereQty: 1,
  releasedQty: 0,
  proxyQty: 0,
  ownedProxyQty: 0,
  isPartner: false,
} as unknown as Row;

const everything = (row: Row): DeckCardActionCtx => ({
  row,
  moveZone: 'sideboard',
  onEditCard: vi.fn(),
  onSetQty: vi.fn(),
  onRemoveCard: vi.fn(),
  onRemoveSlots: vi.fn(),
  onMoveToZone: vi.fn(),
  onMoveToConsidering: vi.fn(),
  onUseOwnCopy: vi.fn(),
  onMoveToAnotherDeck: vi.fn(),
  onReleaseCopy: vi.fn(),
  onSetProxy: vi.fn(),
  onSetRowTags: vi.fn(),
  cover: { chosen: null, current: null, set: vi.fn() },
  lock: { names: new Set(), set: vi.fn() },
});

describe('a printing sub-row menu', () => {
  it('acts on that printing: edit, remove and the zone moves only', () => {
    const sub = printingSubRow(stack, stack.printings[1]);
    const keys = deckCardActions(everything(sub)).map((a) => a.key);
    expect(keys).toEqual([
      'edit-printing',
      'remove-one',
      'remove-all',
      'move-zone-one',
      'move-zone-all',
      'move-considering-one',
      'move-considering-all',
    ]);
  });

  it("opens Edit printing on that printing's slot, scoped to the printing", () => {
    const ctx = everything(printingSubRow(stack, stack.printings[1]));
    deckCardActions(ctx).find((a) => a.key === 'edit-printing')!.run!();
    expect(ctx.onEditCard).toHaveBeenCalledWith('c', FDN, 'printing');
  });

  it("moves and removes that printing's copies, never the stack's", () => {
    const ctx = everything(printingSubRow(stack, stack.printings[0]));
    const run = (key: string) => deckCardActions(ctx).find((a) => a.key === key)!.run!();
    run('move-zone-all');
    expect(ctx.onMoveToZone).toHaveBeenCalledWith(['a', 'b']);
    run('remove-all');
    expect(ctx.onSetQty).not.toHaveBeenCalled();
  });

  it('removes all of a printing as one edit, so one Undo brings every copy back', () => {
    const ctx = everything(printingSubRow(stack, stack.printings[1]));
    deckCardActions(ctx).find((a) => a.key === 'remove-all')!.run!();
    expect(ctx.onRemoveSlots).toHaveBeenCalledTimes(1);
    expect(ctx.onRemoveSlots).toHaveBeenCalledWith(['c', 'd', 'e']);
    expect(ctx.onRemoveCard).not.toHaveBeenCalled();
  });

  it("names the printing's copies: this copy, these 3", () => {
    const labels = (row: Row) =>
      deckCardActions(everything(row))
        .filter((a) => a.key.startsWith('remove'))
        .map((a) => a.label);
    expect(labels(printingSubRow(stack, stack.printings[1]))).toEqual([
      'Remove one copy',
      'Remove these 3',
    ]);
    expect(labels(printingSubRow(stack, group(DMU, ['a'])))).toEqual(['Remove this copy']);
  });

  it('leaves the stack row itself unchanged', () => {
    const ctx = everything(stack);
    expect(deckCardActions(ctx).map((a) => a.key)).toContain('add-copy');
    deckCardActions(ctx).find((a) => a.key === 'edit-printing')!.run!();
    expect(ctx.onEditCard).toHaveBeenCalledWith('a', DMU);
  });
});
