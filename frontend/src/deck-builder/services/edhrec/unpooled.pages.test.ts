// Every high-lift (and battle) card a commander page lists gets a play rate, on
// every page we hold: the committed extract of real pages below, plus any local
// page cache named by EDHREC_PAGE_CACHE (the live harness's HTTP cache).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEdhrecResponse } from './client';
import { UNPOOLED_TAGS } from './unpooled';
import { buildCardInclusionMap, buildInclusionIndex } from '../deckBuilder/playRates';
import committed from './__fixtures__/unpooled-pages.json';

type Lists = Array<{
  tag: string;
  cardviews?: Array<{ name: string; num_decks?: number; potential_decks?: number }>;
}>;

interface Page {
  header: string;
  cardlists: Lists;
}

function cachedPages(dir: string): Page[] {
  return readdirSync(dir).flatMap((file) => {
    try {
      const entry = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      const body = typeof entry.body === 'string' ? JSON.parse(entry.body) : entry;
      const cardlists: Lists | undefined = body?.container?.json_dict?.cardlists;
      return cardlists?.some((l) => UNPOOLED_TAGS.has(l.tag?.toLowerCase()))
        ? [{ header: `${body.header ?? file}`, cardlists }]
        : [];
    } catch {
      return [];
    }
  });
}

/** The listed cards Coach would read as unplayed, as "page: card". */
function missingRates(pages: Page[]): { missing: string[]; cards: number } {
  const missing: string[] = [];
  let cards = 0;
  pages.forEach((page, i) => {
    const data = parseEdhrecResponse(
      { container: { json_dict: { cardlists: page.cardlists } } } as never,
      `pages-${i}`
    );
    const listed = page.cardlists
      .filter((l) => UNPOOLED_TAGS.has(l.tag?.toLowerCase()))
      .flatMap((l) => l.cardviews ?? [])
      .filter((c) => (c.num_decks ?? 0) > 0);
    const rates = buildCardInclusionMap(
      data,
      listed.map((c) => c.name)
    );
    for (const c of listed) {
      cards++;
      if (!(rates[c.name] > 0)) missing.push(`${page.header}: ${c.name}`);
    }
  });
  return { missing, cards };
}

describe('every commander page', () => {
  it('gives each high-lift and battle card a play rate', () => {
    const { missing, cards } = missingRates(committed as Page[]);
    expect(committed.length).toBeGreaterThanOrEqual(50);
    expect(cards).toBeGreaterThan(400);
    expect(missing).toEqual([]);
  });

  it('keeps those cards out of the index generation reads', () => {
    for (const [i, page] of (committed as Page[]).entries()) {
      const data = parseEdhrecResponse(
        { container: { json_dict: { cardlists: page.cardlists } } } as never,
        `gen-${i}`
      );
      expect(data.cardlists.allNonLand).toEqual([]);
      expect(buildInclusionIndex(data).size).toBe(0);
    }
  });

  const dir = process.env.EDHREC_PAGE_CACHE;
  it.skipIf(!dir || !existsSync(dir))(
    'holds over the local page cache',
    () => {
      const pages = cachedPages(dir!);
      const { missing, cards } = missingRates(pages);
      console.log(`EDHREC_PAGE_CACHE: ${pages.length} pages, ${cards} unpooled cards`);
      expect(pages.length).toBeGreaterThan(0);
      expect(missing).toEqual([]);
    },
    600_000
  );
});
