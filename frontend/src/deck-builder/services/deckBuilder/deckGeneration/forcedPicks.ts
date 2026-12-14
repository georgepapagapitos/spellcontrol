// The cards a player forced into a build (E1148): where each was chosen, the
// format-legality rule the must-include intake applies to them, and the build
// report's words for the ones it couldn't seat and the previews it seated
// anyway. Pure, so the rule and the copy are testable on their own.
import type { Customization, ScryfallCard } from '@/deck-builder/types';
import { frontFaceName } from '@/lib/cards/card-text';
import {
  formatReleaseDate,
  isPreviewOnlyIllegal,
  upcomingReleaseDate,
} from '@/lib/deck/card-release';
import { formatIllegalReason, formatLegalityKey, notLegalForFormat } from '../deckFilters';
import { buildAroundNames } from './buildAround';

/**
 * Where the player chose a forced card: a lock on the deck page, a
 * build-around card, a card already in the deck (Coach's fill, Re-check
 * lands), or a must-include (typed, an include list, or an edit kept on
 * regenerate, which joins the must-include list the player sees).
 */
export type ForcedPickSource = 'lock' | 'seed' | 'deck' | 'must';

const forcedKey = (n: string) => n.trim().toLowerCase();

/** Where each forced card was chosen, read off the build's own inputs. A card
 *  in more than one place reads as the first: lock, seed, deck, must-include. */
export function sourcesOf(
  customization: Pick<Customization, 'lockedCards' | 'buildAroundCards'>,
  optimizeDeckCards: readonly string[] = []
): (name: string) => ForcedPickSource {
  const locks = new Set((customization.lockedCards ?? []).map(forcedKey));
  const seeds = new Set(buildAroundNames(customization.buildAroundCards).map(forcedKey));
  const fromDeck = new Set(optimizeDeckCards.map(forcedKey));
  return (name) => {
    const key = forcedKey(name);
    if (locks.has(key)) return 'lock';
    if (seeds.has(key)) return 'seed';
    if (fromDeck.has(key)) return 'deck';
    return 'must';
  };
}

/**
 * The intake's format rule for one forced card, the same Scryfall legality the
 * app's deck gate reads: `legal`, `preview` (a player's pick not legal only
 * until its set releases: seated, and disclosed with the date), or the reason
 * it is left out. A player's pick with no legality on record is honored, as
 * the deck page reads it: unknown is never a reason to drop a card. A pick
 * from elsewhere (a combo's, `source` other than user or deck) gets neither.
 */
export function legality(
  card: ScryfallCard,
  cfg: { mtgFormat?: string; allowPreviewCards?: boolean },
  source: string | undefined
): 'legal' | 'preview' | { reason: string } {
  const playerPick = source === 'user' || source === 'deck';
  if (!notLegalForFormat(card, cfg.mtgFormat, cfg.allowPreviewCards)) return 'legal';
  const key = formatLegalityKey(cfg.mtgFormat);
  if (playerPick && card.legalities?.[key] === undefined) return 'legal';
  if (playerPick && isPreviewOnlyIllegal(card, key)) return 'preview';
  return { reason: formatIllegalReason(card, cfg.mtgFormat) };
}

const cards = (n: number) => (n === 1 ? 'card' : 'cards');

/** One headline per source, in this order, each the way the player chose it. */
const HEADLINE: Array<[ForcedPickSource, (n: number) => string]> = [
  ['lock', (n) => `Couldn't keep ${n} locked ${cards(n)}.`],
  ['seed', (n) => `Couldn't build around ${n} ${cards(n)}.`],
  ['deck', (n) => `Couldn't keep ${n} ${cards(n)} from your deck.`],
  ['must', (n) => `Couldn't include ${n} of your must-include cards.`],
];

/**
 * The skip note: per source (`sourceOf`), a headline, then `Name: reason.` for
 * each card (deckInvariantHelpers.skipNoteNames reads entries at that
 * `. Name: ` boundary). Undefined when nothing was skipped.
 */
export function skippedNote(
  skips: ReadonlyArray<{ name: string; reason: string }>,
  sourceOf: (name: string) => ForcedPickSource
): string | undefined {
  const parts: string[] = [];
  for (const [source, headline] of HEADLINE) {
    const group = skips.filter((s) => sourceOf(s.name) === source);
    if (group.length === 0) continue;
    parts.push(headline(group.length), ...group.map((s) => `${s.name}: ${s.reason}.`));
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/**
 * A forced card that isn't legal only because its set hasn't released is kept,
 * and the report says when it comes out. Undefined when there is none.
 */
export function previewNote(
  seated: readonly ScryfallCard[],
  now: Date = new Date()
): string | undefined {
  const lines = seated.flatMap((card) => {
    const date = upcomingReleaseDate(card, now);
    return date
      ? [
          `${frontFaceName(card.name)} isn't out until ${formatReleaseDate(date)}; it's in the deck anyway.`,
        ]
      : [];
  });
  return lines.length > 0 ? lines.join(' ') : undefined;
}
