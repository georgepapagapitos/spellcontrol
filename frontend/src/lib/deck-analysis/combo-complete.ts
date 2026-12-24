/**
 * The one test for "this combo is really in the deck": every named piece is
 * there (the match's `inDeck` bucket) AND any card the combo needs but doesn't
 * name ("a creature that untaps a land") is there too. The match buckets only
 * know names, so without the second half an EDHREC-average Meren listed five
 * combos when it could run one. Everything that says a combo is in the deck
 * reads this: the hero, the Combos panel, the public page, win conditions.
 */
import { useMemo } from 'react';
import { resolveComboTemplates } from '@spellcontrol/deck-metrics';
import type { ScryfallCard } from '@/deck-builder/types';
import { getCardTags, isKnownCardTag, useCardTagsReady } from '@/lib/cards/card-tags';
import type { ComboMatch } from '@/types/combos';

/** True when the combo needs a card it doesn't name and the deck has none that fits. */
export function comboStillNeedsCard(
  match: ComboMatch,
  deckCards: readonly ScryfallCard[]
): boolean {
  const { id, templates, templateQueries, cards } = match.combo;
  // Spellbook marks a variant with unnamed cards with "--" in its id; a row
  // can carry the names without it, and the reverse on stale ingest data.
  if (!templates?.length && !id.includes('--')) return false;
  return !resolveComboTemplates(
    templateQueries,
    cards.map((c) => c.cardName),
    deckCards,
    { isKnownTag: isKnownCardTag, hasTag: (name, tag) => getCardTags(name).includes(tag) }
  ).satisfied;
}

export interface CombosByCompleteness {
  /** Every card is in the deck. */
  complete: ComboMatch[];
  /** Named pieces are in; a card of a required kind is still missing. */
  needsCard: ComboMatch[];
}

export function splitCompleteCombos(
  matches: readonly ComboMatch[],
  deckCards: readonly ScryfallCard[]
): CombosByCompleteness {
  const complete: ComboMatch[] = [];
  const needsCard: ComboMatch[] = [];
  for (const m of matches) (comboStillNeedsCard(m, deckCards) ? needsCard : complete).push(m);
  return { complete, needsCard };
}

/** `splitCompleteCombos`, recomputed once the oracle-tag snapshot lands. */
export function useCompleteCombos(
  matches: readonly ComboMatch[] | undefined,
  deckCards: readonly ScryfallCard[]
): CombosByCompleteness {
  const tagsReady = useCardTagsReady(
    !!matches?.some((m) => (m.combo.templates?.length ?? 0) > 0 || m.combo.id.includes('--'))
  );
  return useMemo(
    () => splitCompleteCombos(matches ?? [], deckCards),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [matches, deckCards, tagsReady]
  );
}
