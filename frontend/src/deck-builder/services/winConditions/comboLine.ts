/**
 * The one thing any suggestion may say about a combo: that Commander Spellbook
 * lists it, with every piece named. What it does, and on what conditions, is
 * Spellbook's to say, in the combo's own details.
 */
export function comboLine(pieces: readonly string[], lead?: string): string {
  const named = lead ? [lead, ...pieces.filter((p) => p !== lead)] : [...pieces];
  const list =
    named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}` : named[0];
  return `Commander Spellbook lists a combo with ${list}.`;
}
