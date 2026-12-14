// E1148: a card the player forces into a build (a typed must-include, a
// build-around seed, a lock) that the build's format doesn't allow is left out
// and named in the skip note, in every format. The live stress matrix (#3325)
// caught Sol Ring, Skullclamp and Swiftfoot Boots seated in Pauper Commander
// and Brawl with no word, and the app's own gate then refused the deck.
//
// The forced cards are real Scryfall cards with their real legalities
// (__fixtures__/forced-legality.fixture.json), not author-written ones.
import './__fixtures__/settings-mocks';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallCard, ScryfallSearchResponse } from '@/deck-builder/types';
import { searchCards } from '@/deck-builder/services/scryfall/client';
import { H } from './__fixtures__/settings-mocks';
import {
  COMMANDER,
  PDH_POOL,
  POOL,
  baseContext,
  customization,
} from './__fixtures__/settings-universe';
import { generateDeck, clearGenerationCache } from './deckGenerator';
import { checkDeckInvariants } from './deckInvariants';
import type { GenerationContext } from './deckGeneration/state';

const { cards: REAL } = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '__fixtures__/forced-legality.fixture.json'),
    'utf8'
  )
) as { cards: ScryfallCard[] };
for (const c of REAL) POOL.scMap.set(c.name, c);

type Deck = Awaited<ReturnType<typeof generateDeck>>;
const namesOf = (deck: Deck) =>
  Object.values(deck.categories)
    .flat()
    .map((c) => c.name);
const searchResult = (data: ScryfallCard[]): ScryfallSearchResponse => ({
  object: 'list',
  total_cards: data.length,
  has_more: false,
  data,
});

beforeEach(() => {
  H.reset();
  clearGenerationCache();
  vi.mocked(searchCards).mockImplementation(async () => searchResult([]));
});

function hardFindings(deck: Deck, ctx: GenerationContext) {
  return checkDeckInvariants(deck, ctx)
    .filter((v) => v.level === 'HARD')
    .filter((v) => ['legality', 'must-include', 'locked', 'build-around-seeds'].includes(v.check));
}

describe('a forced card the format does not allow', () => {
  it('in Pauper Commander: a must-include, a seed and a lock are left out and named', async () => {
    const ctx = baseContext();
    // Pauper Commander builds around an uncommon creature (E530).
    ctx.commander = { ...COMMANDER, rarity: 'uncommon' };
    ctx.customization = customization({
      mtgFormat: 'paupercommander',
      mustIncludeCards: ['Sol Ring', 'Arcane Signet'],
      buildAroundCards: ['Skullclamp'],
      lockedCards: ['Swiftfoot Boots', 'Thought Vessel'],
    });
    vi.mocked(searchCards).mockImplementation(async () => searchResult(PDH_POOL));
    const deck = await generateDeck(ctx);
    const names = namesOf(deck);
    for (const out of ['Sol Ring', 'Skullclamp', 'Swiftfoot Boots']) {
      expect(names).not.toContain(out);
    }
    // The legal control and a PDH-legal lock are seated as before.
    expect(names).toContain('Arcane Signet');
    expect(names).toContain('Thought Vessel');
    expect(deck.mustIncludeSkippedNote).toBe(
      "Couldn't include 3 of your must-include cards. " +
        'Swiftfoot Boots: not legal in Pauper Commander. ' +
        'Skullclamp: not legal in Pauper Commander. ' +
        'Sol Ring: not legal in Pauper Commander.'
    );
    expect(deck.buildAround?.find((r) => r.seed === 'Skullclamp')?.notSeated).toBe(true);
    expect(hardFindings(deck, ctx)).toEqual([]);
  });

  it('in Brawl: the illegal picks are left out, the Brawl-legal ones seated', async () => {
    const ctx = baseContext();
    ctx.commander = { ...COMMANDER, legalities: { ...COMMANDER.legalities, brawl: 'legal' } };
    ctx.customization = customization({
      deckFormat: 60,
      mtgFormat: 'brawl',
      mustIncludeCards: ['Sol Ring', 'Arcane Signet'],
      buildAroundCards: ['Skullclamp', 'Chromatic Lantern'],
      lockedCards: ['Swiftfoot Boots', 'Thought Vessel'],
    });
    const deck = await generateDeck(ctx);
    const names = namesOf(deck);
    for (const out of ['Sol Ring', 'Skullclamp', 'Thought Vessel']) {
      expect(names).not.toContain(out);
    }
    for (const kept of ['Arcane Signet', 'Chromatic Lantern', 'Swiftfoot Boots']) {
      expect(names).toContain(kept);
    }
    expect(deck.mustIncludeSkippedNote).toBe(
      "Couldn't include 3 of your must-include cards. " +
        'Thought Vessel: not legal in Brawl. ' +
        'Skullclamp: not legal in Brawl. ' +
        'Sol Ring: not legal in Brawl.'
    );
    expect(hardFindings(deck, ctx)).toEqual([]);
  });

  it('in Commander: a banned must-include is left out and named as banned', async () => {
    const ctx = baseContext();
    ctx.customization = customization({ mustIncludeCards: ['Mana Crypt', 'Sol Ring'] });
    const deck = await generateDeck(ctx);
    const names = namesOf(deck);
    expect(names).not.toContain('Mana Crypt');
    expect(names).toContain('Sol Ring');
    expect(deck.mustIncludeSkippedNote).toBe(
      "Couldn't include 1 of your must-include card. Mana Crypt: banned in Commander."
    );
    expect(hardFindings(deck, ctx)).toEqual([]);
  });

  it('a combo-sourced pick the format does not allow is left out without a note', async () => {
    const ctx = baseContext();
    ctx.commander = { ...COMMANDER, legalities: { ...COMMANDER.legalities, brawl: 'legal' } };
    ctx.customization = customization({
      deckFormat: 60,
      mtgFormat: 'brawl',
      tempMustIncludeCards: ['Sol Ring'],
    });
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).not.toContain('Sol Ring');
    expect(deck.mustIncludeSkippedNote).toBeUndefined();
  });
});
