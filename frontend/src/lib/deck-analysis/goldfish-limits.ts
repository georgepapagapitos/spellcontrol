/**
 * What the goldfish can't be trusted with when a deck fact says when the
 * commander can be cast, read from card text: lands that take a land away, and
 * mana that needs something first.
 */

import type { ScryfallCard } from '@/deck-builder/types';

const lower = (text: string | undefined): string =>
  (text ?? '').toLowerCase().replace(/\([^)]*\)/g, '');

/** The text of each face that is a land. */
const landTexts = (card: ScryfallCard): string[] =>
  (card.card_faces ?? [card])
    .filter((f) => /\bland\b/i.test((f.type_line ?? card.type_line ?? '').split('—')[0]))
    .map((f) => lower(f.oracle_text));

const GIVES_UP_A_LAND =
  /\breturn (?!target\b)(?![^.]*graveyard)[^.]*\bto (?:its owner's|your) hand\b|\bsacrifice (?:a|an|two) [^.]*\b(?:lands?|plains|islands?|swamps?|mountains?|forests?)\b/;

/** The bounce lands' whole sentence (the Ravnica ten, Guildless Commons, Arid Archway). */
const PLAIN_BOUNCE =
  /^when [^,.]+ enters(?: the battlefield)?, return a land you control to its owner's hand\./;

/**
 * A land that takes a land away in a way the goldfish doesn't play: it
 * sacrifices one to enter (Lotus Field, Lake of the Dead), or wants a certain
 * one back (Coral Atoll, the Lair lands). A plain bounce land is played as
 * printed (`ClassifyOptions.deckPage`), so it isn't one. Activated abilities
 * are a choice, so only the rest of the text counts.
 */
export function givesUpALand(card: ScryfallCard): boolean {
  return landTexts(card).some(
    (text) =>
      // Undiscovered Paradise goes back as part of tapping it, which isn't a choice.
      /during your next untap step[^.]*return this land/.test(text) ||
      text
        .split('\n')
        .some((line) => !line.includes(':') && GIVES_UP_A_LAND.test(line.replace(PLAIN_BOUNCE, '')))
  );
}

/** "…, add {C}{C}{C} instead." and its kind: the bigger amount needs something. */
const MORE_IF = /\s*if [^.\n]*?, add [^.\n]* instead\./gi;

/**
 * A nonland card with the mana that needs something first taken off it: an
 * "activate only if" ability (Mox Opal, Fanatic of Rhonas), a bigger "instead"
 * amount, a leveler's mana. What is left is what it always makes; often that is
 * nothing. Returns the card itself when nothing came off.
 */
export function alwaysOnMana(card: ScryfallCard): ScryfallCard {
  const strip = (text: string | undefined): string | undefined =>
    text
      ?.split('\n')
      .filter(
        (line) =>
          !/\badd\b/i.test(line) || !(card.layout === 'leveler' || /activate only if/i.test(line))
      )
      .join('\n')
      .replace(MORE_IF, '');
  if (/\bland\b/i.test((card.card_faces?.[0]?.type_line ?? card.type_line ?? '').split('—')[0]))
    return card;
  const text = strip(card.oracle_text);
  const faces = card.card_faces?.map((f) => ({ ...f, oracle_text: strip(f.oracle_text) }));
  const same =
    text === card.oracle_text &&
    !faces?.some((f, i) => f.oracle_text !== card.card_faces?.[i].oracle_text);
  return same ? card : { ...card, oracle_text: text, ...(faces ? { card_faces: faces } : {}) };
}

/** "You may sacrifice a land. If you do, search…" (Springbloom Druid). */
export const sacrificesALandToRamp = (card: ScryfallCard): boolean =>
  /sacrifice a land\. if you do, search/.test(
    lower(card.card_faces?.[0]?.oracle_text ?? card.oracle_text)
  );
