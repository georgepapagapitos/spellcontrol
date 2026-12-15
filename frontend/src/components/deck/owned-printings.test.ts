import { describe, expect, it } from 'vitest';
import { ownedPrintingDetail, ownedPrintingStatus, type OwnedPrinting } from './owned-printings';

const printing = (heldBy: OwnedPrinting['heldBy'], free = 0): OwnedPrinting => ({
  key: 'm|nonfoil',
  scryfallId: 'm',
  finish: 'nonfoil',
  setCode: 'FDN',
  setName: 'Foundations',
  collectorNumber: '279',
  image: undefined,
  owned: free + heldBy.reduce((n, h) => n + h.count, 0),
  free,
  heldBy,
});

describe('owned printing copy', () => {
  it('names three other holders, largest first, and counts the rest', () => {
    const p = printing(
      [
        { id: 'a', name: 'Burn', count: 1, thisDeck: false },
        { id: 'b', name: 'Krenko', count: 30, thisDeck: false },
        { id: 'c', name: 'Krenko', count: 20, thisDeck: false },
        { id: 'here', name: 'Mine', count: 2, thisDeck: true },
        { id: 'd', name: 'Edgar', count: 4, thisDeck: false },
        { id: 'e', name: 'Big Red', count: 3, thisDeck: false },
      ],
      8
    );
    expect(ownedPrintingDetail(p)).toBe(
      '8 free · 2 in this deck · 30 in Krenko · 20 in Krenko · 4 in Edgar · 4 in 2 more decks'
    );
    expect(ownedPrintingStatus(p)).toBe('8 free · 2 in this deck · 58 in 5 other decks');
  });

  it('names a single other holder in both', () => {
    const p = printing([{ id: 'a', name: 'Big Red', count: 1, thisDeck: false }]);
    expect(ownedPrintingDetail(p)).toBe('1 in Big Red');
    expect(ownedPrintingStatus(p)).toBe('1 in Big Red');
  });
});
