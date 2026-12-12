import type { Customization, GeneratedDeck, ThemeResult } from '@/deck-builder/types';
import type { Deck } from '@/store/decks';
import { builtForCommanders, regenerateSettings, type GeneratedList } from './regenerate-edits';

type TakeSource = Pick<Deck, 'cards' | 'commander' | 'partnerCommander' | 'generationContext'>;

const LAND = /\bLand\b/;
const frontType = (typeLine: string | undefined) => (typeLine ?? '').split(' // ')[0];

/**
 * The last build's picks a regenerate's "Another take" works from (E1116):
 * the nonland cards the generator seated that are still in the main deck.
 * Cards the player added are edits and never appear here; lands never do
 * either, since the land step sets those. The generator decides which of these
 * it demotes (deckGeneration/anotherTake.ts): never a locked or build-around
 * card, a staple or a whole combo. Empty for a deck saved before the build's
 * list was recorded, and for one whose commander was swapped since (the list
 * was built around someone else), which leaves the take nothing to work from.
 */
export function lastBuildNames(deck: TakeSource): string[] {
  const list = deck.generationContext?.generatedList?.cards;
  if (!list?.length || !builtForCommanders(deck)) return [];
  const built = new Set(list);
  return [
    ...new Set(
      deck.cards
        .filter((c) => built.has(c.card.name) && !LAND.test(frontType(c.card.type_line)))
        .map((c) => c.card.name)
    ),
  ];
}

/** The last build's nonbasic lands still in the main deck: a take keeps them
 *  (deckGeneration/takeKeepsStaples.ts). Empty when `lastBuildNames` is. */
export function lastBuildLands(deck: TakeSource): string[] {
  const list = deck.generationContext?.generatedList?.cards;
  if (!list?.length || !builtForCommanders(deck)) return [];
  const built = new Set(list);
  const land = (t: string | undefined) => LAND.test(frontType(t)) && !/\bBasic\b/.test(t ?? '');
  return [
    ...new Set(
      deck.cards
        .filter((c) => built.has(c.card.name) && land(c.card.type_line))
        .map((c) => c.card.name)
    ),
  ];
}

type TakeHistory = NonNullable<GeneratedList['takes']>;

// ponytail: the last three takes only. A fourth take can bring back what the
// first one demoted. Upgrade: keep more if players take more than three in a row.
/** How many takes back a take still tries their demoted cards last. */
export const TAKE_HISTORY = 3;

type Themes = readonly Pick<ThemeResult, 'name' | 'slug'>[];

// ponytail: an owned-only build's collection is not in the key, so the history
// can steer an owned-only build after the collection changed. Upgrade: key on
// a collection revision once one exists.
/**
 * The settings a take history belongs to: every replayed setting, key order
 * aside, and the selected themes (they change the page). Locks and must-include
 * cards are left out: a card the player locks is simply not eligible, so a new
 * lock keeps the history.
 */
export function takeSettingsKey(c: Customization, themes: Themes): string {
  const {
    mustIncludeCards: _includes,
    lockedCards: _locks,
    ...settings
  } = regenerateSettings(c) as Record<string, unknown>;
  // A stored deck drops undefined fields, so they read as absent.
  const keys = Object.keys(settings).filter((k) => settings[k] !== undefined);
  const themeKey = themes.map((t) => t.slug ?? t.name).sort();
  return JSON.stringify([...keys.sort().map((k) => [k, settings[k]]), ['themes', themeKey]]);
}

/** The takes behind a deck's build, for its next take: none once its commander changed. */
export function earlierTakes(deck: TakeSource): TakeHistory | undefined {
  const takes = deck.generationContext?.generatedList?.takes;
  return takes?.takes.length && builtForCommanders(deck) ? takes : undefined;
}

/** The earlier takes a build reads: none unless it is a take, and none once a setting changed. */
export function liveEarlierTakes(c: Customization, themes: Themes): TakeHistory | undefined {
  const history = c.tempEarlierTakes;
  return c.tempDemotedCards?.length && history && history.settings === takeSettingsKey(c, themes)
    ? history
    : undefined;
}

/** What a saved build records for the next take: this take's demotions after
 *  the live earlier ones, the last TAKE_HISTORY of them. Nothing for a build
 *  that was not a take, so a plain regenerate starts over. */
export function nextTakes(
  c: Customization,
  generated: GeneratedDeck,
  themes: Themes
): TakeHistory | undefined {
  if (!generated.takeDemoted?.length) return undefined;
  const before = liveEarlierTakes(c, themes)?.takes ?? [];
  return {
    settings: takeSettingsKey(c, themes),
    takes: [...before, generated.takeDemoted].slice(-TAKE_HISTORY),
  };
}
