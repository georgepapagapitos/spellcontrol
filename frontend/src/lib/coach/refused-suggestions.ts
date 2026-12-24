/**
 * Suggestions this session saw refused for what the card is (banned, not legal,
 * off-color), so they aren't offered again and the next one shows instead. A
 * copy limit or the command zone isn't remembered: the lists read the deck for
 * those, and an Undo has to bring the card back.
 */
import { useMemo } from 'react';
import { create } from 'zustand';
import type { Deck } from '@/store/decks';
import {
  commandZoneNames,
  ruleBreak,
  type RuleCard,
  type RuleDeck,
} from '@/lib/deck/suggestion-rules';

/** What the verdict depends on: the deck, its format and its command zone. */
type Scope = Pick<Deck, 'id' | 'format' | 'commander' | 'partnerCommander'>;
const scopeOf = (d: Scope) => [d.id, d.format, ...commandZoneNames(d)].join('|');

export const useRefusedStore = create<{ refused: Record<string, string[]> }>(() => ({
  refused: {},
}));

export function noteRefusal(
  card: RuleCard,
  deck: Deck & RuleDeck,
  bannedNames?: ReadonlySet<string> | null
): void {
  const broken = ruleBreak(card, deck, { bannedNames });
  if (!broken || broken === 'copies' || broken === 'commander') return;
  const scope = scopeOf(deck);
  useRefusedStore.setState(({ refused }) => ({
    refused: { ...refused, [scope]: [...(refused[scope] ?? []), card.name.toLowerCase()] },
  }));
}

const NONE: string[] = [];

/** Lowercased names refused for this deck. */
export function useRefusedNames(deck: Scope | null | undefined): ReadonlySet<string> {
  const scope = deck ? scopeOf(deck) : '';
  const names = useRefusedStore((s) => s.refused[scope] ?? NONE);
  return useMemo(() => new Set(names), [names]);
}
