import { describe, expect, it } from 'vitest';
import type { Deck } from '@/store/decks';
import { lastBuildNames } from './another-take';
import { regenerateState } from './regenerate-prefill';
import { regenerateSettings } from './save-generated-deck';
import type { Customization } from '@/deck-builder/types';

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
  });
});
