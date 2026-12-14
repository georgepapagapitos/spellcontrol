// @vitest-environment node
//
// E1150 at the generator's entry. The live stress matrix asked for a Pauper
// Commander deck led by Rishkar, Peema Renegade and got "Rishkar, Peema
// Renegade isn't an uncommon creature": its default printing is rare, but
// Commander Masters printed it at uncommon, which is what PDH asks. The cards
// are real Scryfall printings (lib/deck/__fixtures__/pdh-rarity.fixture.json).
//
// The PDH rarity snapshot loads on demand, and nothing in this file loads it
// first: generateDeck has to wait for it before it judges the commander.
// The gate is wrapped so a commander that passes stops right after it.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScryfallCard } from '@/deck-builder/types';
import { customization } from './__fixtures__/settings-universe';

vi.mock('./commanderEligibility', async (orig) => {
  const real = await orig<typeof import('./commanderEligibility')>();
  return {
    ...real,
    assertCommandersEligible: (ctx: Parameters<typeof real.assertCommandersEligible>[0]) => {
      real.assertCommandersEligible(ctx);
      throw new Error('past the gate');
    },
  };
});

import { generateDeck } from './deckGenerator';
import { CommanderIneligibleError } from './commanderEligibility';

const here = dirname(fileURLToPath(import.meta.url));
const { cards } = JSON.parse(
  readFileSync(resolve(here, '../../../lib/deck/__fixtures__/pdh-rarity.fixture.json'), 'utf8')
) as { cards: ScryfallCard[] };
const at = (name: string, set: string) =>
  structuredClone(cards.find((c) => c.name === name && c.set === set) as ScryfallCard);

const build = (commander: ScryfallCard) =>
  generateDeck({
    commander,
    partnerCommander: null,
    colorIdentity: commander.color_identity,
    customization: customization({ mtgFormat: 'paupercommander' }),
  });

describe('generateDeck in Pauper Commander', () => {
  it.each([
    ['Rishkar, Peema Renegade', 'j25'],
    ['Tatyova, Benthic Druid', 'sds'],
    ['Goreclaw, Terror of Qal Sisma', 'm19'],
  ])('builds for %s from its non-uncommon printing (%s)', async (name, set) => {
    await expect(build(at(name, set))).rejects.toThrow('past the gate');
  });

  it.each([
    [
      'Meren of Clan Nel Toth',
      'tdc',
      "Meren of Clan Nel Toth isn't an uncommon creature, so it can't lead a Pauper Commander deck.",
    ],
    [
      'Boon Satyr',
      'pio',
      'Boon Satyr was printed at uncommon only on Arena, and Pauper Commander counts only paper and MTGO printings.',
    ],
  ])('refuses %s (%s), never printed at uncommon in paper or on MTGO', async (name, set, why) => {
    const run = build(at(name, set));
    await expect(run).rejects.toBeInstanceOf(CommanderIneligibleError);
    await expect(run).rejects.toThrow(why);
  });
});
