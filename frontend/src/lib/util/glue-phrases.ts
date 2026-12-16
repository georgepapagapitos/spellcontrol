/**
 * The string form of `KeepTogether` (components/shared/SeparatedList), for a
 * sentence built as one string (an engine headline, a deck's engine line):
 * a figure stays with the word after it ("29 spells", "3 payoffs") and a
 * slash pair stays whole ("Sacrifice / aristocrats"), by turning the spaces
 * between them into no-break spaces. The line can still break anywhere else.
 * The element showing it sets `overflow-wrap: break-word`, so a glued phrase
 * wider than its line (200% text on a phone) breaks inside rather than run
 * off the screen.
 * The radar's vertex labels are the exception and never pass through here:
 * a two-part vertex label breaks at its slash (style-guide/data-display.md).
 */
export function gluePhrases(text: string): string {
  return text.replace(/ \/ /g, '\u00A0/\u00A0').replace(/(\d) (?=\p{L})/gu, '$1\u00A0');
}
