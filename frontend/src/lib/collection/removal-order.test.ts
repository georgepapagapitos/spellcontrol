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

describe('what is kept longest (E1224)', () => {
  const kept = (cards: EnrichedCard[], by: number, with_: CopyClaims = NO_CLAIMS) =>
    ids(cards.filter((c) => !copiesToRemove(cards, by, with_).includes(c)));

  it('keeps a signed copy over one with only a paid price', () => {
    const cards = [
      copy('signed', { notes: 'signed' }),
      copy('plain'),
      copy('paid', { condition: 'lp', acquiredPrice: 5 }),
    ];
    expect(kept(cards, 2)).toEqual(['signed']);
  });

  it.each<[string, Partial<EnrichedCard>]>([
    ['altered', { altered: true }],
    ['misprint', { misprint: true }],
  ])('keeps the %s copy over a noted and paid one', (_, over) => {
    const cards = [copy('rare', over), copy('noted', { notes: 'x', acquiredPrice: 5 })];
    expect(kept(cards, 1)).toEqual(['rare']);
  });

  it('ranks a note over an override or pin, and those over a paid price', () => {
    const noted = copy('noted', { notes: 'x' });
    const both = copy('both', { priceOverride: 9, acquiredPrice: 5 });
    expect(kept([noted, both], 1, claims({ pinned: ['both'] }))).toEqual(['noted']);
    const paid = copy('paid', { acquiredPrice: 5 });
    expect(kept([copy('priced', { priceOverride: 9 }), paid], 1)).toEqual(['priced']);
    expect(kept([copy('pinned'), paid], 1, claims({ pinned: ['pinned'] }))).toEqual(['pinned']);
  });
});

describe('new copies are plain', () => {
  const special = copy('a', {
    condition: 'lp',
    language: 'ja',
    notes: 'signed',
    acquiredPrice: 5,
    acquiredCurrency: 'USD',
    priceOverride: 40,
    priceOverrideCurrency: 'USD',
    altered: true,
    proxy: true,
    misprint: true,
  });
  const grow = (details?: object) =>
    buildEditedCards(
      special,
      {
        card: { id: 's1', set: 'cmr', set_name: 'CMR', collector_number: '1' } as never,
        finish: 'nonfoil',
        quantity: 2,
        details: details as never,
      },
      [special]
    ).find((c) => c.copyId !== 'a')!;
  const untouched = {
    conditionTouched: false,
    languageTouched: false,
    notesTouched: false,
    acquiredPriceTouched: false,
    priceOverrideTouched: false,
    alteredTouched: false,
    proxyTouched: false,
    misprintTouched: false,
  };

  it('keeps grade and language, and nothing recorded about the opened copy', () => {
    const made = grow(untouched);
    // The stack is that one proxy, so the new copy is a proxy too.
    expect(made.proxy).toBe(true);
    expect(made).toMatchObject({ condition: 'lp', language: 'ja', scryfallId: 's1' });
    for (const key of ['notes', 'acquiredPrice', 'priceOverride', 'altered', 'misprint']) {
      expect(made).not.toHaveProperty(key);
    }
  });

  it('gives the new copy what this same edit changed', () => {
    expect(grow({ ...untouched, notes: 'bought today', notesTouched: true }).notes).toBe(
      'bought today'
    );
  });
});

describe('Undo leaves newer changes alone', () => {
  const before = [copy('a', { condition: 'nm' }), copy('b', { condition: 'nm' })];
  const after = before.map((c) => ({ ...c, condition: 'lp' as const, updatedAt: 2 }));

  it('keeps a note added after Save and still undoes the edit', () => {
    const current = [{ ...after[0], notes: 'from another device' }, after[1]];
    const [a, b] = revertEdit(current, before, after);
    expect(a).toMatchObject({ condition: 'nm', notes: 'from another device' });
    expect(b.condition).toBe('nm');
  });

  it('leaves a field that was changed again', () => {
    const current = [{ ...after[0], condition: 'hp' as const }, after[1]];
    expect(revertEdit(current, before, after).map((c) => c.condition)).toEqual(['hp', 'nm']);
  });

  it('keeps a later printing swap whole, and an amount with its currency', () => {
    const old = [copy('a', { setCode: 'OLD' })];
    const made = [
      {
        ...old[0],
        scryfallId: 's2',
        setCode: 'NEW',
        priceOverride: 9,
        priceOverrideCurrency: 'USD',
      },
    ];
    const current = [{ ...made[0], scryfallId: 's3', setCode: 'NEW', priceOverride: 12 }];
    expect(revertEdit(current, old, made)[0]).toMatchObject({
      scryfallId: 's3',
      setCode: 'NEW',
      priceOverride: 12,
      priceOverrideCurrency: 'USD',
    });
    expect(revertEdit(made, old, made)[0]).toEqual(old[0]);
  });
});

describe('Undo of a quantity raise', () => {
  const before = [copy('a')];
  const after = [copy('a'), copy('new', { condition: 'nm' })];

  it('removes the copy it added while nobody has touched it', () => {
    const repriced = [after[0], { ...after[1], purchasePrice: 7, updatedAt: 9 }];
    expect(ids(revertEdit(repriced, before, after))).toEqual(['a']);
  });

  it.each<[string, Partial<EnrichedCard>]>([
    ['a note', { notes: 'bought at the shop' }],
    ['a paid price', { acquiredPrice: 3 }],
    ['a new grade', { condition: 'lp' }],
  ])('keeps an added copy that has since had %s', (_, over) => {
    const current = [after[0], { ...after[1], ...over }];
    expect(ids(revertEdit(current, before, after))).toEqual(['a', 'new']);
  });

  it('does not add a removed copy a second time when it is already back', () => {
    const two = [copy('a'), copy('b')];
    expect(ids(revertEdit(two, two, [two[0]]))).toEqual(['a', 'b']);
  });
});

describe('Undo and the price of a later printing', () => {
  const before = [copy('a', { condition: 'nm', purchasePrice: 3, pricedAt: 1 })];
  const after = [{ ...before[0], condition: 'lp' as const, purchasePrice: 3.5, pricedAt: 2 }];

  it('leaves the price of a printing swapped in since', () => {
    const swapped = { ...after[0], scryfallId: 's2', purchasePrice: 0, pricedAt: undefined };
    const [back] = revertEdit([swapped], before, after);
    expect(back).toMatchObject({ scryfallId: 's2', condition: 'nm', purchasePrice: 0 });
    expect(back.pricedAt).toBeUndefined();
  });

  it('puts the price back on the printing the edit left', () => {
    expect(revertEdit(after, before, after)[0]).toMatchObject({ purchasePrice: 3, pricedAt: 1 });
  });
});

describe('a copy added to a stack of proxies', () => {
  const grow = (cards: EnrichedCard[]) =>
    buildEditedCards(
      cards[0],
      {
        card: { id: 's1', set: 'cmr', set_name: 'CMR', collector_number: '1' } as never,
        finish: 'nonfoil',
        quantity: cards.length + 1,
      },
      cards
    ).find((c) => !cards.some((o) => o.copyId === c.copyId))!;

  it('is a proxy, with no market price', () => {
    expect(grow([copy('a', { proxy: true })])).toMatchObject({ proxy: true, purchasePrice: 0 });
  });

  it('is a real card when the stack holds a real one', () => {
    expect(grow([copy('a', { proxy: true }), copy('b')])).not.toHaveProperty('proxy');
  });
});
