import { describe, expect, it } from 'vitest';
import type { Deck } from '@/store/decks';
import {
  TAKE_HISTORY,
  earlierTakes,
  lastBuildLands,
  lastBuildNames,
  liveEarlierTakes,
  nextTakes,
  TAKE_MIN_SWAPPED,
  takeExhausted,
  takeSettingsKey,
  withoutTakeMarks,
} from './another-take';
import { regenerateState } from './regenerate-prefill';
import { regenerateSettings } from './save-generated-deck';
import type { Customization, GeneratedDeck } from '@/deck-builder/types';

const card = (name: string, type_line: string) => ({ card: { name, type_line } });

function deck(cards: ReturnType<typeof card>[], generated?: string[]): Deck {
  return {
    id: 'd',
    format: 'commander',
    source: 'generated',
    commander: { name: 'Krenko, Mob Boss' },
    partnerCommander: null,
    cards,
    generationContext: generated
      ? { customization: {}, generatedList: { cards: generated, commanders: ['Krenko, Mob Boss'] } }
      : undefined,
  } as unknown as Deck;
}

describe('lastBuildNames', () => {
  const built = deck(
    [
      card('Skullclamp', 'Artifact — Equipment'),
      card('Goblin Matron', 'Creature — Goblin'),
      card('Valakut Awakening // Valakut Stoneforge', 'Instant // Land'),
      card('Hellkite Charger', 'Creature — Dragon'),
      card('Den of the Bugbear', 'Land'),
      card('Mountain', 'Basic Land — Mountain'),
    ],
    [
      'Skullclamp',
      'Goblin Matron',
      'Valakut Awakening // Valakut Stoneforge',
      'Den of the Bugbear',
      'Shared Animosity',
    ]
  );

  it("is the generator's nonland picks still in the main deck", () => {
    // Hellkite Charger was added by hand (an edit), Shared Animosity cut since,
    // Den of the Bugbear is a land. A spell with a land back counts as a spell.
    expect(lastBuildNames(built)).toEqual([
      'Skullclamp',
      'Goblin Matron',
      'Valakut Awakening // Valakut Stoneforge',
    ]);
  });

  it('is empty once the commander is not the one the build was for', () => {
    const swapped = { ...built, commander: { name: 'Purphoros, God of the Forge' } } as Deck;
    expect(lastBuildNames(swapped)).toEqual([]);
    const partnered = { ...built, partnerCommander: { name: 'Tymna the Weaver' } } as Deck;
    expect(lastBuildNames(partnered)).toEqual([]);
    expect(regenerateState(swapped).prefill.lastBuild).toEqual([]);
  });

  it('is empty for a deck saved before its build was recorded', () => {
    expect(lastBuildNames(deck([card('Skullclamp', 'Artifact')]))).toEqual([]);
  });

  it("has a twin for the build's nonbasic lands, which a take keeps", () => {
    // The basic never is; neither is a land the player added, nor a spell with a land back.
    expect(lastBuildLands(built)).toEqual(['Den of the Bugbear']);
    expect(regenerateState(built).prefill.lastBuildLands).toEqual(['Den of the Bugbear']);
    const swapped = { ...built, commander: { name: 'Purphoros, God of the Forge' } } as Deck;
    expect(lastBuildLands(swapped)).toEqual([]);
  });

  it('rides the regenerate state, with Another take on only when asked', () => {
    expect(regenerateState(built).prefill.lastBuild).toEqual(lastBuildNames(built));
    expect(regenerateState(built).prefill).not.toHaveProperty('anotherTake');
    expect(regenerateState(built, { anotherTake: true }).prefill.anotherTake).toBe(true);
  });

  it('is never saved with a build, so a later regenerate starts plain', () => {
    const saved = regenerateSettings({
      tempDemotedCards: ['Skullclamp'],
      tempBannedCards: [],
      tempMustIncludeCards: [],
    } as unknown as Customization);
    expect(saved).not.toHaveProperty('tempDemotedCards');
    expect(regenerateSettings({ tempEarlierTakes: { settings: '', takes: [] } } as never)).toEqual(
      {}
    );
    expect(regenerateSettings({ tempTakeLands: ['Den of the Bugbear'] } as never)).toEqual({});
  });
});

describe('the takes behind a build (E1116)', () => {
  const settings = {
    brewLevel: 1,
    deckBudget: 75,
    maxCardPrice: undefined,
  } as unknown as Customization;
  const key = takeSettingsKey(settings, []);
  const taking = (over: Partial<Customization> = {}) =>
    ({ ...settings, tempDemotedCards: ['Skullclamp'], ...over }) as Customization;
  const generated = (takeDemoted?: string[]) => ({ takeDemoted }) as GeneratedDeck;

  it('reads the settings, not their order, an undefined field or a temp list', () => {
    const reordered = { maxCardPrice: undefined, deckBudget: 75, brewLevel: 1 } as never;
    expect(takeSettingsKey(reordered, [])).toBe(key);
    expect(takeSettingsKey(taking(), [])).toBe(key);
    expect(takeSettingsKey({ ...settings, brewLevel: 0 }, [])).not.toBe(key);
    // Arena only narrows the pool, though a Regenerate doesn't replay it.
    expect(takeSettingsKey({ ...settings, arenaOnly: true }, [])).not.toBe(key);
  });

  it('keeps the history through a new lock or must-include: those cards are just not eligible', () => {
    expect(takeSettingsKey({ ...settings, lockedCards: ['Skullclamp'] }, [])).toBe(key);
    expect(takeSettingsKey({ ...settings, mustIncludeCards: ['Sol Ring'] }, [])).toBe(key);
  });

  it('reads the selected themes, not their order: a theme changes the page', () => {
    const tokens = { name: 'Tokens', slug: 'tokens' };
    const goblins = { name: 'Goblins', slug: 'goblins' };
    const themed = takeSettingsKey(settings, [tokens, goblins]);
    expect(themed).not.toBe(key);
    expect(takeSettingsKey(settings, [goblins, tokens])).toBe(themed);
    expect(takeSettingsKey(settings, [goblins])).not.toBe(themed);
    const history = { settings: key, takes: [['A']] };
    expect(liveEarlierTakes(taking({ tempEarlierTakes: history }), [])).toEqual(history);
    expect(liveEarlierTakes(taking({ tempEarlierTakes: history }), [goblins])).toBeUndefined();
  });

  it('carries the last TAKE_HISTORY takes, this one last', () => {
    const history = { settings: key, takes: [['A'], ['B'], ['C']] };
    expect(nextTakes(taking({ tempEarlierTakes: history }), generated(['D']), [])).toEqual({
      settings: key,
      takes: [['A'], ['B'], ['C'], ['D']].slice(-TAKE_HISTORY),
    });
  });

  it('starts over after a plain build, and drops a history from other settings', () => {
    const history = { settings: key, takes: [['A']] };
    expect(nextTakes(taking({ tempDemotedCards: [] }), generated(), [])).toBeUndefined();
    const moved = taking({ brewLevel: 0, tempEarlierTakes: history });
    expect(liveEarlierTakes(moved, [])).toBeUndefined();
    expect(nextTakes(moved, generated(['D']), [])?.takes).toEqual([['D']]);
    // Not a take at all: the history is not read.
    expect(
      liveEarlierTakes(taking({ tempDemotedCards: [], tempEarlierTakes: history }), [])
    ).toBeUndefined();
  });

  it("keeps the chain's first combos and how many picks the last take swapped", () => {
    const first = { takeDemoted: ['A'], takeCombos: ['Piece'], takeSwapped: 18 } as GeneratedDeck;
    const history = nextTakes(taking(), first, []);
    expect(history).toEqual({ settings: key, takes: [['A']], combos: ['Piece'], swapped: 18 });
    // A later take keeps the chain's combos, not the ones it happened to complete.
    const later = {
      takeDemoted: ['B'],
      takeCombos: ['Piece', 'New'],
      takeSwapped: 3,
    } as GeneratedDeck;
    expect(nextTakes(taking({ tempEarlierTakes: history }), later, [])).toEqual({
      settings: key,
      takes: [['A'], ['B']],
      combos: ['Piece'],
      swapped: 3,
    });
    // A take that set nothing aside is still on record, so the next one knows.
    expect(nextTakes(taking(), { takeSwapped: 0 } as GeneratedDeck, [])?.swapped).toBe(0);
  });

  it('is spent when the last take at these settings swapped fewer than five picks', () => {
    expect(TAKE_MIN_SWAPPED).toBe(5);
    const spent = { settings: key, takes: [['A']], swapped: 4 };
    expect(takeExhausted(spent)).toBe(true);
    expect(takeExhausted({ ...spent, swapped: 5 })).toBe(false);
    expect(takeExhausted({ settings: key, takes: [['A']] })).toBe(false);
    expect(takeExhausted(undefined)).toBe(false);
    // On the regenerate page: only at the settings that take was built at.
    expect(takeExhausted(spent, { c: settings, themes: [] })).toBe(true);
    expect(takeExhausted(spent, { c: { ...settings, brewLevel: 0 }, themes: [] })).toBe(false);
  });

  it('is not spent once a lock the last take ran with is removed, and keeps its history', () => {
    const locked = { ...settings, lockedCards: ['Sol Ring', 'Skullclamp'] } as Customization;
    const history = nextTakes(
      taking({ lockedCards: ['Skullclamp', 'Sol Ring'] }),
      { takeDemoted: ['A'], takeSwapped: 2 } as GeneratedDeck,
      []
    );
    expect(history?.locks).toEqual(['Skullclamp', 'Sol Ring']);
    expect(takeExhausted(history, { c: locked, themes: [] })).toBe(true);
    // The hint's second way: removing a lock frees its card to be swapped.
    const unlocked = { ...settings, lockedCards: ['Sol Ring'] } as Customization;
    expect(takeExhausted(history, { c: unlocked, themes: [] })).toBe(false);
    // Locks are not in the settings key: the history still applies.
    expect(
      liveEarlierTakes(taking({ lockedCards: ['Sol Ring'], tempEarlierTakes: history }), [])
    ).toEqual(history);
    // A new lock frees nothing, so the take stays spent.
    const more = { ...locked, lockedCards: ['Sol Ring', 'Skullclamp', 'Ponder'] } as Customization;
    expect(takeExhausted(history, { c: more, themes: [] })).toBe(true);
  });

  it("saves a take's kept cards as ordinary picks: the protection is for one build", () => {
    const kept = { name: 'Skullclamp', isMustInclude: true, mustIncludeSource: 'take' };
    const locked = { name: 'Goblin King', isMustInclude: true, mustIncludeSource: 'user' };
    const plain = withoutTakeMarks({
      categories: { synergy: [kept, locked], lands: [] },
    } as unknown as GeneratedDeck);
    expect(plain.categories.synergy[0]).toEqual({ name: 'Skullclamp' });
    expect(plain.categories.synergy[1]).toBe(locked);
    expect(kept.isMustInclude).toBe(true); // the build's own copy is untouched
  });

  it('rides the regenerate state for the commander it was built for only', () => {
    const takes = { settings: key, takes: [['Goblin Lackey']] };
    const built = deck([card('Skullclamp', 'Artifact')], ['Skullclamp']);
    const withTakes = {
      ...built,
      generationContext: {
        ...built.generationContext,
        generatedList: { ...built.generationContext!.generatedList!, takes },
      },
    } as Deck;
    expect(earlierTakes(withTakes)).toEqual(takes);
    expect(regenerateState(withTakes, { anotherTake: true }).prefill.earlierTakes).toEqual(takes);
    expect(earlierTakes(built)).toBeUndefined();
    const swapped = { ...withTakes, commander: { name: 'Purphoros, God of the Forge' } } as Deck;
    expect(earlierTakes(swapped)).toBeUndefined();
  });
});
