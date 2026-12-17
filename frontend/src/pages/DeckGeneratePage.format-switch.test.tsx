// @vitest-environment happy-dom
/**
 * Regenerate after a format switch (E1143): a deck built in one format and
 * converted to another regenerates in the format it has NOW. Each case runs
 * the real path: convertDeckFormat, then regenerateState, then the page's
 * prefill merge, and reads the deck-builder store the build would start from.
 */
import 'fake-indexeddb/auto';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-router-dom', async (importOriginal) => {
  const real = await importOriginal<typeof import('react-router-dom')>();
  return { ...real, useNavigate: () => vi.fn() };
});
vi.mock('../store/decks', () => ({
  useDecksStore: (sel: (s: { decks: unknown[]; createDeck: () => string }) => unknown) =>
    sel({ decks: [], createDeck: () => 'id' }),
}));
vi.mock('../store/auth', () => ({
  useAuth: <T,>(selector: (s: { status: string }) => T): T => selector({ status: 'authed' }),
}));
vi.mock('@/lib/sync', () => ({
  hasPullError: () => false,
  hasPulledOnce: () => true,
  isOnline: () => true,
  onSyncedChange: () => () => {},
}));
// The commander pre-fetches EDHREC data; this file is about the prefill.
vi.mock('@/deck-builder/services/edhrec/client', () => ({
  fetchCommanderData: () => Promise.resolve(null),
  fetchPartnerCommanderData: () => Promise.resolve(null),
}));
vi.mock('../components/deck/CommanderSearch', () => ({ CommanderSearch: () => null }));
vi.mock('../components/deck/CommanderProfileCard', () => ({ CommanderProfileCard: () => null }));
vi.mock('../components/deck/PartnerCommanderSelector', () => ({
  PartnerCommanderSelector: () => null,
}));
vi.mock('../components/deck/ThemePicker', () => ({ ThemePicker: () => null }));
vi.mock('../components/deck/DeckCustomizer', () => ({ DeckCustomizer: () => null }));
vi.mock('../components/deck/GenerationModePicker', () => ({ GenerationModePicker: () => null }));
vi.mock('../components/deck/GenerationTakeover', () => ({ GenerationTakeover: () => null }));

import { DeckGeneratePage } from './DeckGeneratePage';
import { useDeckBuilderStore, defaultCustomization } from '@/deck-builder/store';
import type { Customization, DeckFormat, ScryfallCard } from '@/deck-builder/types';
import { convertDeckFormat } from '@/lib/deck/convert-deck-format';
import { regenerateHref, regenerateState } from '@/lib/deck/regenerate-prefill';
import { fillFormatSettings } from '@/lib/deck/format-owned-settings';
import type { Deck, DeckCard } from '@/store/decks';

type Legal = 'legal' | 'not_legal' | 'banned';
function card(
  name: string,
  legal: { commander?: Legal; brawl?: Legal; paupercommander?: Legal } = {},
  over: Partial<ScryfallCard> = {}
): ScryfallCard {
  return {
    id: `sf-${name}`,
    name,
    type_line: 'Instant',
    oracle_text: '',
    rarity: 'common',
    color_identity: ['G'],
    legalities: { commander: 'legal', brawl: 'legal', paupercommander: 'legal', ...legal },
    ...over,
  } as unknown as ScryfallCard;
}

// An uncommon legendary creature: a legal commander in all three formats, so
// the conversion keeps it and Regenerate stays available.
const FYNN = card(
  'Fynn, the Fangbearer',
  {},
  { type_line: 'Legendary Creature — Human Warrior', rarity: 'uncommon' }
);
const SOL_RING = card('Sol Ring', { brawl: 'not_legal', paupercommander: 'banned' });
const RHYSTIC = card('Rhystic Study', { brawl: 'not_legal', paupercommander: 'not_legal' });
const BRAINSTORM = card('Brainstorm', { brawl: 'not_legal' });
const ELVES = card('Llanowar Elves');

const slot = (c: ScryfallCard, i: number): DeckCard => ({
  slotId: `s${i}`,
  card: c,
  allocatedCopyId: null,
  addedAt: i,
});

/** The player's own choices, none of them about the format. */
const PLAYER_SETTINGS = {
  brewLevel: 0.8,
  deckBudget: 120,
  saltTolerance: 1,
  comboCount: 2,
  maxRarity: 'rare',
  collectionStrategy: 'prefer',
} satisfies Partial<Customization>;

/** A generated deck built in `builtIn`: Sol Ring and Llanowar Elves locked,
 *  Rhystic Study and a card no longer in the deck typed as must-includes,
 *  Brainstorm added by hand since the build. */
function generatedDeck(builtIn: DeckFormat, lands: Partial<Customization>): Deck {
  return {
    id: 'deck-1',
    name: 'Fynn',
    format: builtIn,
    source: 'generated',
    commander: FYNN,
    partnerCommander: null,
    cards: [SOL_RING, RHYSTIC, ELVES, BRAINSTORM].map(slot),
    sideboard: [],
    considering: [],
    color: '#0a0',
    createdAt: 0,
    updatedAt: 0,
    generationContext: {
      customization: {
        ...PLAYER_SETTINGS,
        ...fillFormatSettings(builtIn),
        ...lands,
        landsExplicit: true,
        lockedCards: ['Sol Ring', 'Llanowar Elves'],
        mustIncludeCards: ['Rhystic Study', 'Typed In'],
        targetBracket: 3,
      },
      selectedThemes: [],
      targetBracket: 3,
      landCount: lands.landCount ?? fillFormatSettings(builtIn).landCount ?? 37,
      collectionMode: true,
      generatedList: {
        cards: ['Sol Ring', 'Rhystic Study', 'Llanowar Elves'],
        commanders: ['Fynn, the Fangbearer'],
        cut: [],
      },
    },
  } as unknown as Deck;
}

function regenerate(deck: Deck) {
  const href = regenerateHref(deck);
  const [pathname, search] = href.split('?');
  render(
    <MemoryRouter
      initialEntries={[{ pathname, search: `?${search}`, state: regenerateState(deck) }]}
    >
      <DeckGeneratePage />
    </MemoryRouter>
  );
  return useDeckBuilderStore.getState();
}

/** An earlier Commander build in this tab left typed lands in the store
 *  (reset() keeps a 99-card build's knobs), so a format-owned field the
 *  prefill doesn't write shows up as this, not as the default. */
const DIRTY_LANDS = { landCount: 40, nonBasicLandCount: 20, landsExplicit: true };

beforeEach(() => {
  localStorage.clear();
  useDeckBuilderStore.getState().reset();
  useDeckBuilderStore.getState().updateCustomization({ ...defaultCustomization, ...DIRTY_LANDS });
});

describe('Regenerate after a format switch builds in the new format', () => {
  it('Commander to Brawl: Brawl settings, illegal locks and must-includes dropped', () => {
    const deck = convertDeckFormat(
      generatedDeck('commander', { landCount: 35, nonBasicLandCount: 12 }),
      'brawl'
    );
    const s = regenerate(deck);

    expect(s.customization).toMatchObject(fillFormatSettings('brawl'));
    expect(s.customization.landsExplicit).toBe(false);
    expect(s.customization).toMatchObject({ ...PLAYER_SETTINGS, targetBracket: 3 });
    expect(s.customization.collectionMode).toBe(true);
    expect(s.customization.lockedCards).toEqual(['Llanowar Elves']);
    expect(s.customization.mustIncludeCards).toEqual(['Typed In']);
    // The edits still carry the cuts; the illegal addition is gone.
    expect(s.customization.mustIncludeCards).not.toContain('Brainstorm');
    expect(
      screen.getByText(
        "Sol Ring, Rhystic Study and Brainstorm aren't legal in Brawl, so this build leaves them out."
      )
    ).toBeTruthy();
  });

  it('Commander to Pauper Commander: PDH settings, its own illegal cards dropped', () => {
    const deck = convertDeckFormat(
      generatedDeck('commander', { landCount: 35, nonBasicLandCount: 12 }),
      'paupercommander'
    );
    const s = regenerate(deck);

    expect(s.customization.mtgFormat).toBe('paupercommander');
    expect(s.customization.deckFormat).toBe(defaultCustomization.deckFormat);
    // A land count set for the old format is format-owned: it does not carry,
    // and the EDHREC pre-fill is free to size the new one. The rest of the
    // land settings are written, whatever an earlier build left in the store.
    expect(s.customization.landCount).not.toBe(35);
    expect(s.userEditedLands).toBe(false);
    expect(s.customization.nonBasicLandCount).toBe(defaultCustomization.nonBasicLandCount);
    expect(s.customization.landsExplicit).toBe(false);
    expect(s.customization).toMatchObject({ ...PLAYER_SETTINGS, targetBracket: 3 });
    expect(s.customization.lockedCards).toEqual(['Llanowar Elves']);
    // Brainstorm is legal in PDH, so the hand-added card still rides along.
    expect(s.customization.mustIncludeCards).toEqual(['Typed In', 'Brainstorm']);
    expect(
      screen.getByText(
        "Sol Ring and Rhystic Study aren't legal in Pauper Commander, so this build leaves them out."
      )
    ).toBeTruthy();
  });

  it('Brawl to Commander: the 60-card deck and its lands do not come back', () => {
    const deck = convertDeckFormat(generatedDeck('brawl', {}), 'commander');
    const s = regenerate(deck);

    expect(s.customization).toMatchObject({
      mtgFormat: 'commander',
      deckFormat: defaultCustomization.deckFormat,
      nonBasicLandCount: defaultCustomization.nonBasicLandCount,
      landsExplicit: false,
    });
    expect(s.customization.landCount).not.toBe(23);
    expect(s.userEditedLands).toBe(false);
    expect(s.customization).toMatchObject({ ...PLAYER_SETTINGS, targetBracket: 3 });
    expect(s.customization.lockedCards).toEqual(['Sol Ring', 'Llanowar Elves']);
    expect(s.customization.mustIncludeCards).toEqual(['Rhystic Study', 'Typed In', 'Brainstorm']);
    expect(screen.queryByText(/so this build leaves/)).toBeNull();
  });

  it('drops the left-out line once the player picks another commander', () => {
    const deck = convertDeckFormat(
      generatedDeck('commander', { landCount: 35, nonBasicLandCount: 12 }),
      'brawl'
    );
    regenerate(deck);
    expect(screen.getByText(/so this build leaves them out/)).toBeTruthy();
    act(() => useDeckBuilderStore.getState().setCommander(card('Another Commander')));
    expect(screen.queryByText(/so this build leaves/)).toBeNull();
  });

  it('a same-format regenerate replays every saved setting, as before', () => {
    const s = regenerate(generatedDeck('commander', { landCount: 35, nonBasicLandCount: 12 }));
    expect(s.customization).toMatchObject({
      mtgFormat: 'commander',
      landCount: 35,
      nonBasicLandCount: 12,
      landsExplicit: true,
      lockedCards: ['Sol Ring', 'Llanowar Elves'],
      mustIncludeCards: ['Rhystic Study', 'Typed In', 'Brainstorm'],
    });
    expect(s.userEditedLands).toBe(true);
    expect(screen.queryByText(/so this build leaves/)).toBeNull();
  });
});
