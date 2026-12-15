import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { defaultCustomization, SETTING_SCOPE, useDeckBuilderStore, withDefaults } from './index';
import type { Customization } from '@/deck-builder/types';
import { useCurrencyStore } from '@/lib/collection/currency';
import type { ScryfallCard, ThemeResult } from '@/deck-builder/types';
import { plannedLandCount } from '@/deck-builder/lib/constants/archetypes';
import { calculateTargetCounts } from '@/deck-builder/services/deckBuilder/targetCounts';

// Whole-state snapshot taken before any test mutates it — action closures
// are captured at store-create time, so replacing state with this is a clean
// reset.
const initialState = { ...useDeckBuilderStore.getState() };

const store = () => useDeckBuilderStore.getState();

function card(overrides: Partial<ScryfallCard>): ScryfallCard {
  return { name: 'C', id: 'id', color_identity: [], ...overrides } as ScryfallCard;
}

beforeEach(() => {
  localStorage.clear();
  useCurrencyStore.getState().setCurrency('USD');
  useDeckBuilderStore.setState(initialState, true);
});

describe('useDeckBuilderStore — defaults', () => {
  it('defaults collectionStrategy to free copies (available), not owned-any', () => {
    expect(store().customization.collectionStrategy).toBe('available');
  });
});

describe('useDeckBuilderStore — commander selection', () => {
  it('setCommander derives the combined color identity and resets theme state', () => {
    store().setEdhrecThemes([{ name: 'tokens', count: 1 } as never]);
    store().setCommander(card({ color_identity: ['U', 'R'] }));
    const s = store();
    expect(s.commander?.color_identity).toEqual(['U', 'R']);
    expect(s.colorIdentity.sort()).toEqual(['R', 'U']);
    expect(s.edhrecThemes).toEqual([]);
    expect(s.themeSource).toBe('local');
  });

  it('setPartnerCommander merges both color identities', () => {
    store().setCommander(card({ color_identity: ['W'] }));
    store().setPartnerCommander(card({ color_identity: ['B'] }));
    expect(store().colorIdentity.sort()).toEqual(['B', 'W']);
  });

  it("setPartnerCommander clears the last build's take, as setCommander does", () => {
    store().setCommander(card({ color_identity: ['W'] }));
    store().updateCustomization({
      tempDemotedCards: ['Swords to Plowshares'],
      tempEarlierTakes: { settings: 'x', takes: [['Path to Exile']] },
      tempTakeLands: ['Command Tower'],
      bannedCards: ['Armageddon'],
    });
    store().setPartnerCommander(card({ color_identity: ['B'] }));
    const c = store().customization;
    expect(c.tempDemotedCards).toEqual([]);
    expect(c.tempEarlierTakes).toBeUndefined();
    expect(c.tempTakeLands).toEqual([]);
    expect(c.bannedCards).toEqual(['Armageddon']);
  });

  it('setChosenColor stamps only the commander that chooses, and keeps the partner', () => {
    const chooses =
      'If Clara Oswald is your commander, choose a color before the game begins. Clara Oswald is the chosen color.';
    store().setCommander(card({ name: 'The Tenth Doctor', color_identity: ['U', 'R'] }));
    store().setPartnerCommander(card({ name: 'Clara Oswald', oracle_text: chooses }));
    expect(store().colorIdentity.sort()).toEqual(['R', 'U']);

    store().setChosenColor('W');
    const s = store();
    expect(s.partnerCommander?.name).toBe('Clara Oswald');
    expect(s.partnerCommander?.color_identity).toEqual(['W']);
    expect(s.commander?.color_identity).toEqual(['U', 'R']);
    expect(s.colorIdentity.sort()).toEqual(['R', 'U', 'W']);

    // Changing the choice replaces it rather than accumulating colors.
    store().setChosenColor('G');
    expect(store().colorIdentity.sort()).toEqual(['G', 'R', 'U']);
  });

  it('setCommander(null) clears the commander', () => {
    store().setCommander(card({ color_identity: ['G'] }));
    store().setCommander(null);
    expect(store().commander).toBeNull();
    expect(store().colorIdentity).toEqual([]);
  });

  it('setCommander clears must-include cards (commander-scoped intent)', () => {
    store().setCommander(card({ color_identity: ['G'] }));
    store().updateCustomization({
      mustIncludeCards: ['Sol Ring'],
      tempMustIncludeCards: ['Ashnod, Flesh Mechanist'],
      bannedCards: ['Armageddon'],
    });
    store().setCommander(card({ color_identity: ['U'] }));
    const c = store().customization;
    expect(c.mustIncludeCards).toEqual([]);
    expect(c.tempMustIncludeCards).toEqual([]);
    // Excluded cards are commander-agnostic preferences and survive.
    expect(c.bannedCards).toEqual(['Armageddon']);
  });
});

describe('useDeckBuilderStore — theme state', () => {
  it('setEdhrecThemes flips the source to edhrec', () => {
    store().setEdhrecThemes([{ name: 'aristocrats', count: 5 } as never]);
    expect(store().themeSource).toBe('edhrec');
    expect(store().edhrecThemes).toHaveLength(1);
  });

  it('toggleThemeSelection flips a single theme', () => {
    const themes: ThemeResult[] = [
      { name: 'tokens', isSelected: false } as ThemeResult,
      { name: 'lifegain', isSelected: false } as ThemeResult,
    ];
    store().setSelectedThemes(themes);
    store().toggleThemeSelection('tokens');
    const sel = store().selectedThemes;
    expect(sel.find((t) => t.name === 'tokens')?.isSelected).toBe(true);
    expect(sel.find((t) => t.name === 'lifegain')?.isSelected).toBe(false);
  });

  it('setThemesError forces the source back to local', () => {
    store().setEdhrecThemes([]);
    expect(store().themeSource).toBe('edhrec');
    store().setThemesError('boom');
    expect(store().themesError).toBe('boom');
    expect(store().themeSource).toBe('local');
  });

  it('setThemesError(null) leaves the source untouched', () => {
    store().setEdhrecThemes([]);
    store().setThemesError(null);
    expect(store().themeSource).toBe('edhrec');
  });
});

describe('useDeckBuilderStore — customization persistence', () => {
  it('updateCustomization merges and persists banned cards', () => {
    store().updateCustomization({ bannedCards: ['Sol Ring'] });
    expect(store().customization.bannedCards).toEqual(['Sol Ring']);
    expect(JSON.parse(localStorage.getItem('mtg-deck-builder-banned-cards')!)).toEqual([
      'Sol Ring',
    ]);
  });

  it('updateCustomization writes currency through to the app-wide setting and persists arena-only', () => {
    store().updateCustomization({ currency: 'EUR', arenaOnly: true });
    expect(useCurrencyStore.getState().currency).toBe('EUR');
    expect(localStorage.getItem('spellcontrol:currency')).toBe('EUR');
    expect(localStorage.getItem('mtg-deck-builder-arena-only')).toBe('true');
  });

  it('mirrors an app-wide currency switch into customization', () => {
    useCurrencyStore.getState().setCurrency('EUR');
    expect(store().customization.currency).toBe('EUR');
    useCurrencyStore.getState().setCurrency('USD');
    expect(store().customization.currency).toBe('USD');
  });

  it('updateCustomization leaves unrelated fields and storage alone', () => {
    store().updateCustomization({ landCount: 40 });
    expect(store().customization.landCount).toBe(40);
    expect(localStorage.getItem('mtg-deck-builder-banned-cards')).toBeNull();
  });
});

describe('useDeckBuilderStore — deck history', () => {
  it('pushDeckHistory prepends an entry with a generated id + timestamp', () => {
    store().pushDeckHistory({ action: 'add', cardName: 'Llanowar Elves' });
    const [entry] = store().deckHistory;
    expect(entry.cardName).toBe('Llanowar Elves');
    expect(entry.id).toBeTruthy();
    expect(entry.timestamp).toBeGreaterThan(0);
  });

  it('caps history at 50 entries, newest first', () => {
    for (let i = 0; i < 55; i++) {
      store().pushDeckHistory({ action: 'add', cardName: `Card ${i}` });
    }
    const hist = store().deckHistory;
    expect(hist).toHaveLength(50);
    expect(hist[0].cardName).toBe('Card 54');
  });

  it('clearDeckHistory empties the list', () => {
    store().pushDeckHistory({ action: 'add', cardName: 'X' });
    store().clearDeckHistory();
    expect(store().deckHistory).toEqual([]);
  });
});

describe('useDeckBuilderStore — loading / error / reset', () => {
  it('setLoading tracks the flag and message', () => {
    store().setLoading(true, 'Generating…');
    expect(store().isLoading).toBe(true);
    expect(store().loadingMessage).toBe('Generating…');
    store().setLoading(false);
    expect(store().loadingMessage).toBe('');
  });

  it('setError stores the message', () => {
    store().setError('failed');
    expect(store().error).toBe('failed');
  });

  it('reset clears commander/deck state and puts every setting back to its default', () => {
    store().updateCustomization({ landCount: 41 });
    store().setCommander(card({ color_identity: ['R'] }));
    store().setLoading(true, 'busy');
    store().reset();
    const s = store();
    expect(s.commander).toBeNull();
    expect(s.isLoading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.customization.landCount).toBe(defaultCustomization.landCount);
  });

  it('reset clears must-include cards so a past build cannot leak into a fresh page', () => {
    store().setCommander(card({ color_identity: ['R'] }));
    store().updateCustomization({
      mustIncludeCards: ['Lightning Bolt'],
      tempMustIncludeCards: ['Sol Ring'],
    });
    store().reset();
    expect(store().customization.mustIncludeCards).toEqual([]);
    expect(store().customization.tempMustIncludeCards).toEqual([]);
  });
});

// A Regenerate replays every setting of its source deck, hidden flags included,
// and "Keep my edits" writes the deck's cuts into tempBannedCards. Leaving it
// must not shape the next new deck: reset() is what every fresh visit runs.
describe('useDeckBuilderStore — a fresh visit starts from the defaults', () => {
  const SCOPES = ['setting', 'preference', 'format', 'oneShot'];

  it('classifies every customization field', () => {
    for (const key of Object.keys(defaultCustomization)) {
      expect(SCOPES, `${key} has no scope in SETTING_SCOPE`).toContain(
        SETTING_SCOPE[key as keyof Customization]
      );
    }
  });

  it('drops a regenerate’s replayed settings, hidden flags included, and keeps the preferences', () => {
    useCurrencyStore.getState().setCurrency('EUR');
    store().updateCustomization({
      targetBracket: 4,
      deckBudget: 120,
      brewLevel: 1,
      collectionMode: true,
      collectionStrategy: 'full',
      collectionOwnedPercent: 40,
      lockedCards: ['Skullclamp'],
      tempoPacing: 'late-game',
      generationMode: 'historical',
      historicalYear: 1997,
      permanentsOnly: true,
      balancedRoles: false,
      priceSanity: false,
      archetypeBlend: true,
      wholeDeckSearch: false,
      discoveryPicks: false,
      manaPhilosophy: { reliable: 20, greedy: 4, spelllands: 0, budget: 0 },
      landsExplicit: true,
      bannedCards: ['Cyclonic Rift'],
      banLists: [{ id: 'b', name: 'Mine', cards: ['Sol Ring'], isPreset: false, enabled: true }],
      arenaOnly: true,
      appliedExcludeLists: [{ id: 'x', name: 'Excl' } as never],
    });
    store().reset();
    const c = store().customization;
    for (const [key, scope] of Object.entries(SETTING_SCOPE)) {
      if (scope === 'preference' || key === 'mtgFormat') continue;
      expect(c[key as keyof Customization], key).toEqual(
        defaultCustomization[key as keyof Customization]
      );
    }
    expect(c.mtgFormat).toBe('commander');
    expect(c.currency).toBe('EUR');
    expect(c.bannedCards).toEqual(['Cyclonic Rift']);
    expect(c.banLists).toHaveLength(1);
    expect(c.arenaOnly).toBe(true);
    expect(c.appliedExcludeLists).toHaveLength(1);
  });

  it('clears the carried cuts and combo picks on reset, so no card stays banned unseen', () => {
    store().updateCustomization({ tempBannedCards: ['Sol Ring'], tempMustIncludeCards: ['Bolt'] });
    store().reset();
    expect(store().customization.tempBannedCards).toEqual([]);
    expect(store().customization.tempMustIncludeCards).toEqual([]);
  });

  it('clears the carried cuts on a commander change', () => {
    store().updateCustomization({ tempBannedCards: ['Sol Ring'], tempMustIncludeCards: ['Bolt'] });
    store().setCommander(card({ name: 'Other', color_identity: ['G'] }));
    expect(store().customization.tempBannedCards).toEqual([]);
    expect(store().customization.tempMustIncludeCards).toEqual([]);
  });

  it('withDefaults writes every key, so a patch clears an optional flag', () => {
    const patch = withDefaults({ ...defaultCustomization, priceSanity: false }, ['setting']);
    expect(Object.keys(patch).sort()).toEqual(Object.keys(SETTING_SCOPE).sort());
    expect('priceSanity' in patch && patch.priceSanity).toBeUndefined();
  });
});

describe('useDeckBuilderStore — swapDeckCard', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is a no-op when there is no generated deck', () => {
    expect(() => store().swapDeckCard(card({ name: 'A' }), card({ name: 'B' }))).not.toThrow();
    expect(store().generatedDeck).toBeNull();
  });

  it('applies a successful swap to the generated deck', () => {
    const deck = {
      commander: null,
      partnerCommander: null,
      categories: {
        lands: [],
        ramp: [],
        cardDraw: [],
        singleRemoval: [],
        boardWipes: [],
        creatures: [card({ name: 'Old Creature', type_line: 'Creature — Elf' })],
        synergy: [],
        utility: [],
      },
      stats: {
        totalCards: 1,
        averageCmc: 0,
        manaCurve: {},
        colorDistribution: {},
        typeDistribution: {},
      },
    };
    useDeckBuilderStore.setState({ generatedDeck: deck as never });
    store().swapDeckCard(
      card({ name: 'Old Creature', type_line: 'Creature — Elf' }),
      card({ name: 'New Creature', type_line: 'Creature — Goblin' })
    );
    const names = store().generatedDeck!.categories.creatures.map((c) => c.name);
    expect(names).toContain('New Creature');
    expect(names).not.toContain('Old Creature');
  });
});

// E1142: a stored land count outside the format's range (an old save, a
// prefill, a format switch) is held to it when it reaches the store, so the
// slider, the plan and the clamp note read one number.
describe('useDeckBuilderStore — land count normalization', () => {
  it.each([
    // [deckFormat, stored landCount, held]
    [60, 37, 27],
    [99, 45, 42],
    [99, 20, 32],
    [40, 37, 18],
  ])('holds deckFormat %i with %i lands to %i', (deckFormat, landCount, held) => {
    store().updateCustomization({ deckFormat, landCount, nonBasicLandCount: 30 });
    const cz = store().customization;
    expect(cz.landCount).toBe(held);
    expect(cz.nonBasicLandCount).toBe(Math.min(30, held));
    // The slider's number, the plan's and the stored one agree. The clamp note
    // is written only when the asked count differs from the planned one, and a
    // typed count's land miss asks for cz.landCount: both read the slider's.
    expect(plannedLandCount(cz.deckFormat, cz.landCount)).toBe(cz.landCount);
    expect(calculateTargetCounts(cz).composition.lands).toBe(cz.landCount);
  });

  it('holds the stored count when only the format changes', () => {
    store().updateCustomization({ landCount: 40 });
    store().updateCustomization({ deckFormat: 60 });
    expect(store().customization.landCount).toBe(27);
  });

  it('leaves a count inside the range alone', () => {
    store().updateCustomization({ deckFormat: 60, landCount: 23, nonBasicLandCount: 8 });
    expect(store().customization).toMatchObject({ landCount: 23, nonBasicLandCount: 8 });
  });
});
