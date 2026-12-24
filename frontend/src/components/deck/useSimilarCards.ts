/**
 * The owned cards that could take a card's place in the deck it is leaving
 * (the steal and move flows' "Replace it").
 *
 * Owned cards are pre-filtered cheaply on the collection's own metadata (type /
 * role / curve within the commander's identity), then the survivors are
 * resolved to full oracle text and scored: substitute ranking v2
 * (services/substitutes, E517) once its card facts have loaded, the synergy-axis
 * scorer in `lib/coach/similar-cards` before that or when the card isn't in the
 * facts snapshot. The card preview's "Similar cards" is `useListedSimilar`.
 */
import { useEffect, useMemo, useState } from 'react';
import { computeSimilarCards, primaryType, type SimilarInput } from '@/lib/coach/similar-cards';
import type { ChangeOwnership } from '@/lib/coach/deck-change';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types';
import { getCardsByNames } from '@/deck-builder/services/scryfall/client';
import { readsFormatLegal } from '@/lib/deck/card-release';
import { useBanList } from '@/lib/deck/use-ban-list';
import { loadTaggerData, getCardRole } from '@/deck-builder/services/tagger/client';
import { prepareSubstituteRanking } from '@/deck-builder/services/substitutes';
import { rankSimilarCards, type RankedSimilar } from '@/deck-builder/services/substitutes/surfaces';

export interface UseSimilarCardsArgs {
  /** The focused, full deck card (carries oracle text). */
  target: ScryfallCard;
  /** Names already in the deck (commanders included) — never suggested. */
  deckCardNames: readonly string[];
  /** The owned collection (one entry per physical copy). */
  collectionCards: readonly EnrichedCard[];
  /** Live, render-time ownership for a card name. */
  ownershipFor: (name: string) => ChangeOwnership;
  /** Free (unallocated) copies owned of a card name. */
  freeCountFor: (name: string) => number;
  /** Commander color identity, bounding both passes. `[]` is a colorless
   *  commander; null is a deck nothing restricts. */
  identity: string[] | null;
  /** The deck format's legality key: banned cards are never offered. */
  legalityKey?: string;
  /** EDHREC inclusion % by card name (this commander), for the ranking tiebreak. */
  inclusionMap: Record<string, number>;
  /** Only do work when the carousel is open in deck view. */
  enabled: boolean;
}

export interface UseSimilarCardsResult {
  owned: RankedSimilar[];
  loading: boolean;
}

/** Cap how many owned candidates we resolve to full cards per open (latency guard). */
const OWNED_RESOLVE_CAP = 80;
const RESULTS_PER_LIST = 6;

const EMPTY: UseSimilarCardsResult = { owned: [], loading: false };

export function useSimilarCards({
  target,
  deckCardNames,
  collectionCards,
  ownershipFor,
  freeCountFor,
  identity,
  legalityKey = 'commander',
  inclusionMap,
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

  // De-duped owned names within identity, excluding the deck — pre-filtered on
  // the collection's own metadata (no fetch yet).
  const ownedPrefilter = useMemo(() => {
    if (!enabled || !target) return [] as EnrichedCard[];
    const inDeck = new Set(deckCardNames.map((n) => n.toLowerCase()));
    const allowed = identity && new Set(identity);
    const targetType = primaryType(target.type_line);
    const targetRole = getCardRole(target.name);
    const targetCmc = target.cmc;
    const seen = new Set<string>();
    const out: EnrichedCard[] = [];
    for (const c of collectionCards) {
      if (!c.name) continue;
      const key = c.name.toLowerCase();
      if (key === targetName.toLowerCase() || inDeck.has(key) || seen.has(key)) continue;
      // Within commander identity (collection metadata is enough here).
      if (allowed && (c.colorIdentity ?? []).some((x) => !allowed.has(x))) continue;
      // Plausibly similar on cheap signals — same type, same role, or near curve.
      const sameType = !!targetType && primaryType(c.typeLine) === targetType;
      const sameRole = !!targetRole && getCardRole(c.name) === targetRole;
      const nearCurve = c.cmc != null && targetCmc != null && Math.abs(c.cmc - targetCmc) <= 1;
      if (!sameType && !sameRole && !nearCurve) continue;
      seen.add(key);
      out.push(c);
      if (out.length >= OWNED_RESOLVE_CAP) break;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, targetName, identityKey, deckKey, collectionKey]);

  useEffect(() => {
    if (!enabled || !target) return;
    let cancelled = false;

    void (async () => {
      // Clear stale results + show loading the moment the focused card changes.
      setResult({ owned: [], loading: true });
      // v2's card facts download alongside the resolves below; ranking waits
      // for them once, and falls back to the axis scorer if they can't load.
      const factsLoaded = prepareSubstituteRanking().catch(() => false);
      await loadTaggerData().catch(() => null);
      if (cancelled) return;

      const targetRole = getCardRole(target.name);
      const targetForScore = { card: target, role: targetRole };
      const rank = async (pool: SimilarInput[]): Promise<RankedSimilar[]> => {
        await factsLoaded;
        const opts = { identity: identity ?? undefined, maxResults: RESULTS_PER_LIST };
        const legal = pool.filter(
          (c) => readsFormatLegal(c.card, legalityKey) && !bannedNames?.has(c.card.name)
        );
        return (
          rankSimilarCards(target, legal, { ...opts, deckNames: deckCardNames }) ??
          computeSimilarCards(targetForScore, legal, opts)
        );
      };

      let owned: RankedSimilar[] = [];
      if (ownedPrefilter.length > 0) {
        // Pool-sized resolve (every owned candidate): skip the per-card price
        // tail — see GetCardsByNamesOptions.priceTail.
        const resolved = await getCardsByNames(
          ownedPrefilter.map((c) => c.name),
          undefined,
          undefined,
          { priceTail: false }
        ).catch(() => new Map<string, ScryfallCard>());
        if (cancelled) return;
        const pool: SimilarInput[] = [];
        for (const c of ownedPrefilter) {
          const full = resolved.get(c.name);
          if (!full) continue;
          pool.push({
            card: full,
            ownership: ownershipFor(c.name),
            freeCount: freeCountFor(c.name),
            inclusion: inclusionMap[c.name],
            role: getCardRole(c.name),
          });
        }
        owned = await rank(pool);
        if (cancelled) return;
      }

      if (!cancelled) setResult({ owned, loading: false });
    })();

    return () => {
      cancelled = true;
    };
    // ownershipFor/freeCountFor are useCallback-stable from the page; the cheap
    // keys below capture the inputs that should re-trigger sourcing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, targetName, identityKey, deckKey, collectionKey, ownedPrefilter, bannedNames]);

  return enabled ? result : EMPTY;
}
