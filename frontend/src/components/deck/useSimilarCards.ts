/**
 * "Cards like this one" for a deck card: which cards do its job in this deck.
 *
 * Ranked from data the app ships (the card-jobs index, card facts, the tagger
 * and EDHREC's similar lists; see `rankByJob` in `lib/coach/similar-cards`), with
 * no card search. Color identity and the deck are filtered before anything is
 * fetched, so the only request is one lookup of the handful of rows shown, and
 * legality and the ban list are read off those.
 *
 * Nothing runs until `enabled`: the preview strip mounts this only once its
 * section is open.
 */
import { useEffect, useState } from 'react';
import { rankByJob, servesOnlyOtherColors, type SimilarCandidate } from '@/lib/coach/similar-cards';
import { loadCardJobs } from '@/lib/coach/card-jobs';
import { withinColorIdentity } from '@/lib/coach/card-matching';
import type { ChangeOwnership } from '@/lib/coach/deck-change';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types';
import { getCardsByNames } from '@/deck-builder/services/scryfall/client';
import { readsFormatLegal } from '@/lib/deck/card-release';
import { useBanList } from '@/lib/deck/use-ban-list';
import { frontFaceName } from '@/lib/cards/card-text';
import { loadTaggerData } from '@/deck-builder/services/tagger/client';
import { loadCardSimilar } from '@/deck-builder/services/deckBuilder/cardSimilar';
import { prepareSubstituteRanking } from '@/deck-builder/services/substitutes';

export interface UseSimilarCardsArgs {
  /** The focused, full deck card. */
  target: ScryfallCard;
  /** Names already in the deck (commanders included) — never suggested. */
  deckCardNames: readonly string[];
  /** The owned collection (one entry per physical copy). */
  collectionCards: readonly EnrichedCard[];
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

export interface UseSimilarCardsResult {
  owned: SimilarCandidate[];
  discovery: SimilarCandidate[];
  loading: boolean;
  /** The data or the card lookup didn't load: not the same as no match. */
  failed: boolean;
}

/** Rows asked for per group: more than are shown, for what the checks drop. */
const PER_LIST = 10;

const EMPTY: UseSimilarCardsResult = { owned: [], discovery: [], loading: false, failed: false };

export function useSimilarCards({
  target,
  deckCardNames,
  collectionCards,
  ownershipFor,
  freeCountFor,
  identity,
  legalityKey = 'commander',
  inclusionMap,
  needPrices = false,
  enabled,
}: UseSimilarCardsArgs): UseSimilarCardsResult {
  const [result, setResult] = useState<UseSimilarCardsResult>(EMPTY);
  // The card data on this device can be older than a ban.
  const bannedNames = useBanList(legalityKey);

  // Cheap signatures so the effect re-runs on a real input change, not identity.
  const identityKey = identity ? `${identity.join('')}|${legalityKey}` : legalityKey;
  const deckKey = deckCardNames.length;
  const collectionKey = collectionCards.length;
  const targetName = target?.name ?? '';

  useEffect(() => {
    if (!enabled || !target) return;
    let cancelled = false;

    void (async () => {
      setResult({ ...EMPTY, loading: true });
      // Card facts, the tagger and the similar lists sharpen the ranking; the
      // jobs index is the one it can't rank without.
      const [jobs] = await Promise.all([
        loadCardJobs(),
        loadTaggerData().catch(() => null),
        prepareSubstituteRanking().catch(() => false),
        loadCardSimilar(),
      ]);
      if (cancelled) return;
      if (!jobs) {
        setResult({ ...EMPTY, failed: true });
        return;
      }

      const ownedNames = new Set<string>();
      for (const c of collectionCards) {
        if (!c.name) continue;
        ownedNames.add(c.name.toLowerCase());
        ownedNames.add(frontFaceName(c.name).toLowerCase());
      }
      const ranked = rankByJob({
        target,
        index: jobs,
        deckNames: deckCardNames,
        identity,
        inclusionMap,
        ownedNames,
        perList: PER_LIST,
      });
      const names = [...ranked.owned, ...ranked.discovery].map((r) => r.name);
      if (names.length === 0) {
        setResult(EMPTY);
        return;
      }

      const cards = await getCardsByNames(names, undefined, undefined, {
        priceTail: needPrices,
      }).catch(() => new Map<string, ScryfallCard>());
      if (cancelled) return;
      if (cards.size === 0) {
        setResult({ ...EMPTY, failed: true });
        return;
      }
      const toRows = (rows: typeof ranked.owned): SimilarCandidate[] =>
        rows.flatMap((r) => {
          const card = cards.get(r.name);
          if (!card) return [];
          if (!readsFormatLegal(card, legalityKey) || bannedNames?.has(card.name)) return [];
          if (identity && !withinColorIdentity(card, identity)) return [];
          if (servesOnlyOtherColors(card.oracle_text, identity)) return [];
          return [
            {
              name: card.name,
              card,
              score: r.score,
              whyFactors: r.whyFactors,
              ownership: ownershipFor(r.name),
              freeCount: freeCountFor(r.name),
              inclusion: inclusionMap[r.name],
            },
          ];
        });
      setResult({
        owned: toRows(ranked.owned),
        discovery: toRows(ranked.discovery),
        loading: false,
        failed: false,
      });
    })();

    return () => {
      cancelled = true;
    };
    // ownershipFor/freeCountFor are useCallback-stable from the page; the cheap
    // keys below capture the inputs that should re-trigger sourcing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, targetName, identityKey, deckKey, collectionKey, needPrices, bannedNames]);

  return enabled ? result : EMPTY;
}
