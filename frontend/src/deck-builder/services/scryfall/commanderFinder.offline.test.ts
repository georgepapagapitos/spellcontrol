// E1150: the commander finder, offline, in Pauper Commander. The offline
// catalog holds one printing per card and its query engine has no `game:`, so
// the finder can't ask for "an uncommon printing in paper or on MTGO". It has
// to keep the eligible creatures BEFORE the catalog pages its results: a filter
// over one 175-card page left a few dozen commanders and a wrong total.
//
// Runs the real catalog search (fake IndexedDB) and the real finder. The PDH
// commanders are real printings (lib/deck/__fixtures__/pdh-rarity.fixture.json):
// Rishkar's stored printing is rare, Fynn's uncommon, Meren never went below
// rare, and Boon Satyr was printed at uncommon only on Arena. 200 more popular
// rare creatures come first in EDHREC order, so every eligible card ranks past
// the first page of creatures.
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScryfallCard } from '@/deck-builder/types';
import type { SlimCard } from '@/lib/offline/types';
import { clearOfflineData } from '@/lib/offline';
import { replaceOracleCards } from '@/lib/offline/db';

vi.mock('@/store/offline', () => ({
  useOfflineStore: { getState: () => ({}) },
  offlineDataAvailable: () => true,
}));

import { searchCommanderFinder } from './client';

const here = dirname(fileURLToPath(import.meta.url));
const { cards } = JSON.parse(
  readFileSync(resolve(here, '../../../lib/deck/__fixtures__/pdh-rarity.fixture.json'), 'utf8')
) as { cards: ScryfallCard[] };

function slimOf(c: ScryfallCard, edhrecRank: number): SlimCard {
  return {
    oracleId: c.oracle_id ?? c.id,
    scryfallId: c.id,
    name: c.name,
    cmc: c.cmc,
    typeLine: c.type_line ?? '',
    oracleText: c.oracle_text,
    colors: c.colors ?? [],
    colorIdentity: c.color_identity,
    keywords: c.keywords ?? [],
    rarity: c.rarity,
    legalities: c.legalities as Record<string, string>,
    edhrecRank,
    set: c.set,
  };
}

const at = (name: string, set: string) =>
  cards.find((c) => c.name === name && c.set === set) as ScryfallCard;

const filler: SlimCard[] = Array.from({ length: 200 }, (_, i) => ({
  oracleId: `filler-${i}`,
  scryfallId: `filler-${i}`,
  name: `Rare Filler ${String(i).padStart(3, '0')}`,
  cmc: 3,
  typeLine: 'Creature — Elf',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: [],
  rarity: 'rare',
  legalities: { paupercommander: 'not_legal' },
  edhrecRank: i + 1,
  set: 'tst',
}));

beforeAll(async () => {
  await replaceOracleCards([
    ...filler,
    slimOf(at('Rishkar, Peema Renegade', 'j25'), 500),
    slimOf(at('Fynn, the Fangbearer', 'fdn'), 600),
    slimOf(at('Meren of Clan Nel Toth', 'tdc'), 700),
    slimOf(at('Boon Satyr', 'pio'), 800),
  ]);
});

afterAll(() => clearOfflineData());

describe('offline commander finder, Pauper Commander', () => {
  it('finds eligible commanders that rank past the first page of creatures, with the true total', async () => {
    const page = await searchCommanderFinder('', { pdh: true });
    expect(page.cards.map((c) => c.name)).toEqual([
      'Rishkar, Peema Renegade',
      'Fynn, the Fangbearer',
    ]);
    expect(page.total).toBe(2);
  });
});
