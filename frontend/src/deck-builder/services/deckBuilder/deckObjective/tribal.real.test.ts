// @vitest-environment node
//
// E1139: the synergy term's creature-type resource is read by tribe, on real
// decks (the gate2 panel finals for Krenko, Mob Boss and Lathril, Blade of the
// Elves) and real Scryfall records (tribal.fixture.json). Before, any card
// that says "choose a creature type" fed the commander's typal payoff (Banner
// of Kinship and Patchwork Banner each earned ~0.195 as "feeds Krenko"), the
// deck's ~30 Goblins fed nothing, and the search took Banner of Kinship over
// Coat of Arms on synergy.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { classifyCard } from '@/deck-builder/services/synergy/classify';
import { typalReasonType } from '@/deck-builder/services/synergy/axes';
import { BASELINE, merenCtx } from './__fixtures__/objectiveFixture';
import { reasonProblem } from './reasonCheck';
import { synergyTerm } from './terms/synergy';
import type { ObjectiveDeck } from './types';

const here = dirname(fileURLToPath(import.meta.url));
const FIX = JSON.parse(
  readFileSync(resolve(here, '__fixtures__', 'tribal.fixture.json'), 'utf8')
) as {
  krenko: { commander: string; cards: string[] };
  lathril: { commander: string; cards: string[] };
  cards: ScryfallCard[];
};
const CARDS = new Map<string, ScryfallCard>();
for (const c of FIX.cards) {
  CARDS.set(c.name, c);
  CARDS.set(c.name.split(' // ')[0], c);
}
const rec = (name: string): ScryfallCard => {
  const c = CARDS.get(name);
  if (!c) throw new Error(`no fixture card named ${name}`);
  return structuredClone(c);
};
const deckOf = (commander: string, names: readonly string[]): ObjectiveDeck => ({
  commanders: [rec(commander)],
  cards: names.map(rec),
});
const swapped = (deck: ObjectiveDeck, out: string, inn: string): ObjectiveDeck => {
  const i = deck.cards.findIndex((c) => c.name === out);
  if (i < 0) throw new Error(`${out} is not in the deck`);
  const cards = [...deck.cards];
  cards[i] = rec(inn);
  return { commanders: deck.commanders, cards };
};

const MEREN_MAIN = 4.3306196609283;
const KRENKO = 'Krenko, Mob Boss';
const LATHRIL = 'Lathril, Blade of the Elves';
const MOROPHON = 'Morophon, the Boundless';
const ctx = merenCtx();
const feedersOf = (deck: ObjectiveDeck, payer: string) =>
  synergyTerm(deck, ctx)
    .cards.filter((c) => c.note === `feeds ${payer}'s creature-type payoff`)
    .map((c) => c.name);
const isOrFinds = (name: string, type: string) => {
  const c = rec(name);
  const [types, subtypes = ''] = (c.card_faces?.[0]?.type_line ?? c.type_line ?? '').split(
    /\s[—–]\s/
  );
  const member =
    /\b(?:Creature|Kindred)\b/.test(types) &&
    (subtypes.split(' ').includes(type) || (c.keywords ?? []).includes('Changeling'));
  // Or a card that finds the tribe (Gilt-Leaf Palace reveals an Elf card).
  const finds = classifyCard(c).producers.some(
    (p) =>
      p.axis === 'tribal' && p.reason.startsWith('finds ') && typalReasonType(p.reason) === type
  );
  return member || finds;
};
const CHOOSERS = ['Banner of Kinship', 'Patchwork Banner', 'Three Tree City', 'Path of Ancestry'];

describe('a commander that names its tribe is fed by the tribe, not by type choosers', () => {
  // Main's final Krenko deck holds Coat of Arms and Patchwork Banner; the
  // contested build had Banner of Kinship in Coat of Arms's seat.
  const withCoat = deckOf(KRENKO, FIX.krenko.cards);
  const withBanner = swapped(withCoat, 'Coat of Arms', 'Banner of Kinship');

  it("Krenko's Goblins feed it; Banner of Kinship and Patchwork Banner do not", () => {
    const fed = feedersOf(withBanner, KRENKO);
    expect(fed).not.toContain('Banner of Kinship');
    expect(fed).not.toContain('Patchwork Banner');
    expect(fed.length).toBeGreaterThanOrEqual(20);
    expect(fed.filter((n) => !isOrFinds(n, 'Goblin'))).toEqual([]);
    expect(synergyTerm(withBanner, ctx).summary).toMatch(
      /Krenko, Mob Boss pays off creature-type \(Goblin, /
    );
  });

  it('Coat of Arms scores at least what Banner of Kinship does in the same seat', () => {
    expect(synergyTerm(withCoat, ctx).value).toBeGreaterThanOrEqual(
      synergyTerm(withBanner, ctx).value
    );
  });

  it('every creature-type note it writes passes reason truth', () => {
    const notes = synergyTerm(withBanner, ctx).cards.filter((c) =>
      c.note.includes('creature-type')
    );
    expect(notes.length).toBeGreaterThan(20);
    for (const n of notes) {
      expect(reasonProblem({ ...n, term: 'synergy' }, withBanner, ctx), n.note).toBeNull();
    }
  });
});

describe('the same rule for an Elf commander', () => {
  const deck = deckOf(LATHRIL, FIX.lathril.cards);

  it("Lathril's Elves feed it; Banner of Kinship, Three Tree City and Path of Ancestry do not", () => {
    const fed = feedersOf(deck, LATHRIL);
    for (const c of CHOOSERS) expect(fed).not.toContain(c);
    expect(fed.length).toBeGreaterThanOrEqual(20);
    expect(fed.filter((n) => !isOrFinds(n, 'Elf'))).toEqual([]);
  });
});

describe('a commander that chooses its type is fed by the deck’s dominant tribe', () => {
  // Morophon at the head of Lathril's 99: the chosen type is the deck's Elves.
  const deck = deckOf(MOROPHON, FIX.lathril.cards);

  it('reads Elf, and Elves feed Morophon while the type choosers do not', () => {
    expect(synergyTerm(deck, ctx).summary).toMatch(
      /Morophon, the Boundless pays off creature-type \(Elf, /
    );
    const fed = feedersOf(deck, MOROPHON);
    for (const c of CHOOSERS) expect(fed).not.toContain(c);
    expect(fed.length).toBeGreaterThanOrEqual(20);
    expect(fed.filter((n) => !isOrFinds(n, 'Elf'))).toEqual([]);
  });
});

describe('a deck with no typal cards scores as before', () => {
  it("Meren's baseline keeps main's synergy value", () => {
    // Main's number at 25407a0a3. Re-pin only with a change that means to
    // move a deck with no creature-type cards.
    expect(synergyTerm(BASELINE, merenCtx()).value).toBeCloseTo(MEREN_MAIN, 9);
  });
});
