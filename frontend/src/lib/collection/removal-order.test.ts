import { describe, expect, it } from 'vitest';
import type { EnrichedCard } from '@/types/index';
import { copiesToRemove, NO_CLAIMS, removalLines, type CopyClaims } from './removal-order';
import { buildEditedCards, revertEdit } from './edit-card';

const copy = (copyId: string, over: Partial<EnrichedCard> = {}): EnrichedCard =>
  ({
    copyId,
    name: 'Sol Ring',
    scryfallId: 's1',
    setCode: 'CMR',
    finish: 'nonfoil',
    foil: false,
    purchasePrice: 1,
    ...over,
  }) as EnrichedCard;

const claims = (over: { deck?: string[]; pinned?: string[] } = {}): CopyClaims => ({
  allocated: new Map((over.deck ?? []).map((id) => [id, { ownerName: 'Elves' }])),
  pinned: new Set(over.pinned ?? []),
});

const ids = (cards: EnrichedCard[]) => cards.map((c) => c.copyId);

const keepOne = (cards: EnrichedCard[], with_: CopyClaims = NO_CLAIMS) =>
  ids(
    buildEditedCards(
      cards[cards.length - 1],
      {
        card: { id: 's1', set: 'cmr', set_name: 'CMR', collector_number: '1' } as never,
        finish: 'nonfoil',
        quantity: 1,
      },
      cards,
      undefined,
      with_
    )
  );

describe('lowering a stack keeps the special copy (E1224)', () => {
  it.each<[string, Partial<EnrichedCard>]>([
    ['notes', { notes: 'signed' }],
    ['a market override', { priceOverride: 40 }],
    ['a paid price', { acquiredPrice: 3 }],
    ['altered', { altered: true }],
    ['misprint', { misprint: true }],
    ['a grade below NM', { condition: 'lp' }],
    ['a language', { language: 'ja' }],
  ])('keeps the copy with %s, wherever it sits', (_, over) => {
    expect(keepOne([copy('plain'), copy('special', over)])).toEqual(['special']);
    expect(keepOne([copy('special', over), copy('plain')])).toEqual(['special']);
  });

  it('keeps a pinned copy and a deck-claimed copy over a plain one', () => {
    const cards = [copy('plain'), copy('held')];
    expect(keepOne(cards, claims({ pinned: ['held'] }))).toEqual(['held']);
    expect(keepOne(cards, claims({ deck: ['held'] }))).toEqual(['held']);
  });

  it('takes a claimed copy before one that carries something typed in', () => {
    const cards = [copy('claimed'), copy('noted', { notes: 'signed' })];
    expect(keepOne(cards, claims({ deck: ['claimed'] }))).toEqual(['noted']);
  });

  it('takes a proxy before a real copy', () => {
    expect(keepOne([copy('proxy', { proxy: true }), copy('real')])).toEqual(['real']);
  });

  it('takes the last of identical copies, as before', () => {
    expect(ids(copiesToRemove([copy('a'), copy('b')], 1, NO_CLAIMS))).toEqual(['b']);
  });
});

describe('removalLines', () => {
  it('says nothing about plain copies', () => {
    expect(
      removalLines([copy('a'), copy('b', { condition: 'nm', language: 'en' })], NO_CLAIMS)
    ).toEqual([]);
  });

  it('names what each special copy carries, counting identical ones', () => {
    const special = { condition: 'lp', notes: 'signed', priceOverride: 40 } as const;
    expect(removalLines([copy('a', special), copy('b', special)], claims())).toEqual([
      '2 × LP · note “signed” · market override $40.00',
    ]);
    expect(removalLines([copy('c')], claims({ deck: ['c'], pinned: ['c'] }))).toEqual([
      'pinned to a binder · in Elves',
    ]);
  });
});

describe('revertEdit', () => {
  it('puts back what the edit took and keeps what arrived since', () => {
    const before = [copy('a'), copy('b', { notes: 'signed' })];
    const after = [{ ...before[0], condition: 'lp' as const }, copy('made')];
    const current = [...after, copy('pulled')];
    const reverted = revertEdit(current, before, after);
    expect(ids(reverted).sort()).toEqual(['a', 'b', 'pulled']);
    expect(reverted.find((c) => c.copyId === 'a')?.condition).toBeUndefined();
    expect(reverted.find((c) => c.copyId === 'b')?.notes).toBe('signed');
  });
});
