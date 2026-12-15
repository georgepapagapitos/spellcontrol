import type { Customization, GeneratedDeck, ScryfallCard, ThemeResult } from '@/deck-builder/types';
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
 *  (deckGeneration/takeProtect.ts). Empty when `lastBuildNames` is. */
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
  // Arena only narrows the pool like a setting does, so switching it starts a
  // new history, though a Regenerate doesn't replay it (an app-wide preference).
  const {
    mustIncludeCards: _includes,
    lockedCards: _locks,
    ...settings
  } = { ...regenerateSettings(c), arenaOnly: c.arenaOnly } as Record<string, unknown>;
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
 *  the live earlier ones, the last TAKE_HISTORY of them; the combo pieces the
 *  chain's first take kept, which every later take keeps (a combo a later take
 *  completes is not kept); and how many picks this take swapped. Nothing for a
 *  build that was not a take, so a plain regenerate starts over. */
export function nextTakes(
  c: Customization,
  generated: GeneratedDeck,
  themes: Themes
): TakeHistory | undefined {
  if (generated.takeSwapped === undefined && !generated.takeDemoted?.length) return undefined;
  const live = liveEarlierTakes(c, themes);
  return {
    settings: takeSettingsKey(c, themes),
    takes: [...(live?.takes ?? []), generated.takeDemoted ?? []].slice(-TAKE_HISTORY),
    ...((live?.combos ?? generated.takeCombos) && { combos: live?.combos ?? generated.takeCombos }),
    ...(generated.takeSwapped !== undefined && { swapped: generated.takeSwapped }),
    ...(c.lockedCards?.length && { locks: [...c.lockedCards].sort() }),
  };
}

/** Under this many swapped picks, the last take had next to nothing to change:
 *  another take at the same settings is not offered until a setting changes. */
export const TAKE_MIN_SWAPPED = 5;

/** Why another take is not offered now, to show beside the disabled control. */
export const TAKE_EXHAUSTED_HINT =
  'No new picks are left for this commander at these settings. Change a setting or remove a lock to get new picks.';

/** The last take at these settings swapped fewer than TAKE_MIN_SWAPPED picks.
 *  `c` and `themes` are the settings to build at; a deck's own settings when omitted.
 *  A lock removed since that take frees a pick, so it is not spent then either
 *  (locks stay out of the settings key, so the history itself is kept). */
export function takeExhausted(
  history: TakeHistory | undefined,
  at?: { c: Customization; themes: Themes }
): boolean {
  if (history?.swapped === undefined || history.swapped >= TAKE_MIN_SWAPPED) return false;
  if (!at) return true;
  const locks = [...(at.c.lockedCards ?? [])].sort();
  return (
    history.settings === takeSettingsKey(at.c, at.themes) &&
    (history.locks ?? []).every((n) => locks.includes(n))
  );
}

/** A generated deck as it is saved: a take's protection is for one build, so
 *  its cards are saved as ordinary picks, not as cards the player required. */
export function withoutTakeMarks(generated: GeneratedDeck): GeneratedDeck {
  const plain = (card: ScryfallCard): ScryfallCard => {
    if (card.mustIncludeSource !== 'take') return card;
    const { isMustInclude: _forced, mustIncludeSource: _source, ...rest } = card;
    return rest;
  };
  const categories = Object.fromEntries(
    Object.entries(generated.categories).map(([cat, cards]) => [cat, cards.map(plain)])
  ) as GeneratedDeck['categories'];
  return { ...generated, categories };
}
