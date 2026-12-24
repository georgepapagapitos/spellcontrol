// E1148: a card the player forces into a build (a typed must-include, a
// build-around card, a lock, a card already in the deck) that the build's
// format doesn't allow is left out and named in the skip note, in every
// format, under the place the player chose it. The live stress matrix (#3325)
// caught Sol Ring, Skullclamp and Swiftfoot Boots seated in Pauper Commander
// and Brawl with no word, and the app's own gate then refused the deck.
//
// Two forced cards the deck page reads as legal are kept: a preview, not legal
// only until its set releases (the report says when), and a card with no
// legality on record.
//
// The forced cards are real Scryfall cards with their real legalities and
// release dates (__fixtures__/forced-legality.fixture.json), not author-written
// ones. Abyssal Lotus is a real preview (Feb 5, 2027); the clock is pinned.
import './__fixtures__/settings-mocks';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallCard, ScryfallSearchResponse } from '@/deck-builder/types';
import { getCardsByNames, searchCards } from '@/deck-builder/services/scryfall/client';
import { formatReleaseDate } from '@/lib/deck/card-release';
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

/** Abyssal Lotus's set is two months out on this date. */
const BEFORE_RELEASE = new Date('2026-12-14T12:00:00');
const AFTER_RELEASE = new Date('2027-03-01T12:00:00');

beforeEach(() => {
  H.reset();
  clearGenerationCache();
  vi.mocked(searchCards).mockImplementation(async () => searchResult([]));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(BEFORE_RELEASE);
});

afterEach(() => {
  vi.useRealTimers();
});

const CHECKED = ['legality', 'must-include', 'locked', 'build-around-seeds', 'report-consistency'];
function findings(deck: Deck, ctx: GenerationContext, level: 'HARD' | 'SOFT') {
  return checkDeckInvariants(deck, ctx)
    .filter((v) => v.level === level)
    .filter((v) => CHECKED.includes(v.check));
}

function pdhContext(): GenerationContext {
  const ctx = baseContext();
  // Pauper Commander builds around an uncommon creature (E530).
  ctx.commander = { ...COMMANDER, rarity: 'uncommon' };
  vi.mocked(searchCards).mockImplementation(async () => searchResult(PDH_POOL));
  return ctx;
}

function brawlContext(): GenerationContext {
  const ctx = baseContext();
  ctx.commander = { ...COMMANDER, legalities: { ...COMMANDER.legalities, brawl: 'legal' } };
  return ctx;
}

describe('a forced card the format does not allow', () => {
  it('in Pauper Commander: locks, build-around cards and must-includes are left out, each named where it was chosen', async () => {
    const ctx = pdhContext();
    ctx.customization = customization({
      mtgFormat: 'paupercommander',
      mustIncludeCards: ['Sol Ring', 'Arcane Signet'],
      buildAroundCards: ['Skullclamp', 'Burnished Hart'],
      lockedCards: ['Swiftfoot Boots', 'Thought Vessel'],
    });
    const deck = await generateDeck(ctx);
    const names = namesOf(deck);
    for (const out of ['Sol Ring', 'Skullclamp', 'Burnished Hart', 'Swiftfoot Boots']) {
      expect(names).not.toContain(out);
    }
    // The legal control and a PDH-legal lock are seated as before.
    expect(names).toContain('Arcane Signet');
    expect(names).toContain('Thought Vessel');
    expect(deck.mustIncludeSkippedNote).toBe(
      "Couldn't keep 1 locked card. Swiftfoot Boots: not legal in Pauper Commander. " +
        "Couldn't build around 2 cards. Skullclamp: not legal in Pauper Commander. " +
        'Burnished Hart: not legal in Pauper Commander. ' +
        "Couldn't include 1 of your must-include cards. Sol Ring: not legal in Pauper Commander."
    );
    for (const seed of ['Skullclamp', 'Burnished Hart']) {
      expect(deck.buildAround?.find((r) => r.seed === seed)?.notSeated).toBe(true);
    }
    expect(deck.forcedPreviewNote).toBeUndefined();
    expect(findings(deck, ctx, 'HARD')).toEqual([]);
  });

  it('in Pauper Commander: a card from the deck being filled reads as one from your deck', async () => {
    const ctx = pdhContext();
    ctx.customization = customization({ mtgFormat: 'paupercommander' });
    ctx.optimizeDeckCards = ['Sol Ring', 'Arcane Signet'];
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).not.toContain('Sol Ring');
    expect(namesOf(deck)).toContain('Arcane Signet');
    expect(deck.mustIncludeSkippedNote).toBe(
      "Couldn't keep 1 card from your deck. Sol Ring: not legal in Pauper Commander."
    );
    expect(findings(deck, ctx, 'HARD')).toEqual([]);
  });

  it('in Brawl: the illegal picks are left out, the Brawl-legal ones seated, and a preview is not honored', async () => {
    const ctx = brawlContext();
    ctx.customization = customization({
      deckFormat: 60,
      mtgFormat: 'brawl',
      mustIncludeCards: ['Sol Ring', 'Arcane Signet', 'Abyssal Lotus'],
      buildAroundCards: ['Skullclamp', 'Chromatic Lantern'],
      lockedCards: ['Swiftfoot Boots', 'Thought Vessel'],
    });
    const deck = await generateDeck(ctx);
    const names = namesOf(deck);
    for (const out of ['Sol Ring', 'Skullclamp', 'Thought Vessel', 'Abyssal Lotus']) {
      expect(names).not.toContain(out);
    }
    for (const kept of ['Arcane Signet', 'Chromatic Lantern', 'Swiftfoot Boots']) {
      expect(names).toContain(kept);
    }
    // Brawl takes only some sets, so a preview may never be legal there: the
    // deck page flags it, and the build leaves it out like any illegal card.
    expect(deck.mustIncludeSkippedNote).toBe(
      "Couldn't keep 1 locked card. Thought Vessel: not legal in Brawl. " +
        "Couldn't build around 1 card. Skullclamp: not legal in Brawl. " +
        "Couldn't include 2 of your must-include cards. Sol Ring: not legal in Brawl. " +
        'Abyssal Lotus: not legal in Brawl.'
    );
    expect(deck.forcedPreviewNote).toBeUndefined();
    expect(findings(deck, ctx, 'HARD')).toEqual([]);
  });

  it('in Commander: a banned must-include is left out and named as banned', async () => {
    const ctx = baseContext();
    ctx.customization = customization({ mustIncludeCards: ['Mana Crypt', 'Sol Ring'] });
    const deck = await generateDeck(ctx);
    const names = namesOf(deck);
    expect(names).not.toContain('Mana Crypt');
    expect(names).toContain('Sol Ring');
    expect(deck.mustIncludeSkippedNote).toBe(
      "Couldn't include 1 of your must-include cards. Mana Crypt: banned in Commander."
    );
    expect(findings(deck, ctx, 'HARD')).toEqual([]);
  });

  it('a combo-sourced pick the format does not allow is left out without a note', async () => {
    const ctx = brawlContext();
    ctx.customization = customization({
      deckFormat: 60,
      mtgFormat: 'brawl',
      tempMustIncludeCards: ['Sol Ring'],
    });
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).not.toContain('Sol Ring');
    expect(deck.mustIncludeSkippedNote).toBeUndefined();
    // The checker reads the silent skip as by design (SOFT), never HARD.
    expect(findings(deck, ctx, 'HARD')).toEqual([]);
  });
});

describe('a forced card the deck page reads as legal', () => {
  it('in Commander: a locked preview is kept, and the report says when its set comes out', async () => {
    const ctx = baseContext();
    ctx.customization = customization({ lockedCards: ['Abyssal Lotus'] });
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).toContain('Abyssal Lotus');
    expect(deck.mustIncludeSkippedNote).toBeUndefined();
    expect(deck.forcedPreviewNote).toBe(
      `Abyssal Lotus isn't out until ${formatReleaseDate('2027-02-05')}; it's in the deck anyway.`
    );
    expect(deck.forcedPreviewNote).toContain('2027');
    expect(findings(deck, ctx, 'HARD')).toEqual([]);
    expect(findings(deck, ctx, 'SOFT').map((v) => v.detail)).toContain(
      'Abyssal Lotus is a preview (forced pick, disclosed)'
    );
  });

  it('after the release date, a card still not legal is left out like any other', async () => {
    vi.setSystemTime(AFTER_RELEASE);
    const ctx = baseContext();
    ctx.customization = customization({ lockedCards: ['Abyssal Lotus'] });
    const deck = await generateDeck(ctx);
    expect(namesOf(deck)).not.toContain('Abyssal Lotus');
    expect(deck.mustIncludeSkippedNote).toBe(
      "Couldn't keep 1 locked card. Abyssal Lotus: not legal in Commander."
    );
    expect(deck.forcedPreviewNote).toBeUndefined();
    expect(findings(deck, ctx, 'HARD')).toEqual([]);
  });

  it('a forced card with no legality on record is kept: unknown is never a reason to drop it', async () => {
    const signet = REAL.find((c) => c.name === 'Arcane Signet')!;
    const { legalities: _unknown, ...noLegality } = structuredClone(signet);
    POOL.scMap.set('Arcane Signet', noLegality as ScryfallCard);
    try {
      const ctx = pdhContext();
      ctx.customization = customization({
        mtgFormat: 'paupercommander',
        mustIncludeCards: ['Arcane Signet'],
      });
      const deck = await generateDeck(ctx);
      expect(namesOf(deck)).toContain('Arcane Signet');
      expect(deck.mustIncludeSkippedNote).toBeUndefined();
      expect(findings(deck, ctx, 'HARD')).toEqual([]);
    } finally {
      POOL.scMap.set('Arcane Signet', signet);
    }
  });
});

// The weekly stress matrix (#3330): the intake judged a forced card by the one
// printing it fetched, a later pass seated another printing of it, and the
// report said "Couldn't build around Darksteel Ingot" about a deck holding it.
describe('the skip note', () => {
  it('does not name a card that a later pass seated', async () => {
    const real = vi.mocked(getCardsByNames).getMockImplementation()!;
    // Intake's fetch is the first ask for exactly the forced names; it gets an
    // uncommon printing, every later fetch gets the common one.
    let asked = false;
    vi.mocked(getCardsByNames).mockImplementation(async (names, ...rest) => {
      const found = await real(names, ...rest);
      if (!asked && names.length === 1 && names[0] === 'Creature_1') {
        asked = true;
        found.set('Creature_1', { ...found.get('Creature_1')!, rarity: 'uncommon' });
      }
      return found;
    });
    const ctx = baseContext();
    ctx.customization = customization({ maxRarity: 'common', lockedCards: ['Creature_1'] });
    const deck = await generateDeck(ctx);
    vi.mocked(getCardsByNames).mockImplementation(real);
    expect(asked).toBe(true);
    expect(namesOf(deck)).toContain('Creature_1');
    expect(deck.mustIncludeSkippedNote).toBeUndefined();
    expect(findings(deck, ctx, 'HARD').filter((v) => v.check === 'report-consistency')).toEqual([]);
  });
});
