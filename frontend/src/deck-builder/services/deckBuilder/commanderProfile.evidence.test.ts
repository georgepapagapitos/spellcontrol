import { describe, expect, it } from 'vitest';
import { buildCommanderProfile } from './commanderProfile';
import type { ScryfallCard } from '@/deck-builder/types';
import golden from './__fixtures__/commander-profile.golden.fixture.json';
import heldOut from './__fixtures__/commander-profile.heldout.fixture.json';
import keywords4 from './__fixtures__/commander-profile.keywords4.fixture.json';

// Audit 2026-12-15 (P2-5): the Brew commander profile quoted its evidence from
// the detectors' normalized text, so the card's name read "~" ("~ deals 2
// damage to each opponent") and a keyword line ran into the next ability
// ("Vigilance at the beginning of each end step"). The quote is the card's
// own words: every one must be a run of a single real oracle line.
//
// Real Oracle text: the three commander-profile fixtures (over a thousand
// commanders, pulled from Scryfall for the golden-set raters), not text
// written for this test.

type Cards = Record<string, Omit<ScryfallCard, 'name'>>;
const cards: ScryfallCard[] = [golden, heldOut, keywords4].flatMap((fx) =>
  Object.entries((fx as unknown as { cards: Cards }).cards).map(
    ([name, c]) => ({ name, ...c }) as ScryfallCard
  )
);

/** Oracle lines as printed, reminder text dropped, lowercased for comparison. */
function lines(card: ScryfallCard): string[] {
  return [card.oracle_text, ...(card.card_faces ?? []).map((f) => f.oracle_text)]
    .filter(Boolean)
    .join('\n')
    .split('\n')
    .map((l) =>
      l
        .replace(/\([^)]*\)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
    );
}

// Tribal and voltron describe the card ("Legendary Elf", "Has double strike")
// rather than quote it.
const DESCRIBED = new Set(['tribal', 'voltron']);

describe('commander profile evidence quotes the card', () => {
  it('reads every fixture commander (the guard has something to check)', () => {
    expect(cards.length).toBeGreaterThan(1000);
  });

  it('never shows "~" and never joins two oracle lines, for any commander', () => {
    const bad: string[] = [];
    let quoted = 0;
    for (const card of cards) {
      const own = lines(card);
      for (const a of buildCommanderProfile(card).abilities) {
        if (DESCRIBED.has(a.keyword)) continue;
        quoted += 1;
        const ev = a.evidence.replace(/…$/, '').toLowerCase();
        if (a.evidence.includes('~') || !own.some((l) => l.includes(ev))) {
          bad.push(`${card.name} [${a.keyword}]: ${a.evidence}`);
        }
      }
    }
    expect(quoted).toBeGreaterThan(2000);
    expect(bad).toEqual([]);
  });

  it('Korvold quotes his own name and keeps Flying on its own line', () => {
    const korvold = cards.find((c) => c.name === 'Korvold, Fae-Cursed King')!;
    const evidence = buildCommanderProfile(korvold).abilities.map((a) => a.evidence);
    expect(evidence).toContain('Whenever Korvold enters or attacks, sacrifice another permanent');
    expect(evidence.some((e) => /^Flying Whenever/i.test(e))).toBe(false);
  });
});
