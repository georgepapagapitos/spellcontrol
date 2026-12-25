/**
 * The one thing any suggestion may say about a combo: that Commander Spellbook
 * lists it, with every piece named. What it does, and on what conditions, is
 * Spellbook's to say, in the combo's own details.
 */
export function comboLine(pieces: readonly string[], lead?: string): string {
  const named = lead ? [lead, ...pieces.filter((p) => p !== lead)] : [...pieces];
  // Plus signs, since card names hold commas ("Grimgrin, Corpse-Born").
  return `Commander Spellbook lists a combo with ${named.join(' + ')}.`;
}

/** The line for each card that alone completes a combo, keyed by lowercase name. */
export function oneAwayComboLines(
  matches: ReadonlyArray<{
    combo: { cards: ReadonlyArray<{ oracleId: string; cardName: string }> };
    missingOracleIds: readonly string[];
  }>
): Map<string, string> {
  const lines = new Map<string, string>();
  for (const { combo, missingOracleIds } of matches) {
    if (missingOracleIds.length !== 1) continue;
    const card = combo.cards.find((c) => c.oracleId === missingOracleIds[0]);
    const key = card?.cardName.toLowerCase();
    if (!card || !key || lines.has(key)) continue;
    lines.set(
      key,
      comboLine(
        combo.cards.map((c) => c.cardName),
        card.cardName
      )
    );
  }
  return lines;
}
