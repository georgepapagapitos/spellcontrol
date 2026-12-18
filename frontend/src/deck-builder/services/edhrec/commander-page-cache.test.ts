// Guard (E1174 review): the slug is how a commander's EDHREC page is found, so
// a wrong one reads as "EDHREC has no page" for a commander that has one. The
// expected slugs are EDHREC's own, checked against json.edhrec.com in the
// review's sweep of 307 commanders (2026-12-17) and the backend proxy.
import { describe, expect, it } from 'vitest';
import { formatCommanderNameForUrl, getPartnerSlugs } from './commander-page-cache';

describe('formatCommanderNameForUrl', () => {
  it.each([
    ['Esika, God of the Tree // The Prismatic Bridge', 'esika-god-of-the-tree'],
    ['Valki, God of Lies // Tibalt, Cosmic Impostor', 'valki-god-of-lies'],
    ['Lim-Dûl the Necromancer', 'lim-dul-the-necromancer'],
    ['Kongming, "Sleeping Dragon"', 'kongming-sleeping-dragon'],
    ['Éowyn, Lady of Rohan', 'eowyn-lady-of-rohan'],
    ['Ratonhnhaké꞉ton', 'ratonhnhaketon'],
    ["Y'shtola, Night's Blessed", 'yshtola-nights-blessed'],
    ['Minsc & Boo, Timeless Heroes', 'minsc-boo-timeless-heroes'],
    ['Mr. House, President and CEO', 'mr-house-president-and-ceo'],
    // A slash inside a face is a word break, not a letter to drop.
    ['SP//dr, Piloted by Peni', 'sp-dr-piloted-by-peni'],
  ])('%s → %s', (name, slug) => {
    expect(formatCommanderNameForUrl(name)).toBe(slug);
  });

  it('builds both partner orderings from the fixed slugs', () => {
    expect(getPartnerSlugs('SP//dr, Piloted by Peni', 'Minsc & Boo, Timeless Heroes')).toEqual([
      'sp-dr-piloted-by-peni-minsc-boo-timeless-heroes',
      'minsc-boo-timeless-heroes-sp-dr-piloted-by-peni',
    ]);
  });
});
