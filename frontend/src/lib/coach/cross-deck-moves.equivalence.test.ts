import { describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Deck, DeckCard } from '@/store/decks';
import type { EnrichedCard } from '@/types/index';
import type { AllocationInfo } from '@/lib/collection/allocations';

// The results of the cross-deck scan on awkward data, recorded from the scan as
// it was before E1209 made it cheaper. A speed change must not move any of them.
const roles: Record<string, string[]> = vi.hoisted(() => ({
  'Idle Cleric': ['ramp'],
  'Idle Rock // Idle Rock Back': ['ramp'],
  'Idle Bear': ['removal'],
  'Spare Rock': ['ramp'],
  'Spare Rock // Back': ['ramp'],
  'Other Rock': ['ramp'],
  'Spare Bolt': ['removal'],
}));
const roleChecks = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/deck-builder/services/tagger/client', () => ({
  getCardRole: (name: string) => roles[name]?.[0] ?? null,
  stampedRole: (card: { deckRole?: string }) => card.deckRole,
  cardMatchesRole: (name: string, role: string) => {
    roleChecks.count++;
    return (roles[name] ?? []).includes(role);
  },
  getCardSubtype: () => null,
  getCardTags: (name: string) => roles[name] ?? [],
}));

import { findCrossDeckMoves, isCrossDeckMoveCurrent } from './cross-deck-moves';
import { createCrossDeckMovesMemo } from './cross-deck-moves-memo';

const card = (name: string, over: Partial<ScryfallCard> = {}) =>
  ({
    id: name,
    oracle_id: `o-${name}`,
    name,
    cmc: 2,
    type_line: 'Artifact',
    color_identity: [],
    keywords: [],
    prices: {},
    legalities: { commander: 'legal' },
    ...over,
  }) as unknown as ScryfallCard;

const OUTLET = { oracle_text: 'Sacrifice a creature: Draw a card.' };
const REWARD = {
  oracle_text: 'Whenever you sacrifice a creature, each opponent loses 1 life.',
};
const GAINER = { oracle_text: 'You gain 3 life.' };
const LIFE_PAYOFF = { oracle_text: 'Whenever you gain life, draw a card.' };

let n = 0;
const slot = (c: ScryfallCard, copyId: string | null = `copy-${c.name}-${n}`): DeckCard => ({
  slotId: `slot-${n++}`,
  card: c,
  allocatedCopyId: copyId,
});

const deck = (id: string, cards: DeckCard[]) =>
  ({
    id,
    name: `Deck ${id}`,
    color: '#111',
    format: 'commander',
    commander: null,
    partnerCommander: null,
    cards,
    sideboard: [],
  }) as unknown as Deck;

const copy = (name: string, copyId: string, over: Partial<EnrichedCard> = {}) =>
  ({
    copyId,
    name,
    cmc: 2,
    typeLine: 'Artifact',
    colorIdentity: [],
    finish: 'nonfoil',
    foil: false,
    purchasePrice: 1,
    imageNormal: `${copyId}.jpg`,
    ...over,
  }) as unknown as EnrichedCard;

// Three producers and two payoffs make a deck invested in an axis.
const engine = (producer: object, payoff: object, tag: string) => [
  ...['A', 'B', 'C'].map((x) => slot(card(`${tag} Maker ${x}`, producer))),
  ...['A', 'B'].map((x) => slot(card(`${tag} Payoff ${x}`, payoff))),
];

function fixtures() {
  n = 0;
  const sac = () => engine(OUTLET, REWARD, 'Sac');
  const cleric = card('Idle Cleric', GAINER);
  const dfc = card('Idle Rock // Idle Rock Back', GAINER);
  const bear = card('Idle Bear', GAINER);
  const elf = card('Idle Elf', GAINER);
  const donorOne = deck('one', [
    slot(cleric, 'c-cleric-1'),
    slot(cleric, 'c-cleric-2'),
    slot(dfc, 'c-dfc'),
    slot(elf, null),
    ...sac(),
  ]);
  const donorTwo = deck('two', [slot(cleric, 'c-cleric-3'), slot(bear, 'c-bear'), ...sac()]);
  const target = deck('target', engine(GAINER, LIFE_PAYOFF, 'Life'));
  const targetTwo = deck('target-two', engine(GAINER, LIFE_PAYOFF, 'Life'));
  const collection = [
    copy('Idle Cleric', 'c-cleric-1'),
    copy('Idle Cleric', 'c-cleric-2'),
    copy('Idle Cleric', 'c-cleric-3'),
    copy('Idle Rock // Idle Rock Back', 'c-dfc'),
    copy('Idle Bear', 'c-bear'),
    copy('Spare Rock', 'spare-foil', { finish: 'foil', foil: true, purchasePrice: 0.1 }),
    copy('Spare Rock', 'spare-proxy', { proxy: true, purchasePrice: 0 }),
    copy('Spare Rock', 'spare-dear', { purchasePrice: 9 }),
    copy('Spare Rock', 'spare-cheap', { purchasePrice: 2 }),
    copy('Spare Rock // Back', 'back-1'),
    copy('Other Rock', 'other-1'),
    copy('Spare Bolt', 'bolt-1', { typeLine: 'Instant' }),
    copy('Spare Bolt', 'bolt-2', { typeLine: 'Instant' }),
  ];
  const decks = [donorOne, donorTwo, target, targetTwo];
  const allocations = new Map<string, AllocationInfo>();
  for (const d of decks)
    for (const s of d.cards)
      if (s.allocatedCopyId) allocations.set(s.allocatedCopyId, { deckId: d.id } as AllocationInfo);
  return { decks, collection, allocations };
}

const shape = (moves: ReturnType<typeof findCrossDeckMoves>) =>
  moves.map(
    (m) =>
      `${m.id} slot=${m.slotId} copy=${m.cardCopyId} fit=${m.fitGain} -> ${m.replacementName} ${m.replacementCopyId}`
  );

describe('findCrossDeckMoves results', () => {
  it('into one deck', () => {
    const { decks, collection, allocations } = fixtures();
    expect(
      shape(findCrossDeckMoves(decks, collection, allocations, { toDeckId: 'target' }))
    ).toMatchSnapshot();
  });

  it('into any deck', () => {
    const { decks, collection, allocations } = fixtures();
    expect(shape(findCrossDeckMoves(decks, collection, allocations))).toMatchSnapshot();
  });

  it('with an empty collection or a deck that does not exist', () => {
    const { decks, collection, allocations } = fixtures();
    expect(findCrossDeckMoves(decks, [], allocations)).toEqual([]);
    expect(findCrossDeckMoves(decks, collection, allocations, { toDeckId: 'gone' })).toEqual([]);
  });
});

describe('findCrossDeckMoves work', () => {
  it('walks the collection once, however many moves it finds', () => {
    const { decks, collection, allocations } = fixtures();
    let reads = 0;
    const counted = new Proxy(collection, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    expect(findCrossDeckMoves(decks, counted, allocations)).toHaveLength(3);
    expect(reads).toBe(collection.length);
  });

  it('checks the role of each free card once per role, not once per candidate', () => {
    const { decks, collection, allocations } = fixtures();
    const idle = Array.from({ length: 20 }, (_, i) => `Idle Extra ${i}`);
    for (const name of idle) {
      roles[name] = ['ramp'];
      decks[0].cards.push(slot(card(name, GAINER), name));
      allocations.set(name, { deckId: 'one' } as AllocationInfo);
    }
    const filler = Array.from({ length: 50 }, (_, i) => copy(`Filler ${i}`, `filler-${i}`));

    roleChecks.count = 0;
    findCrossDeckMoves(decks, [...collection, ...filler], allocations);
    for (const name of idle) delete roles[name];

    const freeNames = 54;
    const rolePools = 2; // ramp and removal
    const candidates = 23;
    const largestPool = 3; // Spare Rock, its "// Back", Other Rock
    expect(roleChecks.count).toBeLessThanOrEqual(rolePools * freeNames + candidates * largestPool);
  });
});

describe('createCrossDeckMovesMemo', () => {
  it('keeps its answer until something the scan reads changes', () => {
    const { decks, collection, allocations } = fixtures();
    const find = createCrossDeckMovesMemo();
    const first = find(decks, collection, allocations, 'target', true);
    expect(first).toEqual(
      findCrossDeckMoves(decks, collection, allocations, { toDeckId: 'target' })
    );

    // The analysis writing back: new deck objects and a new map, same cards.
    const written = decks.map((d) => ({ ...d, planScore: undefined }));
    expect(find(written, collection, new Map(allocations), 'target', true)).toBe(first);

    // A copy bound, a card removed, a rename and another deck each rescan.
    const bound = new Map(allocations).set('other-1', { deckId: 'x' } as AllocationInfo);
    const afterBind = find(written, collection, bound, 'target', true);
    expect(afterBind).not.toBe(first);
    expect(afterBind).toEqual(
      findCrossDeckMoves(written, collection, bound, { toDeckId: 'target' })
    );
    const trimmed = written.map((d, i) => (i === 0 ? { ...d, cards: d.cards.slice(1) } : d));
    expect(find(trimmed, collection, bound, 'target', true)).toEqual(
      findCrossDeckMoves(trimmed, collection, bound, { toDeckId: 'target' })
    );
    const renamed = trimmed.map((d, i) => (i === 0 ? { ...d, name: 'Renamed' } : d));
    expect(find(renamed, collection, bound, 'target', true)[0].fromDeckName).toBe('Renamed');
    expect(find(renamed, collection, bound, 'target-two', true)[0].toDeckId).toBe('target-two');
  });
});

describe('isCrossDeckMoveCurrent', () => {
  const setup = () => {
    const { decks, collection, allocations } = fixtures();
    const [move] = findCrossDeckMoves(decks, collection, allocations, { toDeckId: 'target' });
    return { decks, allocations, move };
  };

  it('holds while nothing it names has changed', () => {
    const { decks, allocations, move } = setup();
    expect(isCrossDeckMoveCurrent(move, decks, allocations)).toBe(true);
  });

  it.each([
    ['the donor deck is gone', (d: Deck[]) => d.filter((x) => x.id !== 'one')],
    ['the target deck is gone', (d: Deck[]) => d.filter((x) => x.id !== 'target')],
    [
      'the card left its slot',
      (d: Deck[]) => d.map((x) => (x.id === 'one' ? { ...x, cards: x.cards.slice(1) } : x)),
    ],
    [
      'the slot holds no copy now',
      (d: Deck[]) =>
        d.map((x) =>
          x.id === 'one'
            ? { ...x, cards: x.cards.map((c) => ({ ...c, allocatedCopyId: null })) }
            : x
        ),
    ],
    [
      'the target took the card meanwhile',
      (d: Deck[]) =>
        d.map((x) =>
          x.id === 'target' ? { ...x, cards: [...x.cards, slot(card('Idle Cleric'))] } : x
        ),
    ],
  ])('refuses when %s', (_, change) => {
    const { decks, allocations, move } = setup();
    expect(isCrossDeckMoveCurrent(move, change(decks), allocations)).toBe(false);
  });

  it('refuses when the replacement copy was taken', () => {
    const { decks, allocations, move } = setup();
    const taken = new Map(allocations).set(move.replacementCopyId, {
      deckId: 'two',
    } as AllocationInfo);
    expect(isCrossDeckMoveCurrent(move, decks, taken)).toBe(false);
  });
});
