/**
 * Could this card, in any way, put a mana of this color into the pool? Behind
 * "nothing in the deck makes blue mana", which is only said when no card here
 * answers yes. Deliberately generous (a filter, a rock, a one-shot, a Treasure
 * maker, a land-type changer all count): a missed yes prints a falsehood, an
 * extra yes only keeps the line quiet. A superset of what the source count on
 * the Color panel reads (`producedManaColors`), so the two never disagree.
 */
import type { ScryfallCard } from '@/deck-builder/types';
import type { ManaSymbol } from '@/lib/mana-sim';
import { producedManaColors } from './mana-sources';

const BASIC: Record<string, string> = {
  W: 'plains',
  U: 'island',
  B: 'swamp',
  R: 'mountain',
  G: 'forest',
};

const EVERY_IDENTITY = new Set(Object.keys(BASIC));

/** Mana whose color is chosen or copied: "any color", "the chosen color", "that
 *  color", "any combination of colors", "as though it were mana of any color". */
const ANY_COLOR_MANA =
  /\bmana\b[^.\n]*\b(?:any|chosen|that|those|each|exiled)\b[^.\n]*\b(?:colou?rs?|types?)\b|\bany (?:one )?(?:colou?r|type) of mana\b|\bcombination of (?:colou?rs|mana)\b/;

export function couldMakeColor(card: ScryfallCard, symbol: ManaSymbol): boolean {
  if (card.produced_mana?.includes(symbol)) return true;
  if (producedManaColors(card, EVERY_IDENTITY).includes(symbol)) return true;
  const faces = card.card_faces ?? [];
  const basic = BASIC[symbol];
  const types = [card.type_line, ...faces.map((f) => f.type_line)].join(' ').toLowerCase();
  if (basic && new RegExp(`\\b${basic}\\b`).test(types)) return true;
  const text = [card.oracle_text, ...faces.map((f) => f.oracle_text)].join('\n').toLowerCase();
  // Treasure and Gold tokens make any color.
  if (/\btreasures?\b|\bgold tokens?\b/.test(text)) return true;
  if (ANY_COLOR_MANA.test(text)) return true;
  if (new RegExp(`\\badds?\\b[^.\\n]*\\{${symbol.toLowerCase()}\\}`).test(text)) return true;
  // Lands that gain a basic type make its mana.
  return (
    !!basic &&
    new RegExp(`\\bbasic land types?\\b|\\b(?:is|are|becomes?)\\b[^.\\n]*\\b${basic}s?\\b`).test(
      text
    )
  );
}
