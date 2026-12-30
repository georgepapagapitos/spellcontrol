/**
 * Small words for the Coach tab, kept beside CoachFeed.tsx so the component
 * stays under the file-size ratchet: where a deep link lands, and the empty
 * state for a feed the deck's own settings emptied.
 */
import type { SettingsBreak } from '@/lib/coach/deck-settings-fit';

/** Where a `tuneFocusLane` deep link lands: a section, or a fold to open. */
export const FOCUS_TARGET: Record<string, string> = {
  'fill-gaps': 'try',
  upgrade: 'try',
  lands: 'lands',
  budget: 'budget',
  collection: 'collection',
  'bracket-fit': 'bracket-fit',
};

/** Why every suggestion was hidden, named when one setting explains them all. */
const SETTINGS_EMPTY_HINT: Record<SettingsBreak, string> = {
  unowned: "This deck is built from your collection, and every suggestion is a card you don't own.",
  'owned-share': 'Each suggestion would take the deck under its share of owned cards.',
  'over-card-price': "Every suggestion costs more than this deck's price cap per card.",
  'over-budget': 'Every suggestion would take the deck over its budget.',
  'over-rarity': "Every suggestion is above this deck's rarity cap.",
  'over-game-changers': 'Every suggestion is a Game Changer past what this deck allows.',
  'over-bracket': 'Every suggestion would lift this deck past its target bracket.',
  'staple-swap': 'Every suggestion trades a card this deck is built around for a staple.',
  unpriced: "No suggestion has a price to check against this deck's budget.",
};

/**
 * The empty state's hint when the deck's settings hid every suggestion: the
 * one setting behind all of them, or a reason-agnostic line when it's several.
 */
export function settingsEmptyHint(reasons: readonly SettingsBreak[]): string {
  const distinct = new Set(reasons);
  if (distinct.size === 1) return SETTINGS_EMPTY_HINT[reasons[0]];
  return "Every suggestion breaks one of this deck's build settings.";
}
