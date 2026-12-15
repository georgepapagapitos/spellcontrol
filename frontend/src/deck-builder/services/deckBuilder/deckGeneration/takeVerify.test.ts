// E1116: what a take keeps of the last build is seated like a lock
// (takeProtect.ts), and its report line names every pick that left with the
// reason on record (takeVerify.ts).
import { describe, it, expect, vi } from 'vitest';
import type { CoherenceRepair, EDHRECCombo, ScryfallCard } from '@/deck-builder/types';

const CARDS = new Map<string, ScryfallCard>();
vi.mock('@/deck-builder/services/scryfall/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/deck-builder/services/scryfall/client')>()),
  getCardsByNames: vi.fn(async (names: string[]) => {
    const found = new Map<string, ScryfallCard>();
    for (const n of names) if (CARDS.has(n)) found.set(n, CARDS.get(n)!);
    return found;
  }),
}));

import { TAKE_NO_EDHREC, takeNoPage, takeResult, verifyTake } from './takeVerify';
import {
  protectTake,
  recordKeptInGuard,
  takeKeeps,
  takeKeptReasons,
  takeNonbasicCap,
  takeSeatedNonbasics,
} from './takeProtect';
import { resolveTake, takeCards, takeLedger, type TakeCause } from './anotherTake';
import { BracketGuard, bracketCeilings } from '../bracketGuard';
import { logger } from '@/lib/util/logger';
import { TAKE_UNEXPLAINED } from './takeVerify';
import { createState, SeatedNames, type GenerationState } from './state';
import { baseContext, customization } from '../__fixtures__/settings-universe';

function card(name: string, type = 'Sorcery', usd = '1.00', over: Partial<ScryfallCard> = {}) {
  const c = {
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    type_line: type,
    oracle_text: '',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: { usd },
    legalities: { commander: 'legal' },
    ...over,
  } as ScryfallCard;
  CARDS.set(name, c);
  return c;
}

interface Setup {
  /** The take's deck, nonland. */
  deck?: ScryfallCard[];
  lastBuild?: string[];
  lands?: string[];
  staples?: string[];
  own?: string[];
  budget?: number | null;
  combos?: { cards: { name: string }[] }[];
  /** The combo pieces the take keeps (resolveTake's `takeCombos`). */
  keptCombos?: string[];
  cfg?: Record<string, unknown>;
  banned?: string[];
  owned?: string[];
}

function state({
  deck = [],
  lastBuild = ['Staple', 'Old A', 'Old B'],
  lands = [],
  staples = ['Staple'],
  own = ['Old B'],
  budget = null,
  combos = [],
  keptCombos = [],
  cfg = {},
  banned = [],
  owned,
}: Setup = {}): GenerationState {
  return {
    context: {
      commander: card('Krenko, Mob Boss', 'Legendary Creature — Goblin'),
      partnerCommander: null,
      colorIdentity: ['R'],
      collectionNames: owned && new Set(owned),
      customization: { tempDemotedCards: lastBuild, tempTakeLands: lands, deckBudget: budget },
    },
    cfg: {
      format: 99,
      mtgFormat: 'commander',
      maxCardPrice: null,
      maxRarity: null,
      maxCmc: null,
      arenaOnly: false,
      deckBudget: budget,
      currency: 'USD',
      collectionStrategy: owned ? 'full' : 'ignore',
      maxGameChangers: 3,
      ...cfg,
    },
    edhrecData: { cardlists: { allNonLand: [card('Page Card')], lands: [] }, stats: {} },
    usedNames: new Set(deck.map((c) => c.name)),
    bannedCards: new Set(banned),
    categories: {
      lands: [card('Mountain', 'Basic Land — Mountain', '0.10')],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: [...deck],
      utility: [],
    },
    currentCurveCounts: {},
    combos,
    gameChangerNames: new Set<string>(),
    gameChangerCount: { value: 0 },
    takeDemoted: new Set(own),
    takeOwn: own,
    takeStaples: staples,
    takeCombos: keptCombos,
    takeUnkeptCombos: [],
    takeLands: lands,
    takeProtected: new Map(),
    takeYield: new Map(),
    takeCauses: new Map<string, TakeCause>(),
    takeBudgetSkips: 0,
  } as unknown as GenerationState;
}
const names = (s: GenerationState) =>
  Object.values(s.categories)
    .flat()
    .map((c) => c.name);
const verify = (s: GenerationState, budgetRepairs: CoherenceRepair[] = []) =>
  verifyTake(s, budgetRepairs);

describe('protectTake: what a take keeps is seated first, like a lock', () => {
  it('seats the staples, whole-combo pieces and nonbasic lands, as take must-includes', async () => {
    for (const n of ['Staple', 'Old A', 'Old B', 'Piece']) card(n);
    card('Valakut', 'Land');
    card('Forest', 'Basic Land — Forest');
    const s = state({
      lastBuild: ['Staple', 'Old A', 'Old B', 'Piece'],
      lands: ['Valakut', 'Forest'],
      keptCombos: ['Piece'],
    });
    await protectTake(s);
    expect([...s.takeProtected]).toEqual([
      ['Valakut', 'land'],
      ['Forest', 'land'],
      ['Staple', 'staple'],
      ['Piece', 'combo'],
    ]);
    const seated = Object.values(s.categories)
      .flat()
      .filter((c) => c.mustIncludeSource === 'take');
    expect(seated.map((c) => c.name)).toEqual(['Valakut', 'Staple', 'Piece']);
    expect(seated.every((c) => c.isMustInclude)).toBe(true);
    // A basic is the land base's to place; the flexible picks are the take's to change.
    expect(names(s)).not.toContain('Forest');
    expect(names(s)).not.toContain('Old A');
    expect(s.currentCurveCounts[2]).toBe(2);
    expect(takeKeptReasons(s).get('Piece')).toBe(
      'Kept from the last build: a piece of a combo it held whole'
    );
  });

  it('keeps the combos the chain began with, never one a later take completed', () => {
    const input = {
      lastBuild: ['Piece A', 'Piece B', 'New A', 'New B', 'Half'],
      kept: [],
      commanders: ['Krenko, Mob Boss'],
      inclusionOf: () => 10,
      landNames: new Set<string>(),
      combos: [
        { cards: [{ name: 'Piece A' }, { name: 'Piece B' }] },
        { cards: [{ name: 'New A' }, { name: 'New B' }] },
        { cards: [{ name: 'Half' }, { name: 'Elsewhere' }] },
      ] as unknown as EDHRECCombo[],
    };
    // The chain's first take: every combo the last build held whole.
    expect(takeCards(input).combos).toEqual(['Piece A', 'Piece B', 'New A', 'New B']);
    // A later take: the chain's combos only. New A and New B can be set aside.
    const later = takeCards({ ...input, chainCombos: ['Piece A', 'Piece B'] });
    expect(later.combos).toEqual(['Piece A', 'Piece B']);
    expect(later.own).toEqual(['Half', 'New A', 'New B']);
    expect([...takeKeeps(state({ keptCombos: later.combos })).keys()]).toEqual([
      'Staple',
      'Piece A',
      'Piece B',
    ]);
  });

  it('keeps a chain combo only while the last build still holds it whole', () => {
    const input = {
      lastBuild: ['Piece A', 'Other'],
      kept: [],
      commanders: ['Krenko, Mob Boss'],
      inclusionOf: () => 10,
      landNames: new Set<string>(),
      combos: [{ cards: [{ name: 'Piece A' }, { name: 'Piece B' }] }] as unknown as EDHRECCombo[],
      chainCombos: ['Piece A', 'Piece B'],
    };
    // The player edited Piece B out: Piece A is an ordinary pick again.
    const edited = takeCards(input);
    expect(edited.combos).toEqual([]);
    expect(edited.own).toContain('Piece A');
    // Held whole, it stays kept; a commander piece counts as held.
    const whole = takeCards({
      ...input,
      lastBuild: ['Piece A', 'Piece B', 'Other'],
      combos: [
        { cards: [{ name: 'Piece A' }, { name: 'Piece B' }] },
        { cards: [{ name: 'Other' }, { name: 'Krenko, Mob Boss' }] },
      ] as unknown as EDHRECCombo[],
    });
    expect(whole.combos).toEqual(['Piece A', 'Piece B']);
    // A combo the last build held whole that the chain does not keep is on record.
    expect(whole.unkept).toEqual([['Other', 'Krenko, Mob Boss']]);
  });

  it('keeps a spell with a land face the land base seated as a land, and seats it there', async () => {
    // Sink into Stupor // Soporific Springs: a pick by its front face, on the
    // page's land list, seated by the land pass. A take keeps it in the land base.
    const mdfc = 'Sink into Stupor // Soporific Springs';
    card(mdfc, 'Instant // Land');
    const s = state({ lastBuild: [mdfc], staples: [] });
    s.edhrecData = {
      cardlists: { allNonLand: [], lands: [{ name: mdfc, inclusion: 11 }] },
      stats: {},
    } as unknown as GenerationState['edhrecData'];
    s.mustIncludeNames = [];
    s.combos = [];
    resolveTake(s);
    expect(s.takeLands).toEqual([mdfc]);
    expect(s.takeOwn).toEqual([]);
    await protectTake(s);
    expect(s.categories.lands.map((c) => c.name)).toContain(mdfc);
    expect(takeNonbasicCap(s, 15)).toBe(1);
  });

  it('yields to a bracket ceiling the player lowered since the last build', async () => {
    for (const n of ['Changer A', 'Plain']) card(n);
    const s = state({ lastBuild: ['Changer A', 'Plain'], staples: ['Changer A', 'Plain'] });
    s.gameChangerNames = new Set(['Changer A']);
    s.cfg.targetBracket = 2;
    await protectTake(s);
    expect(s.takeYield.get('Changer A')).toBe('bracket');
    expect(names(s)).toEqual(['Mountain', 'Plain']);
    verify(s);
    expect(s.takeNote).toContain("Changer A stayed out: your bracket's limits keep it out.");
  });

  it("counts the cards it keeps against the build's bracket guard, as the picks they were", async () => {
    const kept = ['GC 1', 'GC 2', 'GC 3'];
    for (const n of [...kept, 'GC 4']) card(n);
    const s = state({ lastBuild: kept, staples: kept, cfg: { targetBracket: 3 } });
    s.gameChangerNames = new Set([...kept, 'GC 4']);
    await protectTake(s);
    expect(s.takeYield.size).toBe(0);
    const fresh = () => new BracketGuard(bracketCeilings(3), s.gameChangerNames);
    expect(fresh().exceedsCeiling('GC 4')).toBe(false);
    const guard = fresh();
    recordKeptInGuard(s, guard);
    expect(guard.exceedsCeiling('GC 4')).toBe(true);
  });

  it('holds no land money back for a seated nonbasic only during a take', () => {
    const s = state({ lands: ['Valakut'] });
    s.categories.lands.push(card('Valakut', 'Land'));
    expect(takeSeatedNonbasics(s)).toBe(1);
    const plain = state({ lastBuild: [] });
    plain.categories.lands.push(card('Valakut', 'Land'));
    expect(takeSeatedNonbasics(plain)).toBe(0);
  });

  it('yields where a lock yields, and records why', async () => {
    card('Banned');
    card('Blue', 'Sorcery', '1.00', { color_identity: ['U'] });
    card('Pricey', 'Sorcery', '9.00');
    card('Unowned');
    const lastBuild = ['Banned', 'Blue', 'Pricey', 'Unowned', 'Gone'];
    const s = state({
      lastBuild,
      staples: lastBuild,
      banned: ['Banned'],
      cfg: { maxCardPrice: 5 },
      owned: ['Banned', 'Blue', 'Pricey', 'Gone'],
    });
    await protectTake(s);
    expect(Object.fromEntries(s.takeYield)).toEqual({
      Banned: 'ban',
      Blue: 'identity',
      Pricey: 'settings',
      Unowned: 'collection',
      Gone: 'missing',
    });
    expect(names(s)).toEqual(['Mountain']);
  });

  it('yields to the salt cap and the Game Changer limit', async () => {
    for (const n of ['Salty', 'Changer A', 'Changer B']) card(n);
    const kept = ['Salty', 'Changer A', 'Changer B'];
    const s = state({ lastBuild: kept, staples: kept });
    s.gameChangerNames = new Set(['Changer A', 'Changer B']);
    s.cfg.isGameChanger = (n) => s.gameChangerNames.has(n);
    s.cfg.gameChangerLimitReached = () => s.gameChangerCount.value >= 1;
    await protectTake(s, (n) => n === 'Salty');
    expect(s.takeYield.get('Salty')).toBe('settings');
    expect(s.takeYield.get('Changer B')).toBe('settings');
    expect(names(s)).toContain('Changer A');
    expect(s.gameChangerCount.value).toBe(1);
  });

  it('leaves a card a lock already seated alone', async () => {
    const staple = card('Staple');
    const s = state({ deck: [staple] });
    await protectTake(s);
    expect(names(s).filter((n) => n === 'Staple')).toHaveLength(1);
    expect(staple.mustIncludeSource).toBeUndefined();
  });

  it('does nothing with no take', async () => {
    const s = state({ lastBuild: [] });
    await protectTake(s);
    expect(s.takeProtected.size).toBe(0);
    expect(names(s)).toEqual(['Mountain']);
  });
});

describe('a take on a synthetic pool (no EDHREC page)', () => {
  const synthetic = (reason?: 'no-decks' | 'unreachable') => {
    const page = ['P100', 'P90', 'P80', 'P70', 'P60'].map((n, i) => ({
      name: n,
      inclusion: 100 - 10 * i,
    }));
    const s = state({ lastBuild: page.map((r) => r.name), staples: [], own: [] });
    s.edhrecData = {
      cardlists: { allNonLand: page, lands: [] },
      stats: { numDecks: 0 },
    } as unknown as GenerationState['edhrecData'];
    s.noEdhrecReason = reason;
    s.mustIncludeNames = [];
    return s;
  };

  it('applies no staple bar: no card is kept as a staple, and the ranking still demotes', () => {
    const s = synthetic('no-decks');
    resolveTake(s);
    expect(s.takeStaples).toEqual([]);
    expect(s.takeOwn).toEqual(['P60', 'P70', 'P80', 'P90', 'P100']);
    // The same page read as a real one keeps the 40%-and-up cards.
    const real = synthetic();
    resolveTake(real);
    expect(real.takeStaples).toEqual(['P100', 'P90', 'P80', 'P70', 'P60']);
    expect(real.takeOwn).toEqual([]);
  });

  it('says the picks were ranked without EDHREC data', () => {
    const s = synthetic('unreachable');
    resolveTake(s);
    verify(s);
    expect(s.takeNote).toContain(TAKE_NO_EDHREC);
    expect(TAKE_NO_EDHREC).toBe(
      'With no EDHREC data, the take ranked the picks by card function and overall Commander play.'
    );
  });
});

describe('verifyTake: the take line names every pick that left, with its reason', () => {
  it('says why a kept card stayed out: the budget pass, a ban, a setting', () => {
    const s = state({ lastBuild: ['Staple', 'Banned', 'Capped'], budget: 15 });
    s.takeProtected = new Map([
      ['Staple', 'staple'],
      ['Banned', 'staple'],
      ['Capped', 'combo'],
    ]);
    s.takeYield = new Map([
      ['Banned', 'ban'],
      ['Capped', 'settings'],
    ]);
    verify(s, [{ cut: 'Staple', added: 'Cheap', reason: 'Saves $4.' }]);
    expect(s.takeNote).toContain('Staple stayed out: no room in your $15 budget.');
    expect(s.takeNote).toContain('Banned stayed out: it is on your ban list.');
    expect(s.takeNote).toContain('Capped stayed out under these settings.');
  });

  it('names a pick with the cause its pass recorded, and not one a recorded swap cut', () => {
    const lastBuild = ['Old A', 'Old B', 'Old C', 'Old D', 'Old E', 'Old F'];
    const s = state({ lastBuild, staples: [] });
    s.takeCauses = new Map<string, TakeCause>([
      ['Old A', 'curve'],
      ['Old C', 'trim'],
      ['Old D', 'bracketCut'],
      ['Old E', 'owned'],
      ['Old F', 'curve'],
    ]);
    verifyTake(s, [], [], [[{ cut: 'Old F' }]]);
    const note = s.takeNote ?? '';
    expect(note).toContain('Old A gave up its slot: the new picks filled its mana value.');
    expect(note).toContain(
      'Old C gave up its slot: the deck ran over its size and it ranked lowest.'
    );
    expect(note).toContain('Old D gave up its slot: cut to bring the deck down to your bracket.');
    expect(note).toContain('Old E gave up its slot: an owned card took it.');
    expect(note).not.toContain('Old B'); // demoted
    expect(note).not.toContain('Old F'); // its swap says why
  });

  it('reads the picks set aside: few left, the budget held them back, or nothing else fit', () => {
    const few = state();
    verify(few);
    expect(few.takeNote).toBe(
      "Another take swapped 3 of the last build's 3 picks. Few fresh picks are left for this commander at these settings."
    );
    const own = Array.from({ length: 15 }, (_, i) => `Own ${i}`);
    const back = own.slice(0, 3).map((n) => card(n));
    const held = state({ deck: back, lastBuild: own, own, staples: [], budget: 50 });
    held.takeBudgetSkips = 2;
    verify(held);
    expect(held.takeNote).toBe(
      "Another take set aside 15 of the last build's 15 picks and 3 came back, so it swapped 12. For the 3 that came back, there were too few new cards for their slots."
    );
    // A budget swap that cut only last-build picks held no new pick back.
    const lastOnly = state({ deck: back, lastBuild: own, own, staples: [], budget: 50 });
    verify(lastOnly, [{ cut: 'Own 4', added: 'Cheap', reason: 'Saves $1.' }]);
    expect(lastOnly.takeNote).not.toContain('swapped out pricier');
    // A new pick traded for a cheaper new card held nothing back (E1116 round 8).
    const freshCut = state({ deck: back, lastBuild: own, own, staples: [], budget: 50 });
    verify(freshCut, [{ cut: 'Fresh', added: 'Cheap', reason: 'Saves $1.' }]);
    expect(freshCut.takeNote).not.toContain('swapped out pricier');
    // A pick of the last build a budget swap brought back for a new one is held back.
    const cameBack = state({ deck: back, lastBuild: own, own, staples: [], budget: 50 });
    verify(cameBack, [{ cut: 'Fresh', added: 'Own 0', reason: 'Saves $1.' }]);
    expect(cameBack.takeNote).toContain(
      '1 of the 3 came back when your $50 budget swapped out pricier new picks. For the other 2, there were too few new cards for their slots.'
    );
    const unpriced = state({ deck: back, lastBuild: own, own, staples: [] });
    verify(unpriced);
    expect(unpriced.takeNote).toBe(
      "Another take set aside 15 of the last build's 15 picks and 3 came back, so it swapped 12. For the 3 that came back, no other card fit their slots."
    );
  });

  it('warns, never throws, when a pick or a kept card left with no reason on record', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const s = state({ lastBuild: ['Staple', 'Old A', 'Old B'] });
    s.takeProtected = new Map([['Staple', 'staple']]);
    verify(s);
    expect(warn).toHaveBeenCalledWith(TAKE_UNEXPLAINED, 'Staple, Old A');
    warn.mockRestore();
  });

  it('says a pick whose card data never came stayed out, by why', () => {
    const s = state({ lastBuild: ['Old A', 'Old B'], staples: [] });
    s.takeCauses = new Map<string, TakeCause>([['Old A', 'missing']]);
    verify(s);
    expect(s.takeNote).toContain('Old A stayed out: it could not be loaded.');
    const arena = state({ lastBuild: ['Old A', 'Old B'], staples: [], cfg: { arenaOnly: true } });
    arena.takeCauses = new Map<string, TakeCause>([['Old A', 'missing']]);
    verify(arena);
    expect(arena.takeNote).toContain('Old A stayed out under these settings.');
  });

  it('names the combos the last build held whole that the take broke, in one sentence', () => {
    const baral = 'Baral, Chief of Compliance';
    const s = state({ lastBuild: ['New A', 'New B', 'Old A', baral, 'New C'], staples: [] });
    s.takeUnkeptCombos = [
      ['New A', 'New B'],
      [baral, 'New C'],
      ['Old A', 'Still'],
    ];
    s.categories.synergy.push(card('New A'), card('Old A'), card('Still'), card(baral));
    verify(s);
    expect(s.takeNote).toContain(
      `A take keeps only the combos its first build held, so these combos are broken: New A + New B; ${baral} + New C.`
    );
    expect(s.takeNote?.match(/keeps only the combos/g)).toHaveLength(1);
    expect(s.takeNote).not.toContain('Old A + Still');
    const one = state({ lastBuild: ['New A', 'New B'], staples: [] });
    one.takeUnkeptCombos = [['New A', 'New B']];
    verify(one);
    expect(one.takeNote).toContain(
      'A take keeps only the combos its first build held, so this combo is broken: New A + New B.'
    );
  });

  it('counts a pick a budget swap brought back for a kept card as held back, never as nothing else fit', () => {
    const own = Array.from({ length: 15 }, (_, i) => `Own ${i}`);
    const back = own.slice(0, 3).map((n) => card(n));
    const lastBuild = [...own, 'Kept'];
    const swap = [{ cut: 'Kept', added: 'Own 0', reason: 'Saves $3.' }];
    const s = state({ deck: back, lastBuild, own, staples: [], budget: 50 });
    s.takeProtected = new Map([['Kept', 'staple']]);
    verify(s, swap);
    expect(s.takeNote).toContain(
      "Another take set aside 15 of the last build's 16 picks and 3 came back, so it swapped 13: 12 it set aside and 1 other. Kept stayed out: no room in your $50 budget."
    );
    expect(s.takeNote).toContain(
      '1 of the 3 came back when your $50 budget swapped out pricier new picks. For the other 2, there were too few new cards for their slots.'
    );
    expect(s.takeNote).not.toContain('no other card fit');
    // Still over budget, the line leaves the budget to its own note, and counts only
    // the picks that came back without a budget swap.
    const over = state({ deck: back, lastBuild, own, staples: [], budget: 50 });
    over.takeProtected = new Map([['Kept', 'staple']]);
    verifyTake(over, swap, [], [], true);
    expect(over.takeNote).toContain(
      'For 2 of the 3 that came back, no other card fit their slots.'
    );
  });

  it('names the combo piece that came in when the budget cut a kept card', () => {
    const s = state({ lastBuild: ['Kept', 'Old B', 'Old C'], staples: [], budget: 100 });
    s.takeProtected = new Map([['Kept', 'staple']]);
    s.categories.synergy.push(card('Phyrexian Altar'), card('Goblin Bombardment'));
    s.combos = [
      { cards: [{ name: 'Phyrexian Altar' }, { name: 'Krenko, Mob Boss' }] },
      { cards: [{ name: 'Thornbite Staff' }, { name: 'Krenko, Mob Boss' }] },
    ] as unknown as GenerationState['combos'];
    const cut = [{ cut: 'Kept', added: 'Cheap', reason: 'Saves $4.' }];
    verifyTake(s, cut, [], [], false, ['Phyrexian Altar', 'Thornbite Staff']);
    expect(s.takeNote).toContain(
      'Kept stayed out: no room in your $100 budget after Phyrexian Altar came in for its combo.'
    );
    // Two whole combos: plural.
    s.combos.push({
      cards: [{ name: 'Phyrexian Altar' }, { name: 'Goblin Bombardment' }],
    } as unknown as GenerationState['combos'][number]);
    verifyTake(s, cut, [], [], false, ['Phyrexian Altar']);
    expect(s.takeNote).toContain('after Phyrexian Altar came in for its combos.');
  });

  it('names a combo add only while one of its combos is whole in the final deck', () => {
    // An orphan's plain replacement is never handed over as a combo piece (the
    // audit's `completed`), and a piece whose combo a later cut broke is not named.
    const s = state({ lastBuild: ['Kept', 'Old B', 'Old C'], staples: [], budget: 100 });
    s.takeProtected = new Map([['Kept', 'staple']]);
    s.categories.synergy.push(card('Phyrexian Altar'), card('Spell Fill'));
    s.combos = [
      { cards: [{ name: 'Phyrexian Altar' }, { name: 'Goblin Bombardment' }] },
    ] as unknown as GenerationState['combos'];
    verifyTake(s, [{ cut: 'Kept', added: 'Cheap', reason: 'Saves $4.' }], [], [], false, [
      'Phyrexian Altar',
    ]);
    expect(s.takeNote).toContain('Kept stayed out: no room in your $100 budget.');
    expect(s.takeNote).not.toContain('came in for');
    expect(s.takeNote).not.toContain('Spell Fill');
  });

  it('lists names that hold commas so none reads as two, in every sentence that lists them', () => {
    const atraxa = "Atraxa, Praetors' Voice";
    const kiki = 'Kiki-Jiki, Mirror Breaker';
    const s = state({ lastBuild: [atraxa, kiki, 'Sol Ring', 'Old D'], staples: [] });
    s.takeCauses = new Map<string, TakeCause>([
      [atraxa, 'curve'],
      [kiki, 'curve'],
      ['Sol Ring', 'curve'],
    ]);
    verify(s);
    expect(s.takeNote).toContain(
      `${atraxa}; ${kiki}; and Sol Ring gave up their slots: the new picks filled their mana values.`
    );
    // Two names, or names with no comma, read as before.
    const two = state({ lastBuild: [atraxa, kiki, 'Old D'], staples: [] });
    two.takeCauses = new Map<string, TakeCause>([
      [atraxa, 'role'],
      [kiki, 'role'],
    ]);
    verify(two);
    expect(two.takeNote).toContain(
      `${atraxa} and ${kiki} gave up their slots: the new picks filled their roles.`
    );
    const plain = state({
      lastBuild: ['Old A', 'Old B', 'Old C', 'Old D'],
      staples: [],
      own: ['Old D'],
    });
    plain.takeCauses = new Map<string, TakeCause>([
      ['Old A', 'role'],
      ['Old B', 'role'],
      ['Old C', 'role'],
    ]);
    verify(plain);
    expect(plain.takeNote).toContain('Old A, Old B and Old C gave up their slots');
  });

  // The take's set-aside picks a type pass seated, and the causes that pass
  // recorded for the new candidates of those slots (takeLedger's onPass).
  type Pass = { back?: string[]; skips: Record<string, TakeCause[]> };
  const many = (prefix: string, n: number, causes: TakeCause[]) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix} ${i}`, causes]));
  function heldTake(passes: Pass[], swapBack: string[] = [], paceSkips = 1) {
    const own = Array.from({ length: 15 }, (_, i) => `Own ${i}`);
    const s = state({
      deck: own.slice(0, 4).map((n) => card(n)),
      lastBuild: own,
      own,
      staples: [],
      budget: 100,
    });
    s.takeBudgetSkips = paceSkips;
    const ledger = takeLedger(s)!;
    for (const p of passes)
      ledger.onPass!(
        (p.back ?? []).map((name) => ({ name })),
        new Map(Object.entries(p.skips).map(([n, c]) => [n, new Set(c)]))
      );
    const swaps = swapBack.map((added) => ({ cut: `Pricey ${added}`, added, reason: 'Saves $5.' }));
    verify(s, swaps);
    // The lead states the counts: 15 set aside, 4 back, so 11 swapped.
    const lead =
      "Another take set aside 15 of the last build's 15 picks and 4 came back, so it swapped 11. ";
    expect(s.takeNote!.startsWith(lead), s.takeNote).toBe(true);
    return s.takeNote!.slice(lead.length);
  }

  it("counts every set-aside pick that came back, a budget swap's among them (one swap, three by a pass)", () => {
    // On 0e084de2f this read "1 of the picks this take set aside came back" and
    // blamed the roles: four came back, and the one named came back for the budget.
    expect(
      heldTake(
        [{ back: ['Own 1', 'Own 2', 'Own 3'], skips: many('New', 3, ['role']) }],
        ['Own 0'],
        0
      )
    ).toBe(
      "1 of the 4 came back when your $100 budget swapped out pricier new picks. For the other 3, the new cards for their slots didn't fit the deck's roles."
    );
    // Every one by a swap.
    expect(heldTake([], ['Own 0', 'Own 1', 'Own 2', 'Own 3'], 0)).toBe(
      'All 4 came back when your $100 budget swapped out pricier new picks.'
    );
    // A swap and passes whose slots held both kinds of new card.
    expect(
      heldTake(
        [
          {
            back: ['Own 1', 'Own 2', 'Own 3'],
            skips: { ...many('New', 2, ['budget']), ...many('Off', 1, ['curve']) },
          },
        ],
        ['Own 0']
      )
    ).toBe(
      "1 of the 4 came back when your $100 budget swapped out pricier new picks. For the other 3, some new cards for their slots cost more than your $100 budget allowed per card, and the rest didn't fit the deck's mana curve."
    );
  });

  it.each([
    [
      'take 3: 20 set aside, 7 back, and one other pick left',
      7,
      7,
      true,
      "Another take set aside 20 of the last build's 63 picks and 7 came back, so it swapped 14: 13 it set aside and 1 other. Anowon, the Ruin Sage gave up its slot: the new picks spent the budget it needed. For the 7 that came back, some new cards for their slots cost more than your $100 budget allowed per card, and the rest didn't fit the deck's roles or synergies.",
    ],
    [
      'take 4: 20 set aside, 11 back',
      11,
      10,
      false,
      "Another take set aside 20 of the last build's 63 picks and 11 came back, so it swapped 9. For 10 of the 11, some new cards for their slots cost more than your $100 budget allowed per card, and the rest didn't fit the deck's roles or synergies. For the other one, there were too few new cards for its slot.",
    ],
  ])(
    'says how set aside, came back and swapped relate (Edgar $100, %s)',
    (_, back, byPass, otherLeft, line) => {
      const own = Array.from({ length: 20 }, (_, i) => `Own ${i}`);
      const anowon = 'Anowon, the Ruin Sage';
      const kept = [...Array.from({ length: 42 }, (_, i) => `Pick ${i}`), anowon];
      const seated = [...own.slice(0, back), ...kept.filter((n) => !otherLeft || n !== anowon)];
      const s = state({
        deck: seated.map((n) => card(n)),
        lastBuild: [...own, ...kept],
        own,
        staples: [],
        budget: 100,
      });
      s.takeBudgetSkips = 1;
      s.takeCauses = new Map<string, TakeCause>([[anowon, 'budget']]);
      takeLedger(s)!.onPass!(
        own.slice(0, byPass).map((name) => ({ name })),
        new Map(
          [
            ...Object.entries(many('New', 5, ['budget'])),
            ...Object.entries(many('Role', 3, ['role'])),
            ...Object.entries(many('Synergy', 1, ['support'])),
          ].map(([n, c]) => [n, new Set(c)])
        )
      );
      verify(s);
      expect(s.takeNote).toBe(line);
    }
  );

  it('claims no cause for a pick a later step brought back', () => {
    expect(
      heldTake([{ back: ['Own 0', 'Own 1', 'Own 2'], skips: many('New', 1, ['curve']) }])
    ).toBe(
      "For 3 of the 4, the new cards for their slots didn't fit the deck's mana curve. For the other one, there were too few new cards for its slot."
    );
    // Two came back in a type pass whose slots priced the new cards out; two
    // came back in later steps (Meren $100 take 2: a role surplus's conversions).
    expect(heldTake([{ back: ['Own 0', 'Own 1'], skips: many('New', 3, ['budget']) }])).toBe(
      'For 2 of the 4, the new cards for their slots cost more than your $100 budget allowed per card. For the other 2, there were too few new cards for their slots.'
    );
  });

  it('reads only the slots the set-aside picks came back to', () => {
    // Gates turned most new cards away in other passes, but price held the slots
    // the picks came back to (Meren $100 take 2 had 61 gated against 24 priced
    // over the whole build). A card priced out of a returning slot and turned
    // away by the curve in a later pass counts once there, by price.
    const line = heldTake([
      {
        back: ['Own 0', 'Own 1', 'Own 2', 'Own 3'],
        skips: { ...many('New', 3, ['budget']), Late: ['budget'] },
      },
      {
        skips: { ...many('Gated', 40, ['role']), ...many('Curve', 20, ['curve']), Late: ['curve'] },
      },
    ]);
    expect(line).toBe(
      'For the 4 that came back, the new cards for their slots cost more than your $100 budget allowed per card.'
    );
  });

  it.each([
    ['one gate', { role: 4 }, "the deck's roles"],
    [
      'three gates: the two that turned most away',
      { role: 5, curve: 3, support: 1 },
      "the deck's roles or mana curve",
    ],
    [
      'four gates, the top two yours',
      { role: 2, bracket: 5, settings: 3, curve: 1 },
      'your bracket or settings',
    ],
    ['two owners', { bracket: 4, quota: 1, role: 3 }, "your bracket or the deck's roles"],
  ])('names at most two gates, in plain words: %s', (_, gated, words) => {
    const skips = Object.fromEntries(
      Object.entries(gated).flatMap(([cause, n]) =>
        Array.from({ length: n }, (_, i) => [`${cause} ${i}`, [cause as TakeCause]])
      )
    );
    expect(heldTake([{ back: ['Own 0', 'Own 1', 'Own 2', 'Own 3'], skips }])).toBe(
      `For the 4 that came back, the new cards for their slots didn't fit ${words}.`
    );
  });

  it('claims no cause when no new card for those slots was turned away', () => {
    // Never reached (the pass filled first) and never loaded are no evidence.
    expect(
      heldTake([
        { back: ['Own 0', 'Own 1', 'Own 2', 'Own 3'], skips: { Far: ['full'], Gone: ['missing'] } },
      ])
    ).toBe('For the 4 that came back, there were too few new cards for their slots.');
  });

  it('names the combos the take kept that its budget cuts broke, in a sentence of their own', () => {
    const lastBuild = ['Goblin Warchief', 'Skirk Prospector', 'New A', 'New B'];
    const keptCombos = [
      ['Skirk Prospector', 'Goblin Warchief', 'Krenko, Mob Boss'],
      ['Skirk Prospector', 'Rising of the Day', 'Krenko, Mob Boss'],
    ];
    const cut = [{ cut: 'Goblin Warchief', added: 'Cheap', reason: 'Saves $1.' }];
    const s = state({ lastBuild, staples: [], budget: 100 });
    s.takeKeptCombos = keptCombos;
    s.categories.synergy.push(card('Skirk Prospector'), card('Rising of the Day'));
    verify(s, cut);
    expect(s.takeNote).toContain(
      'Your $100 budget broke a combo the take kept: Skirk Prospector + Goblin Warchief + Krenko, Mob Boss.'
    );
    const both = state({ lastBuild, staples: [], budget: 100 });
    both.takeKeptCombos = keptCombos;
    both.takeUnkeptCombos = [['New A', 'New B']];
    both.categories.synergy.push(card('Skirk Prospector'), card('Rising of the Day'));
    verify(both, cut);
    expect(both.takeNote).toContain(
      'A take keeps only the combos its first build held, so this combo is broken: New A + New B. Your $100 budget also broke a combo the take kept: Skirk Prospector + Goblin Warchief + Krenko, Mob Boss.'
    );
    expect(both.takeNote?.match(/broke|broken/g)).toHaveLength(2);
  });

  it('records what the line says of each card it names, a name with a comma included', () => {
    const baral = 'Baral, Chief of Compliance';
    const s = state({ lastBuild: [baral, 'Old B', 'Kept'], staples: [], budget: 50 });
    s.takeProtected = new Map([['Kept', 'staple']]);
    s.takeCauses = new Map<string, TakeCause>([[baral, 'curve']]);
    verify(s, [{ cut: 'Kept', added: 'Cheap', reason: 'Saves $4.' }]);
    expect(takeResult(s).takeReasons).toEqual({
      [baral]: 'gaveUp:curve',
      Kept: 'stayedOut:budget',
    });
  });

  it('says the take could not vary the picks with no pool, by why', () => {
    const none = state();
    none.edhrecData = null;
    verify(none);
    expect(none.takeNote).toBe(takeNoPage(none));
    expect(none.takeNote).toBe(
      "Another take could not vary the picks: EDHREC couldn't be reached to rank them against."
    );
    const empty = state();
    empty.edhrecData = {
      cardlists: { allNonLand: [], lands: [] },
      stats: { numDecks: 0 },
    } as unknown as GenerationState['edhrecData'];
    verify(empty);
    expect(empty.takeNote).toBe(
      'Another take could not vary the picks: EDHREC has no decks for this commander to rank them against.'
    );
  });

  it('does nothing with no take, and the deck carries the fields only when set', () => {
    const s = state({ lastBuild: [], own: [] });
    verify(s);
    expect(s.takeNote).toBeUndefined();
    expect(takeResult(s)).toEqual({});
  });
});

describe('seating a card clears a cause recorded for it leaving', () => {
  it('whatever pass seats it, during a take; no cause tracking with none', () => {
    const s = createState({
      ...baseContext(),
      customization: customization({ tempDemotedCards: ['Old A'] }),
    });
    s.takeCauses.set('Old A', 'curve');
    s.usedNames.add('Old A');
    expect(s.takeCauses.has('Old A')).toBe(false);
    expect(createState(baseContext()).usedNames.constructor).toBe(SeatedNames);
  });
});
