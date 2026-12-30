// Each rule behind the Power tab's counts, on real oracle text (the cards a
// review found miscounted, and their neighbors).
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import raw from '@/test-fixtures/card-jobs.json';
import {
  answersOf,
  drawsCards,
  getsCardsBack,
  makesMana,
  mightAnswer,
  mightDenyLands,
  protectsYours,
  removesOne,
  searchesLibrary,
  takesExtraTurn,
  wipesBoard,
} from './card-jobs';

type Name = keyof typeof raw;
const card = (name: Name) => raw[name] as unknown as ScryfallCard;
const all = (names: Name[], rule: (c: ScryfallCard) => boolean) =>
  names.filter((n) => rule(card(n)));

describe('card draw and tutors', () => {
  const searchers: Name[] = [
    'Goblin Recruiter',
    'Finale of Devastation',
    'Enlightened Tutor',
    'Chord of Calling',
    'Crop Rotation',
    "Green Sun's Zenith",
    'Worldly Tutor',
    'Neoform',
    'Scapeshift',
    'Demonic Consultation',
    'Tainted Pact',
  ];

  it('counts no searcher as card draw, and every one as a tutor', () => {
    expect(all(searchers, drawsCards)).toEqual([]);
    expect(all(searchers, searchesLibrary)).toEqual(searchers);
  });

  it('counts cards that fill the graveyard, or stack the library, as neither', () => {
    const neither: Name[] = ['Entomb', 'Buried Alive', "Thassa's Oracle"];
    expect(all(neither, (c) => drawsCards(c) || searchesLibrary(c))).toEqual([]);
  });

  it('leaves basic land searches to ramp', () => {
    expect(all(['Cultivate', 'Farseek'], searchesLibrary)).toEqual([]);
    expect(all(['Cultivate', 'Farseek'], makesMana)).toEqual(['Cultivate', 'Farseek']);
  });

  it('counts draws that are yours, and cards taken from what you milled', () => {
    const draws: Name[] = [
      "Night's Whisper",
      'Secret Rendezvous',
      'Cache Grab',
      'Howling Mine',
      'Sylvan Library',
    ];
    expect(all(draws, drawsCards)).toEqual(draws);
  });

  it('counts a Treasure maker as ramp, not a card that only adds to Treasures', () => {
    expect(makesMana(card('Deadly Dispute'))).toBe(true);
    expect(makesMana(card('Academy Manufactor'))).toBe(false);
  });
});

describe('answers', () => {
  it('needs a creature to be reachable, and gone for good', () => {
    const not: Name[] = ['Raid Bombardment', 'Animate Dead', 'Flayer of Loyalties', 'Flickerwisp'];
    expect(all(not, (c) => answersOf(c).single.has('creature'))).toEqual([]);
    const yes: Name[] = [
      'Swords to Plowshares',
      'Path to Exile',
      'Darksteel Mutation',
      'Hex',
      'Curse of the Swine',
      'Necron Deathmark',
    ];
    expect(all(yes, removesOne)).toEqual(yes);
  });

  it('counts board wipes, and a one-sided shrink', () => {
    expect(all(['Make an Example', 'Primaris Eliminator', 'Armageddon'], wipesBoard)).toEqual([
      'Make an Example',
      'Primaris Eliminator',
    ]);
  });

  it('reads graveyard answers in any wording', () => {
    const yards: Name[] = ['Endurance', 'Jötun Grunt'];
    expect(all(yards, (c) => answersOf(c).single.has('graveyard'))).toEqual(yards);
    expect(all(yards, (c) => mightAnswer(c, 'graveyard'))).toEqual(yards);
  });

  it('counts a counterspell under spells', () => {
    expect(answersOf(card('Counterspell')).single.has('stack')).toBe(true);
  });
});

describe('the other jobs', () => {
  it('knows a card brought back from the graveyard from one that returns itself', () => {
    const back: Name[] = [
      'Animate Dead',
      'Victimize',
      'Scrap Trawler',
      'Sun Titan',
      'Deadbridge Chant',
    ];
    expect(all(back, getsCardsBack)).toEqual(back);
    expect(all(['Skyclave Shade', 'Entomb'], getsCardsBack)).toEqual([]);
  });

  it('protects other things, not only itself', () => {
    expect(protectsYours(card('Swiftfoot Boots'))).toBe(true);
    expect(protectsYours(card('Toski, Bearer of Secrets'))).toBe(false);
  });

  it('sees the extra turns and land denial the tags miss', () => {
    expect(takesExtraTurn(card('Teferi, Master of Time'))).toBe(true);
    expect(all(['Armageddon', 'Magus of the Balance', 'Sol Ring'], mightDenyLands)).toEqual([
      'Armageddon',
      'Magus of the Balance',
    ]);
  });
});

// The second sample's misses, each a wording the first rules didn't know.
describe('wordings a fresh sample found', () => {
  it('reads wipes, bounce and tucks in the plural and the long way round', () => {
    expect(all(['Duneblast', 'Aether Gale', 'Summon: Valefor'], wipesBoard)).toHaveLength(3);
    expect(all(['Endless Detour', 'Soul Snare', 'Comet Storm'], removesOne)).toHaveLength(3);
    expect(answersOf(card('Scourglass')).mass.has('artifact')).toBe(false);
    expect(answersOf(card('Vessel of Endless Rest')).single.has('graveyard')).toBe(true);
    expect(answersOf(card('Diluvian Primordial')).single.has('graveyard')).toBe(true);
  });

  it('reads ramp without a search or a mana ability', () => {
    const ramp: Name[] = ['Arbor Elf', 'Risen Reef', 'Elvish Rejuvenator', "Shuri's Fabricator"];
    expect(all(ramp, makesMana)).toEqual(ramp);
  });

  it('reads the other ways a card comes back, the monarch and a tribal shield', () => {
    const back: Name[] = [
      'Liberated Livestock',
      'Sail into the West',
      'Rienne, Angel of Rebirth',
      'Heart-Shaped Herb',
      'Luminous Broodmoth',
      'Tariel, Reckoner of Souls',
    ];
    expect(all(back, getsCardsBack)).toEqual(back);
    expect(drawsCards(card('Heart-Shaped Herb'))).toBe(true);
    expect(protectsYours(card('Radagast, Wizard of Wilds'))).toBe(true);
  });
});

// The third sample: what it listed wrongly, then what it missed.
describe('a third sample', () => {
  it('lists no card under a job it does not do', () => {
    expect(answersOf(card('Druid of Purification')).single.has('creature')).toBe(false);
    expect(answersOf(card('Druid of Purification')).mass.has('creature')).toBe(false);
    expect(answersOf(card('Druid of Purification')).mass.has('artifact')).toBe(true);
    expect(wipesBoard(card('Vish Kal, Blood Arbiter'))).toBe(false);
    expect(getsCardsBack(card('Doc Aurlock, Grizzled Genius'))).toBe(false);
  });

  it('reads the wordings it missed', () => {
    const removal: Name[] = ['Thraximundar', 'Will of the Mardu'];
    expect(all(removal, removesOne)).toEqual(removal);
    const back: Name[] = [
      'Carmen, Cruel Skymarcher',
      'Winter Soldier, Reborn Avenger',
      'Gift of Immortality',
    ];
    expect(all(back, getsCardsBack)).toEqual(back);
    const shields: Name[] = ['Silver Shroud Costume', 'The Wasp, Winsome Avenger'];
    expect(all(shields, protectsYours)).toEqual(shields);
    expect(answersOf(card('Smirking Spelljacker')).single.has('stack')).toBe(true);
    expect(makesMana(card('Fertilid'))).toBe(true);
  });
});

describe('lands and spells that only look like it', () => {
  const made = (oracle_text: string, type_line = 'Instant') =>
    ({ name: 'Test', oracle_text, type_line, keywords: [] }) as unknown as ScryfallCard;

  it('says nothing is denied by a land that only gains a type', () => {
    const urborg = made('Each land is a Swamp in addition to its other land types.', 'Land');
    expect(mightDenyLands(urborg)).toBe(false);
  });

  it('counts "target spell or nonland permanent" as both', () => {
    const stupor = made(
      "Return target spell or nonland permanent an opponent controls to its owner's hand."
    );
    expect(removesOne(stupor)).toBe(true);
    expect(answersOf(stupor).single.has('stack')).toBe(true);
  });

  it('does not call a land for a land ramp', () => {
    expect(makesMana(card('Crop Rotation'))).toBe(false);
  });
});

// The last sample's wrong listings.
describe('cards once listed under a job they do not do', () => {
  it('lists none of them', () => {
    expect(removesOne(card('Necrotic Hex'))).toBe(false);
    expect(wipesBoard(card('Necrotic Hex'))).toBe(true);
    expect(answersOf(card('Lotleth Giant')).mass.size).toBe(0);
    expect(answersOf(card('Lotleth Giant')).single.has('creature')).toBe(false);
    const none: Name[] = ['Laboratory Drudge', 'Scourge of Nel Toth', 'Rekindling Phoenix'];
    expect(all(none, getsCardsBack)).toEqual([]);
    expect(all(['Imprisoned in the Moon', 'Audacious Swap'], makesMana)).toEqual([]);
    expect(answersOf(card('Audacious Swap')).single.has('enchantment')).toBe(false);
  });
});
