import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  createState,
  addMustInclude,
  applyBans,
  protectedMustIncludeNames,
  SeatedNames,
} from './state';
import type { GenerationContext } from './state';
import type { Customization, ScryfallCard } from '@/deck-builder/types';

// Minimal fixtures — createState only reads a handful of Customization fields
// (everything else falls back via ?? / !!), so a slim cast is enough here
// rather than hand-rolling the full ~40-field Customization shape.
function makeContext(customizationOverrides: Partial<Customization> = {}): GenerationContext {
  const commander = { name: 'Test Commander', color_identity: ['G'] } as unknown as ScryfallCard;
  const customization = {
    deckFormat: 99,
    ...customizationOverrides,
  } as unknown as Customization;
  return {
    commander,
    partnerCommander: null,
    colorIdentity: ['G'],
    customization,
  };
}

describe('createState — brewLevel clamp', () => {
  it('clamps a value above 1 down to 1', () => {
    // A brewLevel > 1.5 made cardPicking.ts's inclusion multiplier go
    // negative — inverting the staples<->brew dial instead of maxing it out.
    const state = createState(makeContext({ brewLevel: 5 }));
    expect(state.cfg.brewLevel).toBe(1);
  });

  it('clamps a negative value up to 0', () => {
    const state = createState(makeContext({ brewLevel: -3 }));
    expect(state.cfg.brewLevel).toBe(0);
  });

  it('leaves an in-range value untouched', () => {
    const state = createState(makeContext({ brewLevel: 0.7 }));
    expect(state.cfg.brewLevel).toBe(0.7);
  });

  it('defaults to 0.5 when omitted', () => {
    const state = createState(makeContext({ brewLevel: undefined }));
    expect(state.cfg.brewLevel).toBe(0.5);
  });
});

describe('addMustInclude — ban conflict', () => {
  it('records a user must-include that is also banned, for the caller to disclose', () => {
    const state = createState(makeContext());
    state.bannedCards.add('Elvish Archdruid');

    addMustInclude(state, 'Elvish Archdruid', 'user');

    expect(state.mustIncludeNames).not.toContain('Elvish Archdruid');
    expect(state.mustIncludeBanConflicts).toEqual(['Elvish Archdruid']);
  });

  it('does not record a combo-sourced conflict (those skips are by design)', () => {
    const state = createState(makeContext());
    state.bannedCards.add('Elvish Archdruid');

    addMustInclude(state, 'Elvish Archdruid', 'combo');

    expect(state.mustIncludeBanConflicts).toEqual([]);
  });

  it('adds a non-banned must-include normally', () => {
    const state = createState(makeContext());

    addMustInclude(state, 'Sol Ring', 'user');

    expect(state.mustIncludeNames).toEqual(['Sol Ring']);
    expect(state.mustIncludeBanConflicts).toEqual([]);
  });
});

describe('createState — Game Changer headroom', () => {
  const gc = (name: string) => ({ name }) as unknown as ScryfallCard;

  it('reads the deck as it stands, so a repair swap counts', () => {
    const state = createState(makeContext({ gameChangerLimit: 1 }));
    state.gameChangerNames = new Set(['Cyclonic Rift', "Thassa's Oracle"]);
    expect(state.cfg.gameChangerLimitReached?.()).toBe(false);
    state.categories.boardWipes.push(gc('Cyclonic Rift'));
    expect(state.cfg.gameChangerLimitReached?.()).toBe(true);
    expect(state.cfg.isGameChanger?.("Thassa's Oracle")).toBe(true);
    state.categories.boardWipes.pop();
    expect(state.cfg.gameChangerLimitReached?.()).toBe(false);
  });

  it('is never reached without a limit', () => {
    const state = createState(makeContext({ gameChangerLimit: 'unlimited' }));
    state.gameChangerNames = new Set(['Cyclonic Rift']);
    state.categories.boardWipes.push(gc('Cyclonic Rift'));
    expect(state.cfg.gameChangerLimitReached?.()).toBe(false);
  });

  it('is reached immediately at "none"', () => {
    const state = createState(makeContext({ gameChangerLimit: 'none' }));
    expect(state.cfg.gameChangerLimitReached?.()).toBe(true);
  });
});

// E1005: eviction phases protect every card the player asked for, not only the
// typed and temporary lists.
describe('protectedMustIncludeNames', () => {
  const seated = (name: string, source: 'user' | 'deck' | 'combo' | 'dial') =>
    ({ name, isMustInclude: true, mustIncludeSource: source }) as unknown as ScryfallCard;

  it('covers typed, temporary, include-list and build-from-deck picks, lower-cased', () => {
    const state = createState(
      makeContext({
        mustIncludeCards: ['Sol Ring'],
        tempMustIncludeCards: ["Thassa's Oracle"],
      })
    );
    addMustInclude(state, 'Rhystic Study', 'user'); // an include list
    addMustInclude(state, 'Cyclonic Rift', 'deck'); // build-from-deck
    const names = protectedMustIncludeNames(state);
    for (const n of ['sol ring', "thassa's oracle", 'rhystic study', 'cyclonic rift']) {
      expect(names.has(n)).toBe(true);
    }
  });

  it('covers a seated forced card by its flag, and leaves a Staples/Synergy dial seed evictable', () => {
    const state = createState(makeContext());
    state.categories.utility.push(seated('Mystic Remora', 'user'), seated('Arcane Signet', 'dial'));
    const names = protectedMustIncludeNames(state);
    expect(names.has('mystic remora')).toBe(true);
    expect(names.has('arcane signet')).toBe(false);
  });
});

// E1142: "Skip my cards" bans the collection, but never a card the player asked
// for by name: a lock, a typed or build-around pick, an include list, a
// build-from-deck card or a combo pick. Each source the generator seeds as a
// must-include is checked, so none reaches addMustInclude banned and reported
// as "also on your ban list" when only the collection put it there.
describe('banOwnedCards: every must-include source beats "Skip my cards"', () => {
  const owned = ['Locked', 'Typed', 'Listed', 'From Deck', 'Combo Piece', 'Just Owned', 'Forest'];
  const lists = [{ id: 'inc', cards: ['Listed'] }];

  function skipMyCards(cz: Partial<Customization>, optimizeDeckCards?: string[]) {
    const ctx = makeContext({
      collectionMode: true,
      collectionStrategy: 'exclude',
      lockedCards: ['Locked'],
      mustIncludeCards: ['Typed'],
      tempMustIncludeCards: ['Combo Piece'],
      appliedIncludeLists: [{ listId: 'inc', enabled: true }],
      ...cz,
    });
    ctx.excludedOwnedNames = new Set(owned);
    if (optimizeDeckCards) ctx.optimizeDeckCards = optimizeDeckCards;
    const state = createState(ctx);
    applyBans(state, lists);
    return state;
  }

  it('bans only what nobody asked for, and basics never', () => {
    const state = skipMyCards({}, ['From Deck']);
    expect([...state.bannedCards]).toEqual(['Just Owned']);
  });

  it('seats a locked card with no ban conflict', () => {
    const state = skipMyCards({});
    addMustInclude(state, 'Locked', 'deck');
    expect(state.mustIncludeBanConflicts).toEqual([]);
    expect(state.mustIncludeNames).toContain('Locked');
  });

  it('still reports a lock the player banned themselves', () => {
    const state = skipMyCards({ bannedCards: ['Locked'] });
    addMustInclude(state, 'Locked', 'deck');
    expect(state.mustIncludeBanConflicts).toEqual(['Locked']);
  });
});

describe('createState: the seated names', () => {
  // E1141 weekly: EDHREC asks by front face, Scryfall seats "Front // Back".
  it.each([
    ['a build', {}],
    ['a take', { tempDemotedCards: ['Some Card'] }],
  ])('seats and cuts a double-faced card under both names in %s', (_, cz) => {
    const { usedNames } = createState(makeContext(cz as Partial<Customization>));
    usedNames.add('Fell the Profane // Fell Mire');
    expect(usedNames.has('Fell the Profane')).toBe(true);
    usedNames.delete('Fell the Profane // Fell Mire');
    expect(usedNames.has('Fell the Profane')).toBe(false);
    expect(usedNames.has('Fell the Profane // Fell Mire')).toBe(false);
  });

  it.each([
    ['a build', {}],
    ['a take', { tempDemotedCards: ['Some Card'] }],
  ])('cuts a double-faced card by its front face alone in %s', (_, cz) => {
    const { usedNames } = createState(makeContext(cz as Partial<Customization>));
    usedNames.add('Fell the Profane // Fell Mire');
    usedNames.add('Fell the Profane Twice // Other');
    expect(usedNames.delete('Fell the Profane')).toBe(true);
    expect(usedNames.has('Fell the Profane // Fell Mire')).toBe(false);
    // Only the card under that front face goes.
    expect(usedNames.has('Fell the Profane Twice // Other')).toBe(true);
  });

  it('copies keep the front-face rule', () => {
    const copy = new SeatedNames(new SeatedNames(['Kazandu Mammoth // Kazandu Valley']));
    expect(copy).toBeInstanceOf(SeatedNames);
    expect(copy.has('Kazandu Mammoth')).toBe(true);
    copy.add('Fell the Profane // Fell Mire');
    expect(copy.has('Fell the Profane')).toBe(true);
  });

  // A scratch pass that copies the seated names into a plain Set loses the
  // rule: a card it seats by "Front // Back" reads as free by its front face.
  it('no scratch pass copies the seated names into a plain Set', () => {
    const files = ['./typePassPick.ts', './phaseWildcardScan.ts', '../deckGenerator.ts'].map((f) =>
      readFileSync(new URL(f, import.meta.url), 'utf8')
    );
    for (const src of files)
      expect(src).not.toMatch(/new Set(<string>)?\((ctx\.|state\.)?usedNames\)/);
  });
});
