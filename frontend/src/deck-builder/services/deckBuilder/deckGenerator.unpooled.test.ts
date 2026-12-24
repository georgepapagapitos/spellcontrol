// The page's high-lift and battle cards are Coach's to read, not the
// generator's: routing them into its pool failed the quality gate (E1052).
// They sit in the page's `analysisOnly`, and a build must be the same with and
// without them, however strong their numbers look.
import { beforeEach, describe, expect, it } from 'vitest';
import { H, namesOf } from './__fixtures__/generationHarness';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { baseContext, edhrecData, mkEC, mkSC } from './__fixtures__/settings-universe';
import type { EDHRECCommanderData } from '@/deck-builder/types';

/** Each would top its type pass if the generator could see it. */
const UNPOOLED = [
  ['Lift Creature', 'Creature', 'Creature'],
  ['Lift Instant', 'Instant', 'Instant'],
  ['Lift Artifact', 'Artifact', 'Artifact'],
  ['Lift Land', 'Land', 'Unknown'],
  ['Lift Battle', 'Battle — Siege', 'Battle'],
] as const;

const withUnpooled = (): EDHRECCommanderData => ({
  ...edhrecData(),
  analysisOnly: UNPOOLED.map(([name, , primary]) => ({
    ...mkEC(name, primary, 99),
    synergy: 0.9,
  })),
});

async function build(page: () => EDHRECCommanderData, themed: boolean) {
  H.reset();
  clearGenerationCache();
  for (const [name, type] of UNPOOLED) H.extraCards.set(name, mkSC(name, type, 2));
  H.commanderPages.set(baseContext().commander.name, page);
  H.themePages.set('lift', page);
  return generateDeck({
    ...baseContext(),
    selectedThemes: themed
      ? [{ name: 'Lift', slug: 'lift', source: 'edhrec', isSelected: true }]
      : [],
  });
}

beforeEach(() => H.reset());

describe('generation never draws from the unpooled cards', () => {
  for (const themed of [false, true]) {
    it(`builds the same deck with them on the ${themed ? 'theme' : 'commander'} page`, async () => {
      const without = namesOf(await build(edhrecData, themed));
      const withThem = namesOf(await build(withUnpooled, themed));
      for (const [name] of UNPOOLED) expect(withThem).not.toContain(name);
      expect(withThem).toEqual(without);
    });
  }
});
