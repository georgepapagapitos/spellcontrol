// @vitest-environment node
//
// E1139: the synergy term's creature-type resource is read by tribe, on real
// decks (the gate2 panel finals for Krenko, Mob Boss and Lathril, Blade of the
// Elves) and real Scryfall records (tribal.fixture.json). On main any card
// that says "choose a creature type" fed the commander's typal payoff (Banner
// of Kinship earned ~0.195 as "feeds Krenko"), the deck's Goblins fed nothing,
// and the search took Banner of Kinship over Coat of Arms on synergy. These
// pin the weights, not only the notes: a tribe's supply is its members, its
// payoffs are fed on a saturating curve, and a chooser in a deck without a
// tribe is worth nothing.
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
import { creatureTypes, tribalFeedProblem } from './terms/tribal';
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
const plus = (deck: ObjectiveDeck, ...names: string[]): ObjectiveDeck => ({
  commanders: deck.commanders,
  cards: [...deck.cards, ...names.map(rec)],
});
const minus = (deck: ObjectiveDeck, name: string): ObjectiveDeck => {
  const i = deck.cards.findIndex((c) => c.name === name);
  if (i < 0) throw new Error(`${name} is not in the deck`);
  return { commanders: deck.commanders, cards: deck.cards.filter((_, j) => j !== i) };
};

// Meren's baseline (no typal cards) on main at 25407a0a3.
const MEREN_MAIN = 4.3306196609283;
const KRENKO = 'Krenko, Mob Boss';
const LATHRIL = 'Lathril, Blade of the Elves';
const MOROPHON = 'Morophon, the Boundless';
const CHOOSERS = ['Banner of Kinship', 'Patchwork Banner', 'Three Tree City', 'Path of Ancestry'];
const ctx = merenCtx();
const syn = (deck: ObjectiveDeck) => synergyTerm(deck, ctx).value;
const commanderValue = (deck: ObjectiveDeck, payer: string) =>
  synergyTerm(deck, ctx)
    .cards.filter((c) => c.note === `feeds ${payer}'s creature-type payoff`)
    .reduce((s, c) => s + c.value, 0);
const feedersOf = (deck: ObjectiveDeck, payer: string) =>
  synergyTerm(deck, ctx)
    .cards.filter((c) => c.note === `feeds ${payer}'s creature-type payoff`)
    .map((c) => c.name);
const subtypes = (c: ScryfallCard) => {
  const [types, subs = ''] = (c.card_faces?.[0]?.type_line ?? c.type_line ?? '').split(/\s[—–]\s/);
  return /\b(?:Creature|Kindred)\b/.test(types) ? subs.split(' ') : [];
};
const changeling = (c: ScryfallCard) => (c.keywords ?? []).includes('Changeling');
const tribal = (c: ScryfallCard) => {
  const cs = classifyCard(c);
  return {
    payoff: cs.payoffs.find((r) => r.axis === 'tribal')?.reason,
    producer: cs.producers.find((r) => r.axis === 'tribal')?.reason,
  };
};
const isOrFinds = (name: string, type: string) => {
  const c = rec(name);
  const { producer } = tribal(c);
  return (
    subtypes(c).includes(type) ||
    changeling(c) ||
    (!!producer && producer.startsWith('finds ') && typalReasonType(producer) === type)
  );
};
/** Distinct deck cards of `type` that carry no tribal reading at all. */
const plainMembers = (names: readonly string[], type: string) =>
  [...new Set(names)].filter((n) => {
    const c = rec(n);
    const t = tribal(c);
    return subtypes(c).includes(type) && !changeling(c) && !t.payoff && !t.producer;
  });

describe('Krenko: the Goblins feed it, on a saturating curve', () => {
  // Main's final Krenko deck holds Coat of Arms, Patchwork Banner and Three
  // Tree City; the contested build had Banner of Kinship in Coat of Arms's seat.
  const withCoat = deckOf(KRENKO, FIX.krenko.cards);
  const withBanner = swapped(withCoat, 'Coat of Arms', 'Banner of Kinship');
  const plain = plainMembers(FIX.krenko.cards, 'Goblin');

  it('lists Goblins (and Goblin finders) as its feeders and no type chooser', () => {
    const fed = feedersOf(withBanner, KRENKO);
    for (const c of CHOOSERS) expect(fed).not.toContain(c);
    expect(fed.length).toBeGreaterThanOrEqual(25);
    expect(fed.filter((n) => !isOrFinds(n, 'Goblin'))).toEqual([]);
  });

  it('counts members, not payoffs: three more choosers leave Krenko fed exactly as before', () => {
    const more = plus(withCoat, 'Banner of Kinship', "Herald's Horn", 'Kindred Discovery');
    expect(commanderValue(more, KRENKO)).toBeCloseTo(commanderValue(withCoat, KRENKO), 12);
  });

  it('saturates: thirty Goblins feed Krenko under 2, a handful feeds it far less, two almost nothing', () => {
    const full = commanderValue(withCoat, KRENKO);
    const nonPlain = withCoat.cards.filter((c) => !plain.includes(c.name)).map((c) => c.name);
    // Strip every Goblin but `keep` of them (Mountains in their seats).
    const goblins = withCoat.cards.filter((c) => isOrFinds(c.name, 'Goblin')).map((c) => c.name);
    const keepOnly = (keep: number) => {
      let left = keep;
      return deckOf(
        KRENKO,
        withCoat.cards.map((c) => (goblins.includes(c.name) && left-- <= 0 ? 'Mountain' : c.name))
      );
    };
    const eight = commanderValue(keepOnly(8), KRENKO);
    const two = commanderValue(keepOnly(2), KRENKO);
    expect(nonPlain.length).toBeGreaterThan(0);
    expect(full).toBeGreaterThan(1.5);
    expect(full).toBeLessThan(1.9);
    // Linear in members would make this ratio ~4; saturation keeps it under 3.
    expect(full / eight).toBeLessThan(3);
    expect(two).toBeLessThan(0.1);
  });

  it('a plain Goblin feeds a real amount, under two thirds of what one of its lords adds', () => {
    // Main: 0 for every plain Goblin. The first version: 0.026 for Goblin
    // King (the shared 0.85 ladder ate it). Now a Goblin sits near a sacrifice
    // outlet's worth and a lord near Impact Tremors's.
    // Goblins with no other synergy reading, as payoff or feeder (Goblin
    // Sharpshooter also untaps on deaths, so its delta is not the tribe's alone).
    const notes = synergyTerm(withCoat, ctx).cards;
    const onlyTribal = plain.filter(
      (g) =>
        !notes.some(
          (n) => !n.note.includes('creature-type') && (n.name === g || n.names?.includes(g))
        )
    );
    expect(onlyTribal.length).toBeGreaterThan(3);
    const lord = syn(withCoat) - syn(minus(withCoat, 'Goblin King'));
    expect(lord).toBeGreaterThan(0.18);
    expect(lord).toBeLessThan(0.3);
    for (const g of onlyTribal) {
      const d = syn(withCoat) - syn(minus(withCoat, g));
      expect(d, g).toBeGreaterThan(0.05);
      expect(d, g).toBeLessThan(0.15);
      expect(d, g).toBeLessThan((lord * 2) / 3);
    }
  });

  it("a chooser (Herald's Horn, Kindred Discovery) adds a real amount, never more than a Goblin lord", () => {
    const lord = syn(withCoat) - syn(minus(withCoat, 'Goblin King'));
    for (const c of ["Herald's Horn", 'Kindred Discovery']) {
      const d = syn(plus(withCoat, c)) - syn(withCoat);
      expect(d, c).toBeGreaterThan(0.05);
      expect(d, c).toBeLessThan(0.2);
      expect(d, c).toBeLessThanOrEqual(lord);
    }
  });

  it('a type setter (Arcane Adaptation, Conspiracy, Xenograft) is a Goblin feeder, never a payoff', () => {
    for (const c of ['Arcane Adaptation', 'Conspiracy', 'Xenograft']) {
      const deck = plus(withCoat, c);
      const notes = synergyTerm(deck, ctx).cards.filter((n) => n.name === c);
      expect(
        notes.some((n) => n.note.startsWith('pays off')),
        c
      ).toBe(false);
      expect(feedersOf(deck, KRENKO), c).toContain(c);
    }
  });

  it('a creature that becomes the chosen type (Metallic Mimic, Adaptive Automaton) is a Goblin', () => {
    for (const c of ['Metallic Mimic', 'Adaptive Automaton', 'Roaming Throne']) {
      const deck = plus(withCoat, c);
      expect(feedersOf(deck, KRENKO), c).toContain(c);
      // It joins the tribe it chooses, not every tribe.
      expect(feedersOf(plus(deckOf(LATHRIL, FIX.lathril.cards), c), LATHRIL), c).toContain(c);
    }
  });

  it('Coat of Arms ties Banner of Kinship on synergy in the same seat (quality decides between them)', () => {
    expect(syn(withCoat)).toBeCloseTo(syn(withBanner), 9);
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

  it('reason truth rejects a chooser or a non-Goblin named as a feeder', () => {
    const claim = (name: string, note: string) =>
      reasonProblem({ name, value: 0.1, note, term: 'synergy' }, withBanner, ctx);
    expect(claim('Banner of Kinship', `feeds ${KRENKO}'s creature-type payoff`)).toMatch(
      /is no Goblin/
    );
    expect(
      claim('Goblin King', 'pays off creature-type (payoff 1 of 2), fed by Sol Ring, Goblin Lackey')
    ).toMatch(/Sol Ring is no Goblin/);
  });
});

describe('the same rule for an Elf commander', () => {
  const deck = deckOf(LATHRIL, FIX.lathril.cards);

  it("Lathril's Elves feed it; the type choosers and Gilt-Leaf Palace do not", () => {
    const fed = feedersOf(deck, LATHRIL);
    for (const c of [...CHOOSERS, 'Gilt-Leaf Palace']) expect(fed).not.toContain(c);
    expect(fed.length).toBeGreaterThanOrEqual(25);
    expect(fed.filter((n) => !isOrFinds(n, 'Elf'))).toEqual([]);
  });

  it('Gilt-Leaf Palace reveals an Elf from hand: it finds nothing', () => {
    expect(tribal(rec('Gilt-Leaf Palace')).producer).toBeUndefined();
  });

  it('bands hold in a second dense tribe: an Elf lord, a plain Elf and a chooser', () => {
    const notes = synergyTerm(deck, ctx).cards;
    const plain = plainMembers(FIX.lathril.cards, 'Elf').filter(
      (g) =>
        !notes.some(
          (n) => !n.note.includes('creature-type') && (n.name === g || n.names?.includes(g))
        )
    );
    expect(plain.length).toBeGreaterThan(3);
    const lord = syn(deck) - syn(minus(deck, 'Elvish Archdruid'));
    expect(lord).toBeGreaterThan(0.15);
    expect(lord).toBeLessThan(0.3);
    for (const g of plain) {
      const d = syn(deck) - syn(minus(deck, g));
      expect(d, g).toBeGreaterThan(0.04);
      expect(d, g).toBeLessThan(0.15);
      expect(d, g).toBeLessThan((lord * 2) / 3);
    }
    for (const c of ["Herald's Horn", 'Kindred Discovery']) {
      const d = syn(plus(deck, c)) - syn(deck);
      expect(d, c).toBeGreaterThan(0.04);
      expect(d, c).toBeLessThanOrEqual(lord);
    }
  });
});

describe('a payoff that names no tribe reads the tribe with the most members', () => {
  it('Morophon at the head of Lathril’s 99 reads Elf, and Elves feed it', () => {
    const deck = deckOf(MOROPHON, FIX.lathril.cards);
    expect(synergyTerm(deck, ctx).summary).toMatch(
      /Morophon, the Boundless pays off creature-type \(Elf, /
    );
    const fed = feedersOf(deck, MOROPHON);
    for (const c of CHOOSERS) expect(fed).not.toContain(c);
    expect(fed.filter((n) => !isOrFinds(n, 'Elf'))).toEqual([]);
  });

  // Fourteen Goblins against fourteen Elves under Morophon (a changeling, so
  // it counts for both). A tie goes to the tribe a payoff names, then to the
  // alphabet.
  const goblins = [
    'Goblin King',
    ...plainMembers(FIX.krenko.cards, 'Goblin').filter((n) => n !== 'Goblin King'),
  ].slice(0, 14);
  const elves = [...new Set(FIX.lathril.cards)]
    .filter((n) => {
      const c = rec(n);
      const t = tribal(c);
      return (
        subtypes(c).includes('Elf') &&
        !changeling(c) &&
        !(t.payoff && typalReasonType(t.payoff) === 'Elf') &&
        !t.producer
      );
    })
    .slice(0, 14);
  const tied = (elfNames: string[]) =>
    deckOf(MOROPHON, [...goblins, ...elfNames, ...Array(40).fill('Forest')]);

  it('a tie goes to the named tribe', () => {
    expect(goblins).toHaveLength(14);
    expect(elves).toHaveLength(14);
    expect(synergyTerm(tied(elves), ctx).summary).toMatch(/Morophon.*\(Goblin, /);
  });

  it('with both tribes named, the alphabet breaks the tie', () => {
    const named = [...elves.slice(0, 13), 'Elvish Archdruid'];
    expect(synergyTerm(tied(named), ctx).summary).toMatch(/Morophon.*\(Elf, /);
  });

  it('members outrank a name: fourteen plain Goblins beat two Elves under an Elf lord', () => {
    const plainGoblins = plainMembers(FIX.krenko.cards, 'Goblin').slice(0, 14);
    expect(plainGoblins).toHaveLength(14);
    const deck = deckOf(MOROPHON, [
      ...plainGoblins,
      'Elvish Archdruid',
      elves[0],
      ...Array(40).fill('Forest'),
    ]);
    expect(synergyTerm(deck, ctx).summary).toMatch(/Morophon.*\(Goblin, /);
  });

  it('reads a two-word type whole (Time Lord)', () => {
    const line = rec('The Fifth Doctor').type_line!.split(' — ')[1].toLowerCase();
    expect(creatureTypes(line)).toEqual(['Time Lord', 'Doctor']);
  });

  // The gate and the amount read one supply (members, finders, grants), so a
  // chooser's worth rises from zero with no step at the floor.
  const CHOICE = ["Herald's Horn", 'Kindred Discovery', 'Banner of Kinship', 'Path of Ancestry'];
  const GRANTS = ['Arcane Adaptation', 'Conspiracy', 'Xenograft', 'Maskwood Nexus'];
  const choosersWorth = (n: number, grants: readonly string[]) => {
    const goblins = plainMembers(FIX.krenko.cards, 'Goblin').slice(0, n);
    expect(goblins).toHaveLength(n);
    // The choosers' own creature-type value (a Goblin may pay off something
    // else a chooser happens to make).
    const deck: ObjectiveDeck = {
      commanders: BASELINE.commanders,
      cards: [...goblins, ...grants, ...CHOICE, ...Array(40).fill('Forest')].map(rec),
    };
    return synergyTerm(deck, ctx)
      .cards.filter((c) => CHOICE.includes(c.name) && c.note.startsWith('pays off creature-type'))
      .reduce((sum, c) => sum + c.value, 0);
  };

  it('without grants: choosers are worth nothing at 11 and 12 Goblins, a sliver at 13', () => {
    expect(choosersWorth(11, [])).toBeCloseTo(0, 12);
    expect(choosersWorth(12, [])).toBeCloseTo(0, 12);
    const at13 = choosersWorth(13, []);
    expect(at13).toBeGreaterThan(0);
    expect(at13).toBeLessThan(0.02);
  });

  it('with four grants: choosers rise smoothly through 11, 12 and 13 Goblins', () => {
    const v = [10, 11, 12, 13].map((n) => choosersWorth(n, GRANTS));
    for (let i = 1; i < v.length; i++) {
      expect(v[i]).toBeGreaterThanOrEqual(v[i - 1]);
      expect(v[i] - v[i - 1]).toBeLessThan(0.06);
    }
  });

  // A deck of only Goblins, a chooser and lands, under Meren.
  const fedNames = (deck: ObjectiveDeck, payer: string) =>
    synergyTerm(deck, ctx).cards.find(
      (c) => c.name === payer && c.note.startsWith('pays off creature-type')
    )?.names ?? [];
  const payoffValue = (deck: ObjectiveDeck, payer: string) =>
    synergyTerm(deck, ctx)
      .cards.filter((c) => c.name === payer && c.note.startsWith('pays off creature-type'))
      .reduce((sum, c) => sum + c.value, 0);
  const goblinDeck = (names: readonly string[]): ObjectiveDeck => ({
    commanders: BASELINE.commanders,
    cards: [...names, ...Array(40).fill('Forest')].map(rec),
  });

  it('a chooser reads the tribe only past the floor: 12 Goblins name no tribe, 13 do', () => {
    const goblins = plainMembers(FIX.krenko.cards, 'Goblin').slice(0, 13);
    expect(goblins).toHaveLength(13);
    const at = (n: number) =>
      tribalFeedProblem(
        goblinDeck([...goblins.slice(0, n), "Herald's Horn"]),
        ctx.factsOf,
        "Herald's Horn",
        []
      );
    expect(at(12)).toBe("Herald's Horn rewards no tribe of this deck");
    expect(at(13)).toBeNull();
  });

  it('below the floor, Metallic Mimic is a Goblin for the named lords, and its own payoff stays unfed', () => {
    const goblins = plainMembers(FIX.krenko.cards, 'Goblin').filter((n) => n !== 'Goblin King');
    const deck = goblinDeck(['Goblin King', ...goblins.slice(0, 7), 'Metallic Mimic']);
    expect(fedNames(deck, 'Goblin King')).toContain('Metallic Mimic');
    expect(payoffValue(deck, 'Goblin King')).toBeGreaterThan(
      payoffValue(minus(deck, 'Metallic Mimic'), 'Goblin King')
    );
    expect(payoffValue(deck, 'Metallic Mimic')).toBe(0);
  });
});

describe('two tribes in one deck', () => {
  it('a card that becomes the chosen type joins the chosen tribe only', () => {
    const goblins = plainMembers(FIX.krenko.cards, 'Goblin').slice(0, 14);
    const elves = plainMembers(FIX.lathril.cards, 'Elf').slice(0, 10);
    const deck = deckOf(MOROPHON, [
      'Goblin King',
      'Elvish Archdruid',
      'Metallic Mimic',
      ...goblins,
      ...elves,
    ]);
    expect(synergyTerm(deck, ctx).summary).toMatch(/Morophon.*\(Goblin, /);
    const fedBy = (d: ObjectiveDeck, payer: string) =>
      synergyTerm(d, ctx).cards.find(
        (c) => c.name === payer && c.note.startsWith('pays off creature-type')
      );
    expect(fedBy(deck, 'Goblin King')?.names).toContain('Metallic Mimic');
    expect(fedBy(deck, 'Elvish Archdruid')?.names).not.toContain('Metallic Mimic');
    expect(fedBy(deck, 'Elvish Archdruid')?.value).toBeCloseTo(
      fedBy(minus(deck, 'Metallic Mimic'), 'Elvish Archdruid')?.value ?? NaN,
      12
    );
  });

  it('each payoff is fed by its own tribe', () => {
    const goblins = plainMembers(FIX.krenko.cards, 'Goblin').slice(0, 10);
    const elves = plainMembers(FIX.lathril.cards, 'Elf').slice(0, 10);
    const deck = deckOf(MOROPHON, ['Goblin King', 'Elvish Archdruid', ...goblins, ...elves]);
    const notes = synergyTerm(deck, ctx).cards;
    const fedBy = (payer: string) => notes.find((c) => c.name === payer)?.names ?? [];
    expect(fedBy('Goblin King').length).toBeGreaterThanOrEqual(10);
    expect(fedBy('Goblin King').filter((n) => !isOrFinds(n, 'Goblin'))).toEqual([]);
    expect(fedBy('Elvish Archdruid').length).toBeGreaterThanOrEqual(10);
    expect(fedBy('Elvish Archdruid').filter((n) => !isOrFinds(n, 'Elf'))).toEqual([]);
  });
});

describe('no tribe, no typal value', () => {
  it("Meren's baseline keeps main's synergy value", () => {
    expect(syn(BASELINE)).toBeCloseTo(MEREN_MAIN, 9);
  });

  it('a chooser in Meren adds nothing, and two do not compound', () => {
    for (const c of [
      'Path of Ancestry',
      'Unclaimed Territory',
      'Secluded Courtyard',
      'Cavern of Souls',
      "Herald's Horn",
      'Kindred Discovery',
      'Coat of Arms',
      'Banner of Kinship',
    ])
      expect(syn(plus(BASELINE, c)), c).toBeCloseTo(MEREN_MAIN, 9);
    expect(syn(plus(BASELINE, 'Path of Ancestry', "Herald's Horn"))).toBeCloseTo(MEREN_MAIN, 9);
    expect(syn(plus(BASELINE, 'Coat of Arms', 'Kindred Discovery', 'Cavern of Souls'))).toBeCloseTo(
      MEREN_MAIN,
      9
    );
  });

  it('a lone Goblin under one Goblin lord lifts nothing worth naming', () => {
    const goblin = plainMembers(FIX.krenko.cards, 'Goblin')[0];
    const deck = plus(BASELINE, 'Goblin King', goblin);
    expect(syn(deck) - syn(minus(deck, goblin))).toBeLessThan(0.01);
    expect(syn(deck) - syn(BASELINE)).toBeLessThan(0.02);
  });

  it('a type setter (Arcane Adaptation, Conspiracy, Xenograft) adds nothing with no tribe', () => {
    for (const c of ['Arcane Adaptation', 'Conspiracy', 'Xenograft'])
      expect(syn(plus(BASELINE, c)), c).toBeCloseTo(MEREN_MAIN, 9);
  });

  it('a type setter feeds a Goblin lord as a grant', () => {
    const deck = plus(BASELINE, 'Goblin King', 'Xenograft');
    const lord = synergyTerm(deck, ctx).cards.find((c) => c.name === 'Goblin King');
    expect(lord?.names).toContain('Xenograft');
  });
});
