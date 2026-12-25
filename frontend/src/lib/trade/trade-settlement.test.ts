import { describe, it, expect } from 'vitest';
import { planSettlement, describeMismatch, describeSettlement } from './trade-settlement';
import type { TradeCard } from './trades-client';
import type { EnrichedCard } from '@/types/index';
import { makeDeckAllocationInfo, type AllocationInfo } from '@/lib/collection/allocations-core';

function owned(over: Partial<EnrichedCard> & { copyId: string; name: string }): EnrichedCard {
  return {
    setCode: 'cmr',
    setName: 'Commander Legends',
    collectorNumber: '1',
    rarity: 'rare',
    scryfallId: 'scry-default',
    purchasePrice: 0,
    sourceCategory: 'manual',
    sourceFormat: 'manual',
    finish: 'nonfoil',
    foil: false,
    ...over,
  } as EnrichedCard;
}

function line(over: Partial<TradeCard> & { oracleId: string; name: string }): TradeCard {
  return { quantity: 1, copies: [], ...over };
}

describe('planSettlement', () => {
  it('removes the exact printing when the collection has it', async () => {
    const collection = [
      owned({ copyId: 'a', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
      owned({ copyId: 'b', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-lcc' }),
    ];
    const plan = planSettlement(
      [
        line({
          oracleId: 'o-sol',
          name: 'Sol Ring',
          copies: [{ scryfallId: 'scry-lcc', finish: 'nonfoil' }],
        }),
      ],
      [],
      collection
    );
    expect(plan.remove).toEqual([{ copyId: 'b', name: 'Sol Ring' }]);
    expect(plan.short).toHaveLength(0);
  });

  it('prefers the matching finish when the printing is ambiguous', () => {
    const collection = [
      owned({
        copyId: 'plain',
        name: 'Sol Ring',
        oracleId: 'o-sol',
        scryfallId: 'scry-c21',
        finish: 'nonfoil',
      }),
      owned({
        copyId: 'shiny',
        name: 'Sol Ring',
        oracleId: 'o-sol',
        scryfallId: 'scry-c21',
        finish: 'foil',
      }),
    ];
    const plan = planSettlement(
      [
        line({
          oracleId: 'o-sol',
          name: 'Sol Ring',
          copies: [{ scryfallId: 'scry-c21', finish: 'foil' }],
        }),
      ],
      [],
      collection
    );
    expect(plan.remove).toEqual([{ copyId: 'shiny', name: 'Sol Ring' }]);
  });

  it('falls back to another printing of the same card rather than under-removing', () => {
    // They agreed to give a Sol Ring; the exact printing is gone but they still
    // own one. The card leaves the collection — the deal was for the card.
    const collection = [
      owned({ copyId: 'a', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-other' }),
    ];
    const plan = planSettlement(
      [
        line({
          oracleId: 'o-sol',
          name: 'Sol Ring',
          copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil' }],
        }),
      ],
      [],
      collection
    );
    expect(plan.remove).toEqual([{ copyId: 'a', name: 'Sol Ring' }]);
    expect(plan.short).toHaveLength(0);
  });

  it('never spends one copy twice across two lines', () => {
    const collection = [
      owned({ copyId: 'only', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
    ];
    const plan = planSettlement(
      [
        line({
          oracleId: 'o-sol',
          name: 'Sol Ring',
          quantity: 2,
          copies: [
            { scryfallId: 'scry-c21', finish: 'nonfoil' },
            { scryfallId: 'scry-c21', finish: 'nonfoil' },
          ],
        }),
      ],
      [],
      collection
    );
    expect(plan.remove).toHaveLength(1);
    expect(plan.short).toEqual([{ name: 'Sol Ring', missing: 1 }]);
  });

  it('reports a shortfall for a card no longer owned, and still settles the rest', () => {
    const collection = [
      owned({ copyId: 'a', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
    ];
    const plan = planSettlement(
      [
        line({
          oracleId: 'o-sol',
          name: 'Sol Ring',
          copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil' }],
        }),
        line({
          oracleId: 'o-gone',
          name: 'Mana Crypt',
          copies: [{ scryfallId: 'scry-crypt', finish: 'nonfoil' }],
        }),
      ],
      [],
      collection
    );
    expect(plan.remove).toEqual([{ copyId: 'a', name: 'Sol Ring' }]);
    expect(plan.short).toEqual([{ name: 'Mana Crypt', missing: 1 }]);
  });

  it('adds one entry per received copy, carrying its printing', () => {
    const plan = planSettlement(
      [],
      [
        line({
          oracleId: 'o-rhystic',
          name: 'Rhystic Study',
          quantity: 2,
          copies: [
            { scryfallId: 'scry-jud', finish: 'foil' },
            { scryfallId: 'scry-2xm', finish: 'nonfoil', condition: 'LP' },
          ],
        }),
      ],
      []
    );
    expect(plan.add).toHaveLength(2);
    expect(plan.add[0].copy.scryfallId).toBe('scry-jud');
    expect(plan.add[0].copy.finish).toBe('foil');
    expect(plan.add[1].copy.condition).toBe('LP');
    expect(plan.remove).toHaveLength(0);
  });

  it('re-running against an already-settled collection removes nothing', () => {
    // The idempotency property the settlement flow leans on: apply locally
    // first, report to the server second, and a replay is harmless on the
    // removal side.
    const give = [
      line({
        oracleId: 'o-sol',
        name: 'Sol Ring',
        copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil' }],
      }),
    ];
    const before = [
      owned({ copyId: 'a', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
    ];
    const first = planSettlement(give, [], before);
    const after = before.filter((c) => !first.remove.some((r) => r.copyId === c.copyId));

    const replay = planSettlement(give, [], after);
    expect(replay.remove).toHaveLength(0);
  });

  it('matches a legacy copy that has no oracleId, via its scryfallId', () => {
    const collection = [
      owned({ copyId: 'legacy', name: 'Sol Ring', oracleId: undefined, scryfallId: 'scry-c21' }),
    ];
    const plan = planSettlement(
      [
        line({
          oracleId: 'o-sol',
          name: 'Sol Ring',
          copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil' }],
        }),
      ],
      [],
      collection
    );
    expect(plan.remove).toEqual([{ copyId: 'legacy', name: 'Sol Ring' }]);
  });

  it('spends the CHEAPEST copy when the exact printing is gone', () => {
    // Degraded match: the pinned printing left the collection between propose
    // and settle, so any copy of the card will do — and "any" must be the
    // cheapest, not whichever sits first in collection order. Same ruling
    // copiesByValue applies to every automatic pick (#1535).
    const collection = [
      owned({
        copyId: 'beta',
        name: 'Sol Ring',
        oracleId: 'o-sol',
        scryfallId: 'scry-beta',
        purchasePrice: 500,
      }),
      owned({
        copyId: 'cheap',
        name: 'Sol Ring',
        oracleId: 'o-sol',
        scryfallId: 'scry-cmd',
        purchasePrice: 2,
      }),
    ];
    const plan = planSettlement(
      [
        line({
          oracleId: 'o-sol',
          name: 'Sol Ring',
          copies: [{ scryfallId: 'scry-gone', finish: 'nonfoil' }],
        }),
      ],
      [],
      collection
    );
    expect(plan.remove).toEqual([{ copyId: 'cheap', name: 'Sol Ring' }]);
  });

  it('still prefers the exact printing over a cheaper different one', () => {
    // The tie-break must never outrank the match itself: the copy that
    // physically changed hands is the one that leaves, whatever it costs.
    const collection = [
      owned({
        copyId: 'cheap-other',
        name: 'Sol Ring',
        oracleId: 'o-sol',
        scryfallId: 'scry-cmd',
        purchasePrice: 2,
      }),
      owned({
        copyId: 'exact',
        name: 'Sol Ring',
        oracleId: 'o-sol',
        scryfallId: 'scry-c21',
        purchasePrice: 50,
      }),
    ];
    const plan = planSettlement(
      [
        line({
          oracleId: 'o-sol',
          name: 'Sol Ring',
          copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil' }],
        }),
      ],
      [],
      collection
    );
    expect(plan.remove).toEqual([{ copyId: 'exact', name: 'Sol Ring' }]);
  });

  it('handles an unresolved give line by spending any copy of the card', () => {
    const collection = [
      owned({ copyId: 'a', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
    ];
    const plan = planSettlement(
      [line({ oracleId: 'o-sol', name: 'Sol Ring', copies: [] })],
      [],
      collection
    );
    expect(plan.remove).toEqual([{ copyId: 'a', name: 'Sol Ring' }]);
  });
  describe('allocation-aware (E542)', () => {
    const solLine = line({
      oracleId: 'o-sol',
      name: 'Sol Ring',
      copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil' }],
    });
    const heldBy = (copyId: string): Map<string, AllocationInfo> =>
      new Map([[copyId, makeDeckAllocationInfo('d1', 'Atraxa', '#fff', 'Sol Ring')]]);

    it('gives away the free copy, not the one a deck holds', () => {
      // Copy A sits in a deck; B is an identical free copy. The trade hands
      // over one Sol Ring, so B leaves and the deck keeps A.
      const collection = [
        owned({ copyId: 'a', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
        owned({ copyId: 'b', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
      ];
      const plan = planSettlement([solLine], [], collection, heldBy('a'));
      expect(plan.remove).toEqual([{ copyId: 'b', name: 'Sol Ring' }]);
      expect(plan.released).toEqual([]);
    });

    it('keeps the free preference even when the claimed copy is cheaper', () => {
      const collection = [
        owned({
          copyId: 'a',
          name: 'Sol Ring',
          oracleId: 'o-sol',
          scryfallId: 'scry-c21',
          purchasePrice: 1,
        }),
        owned({
          copyId: 'b',
          name: 'Sol Ring',
          oracleId: 'o-sol',
          scryfallId: 'scry-c21',
          purchasePrice: 5,
        }),
      ];
      const plan = planSettlement([solLine], [], collection, heldBy('a'));
      expect(plan.remove).toEqual([{ copyId: 'b', name: 'Sol Ring' }]);
    });

    it('still hands over the named printing when only a deck holds it', () => {
      // The trade named the C21 printing, so that physical card is what
      // changed hands. A free copy of another printing stays behind, and the
      // deck rebinds to it, so nothing is left without a copy.
      const collection = [
        owned({ copyId: 'a', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
        owned({ copyId: 'b', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-lcc' }),
      ];
      const plan = planSettlement([solLine], [], collection, heldBy('a'));
      expect(plan.remove).toEqual([{ copyId: 'a', name: 'Sol Ring' }]);
      expect(plan.released).toEqual([]);
    });

    it('reports the holder when the only copy is claimed', () => {
      const collection = [
        owned({ copyId: 'a', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
      ];
      const plan = planSettlement([solLine], [], collection, heldBy('a'));
      expect(plan.remove).toEqual([{ copyId: 'a', name: 'Sol Ring' }]);
      expect(plan.released).toEqual([{ name: 'Sol Ring', ownerName: 'Atraxa' }]);
    });
  });
});

describe('describeSettlement', () => {
  it('counts copies, not card lines', () => {
    const plan = planSettlement(
      [],
      [
        line({
          oracleId: 'o-a',
          name: 'A',
          quantity: 2,
          copies: [
            { scryfallId: 's1', finish: 'nonfoil' },
            { scryfallId: 's2', finish: 'nonfoil' },
          ],
        }),
      ],
      []
    );
    expect(describeSettlement(plan)).toBe('2 cards in');
  });

  it('reads naturally in both directions', () => {
    const collection = [
      owned({ copyId: 'a', name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21' }),
    ];
    const plan = planSettlement(
      [
        line({
          oracleId: 'o-sol',
          name: 'Sol Ring',
          copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil' }],
        }),
      ],
      [line({ oracleId: 'o-r', name: 'R', copies: [{ scryfallId: 's', finish: 'nonfoil' }] })],
      collection
    );
    expect(describeSettlement(plan)).toBe('1 card in, 1 out');
  });

  it('says so plainly when nothing moves', () => {
    expect(describeSettlement({ remove: [], add: [], short: [], released: [], differs: [] })).toBe(
      'No collection changes'
    );
  });
});

describe('planSettlement keeps the special copy (E1224)', () => {
  const sol = (copyId: string, over: Partial<EnrichedCard> = {}) =>
    owned({ copyId, name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21', ...over });
  const named = (copy: Partial<TradeCard['copies'][number]> = {}) => [
    line({
      oracleId: 'o-sol',
      name: 'Sol Ring',
      copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil', ...copy }],
    }),
  ];
  const leaves = (
    give: TradeCard[],
    collection: EnrichedCard[],
    allocated?: Map<string, AllocationInfo>,
    pinned?: Set<string>
  ) => planSettlement(give, [], collection, allocated, pinned).remove.map((r) => r.copyId);

  it('hands over the plain copy of two the trade cannot tell apart', () => {
    expect(leaves(named(), [sol('signed', { notes: 'signed' }), sol('plain')])).toEqual(['plain']);
    expect(leaves(named(), [sol('pinned'), sol('loose')], new Map(), new Set(['pinned']))).toEqual([
      'loose',
    ]);
  });

  it('hands over the language that was agreed, not the plainer English copy', () => {
    const give = named({ language: 'ja' });
    const ja = sol('ja', { language: 'ja' });
    const en = sol('en', { language: 'en' });
    expect(leaves(give, [ja, en])).toEqual(['ja']);
    expect(leaves(give, [en, ja])).toEqual(['ja']);
  });

  // The named printing is gone. The cheap copy leaves, whatever is recorded on
  // it: a plainer one worth far more is not handed over in its place.
  const gone = (over: Partial<EnrichedCard>) => [
    sol('dear', { scryfallId: 'scry-other', purchasePrice: 900, ...over }),
    sol('cheap', { scryfallId: 'scry-other', purchasePrice: 2, acquiredPrice: 1, ...over }),
  ];

  it('keeps the price order ahead of plainness on a partial match', () => {
    expect(leaves(named(), gone({}))).toEqual(['cheap']);
  });

  it.each(['foil', 'etched'] as const)('does the same within the agreed %s finish', (finish) => {
    const collection = [...gone({ finish, foil: true }), sol('wrong', { scryfallId: 'scry-x' })];
    expect(leaves(named({ finish }), collection)).toEqual(['cheap']);
  });

  it('does the same within the agreed grade', () => {
    const collection = [...gone({ condition: 'lp' }), sol('nm', { scryfallId: 'scry-other' })];
    expect(leaves(named({ condition: 'lp' }), collection)).toEqual(['cheap']);
  });

  it('does the same for an altered copy the trade matched', () => {
    const collection = gone({}).map((c) =>
      c.copyId === 'cheap' ? { ...c, altered: true, notes: 'signed' } : c
    );
    expect(leaves(named(), collection)).toEqual(['cheap']);
  });

  it('does the same when decks hold every candidate', () => {
    const held = new Map(
      ['dear', 'cheap'].map((id) => [id, makeDeckAllocationInfo('d', 'Elves', '#000', 'Sol Ring')])
    );
    expect(leaves(named(), gone({}), held)).toEqual(['cheap']);
  });

  it('differs from the old choice only between copies the old ruling tied', () => {
    let seed = 1;
    const pick = <T>(xs: readonly T[]): T => {
      seed = (seed * 48271) % 2147483647;
      return xs[seed % xs.length];
    };
    const printings = ['scry-c21', 'scry-other'];
    const finishes = ['nonfoil', 'foil', 'etched'] as const;
    const grades = [undefined, 'nm', 'lp'] as const;
    for (let run = 0; run < 2000; run++) {
      const collection = ['a', 'b', 'c', 'd'].map((id) =>
        sol(id, {
          scryfallId: pick(printings),
          finish: pick(finishes),
          condition: pick(grades),
          language: pick([undefined, 'en', 'ja']),
          purchasePrice: pick([1, 1, 900]),
          notes: pick([undefined, 'signed']),
          acquiredPrice: pick([undefined, 3]),
        })
      );
      const held = new Map(
        collection
          .filter(() => pick([true, false, false]))
          .map((c) => [c.copyId, makeDeckAllocationInfo('d', 'Elves', '#000', 'Sol Ring')])
      );
      const copy = {
        scryfallId: 'scry-c21',
        finish: pick(finishes),
        condition: pick(grades),
        language: pick([undefined, 'ja']),
      };
      // The ruling before E1224, with the agreed kind whole (E1238): printing,
      // finish, grade and language, then a free copy, then the price.
      const old = (c: EnrichedCard) => [
        -((c.scryfallId === copy.scryfallId ? 8 : 0) + (c.finish === copy.finish ? 4 : 0)),
        -Number((c.condition ?? 'nm') === (copy.condition ?? 'nm')),
        -Number((c.language ?? 'en') === (copy.language ?? 'en')),
        Number(held.has(c.copyId)),
        c.purchasePrice,
      ];
      const best = [...collection].sort((x, y) => {
        const oy = old(y);
        return old(x).reduce((diff, n, i) => diff || n - oy[i], 0);
      })[0];
      const [chosen] = leaves(named(copy), collection, held);
      expect(old(collection.find((c) => c.copyId === chosen)!)).toEqual(old(best));
    }
  });
});

describe('planSettlement gives the agreed kind (E1238)', () => {
  const sol = (copyId: string, over: Partial<EnrichedCard> = {}) =>
    owned({ copyId, name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21', ...over });
  const named = (copy: Partial<TradeCard['copies'][number]> = {}) => [
    line({
      oracleId: 'o-sol',
      name: 'Sol Ring',
      copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil', ...copy }],
    }),
  ];
  const held = (id: string) =>
    new Map([[id, makeDeckAllocationInfo('d', 'Elves', '#000', 'Sol Ring')]]);

  it('keeps the agreed Japanese copy ahead of a cheaper English one', () => {
    const plan = planSettlement(
      named({ language: 'ja' }),
      [],
      [sol('ja', { language: 'ja', purchasePrice: 40 }), sol('en', { purchasePrice: 1 })]
    );
    expect(plan.remove.map((r) => r.copyId)).toEqual(['ja']);
    expect(plan.differs).toEqual([]);
  });

  it('keeps an agreed English copy ahead of a cheaper Japanese one', () => {
    const collection = [
      sol('ja', { language: 'ja', purchasePrice: 1 }),
      sol('en', { purchasePrice: 9 }),
    ];
    expect(planSettlement(named(), [], collection).remove[0].copyId).toBe('en');
  });

  it('gives the agreed copy even when only a deck holds it', () => {
    const collection = [sol('ja', { language: 'ja' }), sol('en')];
    const plan = planSettlement(named({ language: 'ja' }), [], collection, held('ja'));
    expect(plan.remove[0].copyId).toBe('ja');
  });

  it('says so when the agreed kind is not there', () => {
    const plan = planSettlement(named({ language: 'ja', condition: 'lp' }), [], [sol('en')]);
    expect(plan.remove[0].copyId).toBe('en');
    expect(plan.differs.map(describeMismatch)).toEqual([
      'Sol Ring: agreed LP, Japanese; this one is NM, English.',
    ]);
  });

  it('never gives a proxy for a real card', () => {
    const collection = [sol('proxy', { proxy: true, purchasePrice: 0 }), sol('real')];
    expect(planSettlement(named(), [], collection).remove[0].copyId).toBe('real');
  });
});

describe('planSettlement and proxies, and lines naming no printing (E1238)', () => {
  const sol = (copyId: string, over: Partial<EnrichedCard> = {}) =>
    owned({ copyId, name: 'Sol Ring', oracleId: 'o-sol', scryfallId: 'scry-c21', ...over });

  it('says a proxy takes the slot when it is the only spare', () => {
    const give = [
      line({
        oracleId: 'o-sol',
        name: 'Sol Ring',
        copies: [{ scryfallId: 'scry-c21', finish: 'nonfoil' }],
      }),
    ];
    const held = new Map([['real', makeDeckAllocationInfo('d', 'Elves', '#000', 'Sol Ring')]]);
    const plan = planSettlement(give, [], [sol('real'), sol('proxy', { proxy: true })], held);
    expect(plan.remove.map((r) => r.copyId)).toEqual(['real']);
    expect(plan.released).toEqual([{ name: 'Sol Ring', ownerName: 'Elves', proxy: true }]);
  });

  it('compares no grade or language for a line that names no printing', () => {
    const give = [line({ oracleId: 'o-sol', name: 'Sol Ring', copies: [] })];
    const plan = planSettlement(
      give,
      [],
      [
        sol('dear', { purchasePrice: 9 }),
        sol('cheap', { condition: 'lp', language: 'ja', purchasePrice: 1 }),
      ]
    );
    expect(plan.remove.map((r) => r.copyId)).toEqual(['cheap']);
    expect(plan.differs).toEqual([]);
  });
});
