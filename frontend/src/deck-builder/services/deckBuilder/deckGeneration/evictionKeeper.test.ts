// @vitest-environment node
//
// E561: a combo line that runs through the commander is held whole too. Krenko
// budget50 (std panel): budget convergence cut Rising of the Day, the third
// piece of Skirk Prospector + Rising of the Day + Krenko, Mob Boss, because the
// keeper looked for the line among the categories alone and the commander sits
// in none.
import { describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { evictionKeeper } from './evictionKeeper';
import type { GenerationState } from './state';

function card(name: string, type_line: string, oracle_text: string): ScryfallCard {
  return {
    id: name,
    oracle_id: name,
    name,
    cmc: 2,
    type_line,
    oracle_text,
    color_identity: ['R'],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
  };
}

const KRENKO = card('Krenko, Mob Boss', 'Legendary Creature — Goblin Warrior', '');
const SKIRK = card('Skirk Prospector', 'Creature — Goblin', 'Sacrifice a Goblin: Add {R}.');
const RISING = card('Rising of the Day', 'Enchantment', '');
const FILLER = card('Goblin War Paint', 'Enchantment — Aura', 'Enchant creature');

function stateWith(deck: ScryfallCard[], withCommander: boolean) {
  return {
    context: { commander: withCommander ? KRENKO : null, partnerCommander: null },
    edhrecData: { cardlists: { allNonLand: [] } },
    combos: [{ comboId: '38-659-x', cards: [SKIRK, RISING, KRENKO], results: [] }],
    categories: {
      lands: [],
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: [],
      synergy: deck,
      utility: [],
    },
  } as unknown as GenerationState;
}

describe('evictionKeeper commander lines', () => {
  it('keeps a piece of a line that is whole with the commander', () => {
    const keeps = evictionKeeper(stateWith([SKIRK, RISING, FILLER], true));
    expect(keeps(RISING)).toBe(true);
    expect(keeps(SKIRK)).toBe(true);
    expect(keeps(FILLER)).toBe(false);
  });

  it('does not keep a piece of a line that is missing a card', () => {
    const keeps = evictionKeeper(stateWith([RISING, FILLER], true));
    expect(keeps(RISING)).toBe(false);
  });

  // E1142: a Bracket 1-2 build at Normal seeks no combo, so a line its picks
  // completed is no reason to keep a card from a cut.
  it('keeps no piece of a whole line at Bracket 1-2 unless combos were turned up', () => {
    const at = (targetBracket: 1 | 2 | 3, comboCountSetting: number) =>
      evictionKeeper({
        ...stateWith([SKIRK, RISING, FILLER], true),
        cfg: { targetBracket, comboCountSetting },
      } as unknown as GenerationState)(RISING);
    expect(at(2, 1)).toBe(false);
    expect(at(1, 0)).toBe(false);
    expect(at(2, 2)).toBe(true);
    expect(at(3, 1)).toBe(true);
  });
});

// E1116: a build-around pick comes from off the commander's page, so the page
// has no inclusion for it and every repair read it as the weakest card.
describe('evictionKeeper build-around picks', () => {
  const PICK = card('Offpage Pal', 'Creature — Goblin', '');
  const WEAK = card('Weak Incomer', 'Creature — Goblin', '');
  const STRONG = card('Strong Incomer', 'Creature — Goblin', '');
  const state = (admits: Map<string, number>) =>
    ({
      ...stateWith([PICK, FILLER], true),
      edhrecData: {
        cardlists: {
          allNonLand: [
            { name: 'Weak Incomer', inclusion: 12 },
            { name: 'Strong Incomer', inclusion: 45 },
          ],
        },
      },
      seedAdmitInclusion: admits,
    }) as unknown as GenerationState;

  it('keeps the pick, and lets it leave only for a card played at least as often', () => {
    const keeps = evictionKeeper(state(new Map([['Offpage Pal', 30]])));
    expect(keeps(PICK)).toBe(true);
    expect(keeps(PICK, WEAK)).toBe(true);
    expect(keeps(PICK, STRONG)).toBe(false);
    expect(keeps(FILLER)).toBe(false);
  });

  it('is an ordinary card when the build named no seeds', () => {
    expect(evictionKeeper(state(new Map()))(PICK)).toBe(false);
  });
});

// E1131: Commander Spellbook names a double-faced piece by its front face, the
// deck card carries both faces. The keeper looked the full name up in the line's
// piece set, so it never kept the piece and every other phase could cut it. Card
// records are Scryfall's (type line, mana value, oracle text verbatim, 2026-12);
// the combo is Spellbook's 11-551-1484 and the rates are Talrand's EDHREC page as
// the 2026-11-29 stress panel read them (talrand-sky-summoner-combo2).
describe('evictionKeeper double-faced line pieces (real card data)', () => {
  const real = (name: string, type_line: string, cmc: number, oracle_text?: string) =>
    ({ ...card(name, type_line, oracle_text ?? ''), cmc, color_identity: ['U'] }) as ScryfallCard;
  const AMULET = {
    ...real('Primal Amulet // Primal Wellspring', 'Artifact // Land', 4),
    oracle_text: undefined,
    color_identity: [],
    layout: 'transform',
    card_faces: [
      {
        name: 'Primal Amulet',
        mana_cost: '{4}',
        type_line: 'Artifact',
        oracle_text:
          'Instant and sorcery spells you cast cost {1} less to cast.\nWhenever you cast an instant or sorcery spell, put a charge counter on this artifact. Then if there are four or more charge counters on it, you may remove those counters and transform it.',
      },
      {
        name: 'Primal Wellspring',
        type_line: 'Land',
        oracle_text:
          '(Transforms from Primal Amulet.)\n{T}: Add one mana of any color. When that mana is spent to cast an instant or sorcery spell, copy that spell and you may choose new targets for the copy.',
      },
    ],
  } as unknown as ScryfallCard;
  const HIDDEN_STRINGS = real(
    'Hidden Strings',
    'Sorcery',
    2,
    'You may tap or untap target permanent, then you may tap or untap another target permanent.\nCipher (Then you may exile this spell card encoded on a creature you control. Whenever that creature deals combat damage to a player, its controller may cast a copy of the encoded card without paying its mana cost.)'
  );
  const REVERSAL = real(
    "Narset's Reversal",
    'Instant',
    2,
    "Copy target instant or sorcery spell, then return it to its owner's hand. You may choose new targets for the copy."
  );
  const HULLBREAKER = real(
    'Hullbreaker Horror',
    'Creature — Kraken Horror',
    7,
    "Flash\nThis spell can't be countered.\nWhenever you cast a spell, choose up to one —\n• Return target spell you don't control to its owner's hand.\n• Return target nonland permanent to its owner's hand."
  );
  const TALRAND = real(
    'Talrand, Sky Summoner',
    'Legendary Creature — Merfolk Wizard',
    4,
    'Whenever you cast an instant or sorcery spell, create a 2/2 blue Drake creature token with flying.'
  );
  const state = (deck: ScryfallCard[]) =>
    ({
      context: { commander: TALRAND, partnerCommander: null },
      // EDHREC lists the card under its front face too.
      edhrecData: {
        cardlists: {
          allNonLand: [
            { name: 'Primal Amulet', inclusion: 6.9 },
            { name: 'Hidden Strings', inclusion: 9.1 },
            { name: "Narset's Reversal", inclusion: 22.9 },
            { name: 'Hullbreaker Horror', inclusion: 32.2 },
          ],
        },
      },
      combos: [
        {
          comboId: '11-551-1484',
          cards: [
            { name: 'Primal Amulet', id: 'd4d379b5-7f56-4a7d-a4ac-131fc3d579c6' },
            { name: 'Hidden Strings', id: 'hidden-strings' },
            { name: "Narset's Reversal", id: 'narsets-reversal' },
          ],
          results: ['Infinite magecraft triggers', 'Infinite storm count'],
        },
      ],
      categories: {
        lands: [],
        ramp: [],
        cardDraw: [],
        singleRemoval: [],
        boardWipes: [],
        creatures: [],
        synergy: deck,
        utility: [],
      },
    }) as unknown as GenerationState;

  it('keeps the double-faced piece of a whole line against a more-played card', () => {
    const keeps = evictionKeeper(state([AMULET, HIDDEN_STRINGS, REVERSAL]));
    expect(keeps(AMULET)).toBe(true);
    expect(keeps(AMULET, HULLBREAKER)).toBe(true);
    // The single-faced pieces were already kept; the front-face rule doesn't widen it.
    expect(keeps(HIDDEN_STRINGS, HULLBREAKER)).toBe(true);
  });

  it('does not keep it when the line is missing a piece', () => {
    const keeps = evictionKeeper(state([AMULET, REVERSAL]));
    expect(keeps(AMULET)).toBe(false);
    expect(keeps(AMULET, HULLBREAKER)).toBe(false);
  });
});
