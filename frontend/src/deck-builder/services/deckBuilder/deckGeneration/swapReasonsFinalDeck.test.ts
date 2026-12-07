// @vitest-environment node
//
// E1134: a swap's reason is prose written when the search runs, and a later
// phase can still cut a card it names. A Sythis gate (2026-12-06) shipped
// "Aura Shards pays off the deck's token theme (fed by Ondu Spiritdancer)"
// after Ondu Spiritdancer had been cut. Every sentence the report shows must
// be true of the final deck: a list is narrowed to the cards still there, a
// reason that needs a gone card gives way to the next one, and the deck's
// cards never change for it.
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import type { AppliedSwap } from '../deckObjective/optimizer';
import type { DiscoveryPick } from '../deckObjective/discovery';
import type { SwapReason } from '../deckObjective/swapReasons';
import { applySearchSwaps, discoveryRecord } from './phaseWholeDeckSearch';
import type { GenerationState } from './state';
import { reasonInDeck } from './swapCopy';
import { reportFields, stampProvenance } from './wholeDeckSearchStep';

const named = (name: string) => ({ name, type_line: 'Enchantment' }) as ScryfallCard;
const reason = (note: string, names?: string[], term: SwapReason['term'] = 'synergy') =>
  ({ name: 'Aura Shards', term, value: 0.8, note, ...(names ? { names } : {}) }) as SwapReason;
const QUALITY = reason("31.4% of this page's decks", undefined, 'quality');

const SYTHIS = 'Sythis, Harmony Wielder';

// The commander sits in the command zone, outside every category, as in a real build.
const stateWith = (cards: string[]) =>
  ({
    context: { commander: named(SYTHIS) },
    categories: {
      lands: [],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: cards.map(named),
      utility: [],
    },
    usedNames: new Set(cards),
    bannedCards: new Set<string>(),
    currentRoleCounts: {},
    gameChangerNames: new Set<string>(),
    gameChangerCount: { value: 0 },
  }) as unknown as GenerationState;

/** Runs the search's Aura Shards swap, then a later phase cuts `later`. */
function searchThenCut(deck: string[], reasons: SwapReason[], later: string[]) {
  const state = stateWith(['Swords to Plowshares', ...deck]);
  const swap = {
    out: ['Swords to Plowshares'],
    in: ['Aura Shards'],
    kind: 'improve',
    delta: 1,
    terms: {},
    summary: '',
    reasons,
  } as unknown as AppliedSwap;
  const records = applySearchSwaps(state, [swap], new Map([['Aura Shards', named('Aura Shards')]]));
  state.wholeDeckSearch = {
    swaps: records,
    note: 'A whole-deck check made 1 swap: Aura Shards for Swords to Plowshares.',
  };
  const before = records[0].reason;
  for (const k of Object.keys(state.categories) as Array<keyof GenerationState['categories']>)
    state.categories[k] = state.categories[k].filter((c) => !later.includes(c.name));
  const deckNow = () =>
    Object.values(state.categories)
      .flat()
      .map((c) => c.name);
  const deckAfterCut = deckNow();
  const fields = reportFields(state);
  // Report text only: telling the reason again never touches the deck.
  expect(deckNow()).toEqual(deckAfterCut);
  return { before, after: fields.wholeDeckSearchSwaps![0], fields };
}

describe('a swap reason names only cards the final deck holds (E1134)', () => {
  it('drops a feeder clause whose only feeder was cut, and falls back to a reason naming no card', () => {
    const { before, after } = searchThenCut(
      ['Ondu Spiritdancer'],
      [reason('pays off tokens (payoff 1 of 2), fed by Ondu Spiritdancer', ['Ondu Spiritdancer'])],
      ['Ondu Spiritdancer']
    );
    expect(before).toMatch(/fed by Ondu Spiritdancer/);
    expect(after.reason).not.toMatch(/Ondu Spiritdancer/);
    expect(after.reason).toBe('Aura Shards fits this deck better overall.');
  });

  it('names the feeder that remains when two are cited and one is cut', () => {
    const { after } = searchThenCut(
      ['Ondu Spiritdancer', 'Sterling Grove'],
      [
        reason('pays off tokens (payoff 1 of 2), fed by Ondu Spiritdancer, Sterling Grove', [
          'Ondu Spiritdancer',
          'Sterling Grove',
        ]),
        QUALITY,
      ],
      ['Ondu Spiritdancer']
    );
    expect(after.reason).toBe(
      "Pays off the deck's tokens theme (fed by Sterling Grove) and is in 31% of this commander's decks."
    );
  });

  it('reads a double-faced feeder by its full name or its front face', () => {
    const esika = 'Esika, God of the Branches // The Prismatic Bridge';
    const delver = 'Delver of Secrets // Insectile Aberration';
    const { after } = searchThenCut(
      [esika, delver],
      [
        // The term named Esika by her front face and Delver whole.
        reason(`pays off tokens (payoff 1 of 2), fed by Esika, God of the Branches, ${delver}`, [
          'Esika, God of the Branches',
          delver,
        ]),
      ],
      [delver]
    );
    expect(after.reason).toBe(
      "Pays off the deck's tokens theme (fed by Esika, God of the Branches)."
    );
    expect(after.reason).not.toMatch(/Delver/);
  });

  it('leaves a reason whose cards all stayed exactly as written, with no in-memory fields', () => {
    const { before, after } = searchThenCut(
      ['Ondu Spiritdancer'],
      [reason('pays off tokens (payoff 1 of 2), fed by Ondu Spiritdancer', ['Ondu Spiritdancer'])],
      []
    );
    expect(after.reason).toBe(before);
    expect(Object.keys(after).sort()).toEqual(['added', 'cut', 'reason']);
  });

  it("retells a discovery pick's link, provenance and note without a cut partner", () => {
    const pick = {
      cut: named('Fathom Mage'),
      card: named('Cordial Vampire'),
      links: [
        { kind: 'feeds-on', resource: 'creature-death', partner: 'Viscera Seer', strength: 2 },
        { kind: 'feeds-on', resource: 'creature-death', partner: 'Carrion Feeder', strength: 1 },
      ],
      inclusion: 12,
      rank: 900,
    } as unknown as DiscoveryPick;
    const label = 'pays off the creature deaths that Viscera Seer and Carrion Feeder make';
    const record = discoveryRecord({ ...pick, label });
    const state = stateWith(['Cordial Vampire', 'Carrion Feeder']);
    state.wholeDeckSearch = {
      swaps: [record],
      note: `Discovery picks: Cordial Vampire for Fathom Mage (${label}).`,
    };
    const fields = reportFields(state);
    const told = fields.wholeDeckSearchSwaps![0];
    expect(told.discovery).toBe('pays off the creature deaths that Carrion Feeder makes');
    expect(told.reason).toMatch(
      /^Discovery pick: pays off the creature deaths that Carrion Feeder makes\./
    );
    expect(fields.wholeDeckSearchNote).toBe(
      'Discovery picks: Cordial Vampire for Fathom Mage (pays off the creature deaths that Carrion Feeder makes).'
    );
    const provenance: Record<string, string> = {};
    stampProvenance(state, state.categories.synergy, provenance);
    expect(provenance['Cordial Vampire']).not.toMatch(/Viscera Seer/);

    // With no partner left, the pick still reads as one, naming no card.
    state.categories.synergy = [named('Cordial Vampire')];
    const bare = reportFields(state);
    expect(bare.wholeDeckSearchSwaps![0].reason).toBe(
      "Discovery pick. It is in 12% of this commander's decks but ranks 900 on EDHREC overall. Fathom Mage was filler."
    );
    expect(bare.wholeDeckSearchNote).toBe('Discovery picks: Cordial Vampire for Fathom Mage.');
    expect(Object.keys(bare.wholeDeckSearchSwaps![0]).sort()).toEqual([
      'added',
      'cut',
      'discovery',
      'reason',
    ]);
  });

  it('strips the in-memory fields from a retold record too', () => {
    const { before, after } = searchThenCut(
      ['Ondu Spiritdancer', 'Sterling Grove'],
      [
        reason('pays off tokens (payoff 1 of 2), fed by Ondu Spiritdancer, Sterling Grove', [
          'Ondu Spiritdancer',
          'Sterling Grove',
        ]),
      ],
      ['Ondu Spiritdancer']
    );
    expect(after.reason).not.toBe(before);
    expect(Object.keys(after).sort()).toEqual(['added', 'cut', 'reason']);
  });
});

// The commander is in the command zone, never in a category, and the search
// read its deck with the commanders in it: a reason naming the commander is
// true of every final deck.
describe('the commander always counts as in the deck (E1134 review)', () => {
  const unchanged = (reasons: SwapReason[]) => {
    const { before, after } = searchThenCut(['Ondu Spiritdancer'], [...reasons, QUALITY], []);
    expect(before).toMatch(/Sythis/);
    expect(after.reason).toBe(before);
  };

  it("keeps a clause that feeds the commander's payoff", () =>
    unchanged([reason(`feeds ${SYTHIS}'s enchantment-cast payoff`)]));

  it('keeps a combo the commander completes', () =>
    unchanged([
      reason(`piece of Aura Shards + ${SYTHIS} (120 decks: removal)`, undefined, 'combos'),
    ]));

  it('keeps the commander as a lift seed', () =>
    unchanged([reason(`lifted by ${SYTHIS}`, [SYTHIS], 'lift')]));

  it('keeps the commander as a feeder when another feeder is cut', () => {
    const { after } = searchThenCut(
      ['Ondu Spiritdancer'],
      [
        reason(`pays off tokens (payoff 1 of 2), fed by ${SYTHIS}, Ondu Spiritdancer`, [
          SYTHIS,
          'Ondu Spiritdancer',
        ]),
      ],
      ['Ondu Spiritdancer']
    );
    expect(after.reason).toBe(`Pays off the deck's tokens theme (fed by ${SYTHIS}).`);
  });

  it('keeps the commander as a discovery partner when another partner is cut', () => {
    const pick = {
      cut: named('Fathom Mage'),
      card: named('Sigil of the Empty Throne'),
      links: [
        { kind: 'feeds-on', resource: 'enchantment-cast', partner: SYTHIS, strength: 2 },
        {
          kind: 'feeds-on',
          resource: 'enchantment-cast',
          partner: 'Ondu Spiritdancer',
          strength: 1,
        },
      ],
      inclusion: 20,
      rank: 700,
    } as unknown as DiscoveryPick;
    const state = stateWith(['Sigil of the Empty Throne']);
    state.wholeDeckSearch = {
      swaps: [discoveryRecord({ ...pick, label: 'old label' })],
      note: undefined,
    };
    const told = reportFields(state).wholeDeckSearchSwaps![0];
    expect(told.discovery).toMatch(new RegExp(`that ${SYTHIS} makes$`));
    expect(told.discovery).not.toMatch(/Ondu/);
  });
});

describe('a swap whose own card a later pass cut keeps its historical reason', () => {
  it('states the reason as written plus the cut-later note, even with a cited card also gone', () => {
    const { before, after } = searchThenCut(
      ['Ondu Spiritdancer'],
      [
        reason('piece of Aura Shards + Ondu Spiritdancer (12 decks: removal)', undefined, 'combos'),
        reason('pays off tokens (payoff 1 of 2), fed by Ondu Spiritdancer', ['Ondu Spiritdancer']),
      ],
      ['Aura Shards', 'Ondu Spiritdancer']
    );
    expect(before).toMatch(/Ondu Spiritdancer/);
    expect(after.reason).toBe(`${before} Aura Shards was cut later.`);
  });
});

describe('names match the way the terms keyed them', () => {
  it('reads an accent, case or punctuation difference as the same card', () => {
    const { after } = searchThenCut(
      ["Lim-Dûl's Vault", 'Sterling Grove', 'Ondu Spiritdancer'],
      [
        reason("pays off tokens (payoff 1 of 2), fed by Lim-Dul's Vault, Ondu Spiritdancer", [
          "Lim-Dul's Vault",
          'Ondu Spiritdancer',
        ]),
        // Lift seeds are keyed in lowercase.
        reason(
          'lifted by sterling grove, Ondu Spiritdancer',
          ['sterling grove', 'Ondu Spiritdancer'],
          'lift'
        ),
      ],
      ['Ondu Spiritdancer']
    );
    expect(after.reason).toBe(
      "Pays off the deck's tokens theme (fed by Lim-Dul's Vault) and is played more often alongside sterling grove."
    );
  });
});

describe('reasonInDeck', () => {
  const has =
    (...names: string[]) =>
    (n: string) =>
      names.includes(n);

  it('needs every piece of a combo and the payoff a card feeds', () => {
    const combo = reason('piece of Aura Shards + Sythis, Harmony Wielder (120 decks: removal)');
    expect(reasonInDeck(combo, has('Aura Shards', 'Sythis, Harmony Wielder'))).toBe(combo);
    expect(reasonInDeck(combo, has('Aura Shards'))).toBeNull();
    const feeds = reason("feeds Sythis, Harmony Wielder's enchantment-cast payoff");
    expect(reasonInDeck(feeds, has())).toBeNull();
  });

  it("needs a tutor's target, read past a comma in its name, and its combo's pieces", () => {
    const tutor = reason(
      'tutor #1: finds Tekuthal, Inquiry Dominus, a piece of Tekuthal, Inquiry Dominus + Evolution Sage (0.8)'
    );
    expect(reasonInDeck(tutor, has('Tekuthal, Inquiry Dominus', 'Evolution Sage'))).toBe(tutor);
    expect(reasonInDeck(tutor, has('Tekuthal, Inquiry Dominus'))).toBeNull();
  });

  it('narrows a lift list and keeps a note that names no card', () => {
    const lift = reason('lifted by Sythis, Harmony Wielder, Sterling Grove', [
      'Sythis, Harmony Wielder',
      'Sterling Grove',
    ]);
    expect(reasonInDeck(lift, has('Sterling Grove'))?.names).toEqual(['Sterling Grove']);
    expect(reasonInDeck(QUALITY, has())).toBe(QUALITY);
  });
});
