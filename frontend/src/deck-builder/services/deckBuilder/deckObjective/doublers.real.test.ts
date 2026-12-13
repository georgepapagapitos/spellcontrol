// @vitest-environment node
//
// E1139: trigger doublers ("that ability triggers an additional time") are
// fed by the deck's own triggered abilities, on real decks (the tribal gate's
// Isshin, Two Heavens as One and Yuriko, the Tiger's Shadow finals) and real
// oracle records (doublers.fixture.json, from the offline oracle bundle). On
// main a doubler earned nothing: Isshin, Teysa Karlov and Delney carried no
// fact at all, Panharmonicon was an 'etb' payoff fed only by blink cards, and
// Roaming Throne was worth only its type choice. These pin the weights, the
// scopes and the wordings the reader maps or deliberately leaves at 0.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { BASELINE, merenCtx } from './__fixtures__/objectiveFixture';
import { reasonProblem } from './reasonCheck';
import { synergyTerm } from './terms/synergy';
import {
  DOUBLER_FLOOR,
  doublerFeedProblem,
  parseDoubler,
  readDoublers,
  triggerConditions,
} from './terms/doublers';
import { readTribes, TRIBE_FLOOR } from './terms/tribal';
import type { ObjectiveDeck } from './types';

const here = dirname(fileURLToPath(import.meta.url));
const FIX = JSON.parse(
  readFileSync(resolve(here, '__fixtures__', 'doublers.fixture.json'), 'utf8')
) as {
  isshin: { commander: string; cards: string[] };
  yuriko: { commander: string; cards: string[] };
  doublers: string[];
  unmapped: Record<string, string>;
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
const plus = (deck: ObjectiveDeck, ...names: string[]): ObjectiveDeck => ({
  commanders: deck.commanders,
  cards: [...deck.cards, ...names.map(rec)],
});
const minus = (deck: ObjectiveDeck, name: string): ObjectiveDeck => {
  const i = deck.cards.findIndex((c) => c.name === name);
  if (i < 0) throw new Error(`${name} is not in the deck`);
  return { commanders: deck.commanders, cards: deck.cards.filter((_, j) => j !== i) };
};
const replaced = (deck: ObjectiveDeck, names: ReadonlySet<string>, by: string): ObjectiveDeck => ({
  commanders: deck.commanders,
  cards: deck.cards.map((c) => (names.has(c.name) ? rec(by) : c)),
});

const ISSHIN = 'Isshin, Two Heavens as One';
const YURIKO = "Yuriko, the Tiger's Shadow";
const THRONE = 'Roaming Throne';
const ctx = merenCtx();
const syn = (deck: ObjectiveDeck) => synergyTerm(deck, ctx).value;
const notes = (deck: ObjectiveDeck, name: string) =>
  synergyTerm(deck, ctx).cards.filter((c) => c.name === name);
const doublerValue = (deck: ObjectiveDeck, name: string) =>
  notes(deck, name)
    .filter((c) => c.note.startsWith('doubles '))
    .reduce((s, c) => s + c.value, 0);
const commanderShare = (deck: ObjectiveDeck, cmd: string) =>
  synergyTerm(deck, ctx)
    .cards.filter((c) => c.note === `feeds ${cmd}'s doubled triggers`)
    .reduce((s, c) => s + c.value, 0);
const feedersOf = (deck: ObjectiveDeck, name: string) => {
  const all = [...deck.commanders, ...deck.cards];
  return readDoublers(all, new Set(deck.commanders.map((c) => c.name)), ctx.factsOf).feed(name);
};
const frontText = (c: ScryfallCard) => c.card_faces?.[0]?.oracle_text ?? c.oracle_text ?? '';
const lands = (n: number, land = 'Mountain') => Array<string>(n).fill(land);

const isshinDeck = deckOf(ISSHIN, FIX.isshin.cards);
const yurikoDeck = deckOf(YURIKO, FIX.yuriko.cards);

describe('the wordings the reader maps, and the ones it leaves at 0', () => {
  it('maps 25 of the 34 real "triggers an additional time" cards; the other 9 are listed with why', () => {
    expect(FIX.doublers).toHaveLength(34);
    const mapped = FIX.doublers.filter((n) => parseDoubler(frontText(rec(n))));
    const not = FIX.doublers.filter((n) => !mapped.includes(n));
    expect(not.sort()).toEqual(Object.keys(FIX.unmapped).sort());
    expect(mapped).toHaveLength(25);
  });

  it('reads event, scope and the source form', () => {
    const label = (n: string) => parseDoubler(frontText(rec(n)))?.doubler.label;
    expect(label(ISSHIN)).toBe('creature attack triggers');
    expect(label('Panharmonicon')).toBe('artifact or creature enters triggers');
    expect(label('Ancient Greenwarden')).toBe('land enters triggers');
    expect(label('Naban, Dean of Iteration')).toBe('Wizard you control enters triggers');
    expect(label('Wulfgar of Icewind Dale')).toBe('creature you control attack triggers');
    expect(label('Veyran, Voice of Duality')).toBe('instant or sorcery cast or copy triggers');
    expect(label('Teysa Karlov')).toBe('creature dies triggers');
    expect(label('Felix Five-Boots')).toBe('creature you control combat damage triggers');
    expect(label('Splinter, Radical Rat')).toBe('triggers of each Ninja creature');
    expect(label(THRONE)).toBe('triggers of each creature of the chosen type');
    expect(label('Harmonic Prodigy')).toBe('triggers of each Shaman or Wizard');
    expect(label('Delney, Streetwise Lookout')).toBe(
      'triggers of each creature with power 2 or less'
    );
    expect(label('Annie Joins Up')).toBe('triggers of each legendary creature');
  });

  it('an unmapped wording scores 0 in the 99 and at the head of the deck', () => {
    for (const n of Object.keys(FIX.unmapped)) {
      const deck = plus(isshinDeck, n);
      expect(doublerValue(deck, n), n).toBe(0);
      const head = deckOf(n, FIX.isshin.cards);
      expect(commanderShare(head, n), n).toBe(0);
      expect(synergyTerm(head, ctx).summary, n).not.toMatch(/ doubles /);
    }
  });
});

describe('Isshin: an attack doubler at the head of the deck', () => {
  const fed = feedersOf(isshinDeck, ISSHIN);
  const attackers = new Set(fed.feeders.map((f) => f.name));

  it('is fed by the deck’s attack triggers, each named', () => {
    expect(fed.supply).toBeGreaterThan(20);
    expect(synergyTerm(isshinDeck, ctx).summary).toMatch(
      /Isshin, Two Heavens as One doubles creature attack triggers \(\d+(\.\d+)? supply\)/
    );
    for (const n of attackers) {
      const facts = ctx.factsOf(rec(n));
      expect(
        facts.abilities.some((a) => a.face === 0 && a.trigger?.event === 'attacks'),
        n
      ).toBe(true);
    }
  });

  it('its line rises with the attack-trigger count, and is 0 at DOUBLER_FLOOR or fewer', () => {
    const list = [...attackers];
    const keep = (n: number) => replaced(isshinDeck, new Set(list.slice(n)), 'Mountain');
    const share = (n: number) => commanderShare(keep(n), ISSHIN);
    const v = [2, 4, 8, 14, list.length].map(share);
    expect(v[0]).toBe(0);
    expect(v[1]).toBe(0);
    for (let i = 2; i < v.length; i++) expect(v[i]).toBeGreaterThan(v[i - 1]);
    expect(v[v.length - 1]).toBeGreaterThan(1);
    expect(v[v.length - 1]).toBeLessThan(2);
  });

  it('at the head of the deck: 2 × softSat(supply − 4, 12), shared among the cards it doubles', () => {
    const x = fed.supply - 4;
    expect(commanderShare(isshinDeck, ISSHIN)).toBeCloseTo((2 * x * x) / (x * x + 144), 12);
  });

  it('every attack-trigger card has a positive remove marginal in this deck', () => {
    for (const n of attackers) {
      if (n === 'Windcrag Siege') continue; // a doubler itself, pinned below
      expect(syn(isshinDeck) - syn(minus(isshinDeck, n)), n).toBeGreaterThan(0.01);
    }
  });

  it('the commander is the first doubler of its ladder: Windcrag Siege counts half', () => {
    const own = doublerValue(isshinDeck, 'Windcrag Siege');
    // The same 99 under a commander with no attack trigger and no doubler.
    const alone = doublerValue(
      deckOf('Baral, Chief of Compliance', FIX.isshin.cards),
      'Windcrag Siege'
    );
    expect(alone).toBeGreaterThan(0);
    expect(own).toBeCloseTo(alone * 0.5, 12);
  });

  it('every doubler note it writes passes reason truth, and a false feeder is refused', () => {
    const written = synergyTerm(isshinDeck, ctx).cards.filter(
      (c) => c.note.startsWith('doubles ') || c.note.endsWith('doubled triggers')
    );
    expect(written.length).toBeGreaterThan(20);
    for (const n of written)
      expect(reasonProblem({ ...n, term: 'synergy' }, isshinDeck, ctx), n.note).toBeNull();
    expect(
      reasonProblem(
        {
          name: 'Sol Ring',
          value: 0.1,
          note: `feeds ${ISSHIN}'s doubled triggers`,
          term: 'synergy',
        },
        plus(isshinDeck, 'Sol Ring'),
        ctx
      )
    ).toMatch(/Sol Ring has no trigger/);
  });

  it('reason truth refuses "feeds X\'s doubled triggers" when X is a doubler in the 99, not the commander', () => {
    const attacker = feedersOf(isshinDeck, 'Windcrag Siege').feeders[0].name;
    expect(
      reasonProblem(
        {
          name: attacker,
          value: 0.1,
          note: "feeds Windcrag Siege's doubled triggers",
          term: 'synergy',
        },
        isshinDeck,
        ctx
      )
    ).toMatch(/Windcrag Siege is not the commander/);
  });
});

describe('the chosen type: Roaming Throne in a Ninja deck', () => {
  const withThrone = plus(yurikoDeck, THRONE);
  const ninjas = [...new Set(FIX.yuriko.cards)].filter((n) =>
    /\bNinja\b/.test(rec(n).type_line ?? '')
  );

  it('past the tribe floor it doubles the Ninjas’ triggers', () => {
    expect(ninjas.length).toBeGreaterThan(TRIBE_FLOOR);
    expect(doublerValue(withThrone, THRONE)).toBeGreaterThan(0.2);
    const n = notes(withThrone, THRONE).find((c) => c.note.startsWith('doubles '));
    expect(n?.names).toContain(YURIKO);
    for (const f of n?.names ?? []) expect(/\bNinja\b/.test(rec(f).type_line ?? ''), f).toBe(true);
    expect(reasonProblem({ ...n!, term: 'synergy' }, withThrone, ctx)).toBeNull();
  });

  it('it never opens its own gate: 12 Ninjas and Throne stay unfed, 13 Ninjas feed it', () => {
    // Yuriko and k Ninjas from its 99, with Throne and Islands.
    const deck = (k: number) =>
      deckOf(YURIKO, [...ninjas.slice(0, k), THRONE, ...lands(40, 'Island')]);
    const members = (d: ObjectiveDeck) =>
      [...d.commanders, ...d.cards].filter((c) => /\bNinja\b/.test(c.type_line ?? '')).length;
    expect(members(deck(11))).toBe(TRIBE_FLOOR);
    // Counting Throne as a Ninja, the tribe would be past the floor.
    expect(readTribes([...deck(11).commanders, ...deck(11).cards], ctx.factsOf).dominant).toBe(
      'Ninja'
    );
    expect(doublerValue(deck(11), THRONE)).toBe(0);
    expect(doublerFeedProblem(deck(11), ctx.factsOf, THRONE, [])).toMatch(/no chosen tribe/);
    expect(members(deck(12))).toBe(TRIBE_FLOOR + 1);
    expect(doublerValue(deck(12), THRONE)).toBeGreaterThan(0);
  });

  it('keeps its membership: Throne still feeds Yuriko as a Ninja, and is no type chooser', () => {
    expect(
      notes(withThrone, THRONE).some((c) => c.note === `feeds ${YURIKO}'s creature-type payoff`)
    ).toBe(true);
    expect(notes(withThrone, THRONE).some((c) => c.note.startsWith('pays off'))).toBe(false);
  });

  it('a named type reads the same Ninjas with no floor (Splinter)', () => {
    expect(
      doublerValue(plus(yurikoDeck, 'Splinter, Radical Rat'), 'Splinter, Radical Rat')
    ).toBeGreaterThan(0.2);
  });
});

describe('enters doublers: the floor and the object scope', () => {
  const ETB = [
    'Mulldrifter',
    'Cloudblazer',
    'Wall of Omens',
    'Elvish Visionary',
    'Coiling Oracle',
    "Man-o'-War",
    'Ravenous Chupacabra',
    'Snapcaster Mage',
    'Thraben Inspector',
    'Spellseeker',
  ];
  const deckWith = (names: readonly string[]) =>
    deckOf('Sol Ring', [...names, 'Panharmonicon', ...lands(40, 'Island')]);

  it('exactly 0 at four triggers, positive at twelve', () => {
    // Two that repeat (1 each) and four self enters triggers (0.5 each): 4.
    const four = deckWith(['Impact Tremors', 'Soul Warden', ...ETB.slice(0, 4)]);
    expect(feedersOf(four, 'Panharmonicon').supply).toBe(DOUBLER_FLOOR);
    expect(doublerValue(four, 'Panharmonicon')).toBe(0);
    const twelve = deckWith(['Impact Tremors', 'Soul Warden', ...ETB]);
    expect(feedersOf(twelve, 'Panharmonicon').feeders).toHaveLength(12);
    expect(doublerValue(twelve, 'Panharmonicon')).toBeGreaterThan(0);
  });

  it('in the 99: 0.5 × softSat(supply − 4, 8), half its value at twelve', () => {
    const deck = deckWith(['Impact Tremors', 'Soul Warden', ...ETB]);
    const s = feedersOf(deck, 'Panharmonicon').supply;
    const x = s - 4;
    expect(doublerValue(deck, 'Panharmonicon')).toBeCloseTo((0.5 * x * x) / (x * x + 64), 12);
  });

  it("reads only a permanent's own triggers: not a spell's delayed trigger (Rite of Harmony)", () => {
    const f = feedersOf(deckWith(['Rite of Harmony', ...ETB]), 'Panharmonicon').feeders;
    expect(f.map((x) => x.name)).not.toContain('Rite of Harmony');
    expect(
      ctx.factsOf(rec('Rite of Harmony')).abilities.some((a) => a.trigger?.event === 'enters')
    ).toBe(true);
  });

  it('a one-shot enters trigger feeds half of one that repeats', () => {
    const f = feedersOf(deckWith(['Impact Tremors', ...ETB]), 'Panharmonicon').feeders;
    expect(f.find((x) => x.name === 'Impact Tremors')?.w).toBe(1);
    expect(f.find((x) => x.name === 'Mulldrifter')?.w).toBe(0.5);
  });

  it('is not also an etb payoff: the doubler sentence is read once', () => {
    const deck = deckWith(['Impact Tremors', 'Soul Warden', ...ETB]);
    expect(notes(deck, 'Panharmonicon').some((c) => c.note.startsWith('pays off etb'))).toBe(false);
    expect(ctx.factsOf(rec('Panharmonicon')).payoffs.some((p) => p.r === 'etb')).toBe(true);
  });

  const LANDFALL = [
    'Lotus Cobra',
    'Tireless Provisioner',
    'Avenger of Zendikar',
    'Rampaging Baloths',
    'Omnath, Locus of Rage',
    'Felidar Retreat',
  ];

  it('a land-entering doubler ignores creature enters triggers', () => {
    const creatures = deckOf('Sol Ring', [
      'Impact Tremors',
      'Soul Warden',
      ...ETB,
      'Ancient Greenwarden',
      ...lands(40, 'Forest'),
    ]);
    expect(feedersOf(creatures, 'Ancient Greenwarden').feeders).toEqual([]);
    const landfall = plus(creatures, ...LANDFALL);
    const fed = feedersOf(landfall, 'Ancient Greenwarden').feeders.map((f) => f.name);
    expect(fed.sort()).toEqual([...LANDFALL].sort());
    expect(doublerValue(landfall, 'Ancient Greenwarden')).toBeGreaterThan(0);
  });

  it('a Wizard-scoped doubler ignores non-Wizards (Naban by enters, Harmonic Prodigy by source)', () => {
    const deck = deckOf('Sol Ring', [
      ...ETB,
      'Impact Tremors',
      'Soul Warden',
      'Archmage Emeritus',
      'Talrand, Sky Summoner',
      'Murmuring Mystic',
      'Young Pyromancer',
      'Baral, Chief of Compliance',
      'Naban, Dean of Iteration',
      'Harmonic Prodigy',
      ...lands(30, 'Island'),
    ]);
    const naban = feedersOf(deck, 'Naban, Dean of Iteration').feeders.map((f) => f.name);
    // Impact Tremors and Soul Warden see a creature enter, not a Wizard: unread.
    expect(naban.sort()).toEqual(['Snapcaster Mage', 'Spellseeker']);
    const prodigy = feedersOf(deck, 'Harmonic Prodigy').feeders.map((f) => f.name);
    expect(prodigy.length).toBeGreaterThanOrEqual(5);
    for (const n of prodigy)
      expect(/\b(?:Wizard|Shaman)\b/.test(rec(n).type_line ?? ''), n).toBe(true);
    expect(prodigy).not.toContain('Mulldrifter');
    // Its Wizard reward is the doubler sentence: not a creature-type payoff too.
    expect(notes(deck, 'Harmonic Prodigy').some((c) => c.note.includes('creature-type'))).toBe(
      false
    );
  });
});

describe('death doublers in Meren', () => {
  const MEREN = 'Meren of Clan Nel Toth';
  const teysa = {
    commanders: BASELINE.commanders,
    cards: [...BASELINE.cards, rec('Teysa Karlov')],
  };

  it('Teysa Karlov reads the dies triggers of the other cards, Meren’s twice', () => {
    const { feeders } = readDoublers(
      [...teysa.commanders, ...teysa.cards],
      new Set([MEREN]),
      ctx.factsOf
    ).feed('Teysa Karlov');
    expect(feeders.length).toBeGreaterThan(DOUBLER_FLOOR);
    expect(feeders.find((f) => f.name === MEREN)?.w).toBe(2);
    for (const f of feeders) {
      const c = [...teysa.commanders, ...teysa.cards].find((x) => x.name === f.name)!;
      expect(
        ctx.factsOf(c).abilities.some((a) => a.face === 0 && a.trigger?.event === 'dies'),
        f.name
      ).toBe(true);
    }
    expect(doublerValue(teysa, 'Teysa Karlov')).toBeGreaterThan(0);
  });

  it("an opponent's creature dying feeds a doubler that names no controller", () => {
    const deck = plus(teysa, 'Malakir Cullblade');
    const fed = readDoublers([...deck.commanders, ...deck.cards], new Set([MEREN]), ctx.factsOf)
      .feed('Teysa Karlov')
      .feeders.map((f) => f.name);
    expect(
      ctx
        .factsOf(rec('Malakir Cullblade'))
        .abilities.some((a) => a.trigger?.event === 'dies' && a.trigger.who === 'opp')
    ).toBe(true);
    expect(fed).toContain('Malakir Cullblade');
  });

  it("a trigger that works from the graveyard is no permanent's: it feeds no dies, enters or landfall doubler", () => {
    const gy = ['Bridge from Below', 'Prized Amalgam', 'Bloodghast'];
    for (const n of gy)
      expect(
        ctx.factsOf(rec(n)).abilities.some((a) => a.face === 0 && a.trigger),
        n
      ).toBe(true);
    const deck = deckOf('Sol Ring', [
      ...gy,
      'Teysa Karlov',
      'Panharmonicon',
      'Ancient Greenwarden',
      'Soul Warden',
      'Lotus Cobra',
      ...lands(30, 'Swamp'),
    ]);
    const fed = (d: string) => feedersOf(deck, d).feeders.map((f) => f.name);
    for (const d of ['Teysa Karlov', 'Panharmonicon', 'Ancient Greenwarden'])
      for (const n of gy) expect(fed(d), `${n} feeds ${d}`).not.toContain(n);
    // The battlefield triggers beside them still feed.
    expect(fed('Panharmonicon')).toContain('Soul Warden');
    expect(fed('Ancient Greenwarden')).toContain('Lotus Cobra');
  });

  it('a battlefield trigger whose effect or token text names the graveyard still feeds a dies doubler', () => {
    // The zone is read off the condition: "exile this from your graveyard"
    // (Skyfisher Spider) and a token's quoted ability (Rekindling Phoenix,
    // Ozox) are effects; an Aura's "when enchanted creature dies, return this
    // from your graveyard" triggers while it is on the battlefield.
    const BF = [
      'Rekindling Phoenix',
      'Deathpact Angel',
      'Ozox, the Clattering King',
      'Skyfisher Spider',
      'Lucius the Eternal',
      'Screams from Within',
      'Reins of the Vinesteed',
      'Bartered Cow',
    ];
    const deck = deckOf('Sol Ring', [...BF, 'Teysa Karlov', ...lands(30, 'Swamp')]);
    expect(
      feedersOf(deck, 'Teysa Karlov')
        .feeders.map((f) => f.name)
        .sort()
    ).toEqual([...BF].sort());
  });

  it('reads the zone off the condition: graveyard-or-battlefield stays, from-anywhere goes, cast-or-cycle is a cast of this', () => {
    const off = (n: string) => triggerConditions(rec(n)).map((c) => c.off);
    expect(off('Firemane Angel')).toEqual([false]);
    expect(off('Kozilek, Butcher of Truth')).toEqual([false, true]);
    expect(off('Bartered Cow')).toEqual([false]);
    // A granted ability in quotes is not the trigger's condition: Cosima's
    // upkeep trigger works on the battlefield.
    expect(off('Cosima, God of the Voyage // The Omenkeel')).toEqual([false]);
    expect(off('Bridge from Below')).toEqual([true, true]);
    expect(triggerConditions(rec('Warped Tusker')).map((c) => [c.off, c.castSelf])).toEqual([
      [false, true],
    ]);
  });

  it("reads front faces only: a back face's trigger feeds nothing", () => {
    // Enduring Angel's attack trigger is on its back face (Angelic Enforcer).
    const angel = 'Enduring Angel // Angelic Enforcer';
    expect(
      ctx.factsOf(rec(angel)).abilities.some((a) => a.face === 1 && a.trigger?.event === 'attacks')
    ).toBe(true);
    expect(feedersOf(plus(isshinDeck, angel), ISSHIN).feeders.map((f) => f.name)).not.toContain(
      angel
    );
  });

  it('a second doubler of the same event and scope is worth half', () => {
    const one = {
      commanders: BASELINE.commanders,
      cards: [...BASELINE.cards, rec('Drivnod, Carnage Dominus')],
    };
    const two = plus(one, 'Teysa Karlov');
    const alone = doublerValue(one, 'Drivnod, Carnage Dominus');
    expect(alone).toBeGreaterThan(0);
    const pair = [doublerValue(two, 'Drivnod, Carnage Dominus'), doublerValue(two, 'Teysa Karlov')];
    expect(Math.max(...pair)).toBeCloseTo(alone, 12);
    expect(Math.min(...pair)).toBeCloseTo(alone * 0.5, 12);
  });
});

describe('who and what a trigger is about', () => {
  it('a "you control" attack doubler reads only your attackers; one that names no controller reads any', () => {
    const deck = deckOf('Sol Ring', [
      'Kazuul, Tyrant of the Cliffs',
      'Hissing Miasma',
      'Aurelia, the Warleader',
      'Gahiji, Honored One',
      'Wulfgar of Icewind Dale',
      'Isshin, Two Heavens as One',
      ...lands(30),
    ]);
    const fed = (d: string) => feedersOf(deck, d).feeders.map((f) => f.name);
    // An attack on you (Kazuul: an opponent's creature; Miasma: "attacks
    // you") is no attack of yours; "another creature attacks" (Gahiji) is
    // any creature's, yours included.
    expect(fed('Wulfgar of Icewind Dale').sort()).toEqual(
      ['Aurelia, the Warleader', 'Gahiji, Honored One'].sort()
    );
    expect(fed(ISSHIN).sort()).toEqual(
      [
        'Aurelia, the Warleader',
        'Gahiji, Honored One',
        'Hissing Miasma',
        'Kazuul, Tyrant of the Cliffs',
      ].sort()
    );
  });

  it('"when you cast this spell" feeds a scope that says spell, never a legendary-creature one', () => {
    const deck = deckOf('Sol Ring', [
      'Kozilek, the Great Distortion',
      'Annie Joins Up',
      'Echoes of Eternity',
      ...lands(30, 'Island'),
    ]);
    expect(
      ctx
        .factsOf(rec('Kozilek, the Great Distortion'))
        .abilities.some((a) => a.trigger?.event === 'cast' && a.trigger.object === 'self')
    ).toBe(true);
    expect(feedersOf(deck, 'Annie Joins Up').feeders).toEqual([]);
    expect(feedersOf(deck, 'Echoes of Eternity').feeders.map((f) => f.name)).toEqual([
      'Kozilek, the Great Distortion',
    ]);
  });

  it('a power bound reads the power: 2 or less feeds, 3 or more does not', () => {
    const low = ['Mulldrifter', 'Snapcaster Mage', 'Ravenous Chupacabra', 'Lotus Cobra'];
    const high = ['Avenger of Zendikar', 'Rampaging Baloths', 'Omnath, Locus of Rage'];
    for (const n of [...low, ...high]) expect(rec(n).power, n).toBeDefined();
    const deck = deckOf('Sol Ring', [
      ...low,
      ...high,
      'Delney, Streetwise Lookout',
      ...lands(30, 'Forest'),
    ]);
    expect(
      feedersOf(deck, 'Delney, Streetwise Lookout')
        .feeders.map((f) => f.name)
        .sort()
    ).toEqual([...low].sort());
  });

  it('casting or copying an instant or sorcery: your cast triggers feed it, at the head of the deck too', () => {
    const CAST = [
      'Archmage Emeritus',
      'Talrand, Sky Summoner',
      'Murmuring Mystic',
      'Young Pyromancer',
    ];
    // Any spell, a noncreature spell, or any player's instant or sorcery.
    const ANY = ['Monastery Mentor', 'Eye of the Storm'];
    // A creature-type spell (an Elf, a Druid), a creature spell, cast-or-cycle this.
    const NARROW = [
      'Lys Alana Huntmaster',
      'Gilt-Leaf Archdruid',
      'Beast Whisperer',
      'Warped Tusker',
    ];
    expect(
      ctx
        .factsOf(rec('Beast Whisperer'))
        .abilities.some((a) => a.trigger?.event === 'cast' && a.trigger.object === 'spell:creature')
    ).toBe(true);
    const deck = deckOf('Sol Ring', [
      ...CAST,
      ...ANY,
      ...NARROW,
      'Mulldrifter',
      'Rhystic Study',
      'Veyran, Voice of Duality',
      ...lands(30, 'Island'),
    ]);
    // Rhystic Study triggers on an opponent's spell.
    expect(
      feedersOf(deck, 'Veyran, Voice of Duality')
        .feeders.map((f) => f.name)
        .sort()
    ).toEqual([...CAST, ...ANY].sort());
    const head = deckOf('Veyran, Voice of Duality', [...CAST, ...CAST, ...lands(30, 'Island')]);
    expect(commanderShare(head, 'Veyran, Voice of Duality')).toBeGreaterThan(0);
  });
});

describe('no doubler, no change', () => {
  // Values on main at aa9bb067b, read with the same fixtures: a deck with no
  // doubler and a commander that is not one scores bit for bit as before.
  const MEREN_MAIN = 4.3306196609283;
  it("Meren's baseline, Yuriko's final and Isshin's 99 under Aurelia keep main's value exactly", () => {
    expect(syn(BASELINE)).toBe(MEREN_MAIN);
    expect(syn(yurikoDeck)).toBe(2.7578073763831665);
    const aurelia = deckOf(
      'Aurelia, the Warleader',
      FIX.isshin.cards.filter((n) => n !== 'Windcrag Siege')
    );
    expect(syn(aurelia)).toBe(1.6536744237324026);
  });
});
