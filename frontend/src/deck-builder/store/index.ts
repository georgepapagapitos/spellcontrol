import { logger } from '@/lib/util/logger';
import { create } from 'zustand';
import {
  DEFAULT_DECK_FORMAT,
  DEFAULT_LAND_COUNT,
  DEFAULT_NONBASIC_LAND_COUNT,
} from '@/deck-builder/lib/constants/customization-defaults';
import type {
  AppState,
  Customization,
  ScryfallCard,
  GeneratedDeck,
  EDHRECTheme,
  ThemeResult,
  DeckHistoryEntry,
} from '@/deck-builder/types';
import { getCurrency, useCurrencyStore } from '@/lib/collection/currency';
import { swapCard } from '@/deck-builder/services/deckBuilder/cardSwap';
import { choosesColorBeforeGame, withChosenColor } from '@/deck-builder/lib/partnerUtils';
import { plannedLandCount } from '@/deck-builder/lib/constants/archetypes';

const LS = {
  bannedCards: 'mtg-deck-builder-banned-cards',
  banLists: 'mtg-deck-builder-ban-lists',
  excludeLists: 'mtg-deck-builder-applied-exclude-lists',
  includeLists: 'mtg-deck-builder-applied-include-lists',
  arenaOnly: 'mtg-deck-builder-arena-only',
};

function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed as T;
  } catch {
    return fallback;
  }
}
function saveJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}
function loadArenaOnly(): boolean {
  try {
    return localStorage.getItem(LS.arenaOnly) === 'true';
  } catch {
    return false;
  }
}

export const defaultCustomization: Customization = {
  deckFormat: DEFAULT_DECK_FORMAT,
  landCount: DEFAULT_LAND_COUNT,
  nonBasicLandCount: DEFAULT_NONBASIC_LAND_COUNT,
  bannedCards: loadJSON<string[]>(LS.bannedCards, []),
  banLists: loadJSON(LS.banLists, []),
  // Must-includes are commander-scoped build intent, not a preference — they
  // never persist across sessions and are cleared on commander change / reset.
  mustIncludeCards: [],
  lockedCards: [],
  buildAroundCards: [],
  tempBannedCards: [],
  tempDemotedCards: [],
  tempTakeLands: [],
  tempMustIncludeCards: [],
  maxCardPrice: null,
  deckBudget: null,
  budgetOption: 'any',
  gameChangerLimit: 'unlimited',
  targetBracket: 'all',
  maxRarity: null,
  tinyLeaders: false,
  ignoreOwnedBudget: false,
  ignoreOwnedRarity: false,
  collectionMode: false,
  // Free copies by default — a physical deck can't share cards with another
  // physical deck. With no allocated decks 'available' === 'full', so this
  // only changes behavior for users it protects; "Only my cards" remains an
  // explicit opt-up for planned disassembly.
  collectionStrategy: 'available',
  collectionOwnedPercent: 75,
  arenaOnly: loadArenaOnly(),
  scryfallQuery: '',
  comboCount: 1,
  balancedRoles: true,
  // Sourced from the app-wide display-currency setting (Settings → Price
  // currency); a subscribe below keeps this mirror live.
  currency: getCurrency(),
  appliedExcludeLists: loadJSON(LS.excludeLists, []),
  appliedIncludeLists: loadJSON(LS.includeLists, []),
  tempoAutoDetect: true,
  tempoPacing: 'balanced',
  saltTolerance: 2,
  generationMode: 'edhrec',
  artThemeTag: '',
  historicalYear: 2005,
  permanentsOnly: false,
  brewLevel: 0.5,
};

export const useDeckBuilderStore = create<AppState>((set, get) => ({
  commander: null,
  partnerCommander: null,
  colorIdentity: [],

  edhrecThemes: [],
  selectedThemes: [],
  themesLoading: false,
  themesError: null,
  themeSource: 'local',
  edhrecNumDecks: null,
  edhrecLandSuggestion: null,
  edhrecStats: null,
  userEditedLands: false,

  customization: defaultCustomization,

  generatedDeck: null,
  deckHistory: [],

  isLoading: false,
  loadingMessage: '',
  error: null,

  setCommander: (card) =>
    set((state) => {
      // Changing the primary commander invalidates any chosen partner
      // (a "Partner with X" pairing, a Background, color identity, etc.),
      // so the partner is cleared rather than carried over. Must-includes are
      // cleared too: forced picks are chosen for a specific commander, and a
      // carried-over in-identity pick would silently warp the next deck.
      const combined = [...new Set(card?.color_identity || [])];
      return {
        commander: card,
        customization: {
          ...state.customization,
          mustIncludeCards: [],
          lockedCards: [],
          buildAroundCards: [],
          tempMustIncludeCards: [],
          tempDemotedCards: [],
          tempEarlierTakes: undefined,
          tempTakeLands: [],
        },
        partnerCommander: null,
        colorIdentity: combined,
        generatedDeck: null,
        edhrecThemes: [],
        selectedThemes: [],
        themesLoading: false,
        themesError: null,
        themeSource: 'local',
        edhrecNumDecks: null,
        edhrecLandSuggestion: null,
        edhrecStats: null,
        userEditedLands: false,
        deckHistory: [],
      };
    }),

  setPartnerCommander: (card) =>
    set((state) => {
      const commanderIdentity = state.commander?.color_identity || [];
      const partnerIdentity = card?.color_identity || [];
      const combined = [...new Set([...commanderIdentity, ...partnerIdentity])];
      return {
        partnerCommander: card,
        // A take reads the last build of this pairing: a new partner is a new page.
        customization: {
          ...state.customization,
          tempDemotedCards: [],
          tempEarlierTakes: undefined,
          tempTakeLands: [],
        },
        colorIdentity: combined,
        generatedDeck: null,
        edhrecThemes: [],
        selectedThemes: [],
        themesLoading: false,
        themesError: null,
        themeSource: 'local',
        edhrecNumDecks: null,
        edhrecStats: null,
        deckHistory: [],
      };
    }),

  setChosenColor: (color) =>
    set((state) => {
      // Only the side that actually chooses gets stamped; the rest of the
      // build (partner, themes, land suggestion, must-includes) stays put.
      const commander =
        state.commander && choosesColorBeforeGame(state.commander)
          ? withChosenColor(state.commander, color)
          : state.commander;
      const partnerCommander =
        state.partnerCommander && choosesColorBeforeGame(state.partnerCommander)
          ? withChosenColor(state.partnerCommander, color)
          : state.partnerCommander;
      const colorIdentity = [
        ...new Set([
          ...(commander?.color_identity ?? []),
          ...(partnerCommander?.color_identity ?? []),
        ]),
      ];
      return { commander, partnerCommander, colorIdentity, generatedDeck: null };
    }),

  setEdhrecThemes: (themes: EDHRECTheme[]) =>
    set({ edhrecThemes: themes, themeSource: 'edhrec', themesError: null }),
  setEdhrecNumDecks: (count) => set({ edhrecNumDecks: count }),
  setEdhrecLandSuggestion: (suggestion) => set({ edhrecLandSuggestion: suggestion }),
  setEdhrecStats: (stats) => set({ edhrecStats: stats }),
  setUserEditedLands: (edited) => set({ userEditedLands: edited }),
  setSelectedThemes: (themes: ThemeResult[]) => set({ selectedThemes: themes }),
  toggleThemeSelection: (themeName: string) =>
    set((state) => ({
      selectedThemes: state.selectedThemes.map((t) =>
        t.name === themeName ? { ...t, isSelected: !t.isSelected } : t
      ),
    })),
  setThemesLoading: (loading) => set({ themesLoading: loading }),
  setThemesError: (error) =>
    set((state) => ({
      themesError: error,
      themeSource: error ? 'local' : state.themeSource,
    })),

  updateCustomization: (updates: Partial<Customization>) =>
    set((state) => {
      const next = { ...state.customization, ...updates };
      // A land count outside the format's range (an old saved build, a
      // prefill, a format switch) is held to it here, so the store, the
      // slider, the build and its report all read the one number (E1142).
      if (updates.landCount !== undefined || updates.deckFormat !== undefined) {
        next.landCount = plannedLandCount(next.deckFormat, next.landCount);
        next.nonBasicLandCount = Math.min(next.nonBasicLandCount, next.landCount);
      }
      if (updates.bannedCards !== undefined) saveJSON(LS.bannedCards, next.bannedCards);
      if (updates.banLists !== undefined) saveJSON(LS.banLists, next.banLists);
      // Currency is the app-wide setting — write through so Settings and the
      // collection pipeline stay in agreement (the subscribe below no-ops
      // because `next.currency` is already what we set here).
      if (updates.currency !== undefined) {
        useCurrencyStore.getState().setCurrency(next.currency);
      }
      if (updates.appliedExcludeLists !== undefined)
        saveJSON(LS.excludeLists, next.appliedExcludeLists);
      if (updates.appliedIncludeLists !== undefined)
        saveJSON(LS.includeLists, next.appliedIncludeLists);
      if (updates.arenaOnly !== undefined) {
        try {
          localStorage.setItem(LS.arenaOnly, String(next.arenaOnly));
        } catch {
          /* ignore */
        }
      }
      return { customization: next };
    }),

  setGeneratedDeck: (deck: GeneratedDeck | null) => set({ generatedDeck: deck }),

  swapDeckCard: (oldCard: ScryfallCard, newCard: ScryfallCard) => {
    const { generatedDeck } = get();
    if (!generatedDeck) return;
    const result = swapCard(generatedDeck, oldCard, newCard);
    if (result.success) {
      set({ generatedDeck: result.deck });
    } else {
      logger.warn('[DeckBuilder] swap failed:', result.error);
    }
  },

  pushDeckHistory: (entry) =>
    set((state) => {
      const newEntry: DeckHistoryEntry = {
        ...entry,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
      };
      return { deckHistory: [newEntry, ...state.deckHistory].slice(0, 50) };
    }),

  clearDeckHistory: () => set({ deckHistory: [] }),

  setLoading: (loading, message = '') => set({ isLoading: loading, loadingMessage: message }),
  setError: (error) => set({ error }),

  reset: () =>
    set((state) => ({
      commander: null,
      partnerCommander: null,
      colorIdentity: [],
      edhrecThemes: [],
      selectedThemes: [],
      themesLoading: false,
      themesError: null,
      themeSource: 'local',
      edhrecNumDecks: null,
      userEditedLands: false,
      // Customization (user knobs) survives reset — but mtgFormat is page
      // context, not a knob: every build surface resets to Commander and the
      // generator re-stamps PDH after its own reset. Without
      // this, a PDH visit would leak into the guided/brew Commander flows.
      // Must-includes are commander-scoped intent, not a knob — cleared here
      // so a past build's forced picks can't leak into a fresh page mount.
      customization: {
        ...state.customization,
        mtgFormat: 'commander',
        // A Brawl visit stamps a 60-card deck and its land counts; none of it
        // may leak into the next Commander or Brew page.
        ...(state.customization.deckFormat !== defaultCustomization.deckFormat && {
          deckFormat: defaultCustomization.deckFormat,
          landCount: defaultCustomization.landCount,
          nonBasicLandCount: defaultCustomization.nonBasicLandCount,
          landsExplicit: false,
        }),
        mustIncludeCards: [],
        lockedCards: [],
        buildAroundCards: [],
        tempMustIncludeCards: [],
        tempDemotedCards: [],
        tempEarlierTakes: undefined,
        tempTakeLands: [],
      },
      generatedDeck: null,
      deckHistory: [],
      isLoading: false,
      loadingMessage: '',
      error: null,
    })),
}));

// Mirror the app-wide currency setting into customization so a switch made in
// Settings reaches an already-initialized builder (and vice versa via
// updateCustomization's write-through, which this no-ops on).
useCurrencyStore.subscribe((s) => {
  const { customization } = useDeckBuilderStore.getState();
  if (customization.currency !== s.currency) {
    useDeckBuilderStore.setState({ customization: { ...customization, currency: s.currency } });
  }
});
