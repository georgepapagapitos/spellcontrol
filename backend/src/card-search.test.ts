import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import Database from 'better-sqlite3';
import { ScryfallCache } from './cache';
import {
  colorIdentityMask,
  LEGALITY_KEYS,
  searchDoc,
  toMatchExpression,
  type CardSearchOptions,
} from './card-search';
import { logger } from './logger';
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
    ]);
    // A price older than the ingest window is not a price. Cached 30 days ago
    // through the write path, which stamps the card row and its map entry.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() - 30 * 24 * 60 * 60 * 1000);
      cache.setMany([
        card({
          id: 'id-stale',
          name: 'Stale Crush',
          oracle_id: 'o-stale',
          type_line: 'Sorcery',
          oracle_text: 'Destroy target artifact.',
          prices: { usd: '1.00' },
        }),
      ]);
    } finally {
      vi.useRealTimers();
    }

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

  it('takes price and mana value over every printing of a card, however many it has', () => {
    // 2,500 identical printings of one card, more than any round of the walk
    // reads. The first is the only cheap one; the first 1,500 carry no
    // top-level mana value. Reading only part of them returned the card with
    // mana value null.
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

/** Demand Answers' rules text, from the real records below. */
const demandText =
  'As an additional cost to cast this spell, sacrifice an artifact or discard a card.\nDraw two cards.';
/** Real records from the card cache, trimmed to the fields the index and the price read. */
const demandReversible = {
  id: 'ec1503bc-b144-4a63-8144-afa3140685db',
  name: 'Demand Answers // Demand Answers',
  layout: 'reversible_card',
  set: 'sld',
  collector_number: '2734',
  color_identity: ['R'],
  legalities: { commander: 'legal' },
  prices: { usd: null },
  card_faces: [0, 1].map(() => ({
    name: 'Demand Answers',
    oracle_id: 'c11e84a1-dbda-429b-8cd6-fd0deaefc689',
    mana_cost: '{1}{R}',
    cmc: 2,
    type_line: 'Instant',
    oracle_text: demandText,
  })),
} as unknown as ScryfallCard;
const demandMkm = card({
  id: '2a35d1cb-5a61-49b7-a124-e8713655e4c3',
  name: 'Demand Answers',
  oracle_id: 'c11e84a1-dbda-429b-8cd6-fd0deaefc689',
  set: 'mkm',
  collector_number: '306',
  cmc: 2,
  type_line: 'Instant',
  oracle_text: demandText,
  color_identity: ['R'],
  prices: { usd: '0.51' },
});

/** A real art_series printing: a picture of Demand Answers, not the card. */
const demandArt = {
  id: '95e38f50-3fd8-47ed-be01-9df43ba133e9',
  name: 'Demand Answers // Demand Answers',
  layout: 'art_series',
  set: 'amkm',
  collector_number: '31',
  oracle_id: 'fe27d5da-0fb7-47d3-b29d-6134195bfd97',
  type_line: 'Card // Card',
  card_faces: [0, 1].map(() => ({
    name: 'Demand Answers',
    type_line: 'Card',
    oracle_text: '',
  })),
} as unknown as ScryfallCard;

describe('searchCards on reversible cards', () => {
  // Real records from the card cache (trimmed to the fields the index reads).
  // A reversible_card printing has no top-level oracle_id, cmc or oracle_text;
  // its two identical faces carry them.
  const ghaltaText =
    'This spell costs {X} less to cast, where X is the total power of creatures you control.\n' +
    "Trample (This creature can deal excess combat damage to the player or planeswalker it's attacking.)";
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
      oracle_text: ghaltaText,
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
  const expected = [
    {
      oracleId: 'b0b6be0c-41cf-4757-9f0e-87227b6ba6b3',
      name: 'Ghalta, Primal Hunger',
      typeLine: 'Legendary Creature — Elder Dinosaur',
      oracleText: ghaltaText,
      cmc: 12,
      colorIdentity: 'G',
    },
    {
      oracleId: 'f1750962-a87c-49f6-b731-02ae971ac6ea',
      name: 'Hallowed Fountain',
      typeLine: 'Land — Plains Island',
      oracleText: fountainText,
      cmc: 0,
      colorIdentity: 'WU',
    },
  ];
  const byName = (hits: Array<{ name: string }>) =>
    [...hits].sort((a, b) => a.name.localeCompare(b.name));

  beforeEach(() => cache.setMany([ghaltaReversible, fountainReversible, fountain]));

  it('indexes a reversible printing once, under its face name, oracle id and mana value', () => {
    // No card has every word, so this is the any-word pass. The reversible
    // Fountain groups with the regular one: the same card, shown once.
    expect(byName(cache.searchCards({ query: 'trample pay life zzqx' }))).toEqual(expected);
  });

  it('drops a reversible card named in exclude or not-owned lists, and finds it by an owned list', () => {
    // Ghalta has only its reversible printing here, so nothing else answers
    // for the name.
    expect(cache.searchCards({ query: 'trample', exclude: ['Ghalta, Primal Hunger'] })).toEqual([]);
    expect(
      cache.searchCards({ query: 'trample', notOwnedNames: ['Ghalta, Primal Hunger'] })
    ).toEqual([]);
    expect(cache.searchCards({ query: 'trample', ownedNames: ['Ghalta, Primal Hunger'] })).toEqual([
      expected[0],
    ]);
  });

  it('re-indexes reversible printings indexed the old way when the map is upgraded', () => {
    // Before E1133 a reversible printing was indexed with its faces joined
    // ("Ghalta, Primal Hunger // Ghalta, Primal Hunger", text twice) and no
    // oracle id, under a two-column map, and art_series cards were indexed
    // too. Opening that cache upgrades the map and re-indexes those printings
    // before search is available.
    cache.setMany([demandArt]);
    cache.close();
    const raw = new Database(path.join(dir, 'cards.db'));
    raw.exec(`
      INSERT INTO card_search (name, type_line, oracle_text, scryfall_id, oracle_id, ci_mask, commander_legal, cmc)
        VALUES ('Demand Answers // Demand Answers', 'Card // Card', '',
                '95e38f50-3fd8-47ed-be01-9df43ba133e9', 'fe27d5da-0fb7-47d3-b29d-6134195bfd97', 0, 0, 0);
      UPDATE card_search
         SET name = name || ' // ' || name, type_line = type_line || ' // ' || type_line,
             oracle_text = oracle_text || char(10) || '//' || char(10) || oracle_text,
             oracle_id = '', cmc = NULL
       WHERE scryfall_id IN ('0489be0d-2117-46a8-97ab-31fe480685e2', '19cba6be-7291-4788-9241-87dad3b68363');
      DROP TABLE card_search_map;
      CREATE TABLE card_search_map (scryfall_id TEXT PRIMARY KEY, rid INTEGER NOT NULL);
      INSERT INTO card_search_map SELECT scryfall_id, rowid FROM card_search;
    `);
    raw.close();
    cache = new ScryfallCache(path.join(dir, 'cards.db'));
    expect(byName(cache.searchCards({ query: 'trample pay life zzqx' }))).toEqual(expected);
    expect(cache.searchCards({ query: 'trample', exclude: ['Ghalta, Primal Hunger'] })).toEqual([]);
    expect(cache.searchCards({ query: 'demand answers' })).toEqual([]);
  });

  it('completes the upgrade when a stored card no longer parses, leaving that card out', () => {
    // One truncated blob among the printings the upgrade re-indexes used to
    // throw, roll the upgrade back, and leave search unavailable for good.
    cache.close();
    const raw = new Database(path.join(dir, 'cards.db'));
    raw.exec(`
      UPDATE card_search
         SET name = name || ' // ' || name, oracle_id = '', cmc = NULL
       WHERE scryfall_id = '0489be0d-2117-46a8-97ab-31fe480685e2';
      UPDATE cards SET data = substr(data, 1, 40)
       WHERE scryfall_id = '0489be0d-2117-46a8-97ab-31fe480685e2';
      DROP TABLE card_search_map;
      CREATE TABLE card_search_map (scryfall_id TEXT PRIMARY KEY, rid INTEGER NOT NULL);
      INSERT INTO card_search_map SELECT scryfall_id, rowid FROM card_search;
    `);
    raw.close();
    cache = new ScryfallCache(path.join(dir, 'cards.db'));
    expect(cache.searchCards({ query: 'trample pay life zzqx' }).map((r) => r.name)).toEqual([
      'Hallowed Fountain',
    ]);
    expect(cache.searchCards({ query: 'trample' })).toEqual([]);
  });

  it('prices a card over every matching printing, even ones that rank behind 2,500 others', () => {
    // The Demand Answers shape: its reversible printing has no price, the MKM
    // printing costs $0.51, and 2,500 other $20 cards with slightly shorter
    // text rank between them, tied with neither. Indexed the old way (text
    // doubled) the reversible ranked ahead of all of them, was read alone,
    // failed the $1 ceiling, and the card never came back.
    cache.setMany(
      Array.from({ length: 2500 }, (_, i) =>
        card({
          id: `id-pricey-${String(i).padStart(4, '0')}`,
          name: `Pricey Answer ${i}`,
          oracle_id: `o-pricey-${i}`,
          type_line: 'Instant',
          oracle_text: demandText.replace(' this spell', ''),
          color_identity: ['R'],
          prices: { usd: '20.00' },
        })
      )
    );
    cache.setMany([demandReversible, demandMkm]);
    const hits = cache.searchCards({
      query: 'draw a card',
      typeLine: 'Instant',
      colorIdentity: ['R'],
      maxPrice: { amount: 1, currency: 'usd' },
      limit: 100,
    });
    expect(hits.map((h) => h.name)).toEqual(['Demand Answers']);
  });
});

describe('searchDoc', () => {
  // Real records from the card cache, trimmed to the fields searchDoc reads.
  it('indexes a reversible printing with identical faces once, under the face', () => {
    expect(searchDoc(demandReversible)).toEqual({
      name: 'Demand Answers',
      typeLine: 'Instant',
      oracleText: demandText,
      oracleId: 'c11e84a1-dbda-429b-8cd6-fd0deaefc689',
      cmc: 2,
    });
  });

  it('leaves an art_series printing out: it is a picture of a card, not a card', () => {
    expect(searchDoc(demandArt)).toBeNull();
    // Its name words used to match, returning "Demand Answers // Demand Answers".
    cache.setMany([demandArt, demandMkm]);
    expect(cache.searchCards({ query: 'demand answers' }).map((r) => r.name)).toEqual([
      'Demand Answers',
    ]);
  });

  it('keys a reversible printing whose faces differ on the oracle id they share', () => {
    const text =
      'Flying\nWhenever this creature or another Dragon you control enters, you gain 3 life.';
    const regent = {
      id: '081f2de5-251a-41c9-a62f-11487f54d355',
      name: 'Bloomvine Regent // Claim Territory // Bloomvine Regent',
      layout: 'reversible_card',
      set: 'tdm',
      collector_number: '381',
      card_faces: [
        ['Bloomvine Regent', 'Creature — Dragon'],
        ['Claim Territory', 'Sorcery — Omen'],
      ].map(([name, type_line]) => ({
        name,
        type_line,
        oracle_id: 'da1e019c-2ffb-412d-90d7-f2e5e5c44c4b',
        cmc: 5,
        oracle_text: text,
      })),
    } as unknown as ScryfallCard;
    expect(searchDoc(regent)).toMatchObject({
      oracleId: 'da1e019c-2ffb-412d-90d7-f2e5e5c44c4b',
      cmc: 5,
    });
  });
});

describe('searchCards with filters that reject most matches (E1133)', () => {
  // The any-word pass used to read every row its OR matched: on the real cache
  // an OR of common words matched 59k-176k printings, and reading them blocked
  // the event loop for 1.2-2.5 s (5-15 s with the price or legality join). It
  // now ranks from the index and reads cards in rank order only until the
  // limit is met. A short or empty list must still mean nothing else matched:
  // the AI tool tells the model so. These pin that by its effect, not a timer.

  /** 5,000 cheap, Brawl-illegal Sorceries that all outrank the cards under test. */
  beforeEach(() => {
    cache.setMany(
      Array.from({ length: 5000 }, (_, i) =>
        card({
          id: `id-filler-${String(i).padStart(5, '0')}`,
          name: `Filler ${i}`,
          oracle_id: `o-filler-${i}`,
          type_line: 'Sorcery',
          // Short rules text with "alpha" twice.
          oracle_text: 'Alpha alpha.',
          color_identity: ['W'],
          prices: { usd: '0.05' },
          cmc: 1,
        })
      )
    );
  });
  /** One "alpha" in a long text ranks below every filler. */
  const deepText =
    'Alpha. Then return each card from every graveyard to its owner hand, ' +
    'shuffle each library, and each player draws seven cards at the next end step.';
  const deep = (id: string, name: string, extra: Partial<ScryfallCard>) =>
    card({ id, name, oracle_id: `o-${id}`, oracle_text: deepText, cmc: 1, ...extra });

  it('finds an owned or role card however many better-ranked cards it does not own', () => {
    cache.setMany([deep('id-deep', 'Deep Card', { type_line: 'Instant' })]);
    // "zzqx" is on no card, so this is the any-word pass.
    const owned = cache.searchCards({ query: 'alpha zzqx', ownedNames: ['Deep Card'] });
    expect(owned.map((r) => r.name)).toEqual(['Deep Card']);
    const role = cache.searchCards({ query: 'alpha zzqx', roleNames: ['Deep Card'] });
    expect(role.map((r) => r.name)).toEqual(['Deep Card']);
  });

  it('finds the one card a type line and Brawl leave, ranked after 5,000 others', () => {
    // The review's "target creature zzqx" + Artifact Land + Brawl shape.
    cache.setMany([
      deep('id-well', 'Deep Well', {
        type_line: 'Artifact Land',
        legalities: { commander: 'legal', brawl: 'legal' },
      }),
    ]);
    const hits = cache.searchCards({
      query: 'alpha zzqx',
      typeLine: 'Artifact Land',
      legalityKey: 'brawl',
    });
    expect(hits.map((r) => r.name)).toEqual(['Deep Well']);
  });

  it('finds the cards a type line, an identity and a price ceiling leave, ranked after 5,000 others', () => {
    // The review's Kindred W $0.25 and Saga W $0.50 shapes. The fillers pass
    // the identity and the price; only the type line rules them out.
    cache.setMany([
      deep('id-kindred', 'Deep Kindred', {
        type_line: 'Kindred Instant — Faerie',
        color_identity: ['W'],
        prices: { usd: '0.10' },
      }),
      deep('id-saga', 'Deep Saga', {
        type_line: 'Enchantment — Saga',
        color_identity: ['W'],
        prices: { usd: '0.40' },
      }),
      deep('id-saga-dear', 'Dear Saga', {
        type_line: 'Enchantment — Saga',
        color_identity: ['W'],
        prices: { usd: '3.00' },
      }),
    ]);
    const kindred = cache.searchCards({
      query: 'alpha zzqx',
      typeLine: 'Kindred',
      colorIdentity: ['W'],
      maxPrice: { amount: 0.25, currency: 'usd' },
    });
    expect(kindred.map((r) => r.name)).toEqual(['Deep Kindred']);
    const saga = cache.searchCards({
      query: 'alpha zzqx',
      typeLine: 'Saga',
      colorIdentity: ['W'],
      maxPrice: { amount: 0.5, currency: 'usd' },
    });
    expect(saga.map((r) => r.name)).toEqual(['Deep Saga']);
  });
});

describe('repairSearchIndex (E1133)', () => {
  function count(sql: string): number {
    const db = new Database(path.join(dir, 'cards.db'), { readonly: true });
    try {
      return db.prepare(sql).pluck().get() as number;
    } finally {
      db.close();
    }
  }
  const indexRows = () => count('SELECT COUNT(*) FROM card_search');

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

  it('is not fooled by map entries whose row is gone', () => {
    // 2,100 map entries pointing at rows that no longer exist (rowids far past
    // the index, as production's run past 12 million) make the map as long as
    // the index, so a bare count comparison would call it clean.
    const raw = new Database(path.join(dir, 'cards.db'));
    const stale = raw.prepare('INSERT INTO card_search_map (scryfall_id, rid) VALUES (?, ?)');
    for (let i = 0; i < 30 * 70; i++) stale.run(`id-gone-${i}`, 12_000_000 + i);
    raw.close();
    expect(count('SELECT COUNT(*) FROM card_search_map')).toBe(indexRows());

    expect(cache.repairSearchIndex()).toBe(30 * 70);
    expect(indexRows()).toBe(30);
    expect(count('SELECT COUNT(*) FROM card_search_map')).toBe(30);
  });

  it('drops a card from the map when a re-cache leaves it nothing to index', () => {
    // Its row goes; an entry left behind would read as a live row.
    cache.setMany([card({ id: 'id-r-0', name: 'Repair Card 0', oracle_id: 'o-r-0' })]);
    expect(count("SELECT COUNT(*) FROM card_search_map WHERE scryfall_id = 'id-r-0'")).toBe(0);
    expect(count('SELECT COUNT(*) FROM card_search_map')).toBe(29);
  });
});

describe('card_search map upgrade (E1133)', () => {
  /** Cache one card, then put the map back in its pre-E1133 two-column shape. */
  function legacyMap() {
    cache.setMany([
      card({
        id: 'id-old',
        name: 'Éowyn, Lady of Rohan',
        oracle_id: 'o-eowyn',
        type_line: 'Legendary Creature',
        oracle_text: 'Destroy target artifact.',
        color_identity: ['W'],
      }),
    ]);
    cache.close();
    const raw = new Database(path.join(dir, 'cards.db'));
    raw.exec(`
      DROP TABLE card_search_map;
      CREATE TABLE card_search_map (scryfall_id TEXT PRIMARY KEY, rid INTEGER NOT NULL);
      INSERT INTO card_search_map SELECT scryfall_id, rowid FROM card_search;
    `);
    return raw;
  }

  it('adds and fills the columns a search filters on, on a map created before them', () => {
    legacyMap().close();
    cache = new ScryfallCache(path.join(dir, 'cards.db'));
    const hits = cache.searchCards({
      query: 'destroy target artifact',
      ownedNames: ['Éowyn, Lady of Rohan'],
      typeLine: 'Legendary',
      colorIdentity: ['W'],
      commanderLegalOnly: true,
    });
    expect(hits.map((r) => r.name)).toEqual(['Éowyn, Lady of Rohan']);
  });

  it('stays unavailable while the fill fails, then retries it rather than searching a half-built map', () => {
    const raw = legacyMap();
    raw.exec(
      "CREATE TRIGGER fail_fill BEFORE UPDATE ON card_search_map BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END;"
    );
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      cache = new ScryfallCache(path.join(dir, 'cards.db'));
      expect(cache.searchCards({ query: 'destroy target artifact' })).toEqual([]);
      raw.exec('DROP TRIGGER fail_fill');
      raw.close();
      // Inside the retry interval it does not try again.
      vi.setSystemTime(Date.now() + 30_000);
      expect(cache.searchCards({ query: 'destroy target artifact' })).toEqual([]);
      vi.setSystemTime(Date.now() + 31_000);
      expect(cache.searchCards({ query: 'destroy target artifact' }).map((r) => r.name)).toEqual([
        'Éowyn, Lady of Rohan',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('legality and price filters off the map (E1136)', () => {
  // A legality key or a price ceiling used to read every matching card's
  // stored JSON, card by card, which blocked the event loop for seconds when
  // the filter rejected nearly every match. The map now carries each
  // printing's legality bits, prices and cached_at, written with its card row.
  const names = (o: Omit<CardSearchOptions, 'query'>, query = 'destroy target artifact') =>
    cache.searchCards({ query, limit: 100, ...o }).map((r) => r.name);
  const modern = { legalityKey: 'modern' };
  const underFive = { maxPrice: { amount: 5, currency: 'usd' as const } };
  const crush = (extra: Partial<ScryfallCard>) =>
    card({
      id: 'id-crush',
      name: 'Crush',
      oracle_id: 'o-crush',
      type_line: 'Sorcery',
      oracle_text: 'Destroy target artifact.',
      ...extra,
    });

  /** Cached `days` ago through the write path, which stamps the card row and its map entry. */
  function cacheAt(days: number, cards: ScryfallCard[]) {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() - days * 24 * 60 * 60 * 1000);
      cache.setMany(cards);
    } finally {
      vi.useRealTimers();
    }
  }

  /** Put the map back in the shape production has before E1136: E1133's columns and index. */
  function productionMap(): Database.Database {
    cache.close();
    const raw = new Database(path.join(dir, 'cards.db'));
    raw.exec(`
      DROP INDEX idx_card_search_map_cover;
      DROP TABLE IF EXISTS card_search_meta;
      ALTER TABLE card_search_map DROP COLUMN cached_at;
      ALTER TABLE card_search_map DROP COLUMN legal_mask;
      ALTER TABLE card_search_map DROP COLUMN price_usd;
      ALTER TABLE card_search_map DROP COLUMN price_eur;
      CREATE INDEX idx_card_search_map_rank
        ON card_search_map(rid, oracle_key, ci_mask, commander_legal, name_fold, type_line);
    `);
    return raw;
  }

  it('follows a ban and an unban when a card is re-fetched', () => {
    cache.setMany([crush({ legalities: { commander: 'legal', modern: 'legal' } })]);
    expect(names(modern)).toEqual(['Crush']);
    cache.setMany([crush({ legalities: { commander: 'legal', modern: 'banned' } })]);
    expect(names(modern)).toEqual([]);
    expect(names({ legalityKey: 'commander' })).toEqual(['Crush']);
    cache.setMany([crush({ legalities: { commander: 'banned', modern: 'legal' } })]);
    expect(names(modern)).toEqual(['Crush']);
    expect(names({ legalityKey: 'commander' })).toEqual([]);
  });

  it('follows a price change when a card is re-fetched', () => {
    cache.setMany([crush({ prices: { usd: '20.00', eur: '1.00' } })]);
    expect(names(underFive)).toEqual([]);
    expect(names({ maxPrice: { amount: 5, currency: 'eur' } })).toEqual(['Crush']);
    cache.setMany([crush({ prices: { usd: '4.00', eur: '9.00' } })]);
    expect(names(underFive)).toEqual(['Crush']);
    expect(names({ maxPrice: { amount: 5, currency: 'eur' } })).toEqual([]);
    // A price the dump no longer carries is no price.
    cache.setMany([crush({ prices: { usd: null, eur: '' } })]);
    expect(names(underFive)).toEqual([]);
    expect(names({ maxPrice: { amount: 5, currency: 'eur' } })).toEqual([]);
    // A stale price is no price, and a fresh re-fetch of it counts again.
    cacheAt(30, [crush({ prices: { usd: '1.00' } })]);
    expect(names(underFive)).toEqual([]);
    cache.setMany([crush({ prices: { usd: '1.00' } })]);
    expect(names(underFive)).toEqual(['Crush']);
  });

  it('finds a card whose only affordable printing ranks last, in the place of its best printing', () => {
    // Ranked for "alpha": Twice's $20 printing, then Mid ($0.50), then 300 $20
    // cards, then Twice's $0.50 printing. A card takes the place of its best
    // printing of any price, as it did when its JSON was read.
    const cards = [
      card({
        id: 'id-twice-a',
        name: 'Twice',
        oracle_id: 'o-twice',
        oracle_text: 'Alpha alpha alpha.',
        prices: { usd: '20.00' },
      }),
      card({
        id: 'id-mid',
        name: 'Mid',
        oracle_id: 'o-mid',
        oracle_text: 'Alpha alpha.',
        prices: { usd: '0.50' },
      }),
      ...Array.from({ length: 300 }, (_, i) =>
        card({
          id: `id-fill-${i}`,
          name: `Fill ${i}`,
          oracle_id: `o-fill-${i}`,
          oracle_text: 'Alpha, then beta gamma.',
          prices: { usd: '20.00' },
        })
      ),
      card({
        id: 'id-twice-b',
        name: 'Twice',
        oracle_id: 'o-twice',
        set: 'tsb',
        oracle_text:
          'Alpha. Then return each card from every graveyard to its owner hand, shuffle each library, and each player draws seven cards.',
        prices: { usd: '0.50' },
      }),
    ];
    cache.setMany(cards);
    expect(names({ limit: 2 }, 'alpha')).toEqual(['Twice', 'Mid']);
    expect(names({ maxPrice: { amount: 1, currency: 'usd' } }, 'alpha')).toEqual(['Twice', 'Mid']);
  });

  it('answers legality and price from the map, never from the stored card JSON', () => {
    cache.setMany([
      crush({ legalities: { commander: 'legal', modern: 'legal' }, prices: { usd: '1.00' } }),
      card({
        id: 'id-dear',
        name: 'Dear Crush',
        oracle_id: 'o-dear',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '9.00' },
      }),
    ]);
    // Unreadable JSON would throw on any read of it, so a search that still
    // answers never read it.
    const raw = new Database(path.join(dir, 'cards.db'));
    raw.exec("UPDATE cards SET data = '{'");
    raw.close();
    expect(names(modern)).toEqual(['Crush']);
    expect(names(underFive)).toEqual(['Crush']);
  });

  it('fills legality and prices on a map from before them, once', () => {
    cache.setMany([
      crush({
        legalities: { commander: 'legal', modern: 'legal' },
        prices: { usd: '1.00', eur: '7.00' },
      }),
      card({
        id: 'id-dear',
        name: 'Dear Crush',
        oracle_id: 'o-dear',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '9.00', eur: '2.00' },
      }),
      card({
        id: 'id-banned',
        name: 'Banned Crush',
        oracle_id: 'o-banned',
        oracle_text: 'Destroy target artifact.',
        legalities: { commander: 'legal', modern: 'banned' },
        prices: { usd: '0.10' },
      }),
    ]);
    cacheAt(30, [
      card({
        id: 'id-stale',
        name: 'Stale Crush',
        oracle_id: 'o-stale',
        oracle_text: 'Destroy target artifact.',
        prices: { usd: '0.10' },
      }),
    ]);
    productionMap().close();
    const info = vi.spyOn(logger, 'info');
    try {
      cache = new ScryfallCache(path.join(dir, 'cards.db'));
      const fills = () =>
        info.mock.calls.filter(([m]) => String(m).includes('legality and prices'));
      expect(fills()).toHaveLength(1);
      expect(String(fills()[0][0])).toMatch(/: 4 rows, 0 with no readable card, in \d+ms$/);
      expect(names(modern)).toEqual(['Crush']);
      expect(names(underFive).sort()).toEqual(['Banned Crush', 'Crush']);
      expect(names({ maxPrice: { amount: 5, currency: 'eur' } })).toEqual(['Dear Crush']);
      expect(names({}).sort()).toEqual(['Banned Crush', 'Crush', 'Dear Crush', 'Stale Crush']);
      // A later open finds nothing to fill.
      cache.close();
      cache = new ScryfallCache(path.join(dir, 'cards.db'));
      expect(fills()).toHaveLength(1);
    } finally {
      info.mockRestore();
    }
  });

  it('completes the fill when a stored card no longer parses, leaving it out of legality and price filters only', () => {
    cache.setMany([
      crush({ legalities: { commander: 'legal', modern: 'legal' }, prices: { usd: '1.00' } }),
      card({
        id: 'id-torn',
        name: 'Torn Crush',
        oracle_id: 'o-torn',
        oracle_text: 'Destroy target artifact.',
        legalities: { commander: 'legal', modern: 'legal' },
        prices: { usd: '1.00' },
      }),
    ]);
    const raw = productionMap();
    raw.exec("UPDATE cards SET data = substr(data, 1, 40) WHERE scryfall_id = 'id-torn'");
    raw.close();
    const info = vi.spyOn(logger, 'info');
    try {
      cache = new ScryfallCache(path.join(dir, 'cards.db'));
      expect(info.mock.calls.map(([m]) => String(m))).toContainEqual(
        expect.stringMatching(/legality and prices: 1 rows, 1 with no readable card/)
      );
    } finally {
      info.mockRestore();
    }
    expect(names({}).sort()).toEqual(['Crush', 'Torn Crush']);
    expect(names(modern)).toEqual(['Crush']);
    expect(names(underFive)).toEqual(['Crush']);
  });

  it('rebuilds the legality masks when they were built with another bit order, and only then', () => {
    cache.setMany([
      crush({ legalities: { commander: 'legal', modern: 'legal' } }),
      card({
        id: 'id-pauper',
        name: 'Pauper Crush',
        oracle_id: 'o-pauper',
        oracle_text: 'Destroy target artifact.',
        legalities: { commander: 'legal', pauper: 'legal' },
      }),
    ]);
    cache.close();
    // Masks as a build with the same formats in reverse order wrote them.
    const old = [...LEGALITY_KEYS].reverse();
    const mask = (...keys: string[]) => keys.reduce((m, k) => m | (1 << old.indexOf(k)), 0);
    const raw = new Database(path.join(dir, 'cards.db'));
    const set = raw.prepare('UPDATE card_search_map SET legal_mask = ? WHERE scryfall_id = ?');
    set.run(mask('commander', 'modern'), 'id-crush');
    set.run(mask('commander', 'pauper'), 'id-pauper');
    raw.exec(
      'CREATE TABLE IF NOT EXISTS card_search_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)'
    );
    raw
      .prepare("INSERT OR REPLACE INTO card_search_meta (key, value) VALUES ('legality_order', ?)")
      .run(old.join(','));
    raw.close();

    const info = vi.spyOn(logger, 'info');
    const fills = () => info.mock.calls.filter(([m]) => String(m).includes('legality and prices'));
    try {
      cache = new ScryfallCache(path.join(dir, 'cards.db'));
      expect(fills()).toHaveLength(1);
      expect(names(modern)).toEqual(['Crush']);
      expect(names({ legalityKey: 'pauper' })).toEqual(['Pauper Crush']);
      expect(names({ legalityKey: 'vintage' })).toEqual([]);
      // The order now matches: a later open rebuilds nothing.
      cache.close();
      cache = new ScryfallCache(path.join(dir, 'cards.db'));
      expect(fills()).toHaveLength(1);
      expect(names(modern)).toEqual(['Crush']);
    } finally {
      info.mockRestore();
    }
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
