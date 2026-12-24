/**
 * A list line that names a card and a premium finish but no printing lands on a
 * printing made in that finish ("1 Sol Ring *F*" used to resolve to a
 * non-foil-only printing and import as foil of it).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScryfallCache } from './cache';
import { parseImport } from './parsers';
import { cardAliasKeys, resolveCards } from './scryfall';
import type { ScryfallCard } from './types';

let dir: string;
let cache: ScryfallCache;

function printing(id: string, finishes: string[], over: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id,
    oracle_id: 'o-sol',
    name: 'Sol Ring',
    rarity: 'uncommon',
    set: id,
    set_name: id,
    collector_number: '1',
    finishes,
    prices: { usd: '1', usd_foil: '5', usd_etched: '7' },
    ...over,
  };
}

/** Caches the printings and makes `plain` what a bare name resolves to. */
function seed(plain: ScryfallCard, others: ScryfallCard[]) {
  const all = [plain, ...others];
  cache.setMany(all);
  cache.setLookups(all.flatMap((c) => cardAliasKeys(c).map((key) => ({ key, scryfallId: c.id }))));
  cache.setLookups([
    { key: `n:${plain.name.split(' // ')[0].toLowerCase()}`, scryfallId: plain.id },
  ]);
}

const resolveText = async (text: string) => {
  const { rows } = parseImport(text);
  return (await resolveCards(rows, cache)).resolved.map((c) => c?.id);
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sc-finish-'));
  cache = new ScryfallCache(path.join(dir, 'cache.db'));
  // Nothing here may reach Scryfall.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('no network in this test')))
  );
});

afterEach(() => {
  cache.close();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe('a name-only line with a finish', () => {
  const nonfoil = printing('frc', ['nonfoil']);
  const cheapFoil = printing('cmm', ['nonfoil', 'foil'], {
    prices: { usd: '2', usd_foil: '3' },
  });
  const dearFoil = printing('sld', ['foil'], { prices: { usd_foil: '40' } });
  const etched = printing('tdm', ['etched'], { prices: { usd_etched: '9' } });

  it('takes the cheapest printing made in that finish', async () => {
    seed(nonfoil, [dearFoil, cheapFoil, etched]);
    expect(await resolveText('1 Sol Ring *F*\n1 Sol Ring *E*')).toEqual(['cmm', 'tdm']);
  });

  it('leaves a line without a premium finish on the name’s own printing', async () => {
    seed(nonfoil, [cheapFoil]);
    expect(await resolveText('2 Sol Ring')).toEqual(['frc']);
  });

  it('keeps a printing that already has the finish', async () => {
    seed(printing('lea', ['nonfoil', 'foil'], { prices: { usd_foil: '900' } }), [cheapFoil]);
    expect(await resolveText('1 Sol Ring *F*')).toEqual(['lea']);
  });

  it('keeps the current choice when no cached printing has the finish', async () => {
    seed(nonfoil, [cheapFoil]);
    expect(await resolveText('1 Sol Ring *E*')).toEqual(['frc']);
  });

  it('keeps exactly the printing a line names', async () => {
    seed(nonfoil, [cheapFoil]);
    expect(await resolveText('1 Sol Ring (FRC) 1 *F*\n1 Sol Ring (FRC) *F*')).toEqual([
      'frc',
      'frc',
    ]);
  });

  it('keeps the printing a row names by id', async () => {
    seed(nonfoil, [cheapFoil]);
    const [row] = parseImport('1 Sol Ring *F*').rows;
    const { resolved } = await resolveCards([{ ...row, scryfallId: 'frc' }], cache);
    expect(resolved[0]?.id).toBe('frc');
  });

  it('passes over another card of the same name, oversized and renamed printings', async () => {
    const free = { usd_foil: '0.01' };
    seed(nonfoil, [
      printing('art', ['foil'], { oracle_id: 'o-art', prices: free }),
      printing('big', ['foil'], { oversized: true, prices: free }),
      printing('mar', ['foil'], { prices: free, flavor_name: 'Widow Ring' } as never),
      cheapFoil,
    ]);
    expect(await resolveText('1 Sol Ring *F*')).toEqual(['cmm']);
  });

  it('prefers any priced printing over an unpriced one', async () => {
    seed(nonfoil, [printing('aaa', ['foil'], { prices: {} }), dearFoil]);
    expect(await resolveText('1 Sol Ring *F*')).toEqual(['sld']);
  });

  it('works for a double-faced card named by its front face', async () => {
    const name = 'Delver of Secrets // Insectile Aberration';
    seed(printing('isd', ['nonfoil'], { name, oracle_id: 'o-delver' }), [
      printing('inr', ['foil'], { name, oracle_id: 'o-delver' }),
    ]);
    expect(await resolveText('3 Delver of Secrets *F*')).toEqual(['inr']);
  });

  it('looks a card up once however many of 25,000 lines name it', async () => {
    seed(nonfoil, [cheapFoil]);
    const spy = vi.spyOn(cache, 'getCheapestInFinish');
    const got = await resolveText(Array(25_000).fill('1 Sol Ring *F*').join('\n'));
    expect(new Set(got)).toEqual(new Set(['cmm']));
    expect(got).toHaveLength(25_000);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
