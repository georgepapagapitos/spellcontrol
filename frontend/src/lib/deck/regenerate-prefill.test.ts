import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCurrentCardsByName = vi.fn();
vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getCurrentCardsByName: (names: string[]) => getCurrentCardsByName(names),
}));

import {
  canRegenerate,
  illegalCardsNote,
  openRegenerate,
  regenerateHref,
  regenerateState,
} from './regenerate-prefill';
import { earlierTakes, lastBuildLands, lastBuildNames } from './another-take';
import { lockedNames } from './deck-locks';
import { deckEdits } from './regenerate-edits';
import type { Deck } from '@/store/decks';
import { useToastsStore } from '@/store/toasts';

const commander = { id: 'k', name: 'Krenko, Mob Boss' } as unknown as Deck['commander'];

describe('regenerateHref', () => {
  it("lands on the generator in the deck's own format", () => {
    expect(regenerateHref({ format: 'paupercommander' } as Deck)).toBe(
      '/decks/new/generate?format=paupercommander'
    );
  });
});

describe('regenerateState', () => {
  it("carries the deck's own settings, themes and partner back to the generator", () => {
    const deck = {
      id: 'deck-1',
      format: 'commander',
      source: 'generated',
      commander,
      partnerCommander: null,
      generationContext: {
        customization: { brewLevel: 0.25 },
        selectedThemes: [
          { name: 'Goblins', slug: 'goblins', deckCount: 5200, popularityPercent: 40 },
        ],
        targetBracket: 3,
        landCount: 34,
        collectionMode: true,
      },
    } as unknown as Deck;
    const { prefill } = regenerateState(deck);
    expect(prefill.sourceDeckId).toBe('deck-1');
    expect(prefill.commander).toBe(commander);
    expect(prefill.customization).toEqual({ brewLevel: 0.25 });
    expect(prefill.themes).toEqual([
      { name: 'Goblins', slug: 'goblins', count: 5200, url: '', popularityPercent: 40 },
    ]);
    expect(prefill.targetBracket).toBe(3);
    expect(prefill.landCount).toBe(34);
    expect(prefill.collectionMode).toBe(true);
  });

  it('falls back to defaults for a deck saved without a generation context', () => {
    const deck = { id: 'd', format: 'commander', commander, generationContext: undefined };
    const { prefill } = regenerateState(deck as unknown as Deck);
    expect(prefill.themes).toEqual([]);
    expect(prefill.targetBracket).toBe('all');
    expect(prefill.landCount).toBe(37);
    expect(prefill.collectionMode).toBe(false);
  });
});

describe('regenerateState in the same format', () => {
  // main's builder before E1143 (as of #3315), verbatim: a regenerate that
  // never changed format must produce the exact same router state.
  function beforeE1143(deck: Deck) {
    const saved = deck.generationContext?.customization;
    const customization = !saved?.lockedCards?.length
      ? saved
      : { ...saved, lockedCards: [...lockedNames(deck)] };
    return {
      prefill: {
        sourceDeckId: deck.id,
        lastBuild: lastBuildNames(deck),
        lastBuildLands: lastBuildLands(deck),
        earlierTakes: earlierTakes(deck),
        format: deck.format,
        commander: deck.commander,
        partnerCommander: deck.partnerCommander,
        customization,
        edits: deckEdits(deck) ?? undefined,
        themes: (deck.generationContext?.selectedThemes ?? []).map((t) => ({
          name: t.name,
          slug: t.slug ?? '',
          count: t.deckCount ?? 0,
          url: '',
          popularityPercent: t.popularityPercent,
        })),
        targetBracket: deck.generationContext?.targetBracket ?? 'all',
        landCount: deck.generationContext?.landCount ?? 37,
        collectionMode: deck.generationContext?.collectionMode ?? false,
      },
    };
  }

  const solRing = { name: 'Sol Ring', type_line: 'Artifact', legalities: { brawl: 'not_legal' } };
  const added = { name: 'Brainstorm', type_line: 'Instant', legalities: { brawl: 'not_legal' } };
  const sameFormat = (format: Deck['format'], mtgFormat?: string) =>
    ({
      id: 'deck-1',
      format,
      source: 'generated',
      commander,
      partnerCommander: null,
      cards: [solRing, added].map((card, i) => ({ slotId: `s${i}`, card })),
      sideboard: [],
      generationContext: {
        customization: {
          ...(mtgFormat && { mtgFormat }),
          deckFormat: 60,
          landCount: 23,
          landsExplicit: true,
          lockedCards: ['Sol Ring', 'Cut Card'],
          mustIncludeCards: ['Sol Ring'],
        },
        selectedThemes: [],
        targetBracket: 2,
        landCount: 23,
        collectionMode: false,
        generatedList: { cards: ['Sol Ring'], commanders: ['Krenko, Mob Boss'], cut: [] },
      },
    }) as unknown as Deck;

  it.each([
    ['brawl', 'brawl'],
    ['commander', 'commander'],
    ['paupercommander', 'paupercommander'],
    // Saved before mtgFormat was recorded: a Commander build.
    ['commander', undefined],
  ] as const)('a %s deck built as %s replays byte for byte', (format, mtgFormat) => {
    const deck = sameFormat(format, mtgFormat);
    expect(JSON.stringify(regenerateState(deck))).toBe(JSON.stringify(beforeE1143(deck)));
  });

  // Saved before the settings were recorded at all (no customization): a
  // 99-card build, so a 99-card deck replays its land count as before.
  it.each(['commander', 'paupercommander'] as const)(
    'a %s deck saved without settings replays byte for byte',
    (format) => {
      const deck = sameFormat(format);
      delete (deck.generationContext as { customization?: unknown }).customization;
      expect(JSON.stringify(regenerateState(deck))).toBe(JSON.stringify(beforeE1143(deck)));
    }
  );
});

describe('regenerateState after a format switch judges legality as the deck page does', () => {
  // Built as Commander, now Brawl. Each card stands for one reading of its
  // stored copy.
  const stored = (name: string, legalities?: Record<string, string>) => ({
    name,
    type_line: 'Instant',
    ...(legalities && { legalities }),
  });
  const switched = () =>
    ({
      id: 'deck-1',
      format: 'brawl',
      source: 'generated',
      commander,
      partnerCommander: null,
      cards: [
        stored('No Data'),
        stored('Released Since', { brawl: 'not_legal' }),
        stored('Really Not Legal', { brawl: 'not_legal' }),
        stored('Banned', { brawl: 'banned' }),
      ].map((card, i) => ({ slotId: `s${i}`, card })),
      sideboard: [],
      generationContext: {
        customization: {
          mtgFormat: 'commander',
          lockedCards: ['No Data', 'Released Since', 'Really Not Legal', 'Banned'],
        },
        selectedThemes: [],
        targetBracket: 'all',
        landCount: 37,
        collectionMode: false,
      },
    }) as unknown as Deck;

  it('keeps a card with no legality data: an unknown never hides a card', () => {
    const { prefill } = regenerateState(switched());
    expect(prefill.customization?.lockedCards).toContain('No Data');
  });

  it('keeps a card the current card data calls legal, whatever its stored copy says', () => {
    const { prefill } = regenerateState(switched(), {
      currentlyLegal: new Set(['Released Since']),
    });
    expect(prefill.customization?.lockedCards).toEqual(['No Data', 'Released Since']);
    expect(prefill.illegalCards).toEqual(['Really Not Legal', 'Banned']);
  });

  it('openRegenerate looks the stale and banned cards up before it navigates', async () => {
    getCurrentCardsByName.mockReset();
    getCurrentCardsByName.mockResolvedValue(
      new Map([
        ['Released Since', { legalities: { brawl: 'legal' } }],
        ['Really Not Legal', { legalities: { brawl: 'not_legal' } }],
        ['Banned', { legalities: { brawl: 'banned' } }],
      ])
    );
    const navigate = vi.fn();
    const wait = openRegenerate(switched(), navigate);
    expect(navigate).not.toHaveBeenCalled();
    expect(await wait?.done).toBe(true);
    expect(navigate).toHaveBeenCalledOnce();
    expect(getCurrentCardsByName).toHaveBeenCalledWith([
      'Banned',
      'Really Not Legal',
      'Released Since',
    ]);
    const [href, { state }] = navigate.mock.calls[0];
    expect(href).toBe('/decks/new/generate?format=brawl');
    expect(state.prefill.illegalCards).toEqual(['Really Not Legal', 'Banned']);
  });

  it('openRegenerate keeps a card unbanned since its copy was stored', async () => {
    getCurrentCardsByName.mockResolvedValue(
      new Map([['Banned', { legalities: { brawl: 'legal' } }]])
    );
    const navigate = vi.fn();
    await openRegenerate(switched(), navigate)?.done;
    const { prefill } = navigate.mock.calls[0][1].state;
    expect(prefill.customization.lockedCards).toContain('Banned');
    expect(prefill.illegalCards).not.toContain('Banned');
  });

  it('openRegenerate falls back to the stored copies when the lookup fails, with no toast', async () => {
    useToastsStore.getState().clear();
    getCurrentCardsByName.mockRejectedValue(new Error('offline'));
    const navigate = vi.fn();
    expect(await openRegenerate(switched(), navigate)?.done).toBe(true);
    expect(navigate).toHaveBeenCalledOnce();
    expect(useToastsStore.getState().toasts).toEqual([]);
    expect(navigate.mock.calls[0][1].state.prefill.illegalCards).toEqual([
      'Released Since',
      'Really Not Legal',
      'Banned',
    ]);
  });

  describe('openRegenerate while a lookup waits', () => {
    // Each lookup waits until the test answers it.
    const answers: Array<(byName: Map<string, unknown>) => void> = [];
    beforeEach(() => {
      answers.length = 0;
      getCurrentCardsByName.mockReset();
      getCurrentCardsByName.mockImplementation(() => new Promise((r) => answers.push(r)));
    });
    const answerAll = () => answers.forEach((r) => r(new Map()));
    const other = () => ({ ...switched(), id: 'deck-2' }) as Deck;

    it('opens the deck of the latest click, once', async () => {
      const navigate = vi.fn();
      const first = openRegenerate(switched(), navigate)!;
      const second = openRegenerate(other(), navigate)!;
      // The earlier click was called off before its lookup started: one request.
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      answerAll();
      expect(await first.done).toBe(false);
      expect(await second.done).toBe(true);
      expect(navigate).toHaveBeenCalledOnce();
      expect(navigate.mock.calls[0][1].state.prefill.sourceDeckId).toBe('deck-2');
    });

    it('opens with the options of the latest click', async () => {
      const navigate = vi.fn();
      openRegenerate(switched(), navigate);
      const take = openRegenerate(switched(), navigate, { anotherTake: true })!;
      // The earlier click was called off before its lookup started: one request.
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      answerAll();
      await take.done;
      expect(navigate).toHaveBeenCalledOnce();
      expect(navigate.mock.calls[0][1].state.prefill.anotherTake).toBe(true);
    });

    it('opens nothing once cancelled (the surface was dismissed)', async () => {
      const navigate = vi.fn();
      const wait = openRegenerate(switched(), navigate)!;
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      wait.cancel();
      expect(await wait.done).toBe(false);
      answerAll();
      await new Promise((r) => setTimeout(r, 0));
      expect(navigate).not.toHaveBeenCalled();
    });

    it('opens nothing when the player has moved on by the time it ends', async () => {
      const navigate = vi.fn();
      let here = true;
      const wait = openRegenerate(switched(), navigate, { stillHere: () => here })!;
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      here = false;
      answerAll();
      expect(await wait.done).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('a click in the build format navigates at once and calls the wait off', async () => {
      const navigate = vi.fn();
      const wait = openRegenerate(switched(), navigate)!;
      const same = { ...switched(), format: 'commander' } as Deck;
      expect(openRegenerate(same, navigate)).toBeUndefined();
      expect(navigate).toHaveBeenCalledOnce();
      expect(navigate.mock.calls[0][0]).toBe('/decks/new/generate?format=commander');
      expect(await wait.done).toBe(false);
      await new Promise((r) => setTimeout(r, 0));
      expect(answers).toHaveLength(0);
      expect(navigate).toHaveBeenCalledOnce();
    });
  });

  it('openRegenerate navigates at once, with no lookup, for a deck in its build format', () => {
    getCurrentCardsByName.mockClear();
    const deck = { ...switched(), format: 'commander' } as Deck;
    const navigate = vi.fn();
    expect(openRegenerate(deck, navigate)).toBeUndefined();
    expect(navigate).toHaveBeenCalledWith('/decks/new/generate?format=commander', {
      state: regenerateState(deck),
    });
    expect(getCurrentCardsByName).not.toHaveBeenCalled();
  });
});

describe('illegalCardsNote', () => {
  it('names one card or several', () => {
    expect(illegalCardsNote(['Sol Ring'], 'Brawl')).toBe(
      "Sol Ring isn't legal in Brawl, so this build leaves it out."
    );
    expect(illegalCardsNote(['A', 'B', 'C', 'D', 'E'], 'Brawl')).toBe(
      "A, B, C and 2 more aren't legal in Brawl, so this build leaves them out."
    );
  });
});

describe('canRegenerate', () => {
  it('needs a generated deck with a commander', () => {
    expect(canRegenerate({ source: 'generated', commander })).toBe(true);
    expect(canRegenerate({ source: 'manual', commander })).toBe(false);
    expect(canRegenerate({ source: 'generated', commander: null })).toBe(false);
  });
});
