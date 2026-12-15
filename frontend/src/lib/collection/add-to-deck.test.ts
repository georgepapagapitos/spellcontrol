import { describe, expect, it } from 'vitest';
import type { Deck } from '@/store/decks';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types/index';
import { buildAllocationMap } from './allocations';
import { deckFitIssues, planAddToDeck } from './add-to-deck';

// The collection's "Add to deck" claims the copies the player pointed at:
// a free one binds, one another deck holds only moves with consent, and a
// singleton deck that already runs the card says so instead of taking a
// second. These pin the plan; AddToDeckSheet.test.tsx pins the flows.

function copy(o: Partial<EnrichedCard> & { copyId: string; name: string }): EnrichedCard {
  return {
    setCode: 'm21',
    setName: 'Core Set 2021',
    collectorNumber: '1',
    rarity: 'common',
    scryfallId: `sf-${o.name}`,
    purchasePrice: 1,
    sourceCategory: '',
    sourceFormat: 'plain',
    finish: 'nonfoil',
    foil: false,
    ...o,
  } as EnrichedCard;
}

const sf = (name: string, extra: Partial<ScryfallCard> = {}) =>
  ({ id: `sf-${name}`, name, ...extra }) as ScryfallCard;

function deck(id: string, o: Partial<Deck> & { main?: Array<[string, string | null]> } = {}): Deck {
  const { main = [], ...rest } = o;
  return {
    id,
    name: id,
    format: 'commander',
    source: 'manual',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards: main.map(([name, copyId], i) => ({
      slotId: `${id}-${i}`,
      card: sf(name),
      allocatedCopyId: copyId,
    })),
    sideboard: [],
    considering: [],
    generationContext: null,
    color: '#000',
    createdAt: 0,
    updatedAt: 0,
    ...rest,
  } as Deck;
}

function plan(
  copies: EnrichedCard[],
  target: Deck,
  others: Deck[] = [],
  o: {
    zone?: 'cards' | 'sideboard' | 'considering';
    quantity?: number;
    preferredCopyId?: string;
  } = {}
) {
  const decks = [target, ...others];
  return planAddToDeck({
    copies,
    deck: target,
    zone: o.zone ?? 'cards',
    decks,
    allocations: buildAllocationMap(decks, []),
    quantity: o.quantity,
    preferredCopyId: o.preferredCopyId,
  });
}

const ids = (cs: EnrichedCard[]) => cs.map((c) => c.copyId);

describe('planAddToDeck', () => {
  it('binds the exact copy the player pointed at when it is free', () => {
    const a = copy({ copyId: 'a', name: 'Lightning Bolt', purchasePrice: 1 });
    const b = copy({ copyId: 'b', name: 'Lightning Bolt', purchasePrice: 9 });
    // b is pricier, so the default ranking would pick a; the pointed-at copy wins.
    const p = plan([a, b], deck('target'), [], { quantity: 1, preferredCopyId: 'b' });
    expect(ids(p.bind)).toEqual(['b']);
    expect(p.pull).toEqual([]);
  });

  it('takes a free twin before a copy another deck holds', () => {
    const held = copy({ copyId: 'held', name: 'Lightning Bolt' });
    const free = copy({ copyId: 'free', name: 'Lightning Bolt' });
    const other = deck('other', { main: [['Lightning Bolt', 'held']] });
    const p = plan([held, free], deck('target', { format: 'modern' }), [other], {
      quantity: 1,
      preferredCopyId: 'held',
    });
    expect(ids(p.bind)).toEqual(['free']);
    expect(p.pull).toEqual([]);
  });

  it('names the donor slot for a held copy instead of binding it', () => {
    const held = copy({ copyId: 'held', name: 'Lightning Bolt' });
    const other = deck('Mono Red', { main: [['Lightning Bolt', 'held']] });
    const p = plan([held], deck('target'), [other], { quantity: 1 });
    expect(p.bind).toEqual([]);
    expect(p.pull).toHaveLength(1);
    expect(p.pull[0].donor).toMatchObject({
      copyId: 'held',
      donorKind: 'deck',
      donorDeckId: 'Mono Red',
      donorZone: 'main',
      donorSlotId: 'Mono Red-0',
    });
  });

  it('skips a copy this deck already holds', () => {
    const c = copy({ copyId: 'c', name: 'Sol Ring' });
    const p = plan([c], deck('target', { main: [['Sol Ring', 'c']] }));
    expect(p.bind).toEqual([]);
    expect(p.skipped).toEqual([{ copy: c, reason: 'in-deck' }]);
  });

  it('refuses a duplicate in a singleton deck, whichever copy it would be', () => {
    const c = copy({ copyId: 'c', name: 'Sol Ring' });
    // The deck lists Sol Ring on a different copy (or none): still one too many.
    const p = plan([c], deck('target', { main: [['Sol Ring', null]] }));
    expect(p.bind).toEqual([]);
    expect(p.skipped).toEqual([{ copy: c, reason: 'in-deck' }]);
  });

  it('counts the commander seat toward the singleton limit', () => {
    const c = copy({ copyId: 'c', name: 'Atraxa, Grand Unifier' });
    const p = plan([c], deck('target', { commander: sf('Atraxa, Grand Unifier') }));
    expect(p.skipped.map((s) => s.reason)).toEqual(['in-deck']);
  });

  it('lets basics and "any number" cards past the singleton limit', () => {
    const forests = [1, 2].map((i) => copy({ copyId: `f${i}`, name: 'Forest' }));
    const rats = [1, 2].map((i) =>
      copy({
        copyId: `r${i}`,
        name: 'Relentless Rats',
        oracleText: 'A deck can have any number of cards named Relentless Rats.',
      })
    );
    const p = plan([...forests, ...rats], deck('target', { main: [['Forest', null]] }));
    expect(ids(p.bind)).toEqual(['f1', 'f2', 'r1', 'r2']);
    expect(p.skipped).toEqual([]);
  });

  it('stops a 60-card deck at four and says it is the copy limit', () => {
    const bolts = [1, 2, 3].map((i) => copy({ copyId: `b${i}`, name: 'Lightning Bolt' }));
    const target = deck('target', {
      format: 'modern',
      main: [
        ['Lightning Bolt', null],
        ['Lightning Bolt', null],
      ],
    });
    const p = plan(bolts, target);
    expect(ids(p.bind)).toEqual(['b1', 'b2']);
    expect(p.skipped).toEqual([{ copy: bolts[2], reason: 'limit' }]);
  });

  it('puts no limit on Considering', () => {
    const c = copy({ copyId: 'c', name: 'Sol Ring' });
    const p = plan([c], deck('target', { main: [['Sol Ring', null]] }), [], {
      zone: 'considering',
    });
    expect(ids(p.bind)).toEqual(['c']);
  });

  it('counts the mainboard and sideboard against one copy limit, as the validator does', () => {
    const bolts = [1, 2, 3].map((i) => copy({ copyId: `b${i}`, name: 'Lightning Bolt' }));
    const target = deck('target', {
      format: 'modern',
      main: [
        ['Lightning Bolt', null],
        ['Lightning Bolt', null],
      ],
      sideboard: [{ slotId: 'sb-0', card: sf('Lightning Bolt'), allocatedCopyId: null }],
    });
    const p = plan(bolts, target, [], { zone: 'sideboard' });
    expect(ids(p.bind)).toEqual(['b1']);
    expect(p.skipped.map((s) => s.reason)).toEqual(['limit', 'limit']);
  });

  it('says a second printing in the same add lost the singleton place to the first', () => {
    const a = copy({ copyId: 'a', name: 'Sol Ring', setCode: 'c21' });
    const b = copy({ copyId: 'b', name: 'Sol Ring', setCode: 'cmr' });
    const p = plan([a, b], deck('target'));
    expect(ids(p.bind)).toEqual(['a']);
    expect(p.skipped).toEqual([{ copy: b, reason: 'twin' }]);
  });

  it('moves the copy the player pointed at, not a cheaper held twin', () => {
    const cheap = copy({ copyId: 'cheap', name: 'Sol Ring', purchasePrice: 1 });
    const pointed = copy({ copyId: 'pointed', name: 'Sol Ring', purchasePrice: 9 });
    const donor = deck('donor', {
      main: [
        ['Sol Ring', 'cheap'],
        ['Sol Ring', 'pointed'],
      ],
    });
    const p = plan([cheap, pointed], deck('target', { format: 'modern' }), [donor], {
      quantity: 1,
      preferredCopyId: 'pointed',
    });
    expect(p.pull.map((x) => x.copy.copyId)).toEqual(['pointed']);
  });

  it('never lets a free proxy stand in for the real copy the player pointed at', () => {
    const real = copy({ copyId: 'real', name: 'Sol Ring' });
    const proxy = copy({ copyId: 'proxy', name: 'Sol Ring', proxy: true });
    const donor = deck('donor', { main: [['Sol Ring', 'real']] });
    const p = plan([real, proxy], deck('target'), [donor], {
      quantity: 1,
      preferredCopyId: 'real',
    });
    expect(p.bind).toEqual([]);
    expect(p.pull.map((x) => x.copy.copyId)).toEqual(['real']);
  });

  it('with no copy pointed at (a grouped row), binds a free real copy before a proxy', () => {
    const proxy = copy({ copyId: 'proxy', name: 'Sol Ring', proxy: true, purchasePrice: 0 });
    const real = copy({ copyId: 'real', name: 'Sol Ring', purchasePrice: 5 });
    const p = plan([proxy, real], deck('target'), [], { quantity: 1 });
    expect(ids(p.bind)).toEqual(['real']);
  });

  it('takes only the requested count from a stacked row', () => {
    const cs = [1, 2, 3].map((i) => copy({ copyId: `c${i}`, name: 'Island' }));
    const p = plan(cs, deck('target'), [], { quantity: 2 });
    expect(p.bind).toHaveLength(2);
    expect(p.skipped).toEqual([]);
  });
});

describe('deckFitIssues', () => {
  const card = (o: Partial<EnrichedCard>) => o as EnrichedCard;

  it('flags a card the format bans, but never one with no legality data', () => {
    const pauper = deck('p', { format: 'paupercommander' });
    expect(
      deckFitIssues(card({ legalities: { paupercommander: 'not_legal' } }), pauper, 'cards')
    ).toMatchObject({ illegal: true });
    expect(deckFitIssues(card({}), pauper, 'cards')).toMatchObject({ illegal: false });
    // Considering feeds no legality.
    expect(
      deckFitIssues(card({ legalities: { paupercommander: 'not_legal' } }), pauper, 'considering')
    ).toMatchObject({ illegal: false });
  });

  it("flags a mainboard card outside the commander's colors only", () => {
    const mono = deck('g', { commander: sf('Omnath', { color_identity: ['G'] }) });
    const red = card({ colorIdentity: ['R'] });
    expect(deckFitIssues(red, mono, 'cards').offColor).toBe(true);
    expect(deckFitIssues(red, mono, 'sideboard').offColor).toBe(false);
    expect(deckFitIssues(card({ colorIdentity: [] }), mono, 'cards').offColor).toBe(false);
  });
});
