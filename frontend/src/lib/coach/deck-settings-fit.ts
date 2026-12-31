/**
 * Coach respects the deck's own settings.
 *
 * A generated deck saves every build setting (`generationContext.customization`):
 * a per-card price cap, a total budget, a rarity cap, a Game Changer limit, a
 * target bracket, and whether it was built from the collection and how
 * strictly. Coach used to read none of them, so it told a $75 deck to buy a
 * $40 card and an owned-only deck to acquire staples; T171 lane L counted 246
 * owned-share and 70 over-budget moves a user who kept their settings would
 * have had to skip. A move that breaks one of these settings is now not shown.
 *
 * The check reads the incoming card's price and rarity off the row (the
 * analysis stamps both: candidateCardData.ts). Prices are read in the currency
 * the deck's cap and budget were set in; a figure in the other one is unknown,
 * never compared. A missing rarity never hides a move; a missing price does
 * when the deck has a price cap or a budget, since nothing shows the card fits
 * it, unless the card is owned and so costs nothing to add. An add to a full deck displaces a card
 * the user picks later, so the budget and owned-share checks assume the least
 * favorable one: nothing freed, an owned card out.
 */
import { useMemo } from 'react';
import { hasCardFacts } from '@/deck-builder/services/cardFacts';
import {
  NO_PAYOFFS,
  deckComboPayoffs,
  type DeckPayoffs,
} from '@/deck-builder/services/winConditions/comboPayoffs';
import {
  fromComboCompletion,
  fromGapCard,
  parsePrice,
  toSwapAgainst,
  type Change,
  type ChangeOwnership,
} from './deck-change';
import { getOwnPrice } from '@/lib/collection/printing-prices';
import type { Currency } from '@/lib/collection/currency';
import type { ComboMatch } from '@/types/combos';
import type { SuggestionCardData } from '@/deck-builder/services/deckBuilder/candidateCardData';
import type {
  CollectionStrategy,
  Customization,
  GapAnalysisCard,
  MaxRarity,
  ScryfallCard,
  TargetBracket,
} from '@/deck-builder/types';
import type { Deck } from '@/store/decks';
import { getCardPrice, getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import {
  bracketCeilings,
  ceilingsAreOpen,
  type BracketCeilings,
} from '@/deck-builder/services/deckBuilder/bracketGuard';
import {
  isExtraTurnFloor,
  isMassLandDenialFloor,
  isPermanentFastManaGameChanger,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { deckIntent, isGenericStaple, isOnTheme, type DeckIntent } from './deck-intent';
import { isGameChangerName } from '@/deck-builder/services/deckBuilder/premiumCards';
import { isBasicLandName } from '@/lib/collection/allocations';
import { builtForBracket, statedBracket } from '@/lib/deck/bracket-scheme';

export interface CoachDeckSettings {
  maxCardPrice: number | null;
  deckBudget: number | null;
  /** What `maxCardPrice` and `deckBudget` are in: the currency the deck was built in. */
  currency: Currency;
  maxRarity: MaxRarity;
  /** How the deck was built from the collection; null when it wasn't. */
  collectionStrategy: CollectionStrategy | null;
  /** Target share of owned nonland cards under the 'partial' strategy (25–100). */
  collectionOwnedPercent: number;
  ignoreOwnedBudget: boolean;
  ignoreOwnedRarity: boolean;
  /** Most Game Changers the deck may hold: its own limit, capped by its target bracket. */
  maxGameChangers: number;
  /** What the deck is for (deck-intent.ts): a casual deck gets no staple-for-theme swaps. */
  intent: DeckIntent;
  /** The target bracket as a number, or null for 'all' / unstated. */
  bracket: number | null;
  /** Per-card floor ceilings for the target (MLD, extra turns, fast mana Game Changers); the Game Changer count is `maxGameChangers`. */
  ceilings: BracketCeilings;
}

export type SettingsBreak =
  | 'unowned'
  | 'owned-share'
  | 'over-card-price'
  | 'over-budget'
  | 'over-rarity'
  | 'over-game-changers'
  | 'over-bracket'
  | 'staple-swap'
  | 'unpriced';

const RARITY_ORDER = ['common', 'uncommon', 'rare', 'mythic'];

/** The target bracket Coach holds a deck to: the user's stated one (`bracketOverride`), else the one it was built for. */
export function coachTargetBracket(
  deck: Pick<Deck, 'generationContext' | 'bracketOverride' | 'bracketScheme'>
): TargetBracket | 'all' {
  // Both read in today's bracket scheme (E1153).
  const builtFor = builtForBracket(deck.generationContext);
  return (statedBracket(deck) ?? builtFor ?? 'all') as TargetBracket | 'all';
}

/** The settings Coach holds a deck to, or null when nothing constrains it. */
export function coachDeckSettings(
  deck: Pick<Deck, 'generationContext' | 'bracketOverride' | 'bracketScheme'> & {
    buildReport?: { collectionStrategy?: CollectionStrategy };
  }
): CoachDeckSettings | null {
  const gc = deck.generationContext;
  const c: Partial<Customization> = gc?.customization ?? {};
  const collectionMode = c.collectionMode ?? gc?.collectionMode ?? false;
  const target = coachTargetBracket(deck);
  const limit =
    c.gameChangerLimit === 'none'
      ? 0
      : typeof c.gameChangerLimit === 'number'
        ? c.gameChangerLimit
        : Infinity;
  const settings: CoachDeckSettings = {
    maxCardPrice: c.maxCardPrice ?? null,
    deckBudget: c.deckBudget ?? null,
    currency: c.currency ?? 'USD',
    maxRarity: c.maxRarity ?? null,
    collectionStrategy: collectionMode
      ? (c.collectionStrategy ?? deck.buildReport?.collectionStrategy ?? 'full')
      : null,
    collectionOwnedPercent: c.collectionOwnedPercent ?? 75,
    ignoreOwnedBudget: !!c.ignoreOwnedBudget,
    ignoreOwnedRarity: !!c.ignoreOwnedRarity,
    maxGameChangers: Math.min(limit, bracketCeilings(target).gameChangers),
    intent: deckIntent(c.brewLevel, target),
    bracket: typeof target === 'number' ? target : null,
    ceilings: bracketCeilings(target),
  };
  const constrained =
    settings.maxCardPrice != null ||
    settings.deckBudget != null ||
    settings.maxRarity != null ||
    (settings.collectionStrategy != null && settings.collectionStrategy !== 'prefer') ||
    Number.isFinite(settings.maxGameChangers) ||
    settings.intent === 'casual' ||
    !ceilingsAreOpen(settings.ceilings);
  return constrained ? settings : null;
}

export interface SettingsFitDeck {
  /** The mainboard, one entry per copy. */
  cards: readonly ScryfallCard[];
  /** Whether the user owns a copy of `name` (allocated elsewhere or not). */
  isOwned(name: string): boolean;
  /** At its size limit: an add displaces a card the user picks when applying it. */
  full: boolean;
  /** The live Game Changers list, when fetched; the shared list is the floor. */
  gameChangerNames?: ReadonlySet<string>;
  /** Price and rarity for a card whose row carries neither (a combo's missing
   *  piece): the analysis' `suggestionCards`. */
  cardData?: (name: string) => SuggestionCardData | undefined;
}

/** The card's price in `currency`; undefined when it has none. Never a euro figure read off a dollar one. */
function priceIn(card: ScryfallCard, currency: Currency): number | undefined {
  const raw = currency === 'EUR' ? getOwnPrice(card, 'EUR') : getCardPrice(card, 'USD');
  return parsePrice(raw) ?? undefined;
}

function isLand(card: ScryfallCard): boolean {
  return getFrontFaceTypeLine(card).toLowerCase().includes('land');
}

function incomingPrice(
  change: Change,
  deck: SettingsFitDeck,
  out: ScryfallCard | undefined,
  data: SuggestionCardData | undefined,
  currency: Currency
): number | undefined {
  if (change.card) return priceIn(change.card, currency);
  if (change.inPrice !== undefined && (change.priceCurrency ?? 'USD') === currency)
    return change.inPrice;
  const fromData =
    data && (data.priceCurrency ?? 'USD') === currency
      ? (parsePrice(data.price) ?? undefined)
      : undefined;
  if (typeof change.deltaPrice !== 'number') return fromData;
  if ((change.priceCurrency ?? 'USD') !== currency) {
    // A row priced in the other currency. A card already in the deck (a budget
    // swap's re-add) still has its own figure.
    const held = deck.cards.find((c) => c.name === change.name);
    return held ? priceIn(held, currency) : fromData;
  }
  if (change.type === 'add') return change.deltaPrice;
  // A swap's delta is signed (the budget lane's is minus the savings).
  const outPrice = out && priceIn(out, currency);
  return outPrice === undefined ? undefined : Math.max(0, outPrice + change.deltaPrice);
}

/**
 * What a deck card counts toward the budget: nothing when owned cards are
 * exempt. A card with no price adds nothing to the sum, so the total is a floor
 * (the app's totals name such cards "without a price"), and cutting one frees
 * nothing.
 */
function deckCost(card: ScryfallCard, settings: CoachDeckSettings, deck: SettingsFitDeck): number {
  if (settings.ignoreOwnedBudget && deck.isOwned(card.name)) return 0;
  return priceIn(card, settings.currency) ?? 0;
}

function deckTotal(settings: CoachDeckSettings, deck: SettingsFitDeck): number {
  return deck.cards.reduce((s, c) => s + deckCost(c, settings, deck), 0);
}

type FloorCategory = 'massLandDenial' | 'extraTurns' | 'fastManaGameChangers';

function floorCategory(name: string): FloorCategory | null {
  if (isMassLandDenialFloor(name)) return 'massLandDenial';
  if (isExtraTurnFloor(name)) return 'extraTurns';
  if (isGameChangerName(name) && isPermanentFastManaGameChanger(name))
    return 'fastManaGameChangers';
  return null;
}

/**
 * Bracket restraint: an add the estimator would count toward a floor above the
 * deck's target, limited to what Wizards' bracket rules state (the Commander
 * Brackets update of 2026-12-14, which also sets no tutor limit). The Game
 * Changer count is checked on its own (`maxGameChangers`). Here: mass land
 * denial (Bracket 5 only), extra turns and fast mana Game Changers
 * (bracketGuard's ceilings), and a two-card combo completion at Bracket 3 and
 * below. Mana acceleration and tutors have no rule of their own, so
 * nothing hides them. An unstated target restrains nothing.
 */
function bracketRestraint(
  change: Change,
  settings: CoachDeckSettings,
  deck: SettingsFitDeck,
  out: ScryfallCard | undefined
): boolean {
  if (change.type === 'cut' || settings.bracket === null) return false;
  const cat = floorCategory(change.name);
  if (cat) {
    const held =
      deck.cards.filter((c) => floorCategory(c.name) === cat).length -
      (out && floorCategory(out.name) === cat ? 1 : 0);
    if (held + 1 > settings.ceilings[cat]) return true;
  }
  // A line with Spellbook's number is barred below that number, and only when it
  // is a floor (3 and up). Without it: B1-2 bar every two-card line, and B3 the
  // ones that count toward the combo floor (deck-metrics floorsAtFourAlone).
  if (change.lane === 'combos' && change.comboBracket != null) {
    if (change.comboBracket >= 3 && change.comboBracket > settings.bracket) return true;
  } else if (change.lane === 'combos') {
    if (settings.bracket <= 2 && (change.comboPieces ?? 3) <= 2) return true;
    if (settings.bracket === 3 && change.comboEarly) return true;
  }
  return false;
}

/**
 * A casual deck's theme card traded for a generic staple: the swap the deck's
 * dial said it does not want. Adds that fill an empty slot are not swaps, and a
 * row that fills a role gap stays (the ramp and removal checks are on for every
 * intent).
 */
function stapleForTheme(
  change: Change,
  out: ScryfallCard | undefined,
  data: SuggestionCardData | undefined
): boolean {
  if (change.type !== 'swap' || !out || !isOnTheme(out)) return false;
  if (change.group?.startsWith('fills:')) return false;
  if (change.card?.isThemeSynergyCard) return false;
  return isGenericStaple({ ...change, inclusion: change.inclusion ?? data?.inclusion });
}

/** The first of the deck's settings `change` breaks, or null when it keeps them all. */
export function settingsBreak(
  change: Change,
  settings: CoachDeckSettings,
  deck: SettingsFitDeck
): SettingsBreak | null {
  if (change.type === 'cut') return null;
  const basic = isBasicLandName(change.name);
  const owned =
    basic ||
    (change.ownership !== undefined && change.ownership !== 'unowned') ||
    deck.isOwned(change.name);
  const out =
    change.type === 'swap' && change.inName
      ? deck.cards.find((c) => c.name === change.inName)
      : undefined;
  const incomingLand = /\bland\b/i.test(change.typeLine ?? change.card?.type_line ?? '');
  const data = deck.cardData?.(change.name);

  const strategy = settings.collectionStrategy;
  if (strategy === 'full' && !owned) return 'unowned';
  // 'available' fields only free copies: one committed to another deck won't do.
  if (strategy === 'available' && !basic && change.ownership !== 'owned') return 'unowned';
  // At a 100% owned share every card is owned, lands included: the share
  // counts nonland cards only, which let a partial100 Lathril take Reflecting
  // Pool and Exotic Orchard "Not owned" (T171 v4b).
  if (strategy === 'partial' && settings.collectionOwnedPercent >= 100 && !owned) return 'unowned';
  if (strategy === 'partial' && !owned && !incomingLand) {
    const nonLand = deck.cards.filter((c) => !isLand(c));
    let ownedCount = nonLand.filter((c) => deck.isOwned(c.name)).length;
    let count = nonLand.length;
    const before = count === 0 ? 1 : ownedCount / count;
    if (out) {
      if (!isLand(out)) {
        count--;
        if (deck.isOwned(out.name)) ownedCount--;
      }
    } else if (deck.full && ownedCount === count && count > 0) {
      // Every card here is owned, so the cut is too. With an unowned card in
      // the deck, the replace prompt offers only cuts that keep the share
      // (cutKeepsSettings), so the add doesn't break it: an Arcane Signet at
      // 57% was hidden from a 50%-owned Lathril deck sitting on its floor
      // (T171 round 3).
      count--;
      ownedCount--;
    } else if (deck.full) {
      count--;
    }
    count++;
    const after = ownedCount / count;
    const target = settings.collectionOwnedPercent / 100;
    if (after < target && after < before) return 'owned-share';
  }

  const free = settings.ignoreOwnedBudget && owned;
  const price = incomingPrice(change, deck, out, data, settings.currency);
  // Under a price cap or a budget, a card with no known price can't be shown
  // to fit: an unpriced printing read as free let three shocklands into a $75
  // deck (T171 re-gate). Basics are always affordable.
  const priced = settings.maxCardPrice != null || settings.deckBudget != null;
  // Returned last: a row that also breaks another setting is reported as that
  // one, so 'unpriced' alone means only the price is unknown.
  const unpriced = priced && price === undefined && !owned && !basic;
  if (price !== undefined && !free) {
    if (settings.maxCardPrice != null && price > settings.maxCardPrice) return 'over-card-price';
    if (settings.deckBudget != null) {
      const total = deckTotal(settings, deck);
      const after = total + price - (out ? deckCost(out, settings, deck) : 0);
      if (after > settings.deckBudget && after > total + 0.005) return 'over-budget';
    }
  }

  const rarity = change.rarity ?? change.card?.rarity ?? data?.rarity;
  if (settings.maxRarity && rarity && !basic && !(settings.ignoreOwnedRarity && owned)) {
    const cap = RARITY_ORDER.indexOf(settings.maxRarity);
    if (RARITY_ORDER.indexOf(rarity) > cap) return 'over-rarity';
  }

  if (Number.isFinite(settings.maxGameChangers)) {
    const gc = (name: string) => isGameChangerName(name, deck.gameChangerNames);
    if (change.isGameChanger || gc(change.name)) {
      const held = deck.cards.filter((c) => gc(c.name)).length - (out && gc(out.name) ? 1 : 0);
      if (held + 1 > settings.maxGameChangers) return 'over-game-changers';
    }
  }

  if (bracketRestraint(change, settings, deck, out)) return 'over-bracket';
  if (settings.intent === 'casual' && stapleForTheme(change, out, data)) return 'staple-swap';
  return unpriced ? 'unpriced' : null;
}

/**
 * For a deck already over its budget, where every add raises the total: whether
 * the card could come in for one of the deck's own (the dearest of its kind)
 * and leave the deck keeping its settings. Undefined while under budget.
 */
export function cheaperSwapCheck(
  settings: CoachDeckSettings | null,
  deck: SettingsFitDeck
): ((change: Change) => boolean) | undefined {
  if (settings?.deckBudget == null || deckTotal(settings, deck) <= settings.deckBudget)
    return undefined;
  const dearest = (land: boolean) =>
    deck.cards
      .filter((c) => isLand(c) === land && !isBasicLandName(c.name))
      .reduce<ScryfallCard | undefined>(
        (top, c) => (!top || deckCost(c, settings, deck) > deckCost(top, settings, deck) ? c : top),
        undefined
      );
  const spell = dearest(false);
  const land = dearest(true);
  return (change) => {
    const out = /\bland\b/i.test(change.typeLine ?? change.card?.type_line ?? '') ? land : spell;
    return !!out && settingsBreak(asSwap(change, out), settings, deck) === null;
  };
}

/** `incoming`, an add carrying the card's own price, as a swap for `out`. */
function asSwap(incoming: Change, out: ScryfallCard): Change {
  return {
    ...toSwapAgainst(incoming, out.name),
    deltaPrice: undefined,
    inPrice: incoming.deltaPrice,
  };
}

/** The setting a Coach row breaks, bound to one deck; undefined when nothing constrains it. */
export function settingsChecker(
  settings: CoachDeckSettings | null,
  deck: SettingsFitDeck
): ((change: Change) => SettingsBreak | null) | undefined {
  if (!settings) return undefined;
  return (change) => settingsBreak(change, settings, deck);
}

/**
 * The replace-when-full prompt's filter: false for a cut whose swap with the
 * incoming card would break one of the deck's settings (an owned card out of
 * a partial deck on its owned-share floor, say).
 */
export function cutKeepsSettings(
  fit: ((change: Change) => boolean) | undefined,
  add: ScryfallCard
): ((cut: ScryfallCard) => boolean) | undefined {
  if (!fit) return undefined;
  return (cut) =>
    fit({
      id: `swap:${cut.name}->${add.name}`,
      type: 'swap',
      lane: 'similar',
      name: add.name,
      card: add,
      inName: cut.name,
    });
}

/** A predicate over Coach rows: true when the move keeps the deck's settings. */
export function fitsSettings(
  check: ((change: Change) => SettingsBreak | null) | undefined
): ((change: Change) => boolean) | undefined {
  return check && ((change) => check(change) === null);
}

export interface CoachSettingsHooks {
  /** The setting a row breaks, or null; undefined when nothing constrains the deck. */
  check: ((change: Change) => SettingsBreak | null) | undefined;
  /** The same as a keep-or-drop predicate. */
  fit: ((change: Change) => boolean) | undefined;
  /** Set on an over-budget deck: the card can replace a dearer one (`cheaperSwapCheck`). */
  cheaperSwap: ((change: Change) => boolean) | undefined;
  /** The replace prompt's cut filter for an incoming card (`cutKeepsSettings`). */
  cutFits: (add: ScryfallCard) => ((cut: ScryfallCard) => boolean) | undefined;
  /** The deck asks to save money (a budget or a per-card cap): the Budget lane runs. */
  savesMoney: boolean;
  /** The bracket Coach holds the deck to (`coachTargetBracket`). */
  targetBracket: TargetBracket | 'all';
  /** What the deck is for (`deckIntent`): steers Coach's ranking. */
  intent: DeckIntent;
  /** What the deck's own cards convert into a win (`deckComboPayoffs`, E578). */
  deckPayoffs: DeckPayoffs;
}

/** The deck page's check: the saved settings against the live deck and collection. */
export function useCoachSettings(
  deck: Deck | null | undefined,
  ownedNames: ReadonlySet<string>,
  mainboardLimit: number
): CoachSettingsHooks {
  const cards = deck?.cards;
  const commander = deck?.commander;
  const partner = deck?.partnerCommander;
  const commanders = useMemo(
    () => [commander, partner].filter((c): c is ScryfallCard => !!c),
    [commander, partner]
  );
  const suggestionCards = deck?.suggestionCards;
  // The facts snapshot loads after first paint; the payoffs refresh once it has.
  const factsReady = hasCardFacts();
  // Only the settings' own inputs: a card edit doesn't change them.
  const generationContext = deck?.generationContext ?? null;
  const bracketOverride = deck?.bracketOverride;
  const bracketScheme = deck?.bracketScheme;
  const collectionStrategy = deck?.buildReport?.collectionStrategy;
  const targetBracket = coachTargetBracket({ generationContext, bracketOverride, bracketScheme });
  const intent = deckIntent(generationContext?.customization?.brewLevel, targetBracket);
  const settings = useMemo(
    () =>
      coachDeckSettings({
        generationContext,
        bracketOverride,
        bracketScheme,
        buildReport: { collectionStrategy },
      }),
    [generationContext, bracketOverride, bracketScheme, collectionStrategy]
  );
  return useMemo(() => {
    const mainboard = (cards ?? []).map((c) => c.card);
    const fitDeck: SettingsFitDeck = {
      cards: mainboard,
      isOwned: (name) => ownedNames.has(name),
      full: mainboard.length >= mainboardLimit,
      cardData: (name) => suggestionCards?.[name],
    };
    const check = settingsChecker(settings, fitDeck);
    const fit = fitsSettings(check);
    const savesMoney = settings?.deckBudget != null || settings?.maxCardPrice != null;
    const deckPayoffs = factsReady ? deckComboPayoffs([...commanders, ...mainboard]) : NO_PAYOFFS;
    return {
      check,
      fit,
      cheaperSwap: cheaperSwapCheck(settings, fitDeck),
      cutFits: (add) => cutKeepsSettings(fit, add),
      savesMoney,
      targetBracket,
      intent,
      deckPayoffs,
    };
  }, [
    settings,
    cards,
    ownedNames,
    mainboardLimit,
    suggestionCards,
    targetBracket,
    intent,
    commanders,
    factsReady,
  ]);
}

/**
 * The settings' cut over the analysis' gap candidates, which carry no price yet
 * (they are priced after the cut): an unknown price is not over budget, or a
 * price cap emptied the list before any card could be priced. An over-budget
 * deck also keeps the cards that could replace a dearer one (`cheaperSwap`).
 */
export function gapFitBeforePricing(
  check: ((change: Change) => SettingsBreak | null) | undefined,
  ownershipFor: (name: string) => ChangeOwnership,
  cheaperSwap?: (change: Change) => boolean
): ((gap: GapAnalysisCard) => boolean) | undefined {
  if (!check) return undefined;
  return (gap) => {
    const change = fromGapCard(gap, ownershipFor(gap.name));
    const broken = check(change);
    if (broken === null || broken === 'unpriced') return true;
    return broken === 'over-budget' && !!cheaperSwap?.(change);
  };
}

/**
 * Whether the add `incoming` may take `out`'s place: the settings' check reads a
 * swap's price as a difference, and a suggestion row carries the card's own.
 */
export function swapFits(
  fit: (change: Change) => boolean,
  incoming: Change,
  out: ScryfallCard
): boolean {
  return fit(asSwap(incoming, out));
}

/** The gap staples the settings allow, for the Next-best-move hero's card picks. */
export function gapsThatFit<T extends GapAnalysisCard>(
  gaps: T[] | undefined,
  fit: ((change: Change) => boolean) | undefined,
  ownershipFor: (name: string) => ChangeOwnership
): T[] | undefined {
  if (!gaps || !fit) return gaps;
  return gaps.filter((g) => fit(fromGapCard(g, ownershipFor(g.name))));
}

/** The one-away combos whose missing piece the settings allow, for the hero. */
export function combosThatFit(
  combos: ComboMatch[] | undefined,
  fit: ((change: Change) => boolean) | undefined,
  ownershipFor: (name: string) => ChangeOwnership
): ComboMatch[] | undefined {
  if (!combos || !fit) return combos;
  return combos.filter((m) =>
    m.combo.cards
      .filter((c) => m.missingOracleIds.includes(c.oracleId))
      .every((c) => fit(fromComboCompletion(m, c.cardName, ownershipFor(c.cardName))))
  );
}
