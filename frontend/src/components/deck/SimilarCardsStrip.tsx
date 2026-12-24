import { useEffect, useMemo, type JSX } from 'react';
import './SimilarCardsStrip.css';
import { DeckCardRow } from './DeckCardRow';
import { useSimilarCards } from './useSimilarCards';
import { toSwapAgainst, type Change, type ChangeOwnership } from '@/lib/coach/deck-change';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types';
import { recordShown, recordSuggestion } from '@/lib/util/suggestion-labels';
import { useDismissedSuggestions } from '@/lib/coach/dismissed-suggestions';
import type { RankedSimilar } from '@/deck-builder/services/substitutes/surfaces';
import { SuggestionSection, suggestionSummary, useRememberedOpen } from './SuggestionSection';

/** The open/closed choice, shared by every card's preview. */
export const SIMILAR_OPEN_KEY = 'sc-preview-similar-open';

export interface SimilarCardsStripProps {
  /** The full focused deck card (carries oracle text — must already be resolved). */
  target: ScryfallCard;
  /** All card names currently in the deck — never re-suggested. */
  deckCardNames: string[];
  /** Cards another section of the same panel already offers (Swap this card). */
  excludeNames?: string[];
  /** The user's collection, one entry per physical copy. */
  collectionCards: EnrichedCard[];
  /** Render-time ownership for a card name — never cached. */
  ownershipFor: (name: string) => ChangeOwnership;
  /** Free (unallocated) copy count for a card name. */
  freeCountFor: (name: string) => number;
  /** Commander color identity — gates both passes. */
  identity: string[] | null;
  legalityKey?: string;
  /** EDHREC inclusion % by card name for this commander. */
  inclusionMap: Record<string, number>;
  /** Swap the focused card for the named candidate (cut + add). */
  onSwap: (name: string) => void;
  /** Tap the thumbnail → open the card in the carousel. Only wired when present. */
  onPreview?: (name: string, card: ScryfallCard) => void;
  /** A swap is in flight — disables every row's action button. */
  swapping?: boolean;
  /** Commander name, for the inclusion line wording. */
  commanderName?: string;
  /** Gate: only do work when the carousel is open in deck view. */
  enabled: boolean;
}

/** Build a human-readable reason line for a SimilarCandidate row.
 *  `Plays like {card}` always names the anchor card — never a pronoun. */
function buildReason(c: RankedSimilar, group: 'owned' | 'discovery', anchorName: string): string {
  if (group === 'owned' && (c.freeCount ?? 0) > 0) {
    return `${c.freeCount} free in your collection`;
  }
  if (c.sharedAxes.length > 0) {
    return `Plays like ${anchorName}, shares your ${c.sharedAxes[0]} engine`;
  }
  return 'Similar role & curve';
}

/** Build the INCOMING add-Change for a SimilarCandidate. The caller promotes it
 *  to a real `type:'swap'` against the focused card via `toSwapAgainst`, so the
 *  row renders the trade (focused card → this candidate) in <DeckCardRow>. */
function toChange(c: RankedSimilar, group: 'owned' | 'discovery', anchorName: string): Change {
  return {
    id: `similar:${group}:${c.name}`,
    type: 'add',
    lane: 'similar',
    name: c.name,
    card: c.card,
    ownership: c.ownership,
    inclusion: c.inclusion,
    imageUrl: c.card.image_uris?.normal,
    reason: buildReason(c, group, anchorName),
    // v2's grounded reasons (same effect, deck fit, tradeoffs) when it ranked the row.
    whyFactors: c.whyFactors,
    cmc: c.card.cmc,
    typeLine: c.card.type_line,
  };
}

/**
 * The "Similar cards" section for the card-preview carousel panel.
 *
 * Surfaces replacement / discovery suggestions for the currently focused deck
 * card in two groups — owned cards from the collection first, then broader
 * discovery. Uses the same <DeckCardRow> shared row as "Swap this card" so
 * the two sections look and behave consistently. Delegates all sourcing to
 * <useSimilarCards>; this component is purely presentational.
 */
export function SimilarCardsStrip({
  target,
  deckCardNames,
  excludeNames,
  collectionCards,
  ownershipFor,
  freeCountFor,
  identity,
  legalityKey,
  inclusionMap,
  onSwap,
  onPreview,
  swapping,
  commanderName,
  enabled,
}: SimilarCardsStripProps): JSX.Element | null {
  const hidden = useDismissedSuggestions();
  const {
    owned: allOwned,
    discovery: allDiscovery,
    loading,
  } = useSimilarCards({
    target,
    deckCardNames,
    collectionCards,
    ownershipFor,
    freeCountFor,
    identity,
    legalityKey,
    inclusionMap,
    enabled,
  });

  // "Not for this deck" (E580): what the player hid stays out of both groups,
  // and so does a card Swap this card already lists above.
  const skip = useMemo(() => {
    const names = new Set(hidden.inNames);
    for (const n of excludeNames ?? []) names.add(n.toLowerCase());
    return names;
  }, [hidden.inNames, excludeNames]);
  const owned = useMemo(
    () => allOwned.filter((c) => !skip.has(c.name.toLowerCase())),
    [allOwned, skip]
  );
  const discovery = useMemo(
    () => allDiscovery.filter((c) => !skip.has(c.name.toLowerCase())),
    [allDiscovery, skip]
  );
  const shown = owned.length + discovery.length;
  const [open, toggle] = useRememberedOpen(SIMILAR_OPEN_KEY);
  // "Shown" means the rows were on screen, so a closed section records nothing.
  useEffect(() => {
    if (open) recordShown('similar', shown, target.name);
  }, [open, shown, target.name]);

  if (!loading && shown === 0) return null;

  function swapIn(name: string, rank: number) {
    recordSuggestion({
      surface: 'similar',
      action: 'accept',
      rank,
      reason: 'similar',
      cardIn: name,
      cardOut: target.name,
    });
    onSwap(name);
  }

  const dismissRow = (name: string, rank: number) =>
    hidden.canDismiss
      ? () =>
          hidden.dismiss({
            name,
            surface: 'similar',
            rank,
            reason: 'similar',
            cardIn: name,
            cardOut: target.name,
          })
      : undefined;

  // Bridge: the page-level onPreview is (name, card) → void, but DeckCardRow
  // delivers onPreview as (change: Change) → void. Adapt per-candidate so we
  // always have the right ScryfallCard in scope.
  function makeRowPreview(c: RankedSimilar): ((change: Change) => void) | undefined {
    if (!onPreview) return undefined;
    return (_change: Change) => onPreview(c.name, c.card);
  }

  return (
    <SuggestionSection
      className="similar-cards"
      label={`Cards like ${target.name}`}
      title="Similar cards"
      summary={
        shown === 0
          ? 'Finding similar cards…'
          : suggestionSummary(
              shown,
              ['card', 'cards'],
              [...owned.map((c) => c.ownership), ...discovery.map((c) => c.ownership)]
            )
      }
      open={open}
      onToggle={toggle}
    >
      {owned.length > 0 && (
        <div className="similar-cards-group">
          <span className="similar-cards-group-label">From your collection</span>
          <ul className="list-stack list-stack--snug">
            {owned.map((c, i) => (
              <DeckCardRow
                key={`owned:${c.name}`}
                change={toSwapAgainst(toChange(c, 'owned', target.name), target.name)}
                commanderName={commanderName}
                actLabel="Swap in"
                onAct={() => swapIn(c.name, i + 1)}
                onDismiss={dismissRow(c.name, i + 1)}
                acting={swapping}
                onPreview={makeRowPreview(c)}
              />
            ))}
          </ul>
        </div>
      )}

      {(discovery.length > 0 || loading) && (
        <div className="similar-cards-group">
          <span className="similar-cards-group-label">Cards like this</span>
          {loading && discovery.length === 0 ? (
            <p className="similar-cards-loading">Finding similar cards…</p>
          ) : (
            <ul className="list-stack list-stack--snug">
              {discovery.map((c, i) => (
                <DeckCardRow
                  key={`discovery:${c.name}`}
                  change={toSwapAgainst(toChange(c, 'discovery', target.name), target.name)}
                  commanderName={commanderName}
                  actLabel="Swap in"
                  onAct={() => swapIn(c.name, owned.length + i + 1)}
                  onDismiss={dismissRow(c.name, owned.length + i + 1)}
                  acting={swapping}
                  onPreview={makeRowPreview(c)}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </SuggestionSection>
  );
}
