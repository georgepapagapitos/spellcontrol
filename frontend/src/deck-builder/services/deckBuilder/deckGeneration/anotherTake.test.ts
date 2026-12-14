// The Another take demotion rule (E1116 slice 3) on real EDHREC data: Talrand,
// Sky Summoner's page rates and combo records, from the combo-seeding fixture
// (captured from the LIVE_GEN HTTP cache, 2026-11-29).
import { describe, it, expect } from 'vitest';
import type { EDHRECCard, EDHRECCombo } from '@/deck-builder/types';
import comboFixture from '../__fixtures__/combo-seeding.fixture.json';
import krenkoFixture from '../__fixtures__/krenko-take.fixture.json';
import { baseContext, customization } from '../__fixtures__/settings-universe';
import {
  TAKE_SIZE,
  demotedCards,
  isDemoted,
  keepSeeded,
  resolveTake,
  takeCards,
  takeLast,
} from './anotherTake';
import { createState } from './state';

const talrand = comboFixture.commanders['Talrand, Sky Summoner'];
const page = talrand.page as Record<string, { inclusion: number; list: string }>;
const combos = talrand.combos as EDHRECCombo[];
const lands = new Set(Object.keys(page).filter((n) => page[n].list === 'lands'));
/** Talrand's last build: every nonland card on the fixture's page, in page order. */
const lastBuild = Object.keys(page).filter((n) => !lands.has(n));

const rule = (over: Partial<Parameters<typeof demotedCards>[0]> = {}) =>
  demotedCards({
    lastBuild,
    kept: [],
    commanders: ['Talrand, Sky Summoner'],
    inclusionOf: (n) => page[n]?.inclusion,
    landNames: lands,
    combos,
    ...over,
  });

describe('demotedCards: which of the last build a take demotes', () => {
  it('demotes the flexible picks and nothing else, lowest rate first (pinned on the real page)', () => {
    expect(rule()).toEqual([
      'Rite of Replication', // 5.09%
      "Thassa's Oracle",
      'Jace, Wielder of Mysteries',
      'Guile',
      "Irenicus's Vile Duplication",
      'Time Warp',
      'Laboratory Maniac',
      'Precognition Field',
      'Peregrine Drake',
      'Caged Sun',
      'Mindsplice Apparatus',
      'Wizard Class',
      'Narset, Parter of Veils',
      'Kindred Discovery',
      'Stormtide Leviathan',
      'Mystical Tutor', // 24.74%
    ]);
  });

  it('demotes at most TAKE_SIZE: the most flexible, off the page first, ties by name', () => {
    const offPage = Array.from({ length: TAKE_SIZE }, (_, i) => `Off Page ${100 + i}`);
    const shuffled = [...offPage].reverse();
    const got = rule({ lastBuild: [...lastBuild, ...shuffled] });
    expect(got).toHaveLength(TAKE_SIZE);
    expect(got).toEqual(offPage);
    const fewer = rule({ lastBuild: [...lastBuild, ...offPage.slice(0, 5)] });
    expect(fewer).toEqual([...offPage.slice(0, 5), ...rule().slice(0, TAKE_SIZE - 5)]);
  });

  it("demotes an earlier take's cards again, past TAKE_SIZE, unless they are kept", () => {
    const offPage = Array.from({ length: TAKE_SIZE }, (_, i) => `Off Page ${100 + i}`);
    const earlier = ['Mystical Tutor', 'Snap', 'Isochron Scepter', 'Old Pick'];
    const got = rule({ lastBuild: [...lastBuild, ...offPage], earlier });
    // The take's own TAKE_SIZE, then the earlier ones still flexible: Snap is a
    // staple and Isochron Scepter part of a whole combo, so both stay.
    expect(got).toEqual([...offPage, 'Mystical Tutor', 'Old Pick']);
  });

  it('never demotes a staple of this page (40% and up)', () => {
    const staples = lastBuild.filter((n) => page[n].inclusion >= 40);
    expect(staples).toEqual(['Frantic Search', 'High Tide', 'Snap', 'Sol Ring']);
    for (const n of staples) expect(rule()).not.toContain(n);
  });

  it('keeps every piece of a combo the last build held whole', () => {
    // Hullbreaker Horror + Sol Ring, Dramatic Reversal + Isochron Scepter,
    // High Tide + Archaeomancer + Snap, Primal Amulet + Hidden Strings + Narset's Reversal.
    for (const n of [
      'Hullbreaker Horror',
      'Dramatic Reversal',
      'Isochron Scepter',
      "Narset's Reversal",
      'Archaeomancer',
      'Primal Amulet',
      'Hidden Strings',
    ])
      expect(rule()).not.toContain(n);
  });

  it('demotes a combo piece whose partner the last build did not hold', () => {
    const noSolRing = lastBuild.filter((n) => n !== 'Sol Ring');
    expect(rule({ lastBuild: noSolRing })).toContain('Hullbreaker Horror');
  });

  it('counts the commander as held when a combo names it', () => {
    const withCommander: EDHRECCombo = {
      ...combos[0],
      cards: [
        { name: 'Talrand, Sky Summoner', id: 'talrand' },
        { name: 'Guile', id: 'guile' },
      ],
    };
    expect(rule({ combos: [withCommander] })).not.toContain('Guile');
    expect(rule({ combos: [withCommander], commanders: [] })).toContain('Guile');
  });

  it('never demotes a locked, build-around or must-include card', () => {
    const kept = ['Guile', 'Mystical Tutor', 'Time Warp'];
    const out = rule({ kept });
    for (const n of kept) expect(out).not.toContain(n);
    expect(out).toHaveLength(rule().length - kept.length);
  });

  it('never demotes a land, and reads a card off the page as under the bar', () => {
    const out = rule({ lastBuild: [...lastBuild, 'Riptide Laboratory', 'Off Page Card'] });
    expect(out).not.toContain('Riptide Laboratory');
    expect(out).toContain('Off Page Card');
  });

  it('matches a two-faced card by its front face', () => {
    const out = rule({
      lastBuild: ['Guile', 'Delver of Secrets // Insectile Aberration'],
      kept: ['Delver of Secrets'],
    });
    expect(out).toEqual(['Guile']);
  });

  it('is empty with no last build, and the same for the same inputs', () => {
    expect(rule({ lastBuild: [] })).toEqual([]);
    expect(rule()).toEqual(rule());
  });
});

describe('the take in a generation', () => {
  const state = (tempDemotedCards?: string[], earlier?: string[][]) => {
    const s = createState({
      ...baseContext(),
      customization: customization({
        tempDemotedCards,
        tempEarlierTakes: earlier && { settings: 'same', takes: earlier },
      }),
    });
    const row = (n: string): EDHRECCard => ({
      name: n,
      sanitized: n,
      primary_type: 'Creature',
      inclusion: page[n]?.inclusion ?? 0,
      num_decks: 1,
    });
    const nonland = lastBuild.map(row);
    s.edhrecData = {
      themes: [],
      stats: {} as never,
      similarCommanders: [],
      cardlists: {
        creatures: nonland,
        instants: [],
        sorceries: [],
        artifacts: [],
        enchantments: [],
        planeswalkers: [],
        lands: [...lands].map(row),
        allNonLand: nonland,
      },
    };
    s.combos = combos;
    return { s, nonland };
  };

  it('does nothing with no take: no demotion, no reorder, no ban', () => {
    const { s, nonland } = state();
    resolveTake(s);
    expect(s.takeDemoted.size).toBe(0);
    expect([...nonland].sort(takeLast(s))).toEqual(nonland);
    expect(s.bannedCards.size).toBe(0);
  });

  it('demotes without banning, and orders demoted cards last, each group in its own order', () => {
    const { s, nonland } = state(lastBuild);
    resolveTake(s);
    expect(s.bannedCards.size).toBe(0);
    const sorted = [...nonland].sort(takeLast(s)).map((c) => c.name);
    const demoted = rule();
    const kept = lastBuild.filter((n) => !demoted.includes(n));
    expect(sorted).toEqual([...kept, ...lastBuild.filter((n) => demoted.includes(n))]);
  });

  it("tries an earlier take's cards last too, and records only its own", () => {
    const { s } = state(['Guile'], [['Mystical Tutor'], ['Snap']]);
    resolveTake(s);
    expect(s.takeOwn).toEqual(['Guile']);
    expect(isDemoted(s, 'Guile')).toBe(true);
    expect(isDemoted(s, 'Mystical Tutor')).toBe(true);
    expect(isDemoted(s, 'Snap')).toBe(false); // a staple of this page
  });

  it('resolves nothing before the page is loaded', () => {
    const { s } = state(lastBuild);
    s.edhrecData = null;
    resolveTake(s);
    expect(s.takeDemoted.size).toBe(0);
  });

  it('keeps a must-include out of the demotion', () => {
    const { s } = state(lastBuild);
    s.mustIncludeNames.push('Guile');
    resolveTake(s);
    expect(isDemoted(s, 'Guile')).toBe(false);
    expect(isDemoted(s, 'Laboratory Maniac')).toBe(true);
  });

  it("a seeded combo's pieces leave the demotion", () => {
    const { s } = state(lastBuild);
    resolveTake(s);
    expect(isDemoted(s, "Thassa's Oracle")).toBe(true);
    keepSeeded(s, ["Thassa's Oracle", 'Mystical Tutor']);
    expect(isDemoted(s, "Thassa's Oracle")).toBe(false);
    expect(isDemoted(s, 'Mystical Tutor')).toBe(false);
    expect(isDemoted(s, 'Laboratory Maniac')).toBe(true);
  });
});

// Krenko, Mob Boss on the real page (a default-settings local-stack run, review of
// #3315): its takes demoted 17, 17 and 14 cards, not TAKE_SIZE. The rule is right:
// 39 of the 64 picks are staples on this page, and 8 of the other 25 are pieces
// of the 24 page combos the build held whole.
describe('Another take on the real Krenko page', () => {
  // Trimmed to the last build's rates and the 24 combos it held whole: no page
  // land is in the nonland build, and a combo it did not hold whole keeps nothing.
  const krenko = krenkoFixture as {
    inclusion: Record<string, number>;
    combos: string[][];
    lastBuild: string[];
    firstTake: string[];
  };
  const input = {
    lastBuild: krenko.lastBuild,
    kept: [],
    commanders: ['Krenko, Mob Boss'],
    inclusionOf: (n: string) => krenko.inclusion[n],
    landNames: new Set<string>(),
    combos: krenko.combos.map((cards) => ({ cards: cards.map((name) => ({ name })) })) as never,
  };

  it('has 17 eligible picks: the 25 under the bar less 8 whole-combo pieces', () => {
    const under = krenko.lastBuild.filter((n) => (krenko.inclusion[n] ?? 0) < 40);
    expect(krenko.lastBuild).toHaveLength(64);
    expect(under).toHaveLength(25);
    const own = takeCards(input).own;
    expect(own).toHaveLength(17);
    expect(new Set(own)).toEqual(new Set(krenko.firstTake));
    expect(krenko.combos).toHaveLength(24);
    expect(under.filter((n) => !own.includes(n)).sort()).toEqual([
      'Aggravated Assault',
      "Ashnod's Altar",
      'Goblin Sharpshooter',
      'Kiki-Jiki, Mirror Breaker',
      'Phyrexian Altar',
      'Staff of Domination',
      'Thornbite Staff',
      'Thousand-Year Elixir',
    ]);
  });
});
