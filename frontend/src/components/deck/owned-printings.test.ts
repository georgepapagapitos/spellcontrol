import { describe, expect, it } from 'vitest';
import {
  ownedPrintingDetail,
  ownedPrintingsOf,
  ownedPrintingStatus,
  type OwnedPrinting,
} from './owned-printings';
import type { AllocationInfo } from '@/lib/collection/allocations';
import type { EnrichedCard } from '@/types/index';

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
  freeProxies: 0,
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

  it('says decks and cubes once a cube holds copies', () => {
    const p = printing([
      { id: 'a', name: 'Burn', count: 2, thisDeck: false },
      { id: 'b', name: 'Vintage cube', count: 1, thisDeck: false, cube: true },
    ]);
    expect(ownedPrintingStatus(p)).toBe('3 in 2 other decks and cubes');
  });
});

describe('ownedPrintingsOf order', () => {
  it('sorts by set and number, so a tile that runs out stays in place', () => {
    const c = (copyId: string, scryfallId: string, setCode: string, cn: string) =>
      ({
        copyId,
        scryfallId,
        name: 'Mountain',
        setCode,
        setName: setCode,
        collectorNumber: cn,
        finish: 'nonfoil',
      }) as EnrichedCard;
    const held = new Map([
      ['a1', { ownerKind: 'deck', ownerId: 'x', ownerName: 'X' } as AllocationInfo],
    ]);
    const keys = ownedPrintingsOf(
      'Mountain',
      [c('z1', 'z', 'ZEN', '1'), c('a1', 'a', 'AAA', '9')],
      held,
      'd1'
    ).map((p) => p.setCode);
    expect(keys).toEqual(['AAA', 'ZEN']);
  });
});
