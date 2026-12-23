import { describe, it, expect } from 'vitest';
import { filterCards, matchesQuery, parseQuery } from './scryfall-query';
import type { SlimCard } from './types';

function mkCard(overrides: Partial<SlimCard> = {}): SlimCard {
  return {
    oracleId: 'o-1',
    scryfallId: 's-1',
    name: 'Test Card',
    cmc: 3,
    typeLine: 'Legendary Creature — Human Wizard',
    oracleText: 'Whenever you cast a spell, draw a card.',
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['flying'],
    legalities: { commander: 'legal', modern: 'legal' },
    set: 'xyz',
    layout: 'normal',
    ...overrides,
  };
}

describe('parseQuery', () => {
  it('groups AND clauses into a single group', () => {
    const q = parseQuery('t:creature f:commander');
    expect(q.groups).toHaveLength(1);
    expect(q.groups[0]).toHaveLength(2);
  });

  it('splits OR into separate groups at top level', () => {
    const q = parseQuery('t:creature OR t:land');
    expect(q.groups).toHaveLength(2);
  });

  it('treats parentheses as no-ops', () => {
    const q = parseQuery('(t:creature f:commander)');
    expect(q.groups).toHaveLength(1);
    expect(q.groups[0]).toHaveLength(2);
  });

  it('preserves quoted oracle phrases as a single token', () => {
    const q = parseQuery('o:"draw a card"');
    expect(q.groups[0][0]).toMatchObject({ kind: 'oracle', value: 'draw a card' });
  });

  it('handles negation prefix', () => {
    const q = parseQuery('-t:land');
    expect(q.groups[0][0]).toMatchObject({ kind: 'type', value: 'land', neg: true });
  });

  it('normalizes the mobile-keyboard space after an operator colon', () => {
    const q = parseQuery('t: creature');
    expect(q.groups[0]).toHaveLength(1);
    expect(q.groups[0][0]).toMatchObject({ kind: 'type', value: 'creature' });
  });

  it('parses otag/oracletag/function as oracle-tag clauses', () => {
    for (const key of ['otag', 'oracletag', 'function']) {
      const q = parseQuery(`${key}:removal`);
      expect(q.groups[0][0]).toMatchObject({ kind: 'otag', value: 'removal' });
    }
  });

  it('parses r:/rarity: clauses', () => {
    expect(parseQuery('r:mythic').groups[0][0]).toMatchObject({ kind: 'rarity', value: 'mythic' });
    expect(parseQuery('rarity:rare').groups[0][0]).toMatchObject({ kind: 'rarity', value: 'rare' });
  });
});

describe('matchesQuery', () => {
  it('matches type:creature on a creature', () => {
    expect(matchesQuery(mkCard(), parseQuery('t:creature'))).toBe(true);
  });

  it('rejects type:land on a creature', () => {
    expect(matchesQuery(mkCard(), parseQuery('t:land'))).toBe(false);
  });

  it('matches oracle text fragment case-insensitively', () => {
    expect(matchesQuery(mkCard(), parseQuery('o:"DRAW A CARD"'))).toBe(true);
  });

  it('honors negation', () => {
    expect(matchesQuery(mkCard(), parseQuery('-t:land'))).toBe(true);
    expect(matchesQuery(mkCard(), parseQuery('-t:creature'))).toBe(false);
  });

  it('color identity subset (id<=)', () => {
    const card = mkCard({ colorIdentity: ['U'] });
    expect(matchesQuery(card, parseQuery('id<=WU'))).toBe(true);
    expect(matchesQuery(card, parseQuery('id<=W'))).toBe(false);
  });

  it('color identity equals (id=)', () => {
    expect(matchesQuery(mkCard({ colorIdentity: ['U', 'B'] }), parseQuery('id=UB'))).toBe(true);
    expect(matchesQuery(mkCard({ colorIdentity: ['U'] }), parseQuery('id=UB'))).toBe(false);
  });

  it('accepts `ci` as an alias for identity', () => {
    // `ci:` is what Scryfall users actually type. Before it was aliased the
    // clause fell through to `unknown`, which degrades to match-anything — so
    // `ci<=W` silently returned the ENTIRE pool instead of filtering it.
    const card = mkCard({ colorIdentity: ['U'] });
    expect(matchesQuery(card, parseQuery('ci<=WU'))).toBe(true);
    expect(matchesQuery(card, parseQuery('ci<=W'))).toBe(false);
    expect(matchesQuery(card, parseQuery('ci=U'))).toBe(true);
  });

  it('cmc comparisons', () => {
    expect(matchesQuery(mkCard({ cmc: 2 }), parseQuery('cmc<=3'))).toBe(true);
    expect(matchesQuery(mkCard({ cmc: 5 }), parseQuery('cmc<=3'))).toBe(false);
    expect(matchesQuery(mkCard({ cmc: 3 }), parseQuery('cmc=3'))).toBe(true);
  });

  it('is:commander requires legendary + creature', () => {
    const commander = mkCard();
    expect(matchesQuery(commander, parseQuery('is:commander'))).toBe(true);
    const nonLegendary = mkCard({ typeLine: 'Creature — Human Wizard' });
    expect(matchesQuery(nonLegendary, parseQuery('is:commander'))).toBe(false);
  });

  it('is:gamechanger follows the Dec 14, 2026 update over a stale downloaded flag (E1153)', () => {
    const q = parseQuery('is:gamechanger');
    expect(matchesQuery(mkCard({ name: 'Consecrated Sphinx', isGameChanger: true }), q)).toBe(
      false
    );
    expect(matchesQuery(mkCard({ name: 'Mana Drain', isGameChanger: undefined }), q)).toBe(true);
  });

  it('is:gamechanger checks the isGameChanger flag', () => {
    expect(matchesQuery(mkCard({ isGameChanger: true }), parseQuery('is:gamechanger'))).toBe(true);
    expect(matchesQuery(mkCard({ isGameChanger: undefined }), parseQuery('is:gamechanger'))).toBe(
      false
    );
  });

  it('f:format checks legalities map', () => {
    expect(matchesQuery(mkCard(), parseQuery('f:commander'))).toBe(true);
    expect(
      matchesQuery(mkCard({ legalities: { commander: 'banned' } }), parseQuery('f:commander'))
    ).toBe(false);
  });

  it('banned:format flips the legality check', () => {
    const banned = mkCard({ legalities: { commander: 'banned' } });
    expect(matchesQuery(banned, parseQuery('banned:commander'))).toBe(true);
    expect(matchesQuery(mkCard(), parseQuery('banned:commander'))).toBe(false);
  });

  it('OR groups: either clause group can match', () => {
    expect(matchesQuery(mkCard(), parseQuery('t:land OR t:creature'))).toBe(true);
    expect(matchesQuery(mkCard(), parseQuery('t:land OR t:enchantment'))).toBe(false);
  });

  it('treats unknown clauses as no-op (degrade gracefully)', () => {
    // `unique:prints` is unsupported; should not bring the whole query to false
    expect(matchesQuery(mkCard(), parseQuery('t:creature unique:prints'))).toBe(true);
  });

  it('exact name matches case-insensitively', () => {
    expect(matchesQuery(mkCard(), parseQuery('!"test card"'))).toBe(true);
    expect(matchesQuery(mkCard(), parseQuery('!"other card"'))).toBe(false);
  });

  it('otag: matches decorated tags or a tagsFor lookup, exactly', () => {
    const parsed = parseQuery('otag:mana-rock');
    expect(matchesQuery({ ...mkCard(), tags: ['mana-rock', 'ramp'] }, parsed)).toBe(true);
    expect(matchesQuery({ ...mkCard(), tags: ['ramp'] }, parsed)).toBe(false);
    const tagsFor = (name: string) => (name === 'Test Card' ? ['mana-rock'] : []);
    expect(matchesQuery(mkCard(), parsed, { tagsFor })).toBe(true);
  });

  it('otag: degrades to match-anything when no tag data is in hand', () => {
    expect(matchesQuery(mkCard(), parseQuery('otag:ramp t:creature'))).toBe(true);
  });

  it('-otag: is ALSO a no-op when no tag data is in hand (never zeroes results)', () => {
    expect(matchesQuery(mkCard(), parseQuery('-otag:ramp t:creature'))).toBe(true);
  });

  it('-otag: excludes tagged cards once tag data is present', () => {
    const parsed = parseQuery('-otag:ramp');
    expect(matchesQuery({ ...mkCard(), tags: ['ramp'] }, parsed)).toBe(false);
    expect(matchesQuery({ ...mkCard(), tags: [] }, parsed)).toBe(true);
  });

  it('rarity matches exactly, honors single-letter shorthand, degrades when absent', () => {
    expect(matchesQuery(mkCard({ rarity: 'mythic' }), parseQuery('r:mythic'))).toBe(true);
    expect(matchesQuery(mkCard({ rarity: 'mythic' }), parseQuery('r:m'))).toBe(true);
    expect(matchesQuery(mkCard({ rarity: 'common' }), parseQuery('r:mythic'))).toBe(false);
    expect(matchesQuery(mkCard({ rarity: undefined }), parseQuery('r:mythic'))).toBe(true);
    // Negated form is equally a no-op when rarity is absent.
    expect(matchesQuery(mkCard({ rarity: undefined }), parseQuery('-r:mythic'))).toBe(true);
  });
});

describe('filterCards', () => {
  it('returns only matching cards', () => {
    const cards: SlimCard[] = [
      mkCard({ name: 'Forest', typeLine: 'Basic Land — Forest', colorIdentity: ['G'] }),
      mkCard({ name: 'Bear', typeLine: 'Creature — Bear', colorIdentity: ['G'] }),
      mkCard({ name: 'Counterspell', typeLine: 'Instant', colorIdentity: ['U'] }),
    ];
    const out = filterCards(cards, 't:land');
    expect(out.map((c) => c.name)).toEqual(['Forest']);
  });
});

// The offline path is reachable on the web (Settings → Card data). Names fold
// like every other card search, or "jotun" found Jötun Grunt everywhere but here.
describe('matchesQuery name folding', () => {
  const jotun = mkCard({ name: 'Jötun Grunt', oracleText: 'Cumulative upkeep' });
  const vault = mkCard({ name: "Lim-Dûl's Vault", oracleText: 'Look at the top five cards' });
  const fireIce = mkCard({ name: 'Fire // Ice', oracleText: 'Fire deals 2 damage' });

  it('folds accents, apostrophes and punctuation in plain words', () => {
    expect(matchesQuery(jotun, parseQuery('jotun'))).toBe(true);
    expect(matchesQuery(jotun, parseQuery('t:creature jotun'))).toBe(true);
    expect(matchesQuery(vault, parseQuery('"lim dul"'))).toBe(true);
    expect(matchesQuery(vault, parseQuery('lim-duls'))).toBe(true);
    expect(matchesQuery(fireIce, parseQuery('fire//ice'))).toBe(true);
  });

  it('folds exact-name matches the same way', () => {
    expect(matchesQuery(vault, parseQuery('!"lim duls vault"'))).toBe(true);
    expect(matchesQuery(vault, parseQuery('!"lim duls"'))).toBe(false);
  });
});

describe('an exact name of punctuation alone (E1197)', () => {
  it('matches only the literal name, not every card whose name folds to nothing', () => {
    const blank = mkCard({ name: '_____' });
    expect(matchesQuery(blank, parseQuery('!"???"'))).toBe(false);
    expect(matchesQuery(blank, parseQuery('!"_____"'))).toBe(true);
  });
});
