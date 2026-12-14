// @vitest-environment node
//
// E1143: a deck switched to another format keeps its saved build, and Coach
// holds it to the CURRENT format's deck size and lands, not the old build's.
import { describe, expect, it } from 'vitest';
import type { Customization } from '@/deck-builder/types';
import { coachCustomization } from './coach-objective';

type Saved = Parameters<typeof coachCustomization>[0];

const PLAYER = { brewLevel: 0.8, deckBudget: 120, saltTolerance: 1 } as const;

function deck(format: Saved['format'], customization: Partial<Customization>): Saved {
  return {
    format,
    commander: null,
    partnerCommander: null,
    cards: [],
    bracketOverride: null,
    generationContext: {
      selectedThemes: [],
      targetBracket: 3,
      landCount: customization.landCount ?? 37,
      collectionMode: false,
      customization: { ...PLAYER, currency: 'USD', ...customization },
    },
  } as unknown as Saved;
}

const COMMANDER_BUILD = {
  mtgFormat: 'commander',
  deckFormat: 99,
  landCount: 34,
  nonBasicLandCount: 12,
  landsExplicit: true,
} as const;
const BRAWL_BUILD = {
  mtgFormat: 'brawl',
  deckFormat: 60,
  landCount: 23,
  nonBasicLandCount: 9,
  landsExplicit: true,
} as const;

describe('coachCustomization after a format switch', () => {
  it('Commander to Pauper Commander: the old land counts do not carry', () => {
    expect(coachCustomization(deck('paupercommander', COMMANDER_BUILD))).toMatchObject({
      ...PLAYER,
      mtgFormat: 'paupercommander',
      deckFormat: 99,
      landCount: 37,
      nonBasicLandCount: 15,
      landsExplicit: false,
    });
  });

  it('Brawl to Commander: held to 99 cards and the default lands, not 60 and 23', () => {
    expect(coachCustomization(deck('commander', BRAWL_BUILD))).toMatchObject({
      ...PLAYER,
      mtgFormat: 'commander',
      deckFormat: 99,
      landCount: 37,
      nonBasicLandCount: 15,
      landsExplicit: false,
    });
  });

  it('a deck still in its build format keeps the land counts it was built with', () => {
    expect(coachCustomization(deck('commander', COMMANDER_BUILD))).toMatchObject({
      ...PLAYER,
      ...COMMANDER_BUILD,
    });
    expect(coachCustomization(deck('brawl', BRAWL_BUILD))).toMatchObject({
      ...PLAYER,
      ...BRAWL_BUILD,
    });
  });
});
