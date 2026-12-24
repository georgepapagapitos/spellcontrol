import { useEffect, type JSX } from 'react';
import './SimilarCardsStrip.css';
import { DeckCardRow } from './DeckCardRow';
import { useListedSimilar } from './useListedSimilar';
import { Button } from '@/components/shared/Button';
import { toSwapAgainst, type Change, type ChangeOwnership } from '@/lib/coach/deck-change';
import { swapFits } from '@/lib/coach/deck-settings-fit';
import type { ScryfallCard } from '@/deck-builder/types';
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
  /** Render-time ownership for a card name — never cached. */
  ownershipFor: (name: string) => ChangeOwnership;
  /** Free (unallocated) copy count for a card name. */
  freeCountFor: (name: string) => number;
  /** Commander color identity: nothing outside it is offered. */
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

/** The row's reason: a free copy to use, else where the match comes from. */
function buildReason(c: SimilarCandidate, anchorName: string): string {
  if ((c.freeCount ?? 0) > 0) return `${c.freeCount} free in your collection`;
  return `On EDHREC’s similar list for ${anchorName}`;
}

/** Build the INCOMING add-Change for a SimilarCandidate. The caller promotes it
 *  to a real `type:'swap'` against the focused card via `toSwapAgainst`, so the
 *  row renders the trade (focused card → this candidate) in <DeckCardRow>. */
function toChange(c: SimilarCandidate, anchorName: string): Change {
  return {
    id: `similar:${c.name}`,
    type: 'add',
    lane: 'similar',
    name: c.name,
    card: c.card,
    ownership: c.ownership,
    inclusion: c.inclusion,
    imageUrl: c.card.image_uris?.normal,
    reason: buildReason(c, anchorName),
    cmc: c.card.cmc,
    typeLine: c.card.type_line,
  };
}

/** Rows shown: in blind ratings the first match was right 83% of the time, the second 66%. */
const SHOWN = 1;

/**
 * The "Similar cards" section for the card-preview carousel panel: the closest
 * card on EDHREC's similar list that the deck can take, or a line saying there
 * is none. Uses the same <DeckCardRow> shared row as "Swap this card". Closed,
 * it is one row and does no work at all; the rows (and everything that sources
 * them) mount when it is opened. A basic land has nothing to stand in for it,
 * so it gets no section.
 */
export function SimilarCardsStrip(props: SimilarCardsStripProps): JSX.Element | null {
  const [open, toggle] = useRememberedOpen(SIMILAR_OPEN_KEY);
  if (!props.enabled || /\bBasic\b/.test(props.target.type_line ?? '')) return null;
  return (
    <SuggestionSection
      className="similar-cards"
      label={`Cards like ${props.target.name}`}
      title="Similar cards"
      summary="From EDHREC"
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
  const { status, cards, retry } = useListedSimilar({
    target,
    deckCardNames,
    ownershipFor,
    freeCountFor,
    identity,
    legalityKey,
    inclusionMap,
    needPrices: !!settingsFit,
    enabled: true,
  });

  // Everything that rules a card out comes before the cut to what's shown, so
  // a match further down the list takes its place: what the player hid
  // ("Not for this deck", E580), what Swap this card already lists above, and
  // what would break the deck's settings.
  const skip = new Set(hidden.inNames);
  for (const n of excludeNames ?? []) skip.add(n.toLowerCase());
  const picked =
    status === 'ready'
      ? cards
          .filter(
            (c) =>
              !skip.has(c.name.toLowerCase()) &&
              (!settingsFit || swapFits(settingsFit, toChange(c, target.name), target))
          )
          .slice(0, SHOWN)
      : [];
  const isOwned = (c: SimilarCandidate) => !!c.ownership && c.ownership !== 'unowned';
  const owned = picked.filter(isOwned);
  const others = picked.filter((c) => !isOwned(c));
  const shown = picked.length;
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

  const message =
    status === 'loading'
      ? 'Finding similar cards…'
      : status === 'failed'
        ? 'Couldn’t load similar cards.'
        : status === 'no-data'
          ? `EDHREC data doesn’t cover ${target.name} yet.`
          : shown === 0
            ? `No close match for ${target.name} in this deck.`
            : '';

  const group = (label: string, rows: SimilarCandidate[], before: number) =>
    rows.length > 0 && (
      <div className="similar-cards-group">
        <span className="similar-cards-group-label">{label}</span>
        <ul className="list-stack list-stack--snug">
          {rows.map((c, i) => (
            <DeckCardRow
              key={c.name}
              change={toSwapAgainst(toChange(c, target.name), target.name)}
              commanderName={commanderName}
              actLabel="Swap in"
              onAct={() => swapIn(c.name, before + i + 1)}
              onDismiss={dismissRow(c.name, before + i + 1)}
              acting={swapping}
              onPreview={makeRowPreview(c)}
            />
          ))}
        </ul>
      </div>
    );

  return (
    <>
      {/* Stays mounted, so a screen reader hears the answer arrive. */}
      <p className="similar-cards-status" role="status">
        {message}
      </p>
      {status === 'failed' && (
        <Button placement="row" className="similar-cards-retry" onClick={retry}>
          Retry
        </Button>
      )}
      {group('From your collection', owned, 0)}
      {group('Other cards', others, owned.length)}
    </>
  );
}
