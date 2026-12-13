import { describe, expect, it } from 'vitest';
import {
  resolveGenerationDestination,
  resolveGenerationNavState,
  checkGenerationGate,
  ownedScope,
} from './use-deck-generation';
import type { Deck } from '@/store/decks';
import type { EnrichedCard } from '@/types/index';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import type { GeneratedDeck, ScryfallCard } from '@/deck-builder/types';
import partnerPairs from './__fixtures__/partner-pairs.json';

function card(overrides: Partial<ScryfallCard> = {}): ScryfallCard {
  return {
    id: 'sf-1',
    oracle_id: 'oid-1',
    name: 'Test Card',
    cmc: 1,
    type_line: 'Instant',
    color_identity: ['U'],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    legalities: { commander: 'legal' },
    prices: {},
    ...overrides,
  } as ScryfallCard;
}

function generatedDeck(overrides: Partial<GeneratedDeck['categories']> = {}): GeneratedDeck {
  const lands = Array.from({ length: 37 }, (_, i) =>
    card({ name: `Land ${i}`, type_line: 'Land', color_identity: [] })
  );
  const spells = Array.from({ length: 62 }, (_, i) => card({ name: `Spell ${i}` }));
  return {
    commander: card({ name: 'Talrand', color_identity: ['U'] }),
    partnerCommander: null,
    categories: {
      lands,
      ramp: [],
      cardDraw: [],
      singleRemoval: [],
      boardWipes: [],
      creatures: spells,
      synergy: [],
      utility: [],
      ...overrides,
    },
    stats: {
      totalCards: 99,
      averageCmc: 3,
      manaCurve: {},
      colorDistribution: {},
      typeDistribution: {},
    },
  };
}

describe('checkGenerationGate', () => {
  const commander = DECK_FORMAT_CONFIGS.commander;

  it('passes a valid generated deck through untouched', () => {
    const result = checkGenerationGate(generatedDeck(), commander);
    expect(result).toEqual({ ok: true });
  });

  it('rejects and does not save an illegal/off-color card', () => {
    const bad = generatedDeck({ creatures: [card({ name: 'Off Color', color_identity: ['R'] })] });
    const result = checkGenerationGate(bad, commander);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toMatch(/color identity/i);
    }
  });

  it('rejects a copy-limit violation', () => {
    const dupe = card({ name: 'Sol Ring', color_identity: [] });
    const bad = generatedDeck({ creatures: [dupe, dupe] });
    const result = checkGenerationGate(bad, commander);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/Sol Ring/);
  });

  it('rejects a near-landless deck (land floor)', () => {
    // Compensate the mainboard count with extra creatures so this trips ONLY
    // the land-floor check, not also a deck-size shortfall — the gate message
    // now surfaces just the first issue (see checkGenerationGate).
    const bad = generatedDeck({
      lands: Array.from({ length: 5 }, (_, i) => card({ name: `Land ${i}`, type_line: 'Land' })),
      creatures: Array.from({ length: 94 }, (_, i) => card({ name: `Spell ${i}` })),
    });
    const result = checkGenerationGate(bad, commander);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/land floor/);
  });

  it('surfaces the first issue plus a count when several are found at once', () => {
    const bad = generatedDeck({
      lands: Array.from({ length: 5 }, (_, i) => card({ name: `Land ${i}`, type_line: 'Land' })),
    });
    const result = checkGenerationGate(bad, commander);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/\(\+1 more\)$/);
  });

  // E1142: a deck short because of an excluded basic says that, not the size.
  it("shows the generator's refusal in place of the under-size message", () => {
    const bad = {
      ...generatedDeck({ lands: [] }),
      buildRefusal: "Couldn't build this deck: you excluded Forest, and too few other lands fit.",
    };
    expect(checkGenerationGate(bad, commander)).toEqual({ ok: false, message: bad.buildRefusal });
  });
});

// Real Scryfall rows (name, type line, oracle text, keywords, identity, rarity,
// legalities), taken from the card cache: the pairing rules read the oracle
// text and keywords, so an author-written card could pass where a real one
// fails.
const realCard = (name: string): ScryfallCard => {
  const found = (partnerPairs as Partial<ScryfallCard>[]).find((c) => c.name === name);
  if (!found) throw new Error(`${name} is missing from partner-pairs.json`);
  return card({ id: `sf-${name}`, oracle_id: `oid-${name}`, ...found });
};

/** A generated deck with `size` mainboard cards: colorless, legal in every
 *  commander format, with lands well over the land floor. */
function sizedDeck(
  commander: ScryfallCard,
  partnerCommander: ScryfallCard | null,
  size: number,
  lands: number
): GeneratedDeck {
  const legal = { commander: 'legal', brawl: 'legal', paupercommander: 'legal' };
  const base = generatedDeck({
    lands: Array.from({ length: lands }, (_, i) =>
      card({ name: `Land ${i}`, type_line: 'Land', color_identity: [], legalities: legal })
    ),
    creatures: Array.from({ length: size - lands }, (_, i) =>
      card({ name: `Spell ${i}`, color_identity: [], legalities: legal })
    ),
  });
  return { ...base, commander, partnerCommander };
}

describe('checkGenerationGate: the command zone counts toward the deck size', () => {
  // Each pairing the partner rules allow. The generator builds 100 minus the
  // command zone, so a pair's mainboard is 98 in Commander and 58 in Brawl.
  const pairs: [string, string, string][] = [
    ['Partner', 'Thrasios, Triton Hero', 'Tymna the Weaver'],
    ['Partner with', 'Pir, Imaginative Rascal', 'Toothy, Imaginary Friend'],
    ['Choose a Background', 'Wilson, Refined Grizzly', 'Raised by Giants'],
    ['Friends forever', 'Elmar, Ulvenwald Informant', 'Othelm, Sigardian Outcast'],
    ["Doctor's companion", 'The Tenth Doctor', 'Rose Tyler'],
    ['Partner variant (Survivors)', 'Joel, Resolute Survivor', 'Ellie, Vengeful Hunter'],
  ];
  const formats = [
    { key: 'commander', lands: 37, pair: pairs },
    { key: 'brawl', lands: 23, pair: [pairs[0]] },
    {
      key: 'paupercommander',
      lands: 37,
      pair: [['Partner', 'Ich-Tekik, Salvage Splicer', 'Toggo, Goblin Weaponsmith']],
    },
  ] as const;

  for (const { key, lands, pair } of formats) {
    const config = DECK_FORMAT_CONFIGS[key];
    const full = config.mainboardSize;

    it(`${config.label}: a single commander takes ${full}`, () => {
      const solo = realCard(
        key === 'paupercommander' ? 'Ich-Tekik, Salvage Splicer' : 'Talrand, Sky Summoner'
      );
      expect(checkGenerationGate(sizedDeck(solo, null, full, lands), config)).toEqual({
        ok: true,
      });
    });

    for (const [label, a, b] of pair) {
      describe(`${config.label}, ${label} (${a} + ${b})`, () => {
        const deck = (size: number) => sizedDeck(realCard(a), realCard(b), size, lands);

        it(`takes ${full - 1} in the mainboard`, () => {
          expect(checkGenerationGate(deck(full - 1), config)).toEqual({ ok: true });
        });

        it(`refuses ${full - 2} as one short`, () => {
          const result = checkGenerationGate(deck(full - 2), config);
          expect(result).toEqual({
            ok: false,
            message: `Couldn't build a legal deck. ${config.label}: 1 card short of the ${config.label} size (${full - 1}).`,
          });
        });

        it(`refuses ${full} as one over`, () => {
          const result = checkGenerationGate(deck(full), config);
          expect(result).toEqual({
            ok: false,
            message: `Couldn't build a legal deck. ${config.label}: 1 card over the ${config.label} limit (${full - 1}).`,
          });
        });
      });
    }
  }
});

describe('checkGenerationGate: a pairing the partner rules do not allow', () => {
  // A 100-card deck with an illegal pair has one problem, the pair: the size
  // check keeps the second commander's slot, so it doesn't also read short.
  it('refuses bare Partner with a Partner variant, naming only the pair', () => {
    const deck = sizedDeck(
      realCard('Thrasios, Triton Hero'),
      realCard('Kratos, Stoic Father'),
      98,
      37
    );
    expect(checkGenerationGate(deck, DECK_FORMAT_CONFIGS.commander)).toEqual({
      ok: false,
      message:
        "Couldn't build a legal deck. Kratos, Stoic Father: Can't be a second commander with Thrasios, Triton Hero.",
    });
  });
});

describe('resolveGenerationDestination', () => {
  it('routes to the compare diff when the regenerate source deck still exists', () => {
    expect(resolveGenerationDestination('new-id', 'source-id', new Set(['source-id']))).toBe(
      '/decks/compare?a=source-id&b=new-id'
    );
  });

  it('falls back to the new deck editor when there is no source (a fresh build)', () => {
    expect(resolveGenerationDestination('new-id', undefined, new Set(['source-id']))).toBe(
      '/decks/new-id'
    );
  });

  it('falls back to the new deck editor when the source deck was deleted mid-generation', () => {
    expect(resolveGenerationDestination('new-id', 'source-id', new Set())).toBe('/decks/new-id');
  });
});

describe('resolveGenerationNavState', () => {
  it('nudges toward visibility when the surface offered no Private/Public choice', () => {
    // Guided/brew: no fieldset anywhere in the flow, so without this the deck
    // lands silently private with nothing ever offering to publish it.
    expect(resolveGenerationNavState(false, false)).toEqual({
      justGenerated: true,
      promptVisibility: true,
    });
  });

  it('stays quiet when the surface already asked (DeckNewPage), even if Private was chosen', () => {
    expect(resolveGenerationNavState(false, true)).toEqual({ justGenerated: true });
  });

  it('carries no state at all onto a regenerate compare landing', () => {
    // No build report and no nudge on the diff — neither belongs there.
    expect(resolveGenerationNavState(true, false)).toBeUndefined();
    expect(resolveGenerationNavState(true, true)).toBeUndefined();
  });

  it('relays a combo seed context onto a normal landing (E215)', () => {
    const comboContext = {
      pieceNames: ['Sanguine Bond', 'Exquisite Blood'],
      produces: ['Infinite life loss'],
    };
    expect(resolveGenerationNavState(false, true, comboContext)).toEqual({
      justGenerated: true,
      comboContext,
    });
  });

  it('drops a combo seed context on a compare landing, same as every other flag', () => {
    const comboContext = { pieceNames: ['Sanguine Bond', 'Exquisite Blood'], produces: [] };
    expect(resolveGenerationNavState(true, false, comboContext)).toBeUndefined();
  });
});

describe('ownedScope', () => {
  // Two owned cards; the only Skullclamp is in another deck.
  const collection = [
    { copyId: 'c-ring', name: 'Sol Ring' },
    { copyId: 'c-clamp', name: 'Skullclamp' },
  ] as EnrichedCard[];
  const other = {
    id: 'd-other',
    name: 'Other deck',
    cards: [{ card: { name: 'Skullclamp' }, allocatedCopyId: 'c-clamp' }],
    sideboard: [],
  } as unknown as Deck;

  it.each(['available', 'prefer'] as const)(
    '%s reads only free copies, never one another deck holds',
    (strategy) => {
      expect([...ownedScope(strategy, collection, [other], []).names]).toEqual(['Sol Ring']);
    }
  );

  it.each(['full', 'partial'] as const)('%s reads every owned copy', (strategy) => {
    expect([...ownedScope(strategy, collection, [other], []).names].sort()).toEqual([
      'Skullclamp',
      'Sol Ring',
    ]);
  });
});
