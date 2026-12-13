import { describe, it, expect } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { UNTITLED_DECK_NAME, type Deck, type DeckCard } from '@/store/decks';
import type { EnrichedCard } from '@/types/index';
import {
  parseBulkEditText,
  findPendingNames,
  buildBulkEditPlan,
  buildResyncCardDiff,
  summarizeAllocationImpact,
} from './deck-bulk-edit';
import partnerPairs from './__fixtures__/partner-pairs.json';

function card(overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: overrides.name ? `sf-${overrides.name}` : 'sf-1',
    oracle_id: 'oid-1',
    name: 'Test Card',
    cmc: 1,
    type_line: 'Creature',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    legalities: { commander: 'legal' },
    prices: {},
    ...overrides,
  } as ScryfallCard;
}

function owned(name: string, copyId: string): EnrichedCard {
  return {
    copyId,
    name,
    scryfallId: `sf-${name}`,
    finish: 'nonfoil',
    foil: false,
  } as unknown as EnrichedCard;
}

function slot(c: ScryfallCard, allocatedCopyId: string | null = null, slotId?: string): DeckCard {
  return { slotId: slotId ?? `slot-${c.name}-${Math.random()}`, card: c, allocatedCopyId };
}

function baseDeck(overrides: Partial<Deck> = {}): Deck {
  return {
    id: 'd1',
    name: 'Test Deck',
    source: 'manual',
    format: 'commander',
    commander: null,
    partnerCommander: null,
    commanderAllocatedCopyId: null,
    partnerCommanderAllocatedCopyId: null,
    cards: [],
    sideboard: [],
    considering: [],
    generationContext: null,
    color: '#7a8a70',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  } as unknown as Deck;
}

// Real Scryfall card data (type line, oracle text, rarity): commander
// eligibility reads these fields, so an invented card would test nothing.
const UR_DRAGON = card({
  name: 'The Ur-Dragon',
  type_line: 'Legendary Creature — Dragon Avatar',
  oracle_text:
    'Eminence — As long as The Ur-Dragon is in the command zone or on the battlefield, other Dragon spells you cast cost {1} less to cast.\nFlying\nWhenever one or more Dragons you control attack, draw that many cards, then you may put a permanent card from your hand onto the battlefield.',
  rarity: 'mythic',
  color_identity: ['B', 'G', 'R', 'U', 'W'],
});
const BOLT = card({
  name: 'Lightning Bolt',
  type_line: 'Instant',
  oracle_text: 'Lightning Bolt deals 3 damage to any target.',
  rarity: 'common',
  color_identity: ['R'],
  legalities: { commander: 'legal', paupercommander: 'legal', standard: 'not_legal' },
});
const ISAMARU = card({
  name: 'Isamaru, Hound of Konda',
  type_line: 'Legendary Creature — Dog',
  oracle_text: '',
  rarity: 'rare',
  color_identity: ['W'],
  legalities: { commander: 'legal', paupercommander: 'not_legal' },
});
const FYNN = card({
  name: 'Fynn, the Fangbearer',
  type_line: 'Legendary Creature — Human Warrior',
  oracle_text:
    'Deathtouch\nWhenever a creature you control with deathtouch deals combat damage to a player, that player gets two poison counters. (A player with ten or more poison counters loses the game.)',
  rarity: 'uncommon',
  color_identity: ['G'],
  legalities: { commander: 'legal', paupercommander: 'legal' },
});

const commanderConfig = DECK_FORMAT_CONFIGS.commander;
const emptyCtx = { decks: [] as Deck[], cubes: [], collectionCards: [] as EnrichedCard[] };

describe('parseBulkEditText', () => {
  it('parses plain "qty name" lines into the main zone', () => {
    const parsed = parseBulkEditText('1 Sol Ring\n1 Arcane Signet\n10 Forest');
    expect(parsed.main).toEqual([
      { name: 'Sol Ring', qty: 1 },
      { name: 'Arcane Signet', qty: 1 },
      { name: 'Forest', qty: 10 },
    ]);
    expect(parsed.malformedLines).toEqual([]);
  });

  it('routes Commander / Sideboard / Maybeboard sections to their own buckets', () => {
    const text = [
      'Commander',
      '1 Korvold, Fae-Cursed King',
      '',
      'Deck',
      '1 Sol Ring',
      '',
      'Sideboard',
      '1 Negate',
      '',
      'Maybeboard',
      '1 Rhystic Study',
    ].join('\n');
    const parsed = parseBulkEditText(text);
    expect(parsed.commanderLines).toEqual([{ name: 'Korvold, Fae-Cursed King', qty: 1 }]);
    expect(parsed.main).toEqual([{ name: 'Sol Ring', qty: 1 }]);
    expect(parsed.sideboard).toEqual([{ name: 'Negate', qty: 1 }]);
    expect(parsed.considering).toEqual([{ name: 'Rhystic Study', qty: 1 }]);
  });

  it('takes a 2nd Commander line as the partner', () => {
    const parsed = parseBulkEditText(
      'Commander\n1 Thrasios, Triton Hero\n1 Vial Smasher the Fierce'
    );
    expect(parsed.commanderLines.map((l) => l.name)).toEqual([
      'Thrasios, Triton Hero',
      'Vial Smasher the Fierce',
    ]);
  });

  it('strips a trailing (SET) NUM printing suffix and Moxfield finish tags', () => {
    const parsed = parseBulkEditText('1 Sol Ring (CMR) 472\n1 Rhystic Study (P02) 46 *F*');
    expect(parsed.main).toEqual([
      { name: 'Sol Ring', qty: 1 },
      { name: 'Rhystic Study', qty: 1 },
    ]);
  });

  it('collects lines that are not blank, not a header, and do not parse as "qty name"', () => {
    const parsed = parseBulkEditText('1 Sol Ring\nnot a real line\nSol Ring 1');
    expect(parsed.malformedLines).toEqual(['not a real line', 'Sol Ring 1']);
  });

  it('recognizes Companion as a header and silently drops its lines (never malformed)', () => {
    const parsed = parseBulkEditText('Companion\n1 Lurrus of the Dream-Den\n\nDeck\n1 Sol Ring');
    expect(parsed.malformedLines).toEqual([]);
    expect(parsed.main).toEqual([{ name: 'Sol Ring', qty: 1 }]);
  });
});

describe('findPendingNames', () => {
  it('is empty when every parsed name already exists somewhere in the deck', () => {
    const deck = baseDeck({
      commander: card({ name: 'Korvold, Fae-Cursed King' }),
      cards: [slot(card({ name: 'Sol Ring' }))],
      sideboard: [slot(card({ name: 'Negate' }))],
    });
    const parsed = parseBulkEditText(
      'Commander\n1 Korvold, Fae-Cursed King\n\nDeck\n1 Sol Ring\n\nSideboard\n1 Negate'
    );
    expect(findPendingNames(deck, parsed)).toEqual([]);
  });

  it('lists only genuinely new names, deduped', () => {
    const deck = baseDeck({ cards: [slot(card({ name: 'Sol Ring' }))] });
    const parsed = parseBulkEditText('1 Sol Ring\n1 Mana Crypt\n1 Mana Crypt');
    expect(findPendingNames(deck, parsed)).toEqual(['Mana Crypt']);
  });
});

describe('buildBulkEditPlan — allocation preservation (the critical contract)', () => {
  it('byte-identical round trip: hasChanges is false and every allocatedCopyId survives', () => {
    const solRing = card({ name: 'Sol Ring' });
    const deck = baseDeck({
      commander: card({ name: 'Korvold, Fae-Cursed King' }),
      commanderAllocatedCopyId: 'copy-cmdr',
      cards: [slot(solRing, 'copy-1', 's1')],
    });
    const parsed = parseBulkEditText('Commander\n1 Korvold, Fae-Cursed King\n\nDeck\n1 Sol Ring');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    expect(plan.hasChanges).toBe(false);
    expect(plan.cards).toEqual(deck.cards);
    expect(plan.commanderAllocatedCopyId).toBe('copy-cmdr');
    expect(plan.added).toEqual([]);
    expect(plan.removed).toEqual([]);
  });

  it('E171: a surviving slot keeps its user tags (and allocatedCopyId) through a bulk-edit round trip', () => {
    const solRing = card({ name: 'Sol Ring' });
    const taggedSlot = { ...slot(solRing, 'copy-1', 's1'), tags: ['Ramp', 'Fast Mana'] };
    const deck = baseDeck({ cards: [taggedSlot] });
    // A no-op re-paste of the same list — the slot is reused, not rebuilt.
    const parsed = parseBulkEditText('Deck\n1 Sol Ring');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    expect(plan.cards[0].tags).toEqual(['Ramp', 'Fast Mana']);
    expect(plan.cards[0].allocatedCopyId).toBe('copy-1');
    expect(plan.cards[0]).toBe(taggedSlot); // same object — reused, not cloned
  });

  it('quantity increase: the surviving slot keeps its allocatedCopyId; the new one allocates fresh', () => {
    const forest = card({ name: 'Forest' });
    const deck = baseDeck({
      format: 'standard',
      cards: [slot(forest, 'copy-1', 's1')],
    });
    const parsed = parseBulkEditText('2 Forest');
    const ctx = { decks: [deck], cubes: [], collectionCards: [owned('Forest', 'copy-2')] };
    const plan = buildBulkEditPlan(deck, parsed, new Map(), DECK_FORMAT_CONFIGS.standard, ctx);
    const copyIds = plan.cards.map((c) => c.allocatedCopyId).sort();
    expect(copyIds).toEqual(['copy-1', 'copy-2']);
    expect(plan.cards.find((c) => c.slotId === 's1')).toBeDefined();
    expect(plan.added).toEqual([{ name: 'Forest', qty: 1 }]);
  });

  it('quantity decrease: releases the excess, the remaining slot keeps its allocatedCopyId', () => {
    const bolt = card({ name: 'Lightning Bolt' });
    const deck = baseDeck({
      format: 'standard',
      cards: [slot(bolt, 'copy-1', 's1'), slot(bolt, 'copy-2', 's2'), slot(bolt, null, 's3')],
    });
    const parsed = parseBulkEditText('1 Lightning Bolt');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), DECK_FORMAT_CONFIGS.standard, emptyCtx);
    expect(plan.cards).toHaveLength(1);
    expect(['copy-1', 'copy-2', null]).toContain(plan.cards[0].allocatedCopyId);
    expect(plan.removed).toEqual([{ name: 'Lightning Bolt', qty: 2 }]);
  });

  it('a card removed entirely from the text is dropped from the plan (its claim is freed by omission)', () => {
    const solRing = card({ name: 'Sol Ring' });
    const signet = card({ name: 'Arcane Signet' });
    const deck = baseDeck({
      cards: [slot(solRing, 'copy-1', 's1'), slot(signet, 'copy-2', 's2')],
    });
    const parsed = parseBulkEditText('1 Sol Ring');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    expect(plan.cards.map((c) => c.card.name)).toEqual(['Sol Ring']);
    expect(plan.cards[0].allocatedCopyId).toBe('copy-1');
    expect(plan.removed).toEqual([{ name: 'Arcane Signet', qty: 1 }]);
  });

  it('a card moved from mainboard to sideboard keeps its allocatedCopyId (pool spans zones)', () => {
    const negate = card({ name: 'Negate' });
    const deck = baseDeck({
      format: 'standard',
      cards: [slot(negate, 'copy-1', 's1')],
      sideboard: [],
    });
    const parsed = parseBulkEditText('Sideboard\n1 Negate');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), DECK_FORMAT_CONFIGS.standard, emptyCtx);
    expect(plan.cards).toEqual([]);
    expect(plan.sideboard).toHaveLength(1);
    expect(plan.sideboard[0].allocatedCopyId).toBe('copy-1');
    expect(plan.sideboard[0].slotId).toBe('s1');
    // Net qty-by-name unchanged, so this doesn't count as an add/remove —
    // but the zone move itself must still flip hasChanges.
    expect(plan.added).toEqual([]);
    expect(plan.removed).toEqual([]);
    expect(plan.hasChanges).toBe(true);
  });

  it('a brand-new resolved name allocates an owned copy when the collection has one', () => {
    const deck = baseDeck({ cards: [] });
    const crypt = card({ name: 'Mana Crypt' });
    const parsed = parseBulkEditText('1 Mana Crypt');
    const resolved = new Map([['mana crypt', crypt]]);
    const ctx = { decks: [deck], cubes: [], collectionCards: [owned('Mana Crypt', 'copy-crypt')] };
    const plan = buildBulkEditPlan(deck, parsed, resolved, commanderConfig, ctx);
    expect(plan.cards).toEqual([
      {
        slotId: expect.any(String),
        card: crypt,
        allocatedCopyId: 'copy-crypt',
        addedAt: expect.any(Number),
      },
    ]);
    expect(plan.added).toEqual([{ name: 'Mana Crypt', qty: 1 }]);
  });

  it('a brand-new name with no owned copy lands unbound, not blocked', () => {
    const deck = baseDeck({ cards: [] });
    const crypt = card({ name: 'Mana Crypt' });
    const parsed = parseBulkEditText('1 Mana Crypt');
    const plan = buildBulkEditPlan(
      deck,
      parsed,
      new Map([['mana crypt', crypt]]),
      commanderConfig,
      emptyCtx
    );
    expect(plan.cards[0].allocatedCopyId).toBeNull();
    expect(plan.unresolvedNames).toEqual([]);
  });

  it('a name resolved nowhere (not in deck, not fetched) is reported unresolved and skipped', () => {
    const deck = baseDeck({ cards: [] });
    const parsed = parseBulkEditText('1 Totally Fake Card');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    expect(plan.cards).toEqual([]);
    expect(plan.unresolvedNames).toEqual(['Totally Fake Card']);
  });

  it('commander unchanged (same name) preserves commanderAllocatedCopyId exactly', () => {
    const cmdr = card({ name: 'Korvold, Fae-Cursed King' });
    const deck = baseDeck({ commander: cmdr, commanderAllocatedCopyId: 'copy-cmdr' });
    const parsed = parseBulkEditText('Commander\n1 Korvold, Fae-Cursed King');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    expect(plan.commanderAllocatedCopyId).toBe('copy-cmdr');
    expect(plan.commanderMissing).toBe(false);
  });

  it('commander changed to a different (owned) name reallocates instead of carrying the old copyId', () => {
    const oldCmdr = card({ name: 'Korvold, Fae-Cursed King' });
    const newCmdr = UR_DRAGON;
    const deck = baseDeck({ commander: oldCmdr, commanderAllocatedCopyId: 'copy-old' });
    const parsed = parseBulkEditText('Commander\n1 The Ur-Dragon');
    const resolved = new Map([['the ur-dragon', newCmdr]]);
    const ctx = { decks: [deck], cubes: [], collectionCards: [owned('The Ur-Dragon', 'copy-new')] };
    const plan = buildBulkEditPlan(deck, parsed, resolved, commanderConfig, ctx);
    expect(plan.commander).toBe(newCmdr);
    expect(plan.commanderAllocatedCopyId).toBe('copy-new');
  });

  it('emptying the Commander section on a deck that had one blocks via commanderMissing', () => {
    const cmdr = card({ name: 'Korvold, Fae-Cursed King' });
    const deck = baseDeck({ commander: cmdr, commanderAllocatedCopyId: 'copy-cmdr' });
    const parsed = parseBulkEditText('1 Sol Ring'); // no Commander section at all
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    expect(plan.commanderMissing).toBe(true);
  });

  it('a deck with no commander yet and none in the paste is not blocked', () => {
    const deck = baseDeck({ commander: null });
    const parsed = parseBulkEditText('1 Sol Ring');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    expect(plan.commanderMissing).toBe(false);
    expect(plan.commander).toBeNull();
  });

  it('surfaces a color-identity violation introduced by the edit as a legality issue, non-blocking', () => {
    const cmdr = card({ name: 'Korvold, Fae-Cursed King', color_identity: ['B', 'G', 'R'] });
    const deck = baseDeck({ commander: cmdr });
    const outOfColor = card({ name: 'Counterspell', color_identity: ['U'] });
    const parsed = parseBulkEditText(
      'Commander\n1 Korvold, Fae-Cursed King\n\nDeck\n1 Counterspell'
    );
    const plan = buildBulkEditPlan(
      deck,
      parsed,
      new Map([['counterspell', outOfColor]]),
      commanderConfig,
      emptyCtx
    );
    expect(plan.legalityIssues.some((i) => i.issue === 'color-identity')).toBe(true);
  });

  it('passes malformed lines through to the plan untouched', () => {
    const deck = baseDeck({ cards: [] });
    const parsed = parseBulkEditText('1 Sol Ring\ngarbage line here');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    expect(plan.malformedLines).toEqual(['garbage line here']);
  });
});

describe('buildBulkEditPlan — the Commander section seats only a real commander', () => {
  it('a card that cannot be a commander is not seated: it stays in the deck and is reported', () => {
    const deck = baseDeck({ commander: null });
    const parsed = parseBulkEditText('Commander\n1 Lightning Bolt\n\nDeck\n1 Sol Ring');
    const plan = buildBulkEditPlan(
      deck,
      parsed,
      new Map([
        ['lightning bolt', BOLT],
        ['sol ring', card({ name: 'Sol Ring' })],
      ]),
      commanderConfig,
      emptyCtx
    );
    expect(plan.commander).toBeNull();
    expect(plan.cards.map((c) => c.card.name)).toEqual(['Lightning Bolt', 'Sol Ring']);
    expect(plan.commanderRejected).toEqual([{ name: 'Lightning Bolt', reason: 'ineligible' }]);
    expect(plan.added).toContainEqual({ name: 'Lightning Bolt', qty: 1 });
    expect(plan.name).toBe('Test Deck');
  });

  it('replacing a seated commander with an ineligible card blocks the save instead of seating it', () => {
    const korvold = card({ name: 'Korvold, Fae-Cursed King' });
    const deck = baseDeck({ commander: korvold, commanderAllocatedCopyId: 'copy-cmdr' });
    const parsed = parseBulkEditText('Commander\n1 Lightning Bolt');
    const plan = buildBulkEditPlan(
      deck,
      parsed,
      new Map([['lightning bolt', BOLT]]),
      commanderConfig,
      emptyCtx
    );
    expect(plan.commander).toBeNull();
    expect(plan.commanderMissing).toBe(true);
    expect(plan.cards.map((c) => c.card.name)).toEqual(['Lightning Bolt']);
  });

  it('Pauper Commander: a rare legend is rejected, an uncommon creature is seated', () => {
    const pdh = DECK_FORMAT_CONFIGS.paupercommander;
    const deck = baseDeck({ format: 'paupercommander', commander: null });
    const rare = buildBulkEditPlan(
      deck,
      parseBulkEditText('Commander\n1 Isamaru, Hound of Konda'),
      new Map([['isamaru, hound of konda', ISAMARU]]),
      pdh,
      emptyCtx
    );
    expect(rare.commander).toBeNull();
    expect(rare.commanderRejected).toEqual([
      { name: 'Isamaru, Hound of Konda', reason: 'ineligible' },
    ]);
    expect(rare.cards.map((c) => c.card.name)).toEqual(['Isamaru, Hound of Konda']);

    const uncommon = buildBulkEditPlan(
      deck,
      parseBulkEditText('Commander\n1 Fynn, the Fangbearer'),
      new Map([['fynn, the fangbearer', FYNN]]),
      pdh,
      emptyCtx
    );
    expect(uncommon.commander).toBe(FYNN);
    expect(uncommon.commanderRejected).toEqual([]);
  });

  it('a format with no command zone seats nothing from a Commander section; the cards stay in the deck', () => {
    const deck = baseDeck({ format: 'standard', commander: null });
    const parsed = parseBulkEditText('Commander\n1 The Ur-Dragon\n\nDeck\n1 Lightning Bolt');
    const plan = buildBulkEditPlan(
      deck,
      parsed,
      new Map([
        ['the ur-dragon', UR_DRAGON],
        ['lightning bolt', BOLT],
      ]),
      DECK_FORMAT_CONFIGS.standard,
      emptyCtx
    );
    expect(plan.commander).toBeNull();
    expect(plan.cards.map((c) => c.card.name)).toEqual(['The Ur-Dragon', 'Lightning Bolt']);
    expect(plan.commanderRejected).toEqual([{ name: 'The Ur-Dragon', reason: 'no-command-zone' }]);
  });

  it("the deck's own commander is never unseated by the check (a round trip stays byte-identical)", () => {
    // Stored as a plain creature (e.g. carried over from another format):
    // leaving the section alone must not move it.
    const plain = card({ name: 'Grizzly Bears', type_line: 'Creature — Bear' });
    const deck = baseDeck({ commander: plain, commanderAllocatedCopyId: 'copy-cmdr' });
    const plan = buildBulkEditPlan(
      deck,
      parseBulkEditText('Commander\n1 Grizzly Bears'),
      new Map(),
      commanderConfig,
      emptyCtx
    );
    expect(plan.commander).toBe(plain);
    expect(plan.commanderRejected).toEqual([]);
    expect(plan.hasChanges).toBe(false);
  });
});

describe('buildBulkEditPlan — naming', () => {
  it('an Untitled deck takes the short name of a commander the edit seats', () => {
    const deck = baseDeck({ name: UNTITLED_DECK_NAME, commander: null });
    const plan = buildBulkEditPlan(
      deck,
      parseBulkEditText('Commander\n1 The Ur-Dragon'),
      new Map([['the ur-dragon', UR_DRAGON]]),
      commanderConfig,
      emptyCtx
    );
    expect(plan.commander).toBe(UR_DRAGON);
    expect(plan.name).toBe('The Ur-Dragon');
  });

  it('a name the user typed is never touched', () => {
    const deck = baseDeck({ name: 'Dragon Tribal', commander: null });
    const plan = buildBulkEditPlan(
      deck,
      parseBulkEditText('Commander\n1 The Ur-Dragon'),
      new Map([['the ur-dragon', UR_DRAGON]]),
      commanderConfig,
      emptyCtx
    );
    expect(plan.name).toBe('Dragon Tribal');
  });

  it('an Untitled deck whose edit seats no commander keeps the placeholder', () => {
    const deck = baseDeck({ name: UNTITLED_DECK_NAME, commander: null });
    const plan = buildBulkEditPlan(
      deck,
      parseBulkEditText('Commander\n1 Lightning Bolt'),
      new Map([['lightning bolt', BOLT]]),
      commanderConfig,
      emptyCtx
    );
    expect(plan.name).toBe(UNTITLED_DECK_NAME);
  });
});

describe('summarizeAllocationImpact (E173 resync)', () => {
  it('a byte-identical resync keeps every slot and adds nothing', () => {
    const solRing = card({ name: 'Sol Ring' });
    const deck = baseDeck({ cards: [slot(solRing, 'copy-1', 's1')] });
    const parsed = parseBulkEditText('1 Sol Ring');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    expect(summarizeAllocationImpact(deck, plan)).toEqual({
      kept: 1,
      added: 0,
      addedUnallocated: 0,
    });
  });

  it('quantity growth: the surviving slot is kept, the grown slot counts as added', () => {
    const forest = card({ name: 'Forest' });
    const deck = baseDeck({ format: 'standard', cards: [slot(forest, 'copy-1', 's1')] });
    const parsed = parseBulkEditText('2 Forest');
    const ctx = { decks: [deck], cubes: [], collectionCards: [owned('Forest', 'copy-2')] };
    const plan = buildBulkEditPlan(deck, parsed, new Map(), DECK_FORMAT_CONFIGS.standard, ctx);
    expect(summarizeAllocationImpact(deck, plan)).toEqual({
      kept: 1,
      added: 1,
      addedUnallocated: 0,
    });
  });

  it('a genuinely new name with no owned copy counts as added AND unallocated', () => {
    const deck = baseDeck({ cards: [] });
    const crypt = card({ name: 'Mana Crypt' });
    const parsed = parseBulkEditText('1 Mana Crypt');
    const plan = buildBulkEditPlan(
      deck,
      parsed,
      new Map([['mana crypt', crypt]]),
      commanderConfig,
      emptyCtx
    );
    expect(summarizeAllocationImpact(deck, plan)).toEqual({
      kept: 0,
      added: 1,
      addedUnallocated: 1,
    });
  });
});

describe('buildResyncCardDiff (E173)', () => {
  it('no changes → all three buckets empty', () => {
    const solRing = card({ name: 'Sol Ring' });
    const deck = baseDeck({ cards: [slot(solRing, 'copy-1', 's1')] });
    const parsed = parseBulkEditText('1 Sol Ring');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), commanderConfig, emptyCtx);
    const diff = buildResyncCardDiff(deck, plan);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toEqual([]);
    expect(diff.unchangedCount).toBe(1);
  });

  it('a quantity change shows as `changed` with real fromQty/toQty, not added+removed', () => {
    const bolt = card({ name: 'Lightning Bolt' });
    const deck = baseDeck({
      format: 'standard',
      cards: [slot(bolt, 'copy-1', 's1'), slot(bolt, 'copy-2', 's2')],
    });
    const parsed = parseBulkEditText('1 Lightning Bolt');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), DECK_FORMAT_CONFIGS.standard, emptyCtx);
    const diff = buildResyncCardDiff(deck, plan);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0]).toMatchObject({ fromQty: 2, toQty: 1 });
  });

  it('a card that only changed zone (sideboard, unchanged qty) still counts unchanged, not added/removed', () => {
    const negate = card({ name: 'Negate' });
    const deck = baseDeck({ format: 'standard', cards: [slot(negate, 'copy-1', 's1')] });
    const parsed = parseBulkEditText('Sideboard\n1 Negate');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), DECK_FORMAT_CONFIGS.standard, emptyCtx);
    const diff = buildResyncCardDiff(deck, plan);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.unchangedCount).toBe(1);
  });

  it('a card dropped from the sideboard-only paste shows as removed (diffDeckCards itself would miss this)', () => {
    const negate = card({ name: 'Negate' });
    const deck = baseDeck({ format: 'standard', sideboard: [slot(negate, 'copy-1', 's1')] });
    const parsed = parseBulkEditText('');
    const plan = buildBulkEditPlan(deck, parsed, new Map(), DECK_FORMAT_CONFIGS.standard, emptyCtx);
    const diff = buildResyncCardDiff(deck, plan);
    expect(diff.removed).toEqual([{ card: negate, isCommander: false, fromQty: 1, toQty: 0 }]);
  });
});

// Bulk edit seats a second Commander line after an eligibility check only, not
// a pairing check, on purpose: the deck page then flags a pair the rules
// refuse, the same way it flags any other illegal card. Real rows, with the
// keywords a pre-#2011 saved card lacks deleted, so the oracle text decides.
describe('buildBulkEditPlan: the pairing a second Commander line seats', () => {
  const real = (name: string): ScryfallCard => {
    const found = (partnerPairs as Partial<ScryfallCard>[]).find((c) => c.name === name);
    if (!found) throw new Error(`${name} is missing from partner-pairs.json`);
    const built: Partial<ScryfallCard> = card(found);
    delete built.keywords;
    return built as ScryfallCard;
  };
  const plan = (a: string, b: string) => {
    const cards = [real(a), real(b)];
    const byName = new Map(cards.map((c) => [c.name.toLowerCase(), c]));
    const parsed = parseBulkEditText(`Commander\n1 ${a}\n1 ${b}`);
    return buildBulkEditPlan(baseDeck(), parsed, byName, commanderConfig, emptyCtx);
  };

  it('seats a pair the rules refuse and flags it', () => {
    const p = plan('Talrand, Sky Summoner', 'Tymna the Weaver');
    expect(p.partnerCommander?.name).toBe('Tymna the Weaver');
    expect(p.legalityIssues.filter((i) => i.issue === 'invalid-pair')).toEqual([
      expect.objectContaining({ cardName: 'Tymna the Weaver' }),
    ]);
  });

  it('flags no legal pair, keywords or not', () => {
    for (const [a, b] of [
      ['Thrasios, Triton Hero', 'Tymna the Weaver'],
      ['Joel, Resolute Survivor', 'Ellie, Vengeful Hunter'],
    ]) {
      expect(plan(a, b).legalityIssues).toEqual([]);
    }
  });
});
