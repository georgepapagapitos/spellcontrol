import type { ScryfallCard } from '@/deck-builder/types';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';
import { creatureTypePlurals, parseCard } from '@/deck-builder/services/synergy/text';
import { getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';

/** Fewest creatures of one type before the type speaks for the deck. */
const TRIBE_MIN = 12;

/** A commander that asks for Humans ("Humans you control"), not one that only
 *  meets them ("Whenever a Human deals damage to you", "non-Human"). */
const WANTS_HUMANS =
  /(?<!non-)\bhumans?\b[^.]*\byou control\b|\byou control\b[^.]*(?<!non-)\bhumans?\b|(?<!non-)\bhuman (?:creature )?spells?\b/i;

/** Human is on a great many creatures by accident: name it only when the
 *  commander or the deck's payoffs ask for it. */
function asksForHumans(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[]
): boolean {
  if (commanders.some((c) => WANTS_HUMANS.test(parseCard(c).oracle))) return true;
  const typal = analyzeDeckSynergy([...library]).axes.find((a) => a.axis === 'tribal');
  return !!typal?.payoffs.some((p) => /\bHumans?\b/.test(p.reason));
}

/** The creature type most of the creatures share, plural ("Vampires"), or null. */
export function sharedCreatureType(
  commanders: readonly ScryfallCard[],
  cards: readonly ScryfallCard[]
): string | null {
  const counts = new Map<string, number>();
  let creatures = 0;
  for (const card of cards) {
    const [types, subtypes] = getFrontFaceTypeLine(card).split('—');
    if (!/\bCreature\b/.test(types)) continue;
    creatures++;
    for (const t of subtypes?.trim().split(/\s+/) ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const top = [...counts].sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] < TRIBE_MIN || top[1] * 2 <= creatures) return null;
  if (top[0] === 'Human' && !asksForHumans(commanders, cards)) return null;
  // The type line's own capitals: the plural tables are keyed "Elf", "Eldrazi".
  return creatureTypePlurals(top[0])[0];
}
