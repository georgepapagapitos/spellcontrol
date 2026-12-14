import type { Customization, DeckFormat } from '@/deck-builder/types';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import {
  DEFAULT_DECK_FORMAT,
  DEFAULT_LAND_COUNT,
  DEFAULT_NONBASIC_LAND_COUNT,
} from '@/deck-builder/lib/constants/customization-defaults';

/**
 * The generator settings a deck's FORMAT owns, as opposed to the player: the
 * card pool (`mtgFormat`), the deck size, and the land counts sized for that
 * deck (a land count typed for 99 cards, `landsExplicit` included, means
 * nothing for 59). `fillFormatSettings` stamps these for a format, and its
 * return type is held to this list, so a new format-owned field goes here and
 * nowhere else.
 *
 * Everything else in Customization is the player's and carries across a
 * format switch: budget, bracket, salt, combos, brew level, the rarity cap
 * (no format sets one: Pauper Commander gates on Scryfall's own legality),
 * collection settings, locks and must-includes (less the cards the new format
 * doesn't allow, see regenerate-prefill). Ban lists and typed bans never ride
 * in a saved build (save-generated-deck's regenerateSettings leaves them out).
 *
 * A deck keeps its saved build when its format is switched, so every reader
 * of `generationContext.customization` that builds or judges the deck goes
 * through {@link builtInAnotherFormat}: Regenerate (regenerate-prefill),
 * Re-check lands (recheck-lands), Coach (coach-objective) and the analysis
 * targets (analysisTargets).
 *
 * No store import here: the decks index loads this through Regenerate.
 */
export const FORMAT_OWNED_SETTINGS = [
  'mtgFormat',
  'deckFormat',
  'landCount',
  'nonBasicLandCount',
  'landsExplicit',
] as const satisfies ReadonlyArray<keyof Customization>;

export type FormatOwnedSetting = (typeof FORMAT_OWNED_SETTINGS)[number];

type Saved = Partial<Customization> | null | undefined;

/**
 * The generator settings that make it build THIS deck's format: the format's
 * own card pool (Brawl and Pauper Commander each gate every pick on their
 * Scryfall legality) and its size. Commander and Pauper Commander are the
 * 99-card sentinel with the default lands, so the land auto-tune still runs.
 * Brawl is 59 cards and a commander, so its role, curve and land targets are
 * sized for 60 with the format's own land count, and the nonbasic share
 * scales with it.
 */
export function fillFormatSettings(
  format: DeckFormat
): Pick<Customization, 'mtgFormat'> & Partial<Pick<Customization, FormatOwnedSetting>> {
  const config = DECK_FORMAT_CONFIGS[format];
  const mtgFormat = config.hasCommander ? format : 'commander';
  if (config.mainboardSize === 99) return { mtgFormat };
  const landCount = config.defaultLands;
  return {
    mtgFormat,
    deckFormat: config.deckSize,
    landCount,
    nonBasicLandCount: Math.round((DEFAULT_NONBASIC_LAND_COUNT * landCount) / DEFAULT_LAND_COUNT),
  };
}

/** Every format-owned field as a fresh build in `format` starts: the 99-card
 *  formats get the default size and lands with the auto-tune on. */
export function currentFormatSettings(format: DeckFormat): Pick<Customization, FormatOwnedSetting> {
  return {
    deckFormat: DEFAULT_DECK_FORMAT,
    landCount: DEFAULT_LAND_COUNT,
    nonBasicLandCount: DEFAULT_NONBASIC_LAND_COUNT,
    landsExplicit: false,
    ...fillFormatSettings(format),
  };
}

/**
 * Was this saved build made for another format than `format`? A build saved
 * before `mtgFormat` was recorded was a Commander build. A deck saved before
 * the settings were recorded at all (no customization) was a 99-card build,
 * so it reads as switched only in a format of another size.
 */
export function builtInAnotherFormat(saved: Saved, format: DeckFormat): boolean {
  if (!saved) return DECK_FORMAT_CONFIGS[format].mainboardSize !== DEFAULT_DECK_FORMAT;
  return (saved.mtgFormat ?? 'commander') !== fillFormatSettings(format).mtgFormat;
}

/** `settings` with every format-owned field taken out. */
export function withoutFormatOwned(
  settings: Partial<Customization>
): Omit<Partial<Customization>, FormatOwnedSetting> {
  const rest: Partial<Customization> = { ...settings };
  for (const key of FORMAT_OWNED_SETTINGS) delete rest[key];
  return rest;
}

/**
 * A saved build as `format` holds it, always with `format`'s own `mtgFormat`.
 * Built in `format`: everything else as saved. Built in another: every
 * format-owned field from `format` and everything else as the player left it.
 */
export function withCurrentFormat(saved: Saved, format: DeckFormat): Partial<Customization> {
  if (!builtInAnotherFormat(saved, format)) {
    return { ...saved, mtgFormat: fillFormatSettings(format).mtgFormat };
  }
  return { ...withoutFormatOwned(saved ?? {}), ...currentFormatSettings(format) };
}
