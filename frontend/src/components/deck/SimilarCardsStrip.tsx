import { useEffect, useMemo, type JSX } from 'react';
import './SimilarCardsStrip.css';
import { DeckCardRow } from './DeckCardRow';
import { useSimilarCards } from './useSimilarCards';
import { toSwapAgainst, type Change, type ChangeOwnership } from '@/lib/coach/deck-change';
import { swapFits } from '@/lib/coach/deck-settings-fit';
import type { ScryfallCard } from '@/deck-builder/types';
import type { EnrichedCard } from '@/types';
import { recordShown, recordSuggestion } from '@/lib/util/suggestion-labels';
import { useDismissedSuggestions } from '@/lib/coach/dismissed-suggestions';
import type { SimilarCandidate } from '@/lib/coach/similar-cards';
import { SuggestionSection, useRememberedOpen } from './SuggestionSection';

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
  /** The deck settings' keep-or-drop check (`useCoachSettings`). */
  settingsFit?: (change: Change) => boolean;
  /** Commander name, for the inclusion line wording. */
  commanderName?: string;
  /** Gate: only do work when the carousel is open in deck view. */
  enabled: boolean;
}

/** Build a human-readable reason line for a SimilarCandidate row.
 *  `Plays like {card}` always names the anchor card — never a pronoun. */
function buildReason(
  c: SimilarCandidate,
  group: 'owned' | 'discovery',
  anchorName: string
): string {
  if (group === 'owned' && (c.freeCount ?? 0) > 0) {
    return `${c.freeCount} free in your collection`;
  }
  return `Plays like ${anchorName}`;
}

/** Build the INCOMING add-Change for a SimilarCandidate. The caller promotes it
 *  to a real `type:'swap'` against the focused card via `toSwapAgainst`, so the
 *  row renders the trade (focused card → this candidate) in <DeckCardRow>. */
function toChange(c: SimilarCandidate, group: 'owned' | 'discovery', anchorName: string): Change {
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
    // v2's grounded reasons (same effect, deck fit, tradeoffs).
    whyFactors: c.whyFactors,
    cmc: c.card.cmc,
    typeLine: c.card.type_line,
  };
}

/** Rows shown per group: the fourth match and below were right far less often than the first. */
const SHOWN_PER_GROUP = 3;

/**
 * The "Similar cards" section for the card-preview carousel panel: cards that
 * do the focused card's job, owned ones first. Uses the same <DeckCardRow>
 * shared row as "Swap this card". Closed, it is one row and does no work at
 * all; the rows (and everything that sources them) mount when it is opened.
 */
export function SimilarCardsStrip(props: SimilarCardsStripProps): JSX.Element | null {
  const [open, toggle] = useRememberedOpen(SIMILAR_OPEN_KEY);
  if (!props.enabled) return null;
  return (
    <SuggestionSection
      className="similar-cards"
      label={`Cards like ${props.target.name}`}
      title="Similar cards"
      summary="Cards that do the same job"
      open={open}
      onToggle={toggle}
    >
      <SimilarRows {...props} />
    </SuggestionSection>
  );
}

function SimilarRows({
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
  settingsFit,
  commanderName,
}: SimilarCardsStripProps): JSX.Element {
  const hidden = useDismissedSuggestions();
  const {
    owned: allOwned,
    discovery: allDiscovery,
    loading,
    failed,
  } = useSimilarCards({
    target,
    deckCardNames,
    collectionCards,
    ownershipFor,
    freeCountFor,
    identity,
    legalityKey,
    inclusionMap,
    needPrices: !!settingsFit,
    enabled: true,
  });

  // "Not for this deck" (E580): what the player hid stays out of both groups,
  // and so do a card Swap this card already lists above and one that would
  // break the deck's settings.
  const { owned, discovery } = useMemo(() => {
    const skip = new Set(hidden.inNames);
    for (const n of excludeNames ?? []) skip.add(n.toLowerCase());
    const keep = (rows: SimilarCandidate[], group: 'owned' | 'discovery') =>
      rows
        .filter(
          (c) =>
            !skip.has(c.name.toLowerCase()) &&
            (!settingsFit || swapFits(settingsFit, toChange(c, group, target.name), target))
        )
        .slice(0, SHOWN_PER_GROUP);
    return { owned: keep(allOwned, 'owned'), discovery: keep(allDiscovery, 'discovery') };
  }, [hidden.inNames, excludeNames, settingsFit, allOwned, allDiscovery, target]);
  const shown = owned.length + discovery.length;
  useEffect(() => {
    recordShown('similar', shown, target.name);
  }, [shown, target.name]);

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
  function makeRowPreview(c: SimilarCandidate): ((change: Change) => void) | undefined {
    if (!onPreview) return undefined;
    return (_change: Change) => onPreview(c.name, c.card);
  }

  if (loading) return <p className="similar-cards-status">Finding similar cards…</p>;
  if (failed) return <p className="similar-cards-status">Couldn’t load similar cards.</p>;
  if (shown === 0) {
    return <p className="similar-cards-status">No close match for {target.name}.</p>;
  }

  return (
    <>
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

      {discovery.length > 0 && (
        <div className="similar-cards-group">
          <span className="similar-cards-group-label">Cards like this</span>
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
        </div>
      )}
    </>
  );
}
