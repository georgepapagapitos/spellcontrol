import { describe, expect, it } from 'vitest';
import {
  buildValidationChecklist,
  coachRoleTargets,
  summarizeValidation,
  type ValidationInput,
} from './validationChecklist';

/** A 100-card Izzet deck: commander + 99 within {U,R}, no dupes. */
function legalDeck(): ValidationInput['cards'] {
  const cards: ValidationInput['cards'] = [
    { name: 'Niv-Mizzet, Parun', color_identity: ['U', 'R'], type_line: 'Legendary Creature' },
  ];
  for (let i = 0; i < 60; i++) cards.push({ name: `Spell ${i}`, color_identity: ['U'], cmc: 2 });
  for (let i = 0; i < 39; i++)
    cards.push({ name: 'Island', color_identity: [], type_line: 'Basic Land' });
  return cards;
}

/** Pauper/Modern/Standard shape: 60 cards, up to 4 copies of a name. */
const PAUPER = { deckSize: 60, maxCopies: 4 };

/** A legal 60-card mono-red list: 9 names × 4 copies + 24 Mountains. */
function sixtyCardFourOfDeck(): ValidationInput['cards'] {
  const cards: ValidationInput['cards'] = [];
  for (const name of ['Lightning Bolt', ...Array.from({ length: 8 }, (_, i) => `Spell ${i}`)])
    for (let i = 0; i < 4; i++) cards.push({ name, color_identity: ['R'], cmc: 1 });
  for (let i = 0; i < 24; i++)
    cards.push({ name: 'Mountain', color_identity: [], type_line: 'Basic Land' });
  return cards;
}

describe('buildValidationChecklist', () => {
  it('passes the hard gates for a legal 100-card singleton deck', () => {
    const r = buildValidationChecklist({ cards: legalDeck(), commanderIdentity: ['U', 'R'] });
    const byId = Object.fromEntries(r.checks.map((c) => [c.id, c]));
    expect(byId.size.status).toBe('pass');
    expect(byId.identity.status).toBe('pass');
    expect(byId.singleton.status).toBe('pass');
    expect(r.hardFails).toBe(0);
  });

  it('gates card legality when the illegal names are given', () => {
    const clean = buildValidationChecklist({ cards: legalDeck(), illegalCardNames: [] });
    expect(clean.checks.find((c) => c.id === 'legal')).toMatchObject({
      status: 'pass',
      detail: 'all legal',
    });
    const one = buildValidationChecklist({
      cards: legalDeck(),
      illegalCardNames: ['Dockside Extortionist'],
    });
    expect(one.checks.find((c) => c.id === 'legal')).toMatchObject({
      status: 'fail',
      detail: "Dockside Extortionist isn't legal in Commander",
    });
    expect(one.hardFails).toBe(1);
    const skipped = buildValidationChecklist({ cards: legalDeck() });
    expect(skipped.checks.some((c) => c.id === 'legal')).toBe(false);
  });

  it('fails card legality on a command zone pair the rules refuse', () => {
    const r = buildValidationChecklist({
      cards: legalDeck(),
      illegalCardNames: [],
      illegalPair: { partner: 'Tymna the Weaver', commander: 'Talrand, Sky Summoner' },
    });
    expect(r.checks.find((c) => c.id === 'legal')).toMatchObject({
      status: 'fail',
      detail: "Tymna the Weaver can't be a second commander with Talrand, Sky Summoner",
    });
    expect(r.hardFails).toBe(1);
  });

  // E468: the deck checks carry the 60-card formats' sideboard cap as a hard
  // rule, so a 16-card sideboard counts toward "N to fix".
  it('fails the sideboard size over the cap and passes it at the cap', () => {
    const over = buildValidationChecklist({
      cards: sixtyCardFourOfDeck(),
      format: PAUPER,
      sideboard: { count: 16, limit: 15 },
    });
    expect(over.checks.find((c) => c.id === 'sideboard-size')).toMatchObject({
      label: 'Sideboard size',
      status: 'fail',
      detail: '16 / 15 cards',
    });
    expect(over.hardFails).toBe(1);
    const at = buildValidationChecklist({
      cards: sixtyCardFourOfDeck(),
      format: PAUPER,
      sideboard: { count: 15, limit: 15 },
    });
    expect(at.checks.find((c) => c.id === 'sideboard-size')?.status).toBe('pass');
    expect(at.hardFails).toBe(0);
  });

  it('has no sideboard row when the format has no cap', () => {
    const r = buildValidationChecklist({ cards: legalDeck() });
    expect(r.checks.some((c) => c.id === 'sideboard-size')).toBe(false);
  });

  it('fails deck size when not 100 cards', () => {
    const r = buildValidationChecklist({ cards: legalDeck().slice(0, 98) });
    expect(r.checks.find((c) => c.id === 'size')?.status).toBe('fail');
    expect(r.hardFails).toBe(1);
  });

  it('flags off-color cards against the commander identity', () => {
    const cards = legalDeck();
    cards.push({ name: 'Llanowar Elves', color_identity: ['G'], cmc: 1 }); // green → off-color
    const r = buildValidationChecklist({ cards, commanderIdentity: ['U', 'R'] });
    const identity = r.checks.find((c) => c.id === 'identity');
    expect(identity?.status).toBe('fail');
    expect(identity?.detail).toContain('1 off-color');
  });

  it('skips the identity gate when no commander identity is given', () => {
    const r = buildValidationChecklist({ cards: legalDeck() });
    expect(r.checks.some((c) => c.id === 'identity')).toBe(false);
  });

  it('flags duplicate non-basics but allows repeated basics', () => {
    const cards = legalDeck();
    cards.push({ name: 'Spell 0', color_identity: ['U'], cmc: 2 }); // dupe non-basic
    const r = buildValidationChecklist({ cards, commanderIdentity: ['U', 'R'] });
    expect(r.checks.find((c) => c.id === 'singleton')?.status).toBe('fail');
  });

  it('gates a 60-card 4-of format on its own size and copy limit', () => {
    const pauper = buildValidationChecklist({ cards: sixtyCardFourOfDeck(), format: PAUPER });
    const byId = Object.fromEntries(pauper.checks.map((c) => [c.id, c]));
    expect(byId.size.status).toBe('pass');
    expect(byId.size.detail).toBe('60 / 60 cards');
    expect(byId.singleton.status).toBe('pass'); // 4-ofs are legal here
    expect(byId.singleton.label).toBe('Copy limit');
    expect(pauper.hardFails).toBe(0);
  });

  it('flags a fifth copy in a 4-of format', () => {
    const cards = sixtyCardFourOfDeck();
    cards[59] = { name: 'Lightning Bolt', color_identity: ['R'], cmc: 1 }; // 5th Bolt
    const copyLimit = buildValidationChecklist({ cards, format: PAUPER }).checks.find(
      (c) => c.id === 'singleton'
    );
    expect(copyLimit?.status).toBe('fail');
    expect(copyLimit?.detail).toBe('1 name over 4 copies');
  });
});

describe('any-number cards and unknown role targets', () => {
  const rats = {
    name: 'Relentless Rats',
    color_identity: [],
    oracle_text: 'A deck can have any number of cards named Relentless Rats.',
  };
  const nazgul = {
    name: 'Nazgûl',
    color_identity: [],
    oracle_text: 'A deck can have up to nine cards named Nazgûl.',
  };
  const singleton = (cards: ValidationInput['cards']) =>
    buildValidationChecklist({ cards }).checks.find((c) => c.id === 'singleton')!;

  it('passes singleton for cards that lift their own limit', () => {
    expect(singleton([rats, rats, rats]).status).toBe('pass');
    expect(singleton(Array(9).fill(nazgul)).status).toBe('pass');
    expect(singleton(Array(10).fill(nazgul)).status).toBe('fail');
    expect(singleton([{ name: 'Sol Ring' }, { name: 'Sol Ring' }]).status).toBe('fail');
  });
});

describe('a deck that wins with its board', () => {
  const targets = { removal: 8, boardwipe: 3 };
  const winBy = (category: string) =>
    ({ primary: { category } }) as unknown as Parameters<typeof coachRoleTargets>[1];

  it('is offered no board wipe', () => {
    expect(coachRoleTargets(targets, winBy('go-wide')).boardwipe).toBe(0);
    expect(coachRoleTargets(targets, winBy('combat')).boardwipe).toBe(0);
    expect(coachRoleTargets(targets, winBy('aristocrats')).boardwipe).toBe(3);
  });
});

describe('mana colors', () => {
  const colors = (input: Parameters<typeof buildValidationChecklist>[0]) =>
    buildValidationChecklist(input).checks.find((c) => c.id === 'colors');

  it('fails only for a color nothing produces', () => {
    expect(colors({ cards: [], unsourcedColors: [] })).toMatchObject({ status: 'pass' });
    expect(colors({ cards: [], unsourcedColors: ['blue', 'red'] })).toMatchObject({
      status: 'fail',
      detail: 'no blue or red source',
    });
  });

  it('holds its row while the read runs, and is neither a pass nor clear', () => {
    const pending = buildValidationChecklist({ cards: [], colorsPending: true });
    expect(pending.checks.find((c) => c.id === 'colors')?.status).toBe('pending');
    expect(pending.total).toBe(pending.checks.length - 1);
    expect(summarizeValidation({ ...pending, hardFails: 0 }).label).toBe('Checking…');
  });
});
