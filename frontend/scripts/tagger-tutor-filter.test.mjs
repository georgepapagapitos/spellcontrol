import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isReminderOnlyTutor, keptTagNames } from './tagger-tutor-filter.mjs';

// Oracle text verbatim from Scryfall (local card cache, 2026-12-14), never
// paraphrased: the filter is a set of regexes, so a hand-written line proves
// nothing.
const card = (name, oracle_text) => ({ name, oracle_text });

const ALPHINAUD = card(
  'Alphinaud Leveilleur',
  'Partner with Alisaie Leveilleur (When this creature enters, target player may put Alisaie Leveilleur into their hand from their library, then shuffle.)\nVigilance\nEukrasia — Whenever you cast your second spell each turn, draw a card.'
);
const PIR = card(
  'Pir, Imaginative Rascal',
  'Partner with Toothy, Imaginary Friend (When this creature enters, target player may put Toothy into their hand from their library, then shuffle.)\nIf one or more counters would be put on a permanent your team controls, that many plus one of each of those kinds of counters are put on that permanent instead.'
);
const BRALLIN = card(
  'Brallin, Skyshark Rider',
  'Partner with Shabraz, the Skyshark (When this creature enters, target player may put Shabraz into their hand from their library, then shuffle.)\nWhenever you discard a card, put a +1/+1 counter on Brallin and it deals 1 damage to each opponent.\n{R}: Target Shark gains trample until end of turn.'
);
// Oracle prints this one's Partner with bare, with no reminder.
const ROWAN = card(
  'Rowan Kenrith',
  '+2: During target player\'s next turn, each creature that player controls attacks if able.\n−2: Rowan Kenrith deals 3 damage to each tapped creature target player controls.\n−8: Target player gets an emblem with "Whenever you activate an ability that isn\'t a mana ability, copy it. You may choose new targets for the copy."\nPartner with Will Kenrith\nRowan Kenrith can be your commander.'
);
const PAKO = card(
  'Pako, Arcane Retriever',
  "Partner with Haldan, Avid Arcanist\nHaste\nWhenever Pako attacks, exile the top card of each player's library and put a fetch counter on each of them. Put a +1/+1 counter on Pako for each noncreature card exiled this way."
);

const ENLIGHTENED = card(
  'Enlightened Tutor',
  'Search your library for an artifact or enchantment card, reveal it, then shuffle and put that card on top.'
);
const DEMONIC = card(
  'Demonic Tutor',
  'Search your library for a card, put that card into your hand, then shuffle.'
);
const WORLDLY = card(
  'Worldly Tutor',
  'Search your library for a creature card, reveal it, then shuffle and put the card on top.'
);
// The search lives in reminder text, but the keyword is the tutor.
const TOLARIA_WEST = card(
  'Tolaria West',
  'This land enters tapped.\n{T}: Add {U}.\nTransmute {1}{U}{U} ({1}{U}{U}, Discard this card: Search your library for a card with mana value 0, reveal it, put it into your hand, then shuffle. Transmute only as a sorcery.)'
);
const GALACTIC_WAYFARER = card(
  'Galactic Wayfarer',
  'When this creature enters, create a Lander token. (It\'s an artifact with "{2}, {T}, Sacrifice this token: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.")'
);

describe('the tutor tag drops Partner with reminder text', () => {
  it.each([ALPHINAUD, PIR, BRALLIN, ROWAN, PAKO])('$name is not a tutor', (c) => {
    expect(isReminderOnlyTutor(c)).toBe(true);
  });

  it.each([ENLIGHTENED, DEMONIC, WORLDLY, TOLARIA_WEST, GALACTIC_WAYFARER])(
    '$name stays a tutor',
    (c) => {
      expect(isReminderOnlyTutor(c)).toBe(false);
    }
  );

  it('reads every face of a double-faced card', () => {
    const mdfc = {
      name: 'x',
      card_faces: [{ oracle_text: 'Flying' }, { oracle_text: DEMONIC.oracle_text }],
    };
    expect(isReminderOnlyTutor(mdfc)).toBe(false);
  });

  it('never drops a card it has no text for', () => {
    expect(isReminderOnlyTutor({ name: 'Unknown' })).toBe(false);
  });

  it('filters only the tutor tag', () => {
    const page = [ALPHINAUD, DEMONIC];
    expect(keptTagNames('tutor', page)).toEqual(['Demonic Tutor']);
    expect(keptTagNames('draw', page)).toEqual(['Alphinaud Leveilleur', 'Demonic Tutor']);
  });
});

// The committed snapshot is what ships, and the backend's AI tools read the
// same file. Every name here was in `tutor` only through Partner with before
// the filter (52 of them, 2026-12-14). A refresh runs the same filter, so this
// stays green across refreshes; red means the filter stopped running.
const PARTNER_WITH_ONLY = [
  'Alisaie Leveilleur',
  'Alphinaud Leveilleur',
  'Amy Pond',
  'Bebop, Skull & Crossbones',
  'Blaring Captain',
  'Blaring Recruiter',
  'Blue, Loyal Raptor',
  'Brallin, Skyshark Rider',
  'Cazur, Ruthless Stalker',
  'Chakram Retriever',
  'Chakram Slinger',
  'Evie Frye',
  'Frodo, Adventurous Hobbit',
  'Gorm the Great',
  'Haldan, Avid Arcanist',
  'Impetuous Protege',
  'Jacob Frye',
  'Jenny Flint',
  'Kamber, the Plunderer',
  'Khorvath Brightflame',
  'Krav, the Unredeemed',
  'Laurine, the Diversion',
  'Ley Weaver',
  'Lore Weaver',
  'Madame Vastra',
  'Merry, Warden of Isengard',
  'Nikara, Lair Scavenger',
  'Okaun, Eye of Chaos',
  'Owen Grady, Raptor Trainer',
  'Pako, Arcane Retriever',
  'Pippin, Warden of Isengard',
  'Pir, Imaginative Rascal',
  'Proud Mentor',
  'Regna, the Redeemer',
  'Rhoda, Geist Avenger',
  'Rocksteady, Mutant Marauder',
  'Rory Williams',
  'Rowan Kenrith',
  'Sam, Loyal Attendant',
  'Shabraz, the Skyshark',
  'Silvar, Devourer of the Free',
  'Soulblade Corrupter',
  'Soulblade Renewer',
  'Sylvia Brightspear',
  'Timin, Youthful Geist',
  'Toothy, Imaginary Friend',
  'Trynn, Champion of Freedom',
  'Ukkima, Stalking Shadow',
  'Virtus the Veiled',
  'Will Kenrith',
  'Yannik, Scavenging Sentinel',
  'Zndrsplt, Eye of Wisdom',
];

describe('the committed tagger snapshot', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const { tags } = JSON.parse(
    readFileSync(resolve(here, '..', 'public', 'tagger-tags.json'), 'utf8')
  );

  it('has no Partner with card in tutor', () => {
    expect(PARTNER_WITH_ONLY.filter((name) => tags.tutor.includes(name))).toEqual([]);
  });

  it('keeps the real tutors', () => {
    for (const name of ['Demonic Tutor', 'Enlightened Tutor', 'Worldly Tutor', 'Tolaria West']) {
      expect(tags.tutor).toContain(name);
    }
  });
});
