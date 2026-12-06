import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import Database from 'better-sqlite3';
import { ScryfallCache } from './cache';
import { ANY_WORD_CARDS, colorIdentityMask, toMatchExpression } from './card-search';
import type { ScryfallCard } from './types';

function card(overrides: Partial<ScryfallCard> & { id: string; name: string }): ScryfallCard {
  return {
    rarity: 'rare',
    set: 'tst',
    set_name: 'Test',
    collector_number: '1',
    legalities: { commander: 'legal' },
    ...overrides,
  };
}

let dir: string;
let cache: ScryfallCache;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-search-test-'));
  cache = new ScryfallCache(path.join(dir, 'cards.db'));
});

afterEach(() => {
  cache.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('toMatchExpression', () => {
  it('requires every term, so a plain effect phrase matches padded rules text', () => {
    expect(toMatchExpression('destroy artifact')).toBe('"destroy" AND "artifact"');
  });

  it('neutralizes FTS5 syntax rather than erroring on it', () => {
    // The caller is a language model; a stray quote or star must degrade into a
    // word search, never `fts5: syntax error`.
    expect(toMatchExpression('destroy "target" artifact*')).toBe(
      '"destroy" AND "target" AND "artifact"'
    );
    // Operator words are quoted, so they are literal terms, not FTS5 operators.
    expect(toMatchExpression('sacrifice OR draw')).toBe('"sacrifice" AND "OR" AND "draw"');
  });

  it('returns null when nothing searchable survives', () => {
    expect(toMatchExpression('')).toBeNull();
    expect(toMatchExpression('   ')).toBeNull();
    expect(toMatchExpression('*^()')).toBeNull();
  });
});

describe('colorIdentityMask', () => {
  it('is 0 for colorless, which is a subset of every identity', () => {
    expect(colorIdentityMask([])).toBe(0);
    expect(colorIdentityMask(undefined)).toBe(0);
  });

  it('ORs the color bits', () => {
    expect(colorIdentityMask(['B'])).toBe(4);
    expect(colorIdentityMask(['B', 'G'])).toBe(20);
    expect(colorIdentityMask(['W', 'U', 'B', 'R', 'G'])).toBe(31);
  });
});

describe('searchCards', () => {
  beforeEach(() => {
    cache.setMany([
      card({
        id: 'id-naturalize',
        name: 'Naturalize',
        oracle_id: 'o-naturalize',
        type_line: 'Instant',
        oracle_text: 'Destroy target artifact or enchantment.',
        color_identity: ['G'],
        cmc: 2,
      }),
      card({
        id: 'id-shatter',
        name: 'Shatter',
        oracle_id: 'o-shatter',
        type_line: 'Instant',
        oracle_text: 'Destroy target artifact.',
        color_identity: ['R'],
        cmc: 2,
      }),
      card({
        id: 'id-bolt',
        name: 'Lightning Bolt',
        oracle_id: 'o-bolt',
        type_line: 'Instant',
        oracle_text: 'Lightning Bolt deals 3 damage to any target.',
        color_identity: ['R'],
        cmc: 1,
      }),
      card({
        id: 'id-relic',
        name: 'Relic of Progenitus',
        oracle_id: 'o-relic',
        type_line: 'Artifact',
        oracle_text: 'Exile target card from a graveyard.',
        color_identity: [],
        cmc: 1,
      }),
      card({
        id: 'id-banned',
        name: 'Balance',
        oracle_id: 'o-balance',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact for balance.',
        color_identity: ['W'],
        cmc: 2,
        legalities: { commander: 'banned' },
      }),
    ]);
  });

  it('finds cards by their oracle text', () => {
    const names = cache.searchCards({ query: 'destroy target artifact' }).map((r) => r.name);
    expect(names).toContain('Shatter');
    expect(names).toContain('Naturalize');
    expect(names).not.toContain('Lightning Bolt');
  });

  it('returns the oracle text it matched on, so the caller can quote it safely', () => {
    const [hit] = cache.searchCards({ query: 'lightning bolt damage' });
    expect(hit.name).toBe('Lightning Bolt');
    expect(hit.oracleText).toContain('3 damage');
    expect(hit.typeLine).toBe('Instant');
    expect(hit.cmc).toBe(1);
  });

  it('restricts to a commander color identity, keeping colorless', () => {
    const names = cache
      .searchCards({ query: 'destroy target artifact', colorIdentity: ['B', 'G'] })
      .map((r) => r.name);
    expect(names).toContain('Naturalize'); // mono-green, fits Golgari
    expect(names).not.toContain('Shatter'); // red, does not

    const colourless = cache
      .searchCards({ query: 'exile target card graveyard', colorIdentity: ['B', 'G'] })
      .map((r) => r.name);
    expect(colourless).toContain('Relic of Progenitus');
  });

  it('can drop cards that are not Commander-legal', () => {
    const all = cache.searchCards({ query: 'destroy target artifact' }).map((r) => r.name);
    expect(all).toContain('Balance');

    const legal = cache
      .searchCards({ query: 'destroy target artifact', commanderLegalOnly: true })
      .map((r) => r.name);
    expect(legal).not.toContain('Balance');
  });

  it('filters by type line', () => {
    const names = cache
      .searchCards({ query: 'destroy target artifact', typeLine: 'Sorcery' })
      .map((r) => r.name);
    expect(names).toEqual(['Balance']);
  });

  it('excludes cards the deck already runs', () => {
    const names = cache
      .searchCards({ query: 'destroy target artifact', exclude: ['Shatter'] })
      .map((r) => r.name);
    expect(names).not.toContain('Shatter');
    expect(names).toContain('Naturalize');
  });

  it('still returns results when the deck already runs the top matches', () => {
    // Excluding AFTER the limit would hand back an empty list here, which reads
    // as "no such card exists" rather than "you already run them".
    const hits = cache.searchCards({
      query: 'destroy target artifact',
      exclude: ['Shatter', 'Balance'],
      limit: 1,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0].name).toBe('Naturalize');
  });

  it('returns one row per oracle card, not per printing', () => {
    cache.setMany([
      card({
        id: 'id-shatter-2',
        name: 'Shatter',
        oracle_id: 'o-shatter',
        type_line: 'Instant',
        oracle_text: 'Destroy target artifact.',
        color_identity: ['R'],
        cmc: 2,
      }),
    ]);
    const hits = cache.searchCards({ query: 'destroy target artifact' });
    expect(hits.filter((r) => r.name === 'Shatter')).toHaveLength(1);
  });

  it('does not accumulate duplicate index rows when a card is re-cached', () => {
    // The price refresh re-caches the same printing routinely; FTS5 has no
    // upsert, so a missing delete would silently multiply the index.
    const again = card({
      id: 'id-shatter',
      name: 'Shatter',
      oracle_id: 'o-shatter',
      type_line: 'Instant',
      oracle_text: 'Destroy target artifact.',
      color_identity: ['R'],
      cmc: 2,
    });
    cache.setMany([again]);
    cache.setMany([again]);
    expect(
      cache.searchCards({ query: 'destroy target artifact' }).filter((r) => r.name === 'Shatter')
    ).toHaveLength(1);
  });

  it('indexes multi-face cards by their face text', () => {
    cache.setMany([
      card({
        id: 'id-dfc',
        name: 'Bala Ged Recovery // Bala Ged Sanctuary',
        oracle_id: 'o-dfc',
        color_identity: ['G'],
        card_faces: [
          {
            name: 'Bala Ged Recovery',
            type_line: 'Sorcery',
            oracle_text: 'Return target card from your graveyard to your hand.',
          },
          { name: 'Bala Ged Sanctuary', type_line: 'Land', oracle_text: 'Enters tapped.' },
        ],
      }),
    ]);
    const names = cache
      .searchCards({ query: 'return target card graveyard hand' })
      .map((r) => r.name);
    expect(names).toContain('Bala Ged Recovery // Bala Ged Sanctuary');
  });

  it('caps by price on the cheapest FRESH printing, and drops cards with no price', () => {
    cache.setMany([
      card({
        id: 'id-cheap',
        name: 'Cheap Crush',
        oracle_id: 'o-cheap',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '0.50' },
      }),
      card({
        id: 'id-pricey',
        name: 'Pricey Crush',
        oracle_id: 'o-pricey',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '20.00' },
      }),
      // Two printings: the expensive one must not hide the cheap one.
      card({
        id: 'id-twice-a',
        name: 'Twice Crush',
        oracle_id: 'o-twice',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '20.00' },
      }),
      card({
        id: 'id-twice-b',
        name: 'Twice Crush',
        oracle_id: 'o-twice',
        set: 'tsb',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '3.00' },
      }),
      card({
        id: 'id-stale',
        name: 'Stale Crush',
        oracle_id: 'o-stale',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '1.00' },
      }),
    ]);
    // A price older than the ingest window is not a price.
    const db = new Database(path.join(dir, 'cards.db'));
    db.prepare('UPDATE cards SET cached_at = ? WHERE scryfall_id = ?').run(
      Date.now() - 30 * 24 * 60 * 60 * 1000,
      'id-stale'
    );
    db.close();

    const names = cache
      .searchCards({ query: 'destroy target artifact', maxPrice: { amount: 5, currency: 'usd' } })
      .map((r) => r.name)
      .sort();
    // Shatter et al. carry no price at all, so they are out too.
    expect(names).toEqual(['Cheap Crush', 'Twice Crush']);
  });

  it('caps in EUR off the Cardmarket price, never the USD one', () => {
    cache.setMany([
      card({
        id: 'id-eur-cheap',
        name: 'Euro Crush',
        oracle_id: 'o-eur-cheap',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '20.00', eur: '2.00' },
      }),
      card({
        id: 'id-eur-pricey',
        name: 'Dollar Crush',
        oracle_id: 'o-eur-pricey',
        type_line: 'Sorcery',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '1.00', eur: null },
      }),
    ]);
    const names = (currency: 'usd' | 'eur') =>
      cache
        .searchCards({ query: 'destroy target artifact', maxPrice: { amount: 5, currency } })
        .map((r) => r.name)
        .sort();
    expect(names('eur')).toEqual(['Euro Crush']);
    expect(names('usd')).toEqual(['Dollar Crush']);
  });

  it('is not subject to the price TTL — oracle text does not go stale', () => {
    // Backdate every card well past the 7-day TTL. getCheapestByName would miss;
    // search must not, or results would evaporate as rows aged out.
    const db = new Database(path.join(dir, 'cards.db'));
    db.prepare('UPDATE cards SET cached_at = ?').run(Date.now() - 400 * 24 * 60 * 60 * 1000);
    db.close();

    const reopened = new ScryfallCache(path.join(dir, 'cards.db'));
    try {
      expect(reopened.getCheapestByName('Shatter')).toBeNull();
      expect(reopened.searchCards({ query: 'destroy target artifact' }).length).toBeGreaterThan(0);
    } finally {
      reopened.close();
    }
  });

  it('prefers an all-terms match when one exists', () => {
    // Both Shatter and Lightning Bolt contain "target"; only Shatter has all
    // three terms, so the strict pass must win outright.
    const names = cache.searchCards({ query: 'destroy target artifact' }).map((r) => r.name);
    expect(names).toContain('Shatter');
    expect(names).not.toContain('Lightning Bolt');
  });

  it('falls back to a partial match rather than returning nothing', () => {
    // No card contains all of these words. Returning [] would send the caller
    // back to reciting cards from memory — the exact failure this index removes.
    const hits = cache.searchCards({ query: 'exile graveyard cards from anywhere instead' });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.map((r) => r.name)).toContain('Relic of Progenitus');
  });

  it('still honors filters on the fallback pass', () => {
    const hits = cache.searchCards({
      query: 'exile graveyard cards from anywhere instead',
      colorIdentity: ['R'],
      commanderLegalOnly: true,
    });
    // Relic is colorless so it survives; nothing outside red may appear.
    for (const h of hits) {
      expect([...h.colorIdentity].every((c) => c === 'R')).toBe(true);
    }
  });

  it('returns nothing for an empty query rather than everything', () => {
    expect(cache.searchCards({ query: '   ' })).toEqual([]);
  });

  it('caps the result count', () => {
    expect(cache.searchCards({ query: 'destroy target artifact', limit: 1 })).toHaveLength(1);
  });

  it('ranks the any-word results by how much of the query they share', () => {
    // No card has every word ("anywhere" is on none), so this is the fallback.
    // Relic shares exile, target, card and graveyard; Shatter and Naturalize
    // only "target".
    const names = cache
      .searchCards({ query: 'exile target card from a graveyard anywhere' })
      .map((r) => r.name);
    expect(names[0]).toBe('Relic of Progenitus');
    expect(names).toEqual(expect.arrayContaining(['Shatter', 'Naturalize']));
  });

  it('takes price and mana value over every printing of a card that spans the first window', () => {
    // The walk ranks 2,000 printings first. These 2,500 identical printings of
    // one card straddle that window. The first is the only cheap one; the
    // first 1,500 carry no top-level mana value (as a reversible card's do
    // not). Reading only part of them returned the card with mana value null.
    cache.setMany(
      Array.from({ length: 2500 }, (_, i) =>
        card({
          id: `id-straddle-${String(i).padStart(4, '0')}`,
          name: 'Straddle Crush',
          oracle_id: 'o-straddle',
          type_line: 'Sorcery',
          oracle_text: 'Destroy target artifact.',
          prices: { usd: i === 0 ? '1.00' : '20.00' },
          ...(i < 1500 ? {} : { cmc: 3 }),
        })
      )
    );
    const hits = cache.searchCards({
      query: 'destroy target artifact',
      maxPrice: { amount: 5, currency: 'usd' },
    });
    const straddle = hits.filter((h) => h.name === 'Straddle Crush');
    expect(straddle).toHaveLength(1);
    expect(straddle[0].cmc).toBe(3);
  });
});

describe('searchCards on reversible cards', () => {
  // Real records from the card cache (trimmed to the fields the index reads).
  // A reversible_card printing has no top-level oracle_id, cmc or oracle_text;
  // its faces carry them.
  const ghaltaReversible = {
    id: '0489be0d-2117-46a8-97ab-31fe480685e2',
    name: 'Ghalta, Primal Hunger // Ghalta, Primal Hunger',
    layout: 'reversible_card',
    set: 'sld',
    collector_number: '1124',
    color_identity: ['G'],
    legalities: { commander: 'legal' },
    card_faces: [0, 1].map(() => ({
      name: 'Ghalta, Primal Hunger',
      oracle_id: 'b0b6be0c-41cf-4757-9f0e-87227b6ba6b3',
      mana_cost: '{10}{G}{G}',
      cmc: 12,
      type_line: 'Legendary Creature — Elder Dinosaur',
      oracle_text:
        'This spell costs {X} less to cast, where X is the total power of creatures you control.\n' +
        "Trample (This creature can deal excess combat damage to the player or planeswalker it's attacking.)",
    })),
  } as unknown as ScryfallCard;
  const fountainText =
    "({T}: Add {W} or {U}.)\nAs this land enters, you may pay 2 life. If you don't, it enters tapped.";
  const fountainReversible = {
    id: '19cba6be-7291-4788-9241-87dad3b68363',
    name: 'Hallowed Fountain // Hallowed Fountain',
    layout: 'reversible_card',
    set: 'ecl',
    collector_number: '347',
    color_identity: ['U', 'W'],
    legalities: { commander: 'legal' },
    card_faces: [0, 1].map(() => ({
      name: 'Hallowed Fountain',
      oracle_id: 'f1750962-a87c-49f6-b731-02ae971ac6ea',
      mana_cost: '',
      cmc: 0,
      type_line: 'Land — Plains Island',
      oracle_text: fountainText,
    })),
  } as unknown as ScryfallCard;
  const fountain = card({
    id: '029eaaa9-e45e-4c50-a03d-ad67e3dfcc3e',
    name: 'Hallowed Fountain',
    oracle_id: 'f1750962-a87c-49f6-b731-02ae971ac6ea',
    set: 'unf',
    cmc: 0,
    type_line: 'Land — Plains Island',
    oracle_text: fountainText,
    color_identity: ['U', 'W'],
  });

  beforeEach(() => cache.setMany([ghaltaReversible, fountainReversible, fountain]));

  it('keeps reversible cards apart, each under its own oracle id with its mana value', () => {
    // No card has every word, so this is the any-word pass. Grouping on the
    // empty top-level oracle_id used to merge every reversible card into one.
    const hits = cache.searchCards({ query: 'trample pay life zzqx' });
    const ghalta = hits.find((h) => h.name.startsWith('Ghalta'));
    expect(ghalta?.oracleId).toBe('b0b6be0c-41cf-4757-9f0e-87227b6ba6b3');
    expect(ghalta?.cmc).toBe(12);
    const fountains = hits.filter((h) => h.name.startsWith('Hallowed Fountain'));
    // The reversible printing groups with the regular one: same card.
    expect(fountains).toHaveLength(1);
    expect(fountains[0].oracleId).toBe('f1750962-a87c-49f6-b731-02ae971ac6ea');
  });

  it('keeps a reversible card indexed before its face oracle id was read apart too', () => {
    // Rows indexed before this fix carry an empty oracle_id. The search keys
    // those on the printing's own id rather than merging them.
    const raw = new Database(path.join(dir, 'cards.db'));
    raw.exec("UPDATE card_search SET oracle_id = '' WHERE name LIKE '% // %'");
    raw.exec("UPDATE card_search_map SET oracle_key = scryfall_id WHERE name_fold LIKE '% // %'");
    raw.close();
    const hits = cache.searchCards({ query: 'trample pay life zzqx' });
    const ghalta = hits.filter((h) => h.name.startsWith('Ghalta'));
    expect(ghalta).toHaveLength(1);
    expect(ghalta[0].oracleId).toBe('0489be0d-2117-46a8-97ab-31fe480685e2');
    const fountain = hits.find((h) => h.name === 'Hallowed Fountain // Hallowed Fountain');
    expect(fountain?.oracleId).toBe('19cba6be-7291-4788-9241-87dad3b68363');
  });
});

describe('searchCards candidate bound (E1133)', () => {
  // The any-word pass used to read every row its OR matched: on the real cache
  // an OR of common words matched 59k-176k printings, and reading them blocked
  // the event loop for 1.2-2.5 s (5-15 s with the price or legality join). It
  // now ranks from the index, applies any name list while ranking, and without
  // one reads at most ANY_WORD_CARDS cards. These pin that by its effect, not
  // by a timer.

  /** `count` filler cards, `printings` rows each, that all outrank the deep card. */
  function fillers(count: number, printings = 1) {
    cache.setMany(
      Array.from({ length: count * printings }, (_, i) =>
        card({
          id: `id-filler-${String(i).padStart(5, '0')}`,
          name: `Filler ${i % count}`,
          oracle_id: `o-filler-${i % count}`,
          type_line: 'Sorcery',
          // Short rules text with "alpha" twice.
          oracle_text: 'Alpha alpha.',
          cmc: 1,
        })
      )
    );
  }
  const deep = card({
    id: 'id-deep',
    name: 'Deep Card',
    oracle_id: 'o-deep',
    type_line: 'Instant',
    // One "alpha" in a long text ranks below every filler.
    oracle_text:
      'Alpha. Then return each card from every graveyard to its owner hand, ' +
      'shuffle each library, and each player draws seven cards at the next end step.',
    cmc: 1,
  });

  it('finds an owned card on the any-word pass however many better-ranked cards it does not own', () => {
    fillers(ANY_WORD_CARDS);
    cache.setMany([deep]);
    // "zzqx" is on no card, so this is the any-word pass.
    const owned = cache.searchCards({ query: 'alpha zzqx', ownedNames: ['Deep Card'] });
    expect(owned.map((r) => r.name)).toEqual(['Deep Card']);
    const role = cache.searchCards({ query: 'alpha zzqx', roleNames: ['Deep Card'] });
    expect(role.map((r) => r.name)).toEqual(['Deep Card']);
  });

  it('without a name list, stops the any-word pass after ANY_WORD_CARDS cards', () => {
    fillers(ANY_WORD_CARDS);
    cache.setMany([deep]);
    // Deep Card is the only Instant, ranked after every filler: card 5,001.
    expect(cache.searchCards({ query: 'alpha zzqx', typeLine: 'Instant' })).toEqual([]);
    // The all-words pass has no bound: an exact match is never missed.
    expect(cache.searchCards({ query: 'alpha', typeLine: 'Instant' }).map((r) => r.name)).toEqual([
      'Deep Card',
    ]);
  });

  it('counts that bound in cards, not printings', () => {
    // 2,000 cards with three printings each: 6,000 index rows ahead of Deep
    // Card, but only 2,000 cards, well inside the bound.
    fillers(2000, 3);
    cache.setMany([deep]);
    expect(
      cache.searchCards({ query: 'alpha zzqx', typeLine: 'Instant' }).map((r) => r.name)
    ).toEqual(['Deep Card']);
  });
});

describe('repairSearchIndex (E1133)', () => {
  function indexRows(): number {
    const db = new Database(path.join(dir, 'cards.db'), { readonly: true });
    try {
      return db.prepare('SELECT COUNT(*) FROM card_search').pluck().get() as number;
    } finally {
      db.close();
    }
  }

  beforeEach(() => {
    cache.setMany(
      Array.from({ length: 30 }, (_, i) =>
        card({
          id: `id-r-${i}`,
          name: `Repair Card ${i}`,
          oracle_id: `o-r-${i}`,
          type_line: 'Instant',
          oracle_text: i % 2 ? 'Destroy target artifact.' : 'Counter target spell.',
          cmc: 2,
        })
      )
    );
    // Orphans as the race left them: a second copy of every row, which the map
    // does not point to, with stale text on one of them. Enough copies to take
    // more than one repair batch.
    const raw = new Database(path.join(dir, 'cards.db'));
    const copy = raw.prepare(
      `INSERT INTO card_search (name, type_line, oracle_text, scryfall_id, oracle_id, ci_mask, commander_legal, cmc)
       SELECT name, type_line, oracle_text, scryfall_id, oracle_id, ci_mask, commander_legal, cmc
         FROM card_search WHERE rowid IN (SELECT rid FROM card_search_map)`
    );
    for (let i = 0; i < 70; i++) copy.run();
    raw.exec(
      "UPDATE card_search SET oracle_text = 'Destroy target artifact. Outdated wording.' WHERE rowid = (SELECT max(rowid) FROM card_search)"
    );
    raw.close();
  });

  it('deletes index rows the map does not point to, and a second run is a no-op', () => {
    const before = cache.searchCards({ query: 'destroy target artifact', limit: 100 });
    expect(indexRows()).toBe(30 * 71);

    expect(cache.repairSearchIndex()).toBe(30 * 70);
    expect(indexRows()).toBe(30);
    expect(cache.searchCards({ query: 'destroy target artifact', limit: 100 })).toEqual(before);
    expect(cache.repairSearchIndex()).toBe(0);
  });

  it('keeps orphaned rows out of search results even before the repair runs', () => {
    expect(cache.searchCards({ query: 'outdated wording' })).toEqual([]);
    const hits = cache.searchCards({ query: 'destroy target artifact', limit: 100 });
    expect(hits).toHaveLength(15);
    expect(new Set(hits.map((h) => h.name)).size).toBe(15);
  });

  it('deletes nothing when the map is empty, since then no row is known to be live', () => {
    const raw = new Database(path.join(dir, 'cards.db'));
    raw.exec('DELETE FROM card_search_map');
    raw.close();
    expect(cache.repairSearchIndex()).toBe(0);
    expect(indexRows()).toBe(30 * 71);
  });
});

describe('card_search map upgrade (E1133)', () => {
  it('adds and fills the name and card-key columns on a map created before them', () => {
    cache.setMany([
      card({
        id: 'id-old',
        name: 'Éowyn, Lady of Rohan',
        oracle_id: 'o-eowyn',
        type_line: 'Legendary Creature',
        oracle_text: 'Destroy target artifact.',
      }),
    ]);
    cache.close();
    const raw = new Database(path.join(dir, 'cards.db'));
    raw.exec(`
      DROP TABLE card_search_map;
      CREATE TABLE card_search_map (scryfall_id TEXT PRIMARY KEY, rid INTEGER NOT NULL);
      INSERT INTO card_search_map SELECT scryfall_id, rowid FROM card_search;
    `);
    raw.close();

    cache = new ScryfallCache(path.join(dir, 'cards.db'));
    const names = cache
      .searchCards({ query: 'destroy target artifact', ownedNames: ['Éowyn, Lady of Rohan'] })
      .map((r) => r.name);
    expect(names).toEqual(['Éowyn, Lady of Rohan']);
  });
});

describe('search index backfill', () => {
  /** Cache `count` cards, then drop the index so reopening must rebuild it. */
  function legacyCacheWithoutIndex(dbPath: string, count: number) {
    const first = new ScryfallCache(dbPath);
    first.setMany(
      Array.from({ length: count }, (_, i) =>
        card({
          id: `id-${String(i).padStart(5, '0')}`,
          name: `Counterspell ${i}`,
          oracle_id: `o-${i}`,
          type_line: 'Instant',
          oracle_text: 'Counter target spell.',
          color_identity: ['U'],
          cmc: 2,
        })
      )
    );
    first.close();
    const raw = new Database(dbPath);
    raw.exec('DROP TABLE card_search');
    raw.close();
  }

  it('indexes cards that were cached before the index existed', () => {
    const dbPath = path.join(dir, 'legacy.db');
    legacyCacheWithoutIndex(dbPath, 1);
    const reopened = new ScryfallCache(dbPath);
    try {
      const names = reopened.searchCards({ query: 'counter target spell' }).map((r) => r.name);
      expect(names).toContain('Counterspell 0');
    } finally {
      reopened.close();
    }
  });

  it('backfills EVERY card, not just the first handful', () => {
    // Regression guard. The first implementation streamed with `.iterate()`,
    // which better-sqlite3 silently invalidates when the loop writes to the same
    // connection: against the real cache it indexed 16 of 107,369 rows and
    // logged success. Any partial-backfill bug of that shape fails here.
    const dbPath = path.join(dir, 'many.db');
    const COUNT = 60;
    legacyCacheWithoutIndex(dbPath, COUNT);

    const reopened = new ScryfallCache(dbPath);
    try {
      const hits = reopened.searchCards({ query: 'counter target spell', limit: 100 });
      expect(hits).toHaveLength(COUNT);
    } finally {
      reopened.close();
    }
  });
});

describe('card_search rowid map (E259)', () => {
  /** How many index rows exist for a printing — 1 unless we leaked duplicates. */
  function indexRowsFor(dbPath: string, scryfallId: string): number {
    const db = new Database(dbPath, { readonly: true });
    try {
      return (
        db
          .prepare('SELECT COUNT(*) AS n FROM card_search WHERE scryfall_id = ?')
          .get(scryfallId) as { n: number }
      ).n;
    } finally {
      db.close();
    }
  }

  it('re-caching a card replaces its index row instead of duplicating it', () => {
    const dbPath = path.join(dir, 'cards.db');
    const c = card({ id: 'x-1', name: 'Sol Ring', oracle_text: 'Add two colorless mana.' });
    cache.setMany([c]);
    cache.setMany([{ ...c, oracle_text: 'Add two colorless mana. Updated.' }]);
    cache.setMany([{ ...c, oracle_text: 'Add two colorless mana. Updated twice.' }]);

    expect(indexRowsFor(dbPath, 'x-1')).toBe(1);
    expect(cache.searchCards({ query: 'updated twice' }).map((r) => r.name)).toContain('Sol Ring');
  });

  it('an index built BEFORE the map still de-duplicates once the map backfills', () => {
    // The upgrade path this fix has to survive: production already holds
    // ~107k card_search rows with no card_search_map. If the backfill did not
    // run, the first reindex of every card would find no rowid, skip the
    // delete, and silently double the index.
    const dbPath = path.join(dir, 'legacy.db');
    const legacy = new ScryfallCache(dbPath);
    const c = card({ id: 'y-1', name: 'Counterspell', oracle_text: 'Counter target spell.' });
    legacy.setMany([c]);
    legacy.close();

    // Simulate the pre-fix on-disk state: index populated, map absent.
    const raw = new Database(dbPath);
    raw.exec('DROP TABLE IF EXISTS card_search_map');
    raw.close();

    const upgraded = new ScryfallCache(dbPath);
    try {
      upgraded.setMany([{ ...c, oracle_text: 'Counter target spell. Revised.' }]);
      expect(indexRowsFor(dbPath, 'y-1')).toBe(1);
    } finally {
      upgraded.close();
    }
  });
});
