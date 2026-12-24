/**
 * "Similar cards" for a deck card: the cards EDHREC lists as similar to it
 * (public/card-similar.json), in EDHREC's order, that this deck can take.
 *
 * Only that list, on purpose. Ranking the whole card pool by tags and card
 * facts was right about two times in three, and the panel is better with
 * nothing than with a guess: blind ratings put the list's first matches near
 * four in five, and its later ones lower.
 *
 * One lookup of at most six names gives color identity, legality and price.
 * Nothing runs until `enabled`: the preview strip mounts this only once its
 * section is open.
 */
import { useCallback, useEffect, useState } from 'react';
import type { ChangeOwnership } from '@/lib/coach/deck-change';
import type { SimilarCandidate } from '@/lib/coach/similar-cards';
import { withinColorIdentity } from '@/lib/coach/card-matching';
import type { ScryfallCard } from '@/deck-builder/types';
import { getCardsByNames } from '@/deck-builder/services/scryfall/client';
import { getSimilarRank, loadCardSimilar } from '@/deck-builder/services/deckBuilder/cardSimilar';
import { readsFormatLegal } from '@/lib/deck/card-release';
import { useBanList } from '@/lib/deck/use-ban-list';
import { frontFaceName, getByCardName } from '@/lib/cards/card-text';

export interface UseListedSimilarArgs {
  /** The focused, full deck card. */
  target: ScryfallCard;
  /** Names already in the deck (commanders included) — never suggested. */
  deckCardNames: readonly string[];
  /** Live, render-time ownership for a card name. */
  ownershipFor: (name: string) => ChangeOwnership;
  /** Free (unallocated) copies owned of a card name. */
  freeCountFor: (name: string) => number;
  /** Commander color identity. `[]` is a colorless commander; null is a deck
   *  nothing restricts. */
  identity: string[] | null;
  /** The deck format's legality key: banned cards are never offered. */
  legalityKey?: string;
  /** EDHREC inclusion % by card name (this commander). */
  inclusionMap: Record<string, number>;
  /** The caller checks price caps, so rows must carry a price. */
  needPrices?: boolean;
  /** Only do work when the rows are on screen. */
  enabled: boolean;
}

/** `no-data`: the card has no list (newer than the data, or not one EDHREC's was read for). */
export type ListedSimilarStatus = 'loading' | 'failed' | 'no-data' | 'ready';

export interface UseListedSimilarResult {
  status: ListedSimilarStatus;
  /** Every listed card the deck can take, closest first. */
  cards: SimilarCandidate[];
  retry: () => void;
}

export function useListedSimilar({
  target,
  deckCardNames,
  ownershipFor,
  freeCountFor,
  identity,
  legalityKey = 'commander',
  inclusionMap,
  needPrices = false,
  enabled,
}: UseListedSimilarArgs): UseListedSimilarResult {
  const [found, setFound] = useState<{
    of: string;
    status: ListedSimilarStatus;
    cards: ScryfallCard[];
  }>({ of: '', status: 'loading', cards: [] });
  const [attempt, setAttempt] = useState(0);
  // The card data on this device can be older than a ban.
  const bannedNames = useBanList(legalityKey);
  const targetName = target.name;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const done = (status: ListedSimilarStatus, cards: ScryfallCard[] = []) => {
      if (!cancelled) setFound({ of: targetName, status, cards });
    };

    void (async () => {
      done('loading');
      if (!(await loadCardSimilar())) return done('failed');
      const ranks = getSimilarRank(targetName) ?? getSimilarRank(frontFaceName(targetName));
      if (!ranks) return done('no-data');
      // The list is already closest first.
      const names = [...ranks.keys()];
      if (names.length === 0) return done('ready');
      const byName = await getCardsByNames(names, undefined, undefined, {
        priceTail: needPrices,
      }).catch(() => new Map<string, ScryfallCard>());
      if (byName.size === 0) return done('failed');
      done(
        'ready',
        names.flatMap((n) => getByCardName(byName, n) ?? [])
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [enabled, targetName, needPrices, attempt]);

  const inDeck = new Set(
    [targetName, ...deckCardNames].map((n) => frontFaceName(n).toLowerCase())
  );
  // A panel that moved to another card shows nothing of the last one's.
  const current = found.of === targetName;
  const cards = (current ? found.cards : []).flatMap((card): SimilarCandidate[] => {
    if (inDeck.has(frontFaceName(card.name).toLowerCase())) return [];
    if (!readsFormatLegal(card, legalityKey) || bannedNames?.has(card.name)) return [];
    if (identity && !withinColorIdentity(card, identity)) return [];
    return [
      {
        name: card.name,
        card,
        score: 0,
        sharedAxes: [],
        ownership: ownershipFor(card.name),
        freeCount: freeCountFor(card.name),
        inclusion: inclusionMap[card.name],
      },
    ];
  });

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { status: current ? found.status : 'loading', cards, retry };
}
