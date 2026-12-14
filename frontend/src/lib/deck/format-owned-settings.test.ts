import { describe, expect, it } from 'vitest';
import type { Customization } from '@/deck-builder/types';
import { defaultCustomization } from '@/deck-builder/store';
import {
  DEFAULT_DECK_FORMAT,
  DEFAULT_LAND_COUNT,
  DEFAULT_NONBASIC_LAND_COUNT,
} from '@/deck-builder/lib/constants/customization-defaults';
import { deckBuildOf } from '@/deck-builder/services/deckBuilder/analysisTargets';
import type { Deck } from '@/store/decks';
import { builtInAnotherFormat, withCurrentFormat } from './format-owned-settings';

describe('the 99-card defaults', () => {
  it("match the builder's own defaults", () => {
    expect(defaultCustomization).toMatchObject({
      deckFormat: DEFAULT_DECK_FORMAT,
      landCount: DEFAULT_LAND_COUNT,
      nonBasicLandCount: DEFAULT_NONBASIC_LAND_COUNT,
    });
  });
});

describe('builtInAnotherFormat', () => {
  it('reads a build with no settings as a 99-card build', () => {
    expect(builtInAnotherFormat(undefined, 'commander')).toBe(false);
    expect(builtInAnotherFormat(null, 'paupercommander')).toBe(false);
    expect(builtInAnotherFormat(undefined, 'brawl')).toBe(true);
  });

  it('reads settings without a format as a Commander build', () => {
    expect(builtInAnotherFormat({ landCount: 36 }, 'commander')).toBe(false);
    expect(builtInAnotherFormat({ landCount: 36 }, 'paupercommander')).toBe(true);
  });
});

describe('withCurrentFormat', () => {
  it("stamps the deck's format and keeps the rest when the build matches it", () => {
    expect(withCurrentFormat({ landCount: 34, landsExplicit: true }, 'commander')).toEqual({
      landCount: 34,
      landsExplicit: true,
      mtgFormat: 'commander',
    });
  });
});

// E1143: the analysis grades a generated deck against the plan it was built
// to. Commander and Pauper Commander are both 99 cards, so the deck-size
// guard in deriveAnalysisTargets lets a switched build's land count through.
describe('deckBuildOf after a format switch', () => {
  const deck = (format: Deck['format'], customization?: Partial<Customization>) => ({
    format,
    generationContext: {
      selectedThemes: [],
      targetBracket: 'all' as const,
      landCount: customization?.landCount ?? 37,
      collectionMode: false,
      ...(customization && { customization }),
    },
  });
  const commanderBuild = { mtgFormat: 'commander', landCount: 34, nonBasicLandCount: 12 } as const;

  it('Commander to Pauper Commander: graded against the default lands, not the 34 typed', () => {
    expect(deckBuildOf(deck('paupercommander', commanderBuild))?.settings).toMatchObject({
      deckFormat: 99,
      landCount: 37,
      nonBasicLandCount: 15,
    });
  });

  it('Brawl to Commander: graded as 99 cards', () => {
    const brawl = { mtgFormat: 'brawl', deckFormat: 60, landCount: 23, nonBasicLandCount: 9 };
    expect(deckBuildOf(deck('commander', brawl as Partial<Customization>))?.settings).toMatchObject(
      { deckFormat: 99, landCount: 37, nonBasicLandCount: 15 }
    );
  });

  it('a deck in its build format, or saved without settings, reads its own build', () => {
    expect(deckBuildOf(deck('commander', commanderBuild))?.settings).toMatchObject({
      deckFormat: 99,
      landCount: 34,
      nonBasicLandCount: 12,
    });
    const legacy = deck('paupercommander');
    legacy.generationContext.landCount = 36;
    expect(deckBuildOf(legacy)?.settings.landCount).toBe(36);
  });
});
