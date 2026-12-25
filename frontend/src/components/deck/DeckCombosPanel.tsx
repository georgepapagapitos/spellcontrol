import '@/styles/deck-builder-tabs.css';
import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import type { ScryfallCard } from '@/deck-builder/types';
import { getCardByName } from '@/deck-builder/services/scryfall/client';
import { useComboPreview } from './use-combo-preview';
import { buildCardImageIndex, buildCardIndex } from '@/lib/deck-analysis/deck-card-index';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore } from '../../store/decks';
import { useCubeStore } from '../../store/cube';
import { allocationMap, ownedOracleIdsOf, pickOwnedCopy } from '@/lib/collection/derived';
import { useDeckCombos } from '@/lib/deck-analysis/use-deck-combos';
import { useCompleteCombos } from '@/lib/deck-analysis/combo-complete';
import { retryCardTags } from '@/lib/cards/card-tags';
import { partitionCombosByZone } from '@/lib/deck-analysis/combo-zone-partition';
import { comboPayoffScore } from '@/lib/deck-analysis/combo-payoff';
import {
  comboNameKey,
  useEdhrecComboOverlay,
  type EdhrecComboStat,
} from '@/lib/deck-analysis/edhrec-combo-overlay';
import type { ComboMatch } from '../../types/combos';
import { CardPreview } from '@/components/card/CardPreview';
import { Tabs } from '@/components/overlays/Tabs';
import { ComboRow } from './ComboRow';
import { ComboReach, ComboReachAny, reachScope } from './ComboReach';
import { planComboReach, type ReachPlan } from '@/lib/mana-sim/combo-reach';
import { toClockLibrary } from '@/lib/mana-sim/hand-classify';
import { Chip } from '@/components/shared/Chip';
import { Surface } from '@/components/shared/Surface';
import { LoadError } from '@/components/shared/LoadError';
import { Button } from '@/components/shared/Button';

export interface DeckCombosPanelHandle {
  /** Optionally switch to `tab`, scroll it into
   *  view, and focus the first tab. */
  reveal(tab?: Tab): void;
}

interface Props {
  deckId: string;
  /**
   * Oracle ids of every card in the deck (commander + main + side). Pre-computed
   * by the parent so the panel doesn't have to know about deck shape.
   */
  deckOracleIds: string[];
  /**
   * Oracle ids of commander(s) + mainboard ONLY (never the sideboard) — used
   * to mark an "in deck" combo that's only complete because of a sideboard
   * card (see combo-zone-partition.ts). The list itself still shows the
   * combo; it's just labeled, the same way the bracket/coach quietly exclude
   * it. Omitted entirely (no mark) when the caller doesn't pass this.
   */
  mainboardOracleIds?: ReadonlySet<string>;
  /** Format used to filter combos by legality (e.g. "commander"). */
  format?: string;
  /** Deck color identity — hides one-away combos whose missing piece could
   *  never legally join the deck (see useDeckCombos). Omit = no restriction. */
  colorIdentity?: readonly string[];
  /**
   * Add the missing piece of a one-away combo. Omitted on a read-only surface
   * (a shared/public deck) — `ComboRow` then renders no Add button at all, and
   * the combo lists stay pure information.
   */
  /** False when the deck can't take the card (the caller says why). */
  onAdd?: (card: ScryfallCard, allocatedCopyId: string | null) => boolean | void;
  /**
   * The caller's own combo match for these same inputs. The deck page passes
   * the result its hero and bracket already use, so the panel shows the same
   * answer and its Retry refreshes everything; without it the panel runs a
   * second match of its own, and a Retry here left the hero and bracket on
   * the failed one.
   */
  combos?: ReturnType<typeof useDeckCombos>;
}

type Tab = 'inDeck' | 'oneAway';

type OwnershipFilter = 'all' | 'owned' | 'notOwned';

/** Rows shown before "Show all": each is a screen's third on a phone. */
const FOLDED_ROWS = 3;

export const DeckCombosPanel = forwardRef<DeckCombosPanelHandle, Props>(function DeckCombosPanel(
  { deckId: _deckId, deckOracleIds, mainboardOracleIds, format, colorIdentity, onAdd, combos },
  ref
) {
  const collection = useCollectionStore((s) => s.cards);
  const decks = useDecksStore((s) => s.decks);
  const savedCubes = useCubeStore((s) => s.saved);
  const allocations = allocationMap(decks, savedCubes);

  const { list: ownedOracleIds, set: ownedOracleIdSet } = ownedOracleIdsOf(collection);

  const deck = useDecksStore((s) => s.decks.find((d) => d.id === _deckId) ?? null);

  const cardImageIndex = useMemo(() => buildCardImageIndex(collection, deck), [collection, deck]);

  const cardIndex = useMemo(() => buildCardIndex(collection, deck), [collection, deck]);

  // Reach: how often each in-deck combo is assembled, timed only for rows that
  // have been on screen. The clock's library is built when the first one is.
  const [reachWanted, setReachWanted] = useState(false);
  const wantReach = useCallback(() => setReachWanted(true), []);
  const clockLibrary = useMemo(
    () => (reachWanted && deck ? toClockLibrary(deck.cards.map((c) => c.card)) : null),
    [reachWanted, deck]
  );
  const commandZoneNames = useMemo(
    () =>
      new Set(
        [deck?.commander?.name, deck?.partnerCommander?.name].filter((n): n is string => !!n)
      ),
    [deck?.commander?.name, deck?.partnerCommander?.name]
  );
  const libraryNames = useMemo(() => (deck ? deck.cards.map((c) => c.card.name) : []), [deck]);
  const reachTutors = useMemo(() => deck?.winConditions?.tutors ?? [], [deck?.winConditions]);
  const reachPlan = useCallback(
    (m: ComboMatch): ReachPlan => planComboReach(m.combo, commandZoneNames, libraryNames),
    [commandZoneNames, libraryNames]
  );

  // ── Combo card preview state (shared with the collection combos view) ────
  const preview = useComboPreview(cardIndex);

  // The owner's pick, once they make one; until then `tab` is derived below.
  const [pickedTab, setTab] = useState<Tab | null>(null);
  const [announce, setAnnounce] = useState('');
  // The list whose rows are all showing; any other shows its first few.
  const [unfolded, setUnfolded] = useState<Tab | null>(null);
  const firstButtonRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const ownMatch = useDeckCombos({
    deckOracleIds,
    ownedOracleIds,
    format,
    colorIdentity,
    // Fetch even when the panel is collapsed so the header summary
    // ("11 in deck · 2 one away") is accurate at a glance. The hook caches
    // results and debounces requests, so the cost on idle deck-views is
    // small and the at-a-glance value is high.
    enabled: !combos,
  });
  const { data, loading, error, refetch } = combos ?? ownMatch;

  // Which in-deck combos are only complete because of a sideboard card —
  // keyed by combo id so each row can look itself up. Empty when the caller
  // doesn't pass `mainboardOracleIds` (e.g. no deck shape known).
  const partitioned = useMemo(
    () => (mainboardOracleIds ? partitionCombosByZone(data, mainboardOracleIds) : null),
    [data, mainboardOracleIds]
  );
  // The deck's own Scryfall payloads — resolves a template combo's unnamed-card
  // requirement (see ComboRow's `deckCards` prop) against what's actually here.
  const deckCards = useMemo((): ScryfallCard[] => {
    if (!deck) return [];
    return [deck.commander, deck.partnerCommander, ...deck.cards.map((c) => c.card)].filter(
      (c): c is ScryfallCard => c != null
    );
  }, [deck]);

  const sideboardNamesByComboId = useMemo(
    () =>
      new Map(
        (partitioned?.sideboardComplete ?? []).map((s) => [s.match.combo.id, s.sideboardCardNames])
      ),
    [partitioned]
  );
  // One card away means one card from the 99: a combo whose present pieces
  // include a sideboard card isn't one add from firing in the deck, so it
  // never lists (or counts) here, and its "add the missing piece" would
  // complete nothing. Without a deck shape the raw match stands.
  const zoneOneAway = partitioned ? partitioned.oneAway : data?.oneAway;
  // Short a named card and an unnamed one too: two cards away, so not listed.
  const oneAwaySplit = useCompleteCombos(zoneOneAway, deckCards);
  const rawOneAway = oneAwaySplit.complete;
  // A combo still waiting for a card it doesn't name isn't in the deck: it
  // lists (and counts) with the one-card-away ones, its row saying what it needs.
  const { needsCard, pending, unchecked } = useCompleteCombos(data?.inDeck, deckCards);
  const needsCardIds = useMemo(() => new Set(needsCard.map((m) => m.combo.id)), [needsCard]);
  // Not yet known either way: listed nowhere until it is.
  const unknownIds = useMemo(
    () => new Set([...pending, ...unchecked].map((m) => m.combo.id)),
    [pending, unchecked]
  );
  const checking = pending.length + oneAwaySplit.pending.length > 0;
  const uncheckedCount = unchecked.length + oneAwaySplit.unchecked.length;
  const inDeckMatches = useMemo(
    () =>
      (data?.inDeck ?? []).filter(
        (m) =>
          (!needsCardIds.has(m.combo.id) && !unknownIds.has(m.combo.id)) ||
          sideboardNamesByComboId.has(m.combo.id)
      ),
    [data?.inDeck, needsCardIds, unknownIds, sideboardNamesByComboId]
  );
  const oneAwayMatches = useMemo(
    () => [
      ...(rawOneAway ?? []),
      // A sideboard-completed one isn't "one card away" from the 99.
      ...needsCard.filter((m) => !sideboardNamesByComboId.has(m.combo.id)),
    ],
    [rawOneAway, needsCard, sideboardNamesByComboId]
  );

  useImperativeHandle(ref, () => ({
    reveal: (revealTab) => {
      if (revealTab) setTab(revealTab);
      // Wait a frame before scrolling/focusing.
      window.requestAnimationFrame(() => {
        containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        firstButtonRef.current?.focus();
      });
    },
  }));

  const [ownershipFilter, setOwnershipFilter] = useState<OwnershipFilter>('all');

  // "In deck" counts the combos the commander and the 99 complete, the same
  // number the Power hero states; a sideboard-completed combo still lists
  // below, marked "Uses sideboard", but isn't counted as in the deck.
  const inDeckCount = partitioned
    ? partitioned.mainboardComplete.filter(
        (m) => !needsCardIds.has(m.combo.id) && !unknownIds.has(m.combo.id)
      ).length
    : inDeckMatches.length;
  // No count is shown until the match answers: "0" read as "none".
  const countsUnknown = !data || checking;
  const oneAwayCount = oneAwayMatches.length;
  // Open on the tab that has something in it: a deck with no complete combo
  // but seven one card away used to open on "No complete combos in this deck"
  // with the seven one tap further.
  const emptyInDeck = !countsUnknown && inDeckCount === 0 && inDeckMatches.length === 0;
  const onlyList =
    !countsUnknown && oneAwayCount === 0 && inDeckCount > 0 && inDeckCount === inDeckMatches.length
      ? `In the deck (${inDeckCount})`
      : emptyInDeck && oneAwayCount > 0
        ? `One card away (${oneAwayCount})`
        : null;
  const derived: Tab = inDeckCount === 0 && oneAwayCount > 0 ? 'oneAway' : 'inDeck';
  const only: Tab = oneAwayCount === 0 ? 'inDeck' : 'oneAway';
  const tab: Tab = onlyList ? only : (pickedTab ?? derived);

  // Split one-away combos by ownership for filter counts + filtering.
  const oneAwayOwned = useMemo(
    () =>
      oneAwayMatches.filter((m) => {
        const missingId = m.missingOracleIds[0];
        return missingId && ownedOracleIdSet.has(missingId);
      }),
    [oneAwayMatches, ownedOracleIdSet]
  );
  const oneAwayNotOwned = useMemo(
    () =>
      oneAwayMatches.filter((m) => {
        const missingId = m.missingOracleIds[0];
        return missingId && !ownedOracleIdSet.has(missingId);
      }),
    [oneAwayMatches, ownedOracleIdSet]
  );

  const filteredOneAway = useMemo(
    () =>
      ownershipFilter === 'owned'
        ? oneAwayOwned
        : ownershipFilter === 'notOwned'
          ? oneAwayNotOwned
          : oneAwayMatches,
    [ownershipFilter, oneAwayOwned, oneAwayNotOwned, oneAwayMatches]
  );

  // EDHREC per-commander combo stats, overlaid by card-name-set onto the
  // Spellbook matches (E63). Empty for non-commander decks / offline, so the
  // panel falls back to the backend's global popularity ordering untouched.
  const edhrecOverlay = useEdhrecComboOverlay(deck?.commander?.name ?? null);
  const statFor = useCallback(
    (m: ComboMatch): EdhrecComboStat | null =>
      edhrecOverlay.get(comboNameKey(m.combo.cards.map((c) => c.cardName))) ?? null,
    [edhrecOverlay]
  );

  const unsortedMatches = useMemo(
    () => (tab === 'inDeck' ? inDeckMatches : filteredOneAway),
    [tab, inDeckMatches, filteredOneAway]
  );
  // Float combos EDHREC lists for this commander to the top (by EDHREC rank),
  // keeping the rest in their existing order below. For the one-away tab,
  // "existing order" is payoff quality (E83 — a wincon beats a value combo
  // regardless of raw play-count) with popularity as the final tie-break;
  // the in-deck tab keeps plain popularity since every row there already
  // fires, so ranking by payoff wouldn't change what's actionable.
  const matches = useMemo(() => {
    return [...unsortedMatches].sort((a, b) => {
      const as = statFor(a);
      const bs = statFor(b);
      if (as && bs) return as.rank - bs.rank;
      if (as) return -1;
      if (bs) return 1;
      if (tab === 'oneAway') {
        const payoffDiff = comboPayoffScore(b.combo.produces) - comboPayoffScore(a.combo.produces);
        if (payoffDiff !== 0) return payoffDiff;
      }
      return b.combo.popularity - a.combo.popularity;
    });
  }, [unsortedMatches, statFor, tab]);

  // Did this deck contribute *any* oracle ids at all? If a deck was imported
  // before EnrichedCard.oracleId existed and the backfill hasn't reached it
  // yet, the buckets will be misleadingly empty. Distinct from "deck has zero
  // combos" — handled by a different empty-state message below.
  const deckHasOracleIds = deckOracleIds.length > 0;

  // Every combo that can be timed, as options for the "any of them" line.
  const reachOptions = useMemo(
    () =>
      matches.flatMap((m) => {
        const plan = reachPlan(m);
        return plan.kind === 'timed' ? [plan.option] : [];
      }),
    [matches, reachPlan]
  );

  const handleAddMissing = async (match: ComboMatch) => {
    const oracleId = match.missingOracleIds[0];
    if (!oracleId) return;
    const card = match.combo.cards.find((c) => c.oracleId === oracleId);
    if (!card) return;
    let resolved: ScryfallCard | null = null;
    try {
      resolved = await getCardByName(card.cardName);
    } catch {
      resolved = null;
    }
    if (!resolved) {
      setAnnounce(`Couldn't find a printing for ${card.cardName}.`);
      return;
    }
    if (!onAdd) return;
    const claim = pickOwnedCopy(card.cardName, collection, allocations, resolved.id);
    if (onAdd(resolved, claim?.copyId ?? null) === false) return;
    setAnnounce(`Added ${card.cardName} to complete combo.`);
  };

  return (
    <Surface
      as="div"
      variant="framed"
      ref={containerRef}
      className="deck-combos-panel is-embedded"
      role="region"
      aria-label="Combos"
    >
      <div id="deck-combos-body" className="deck-combos-body">
        {/* A tab for an empty list says only "none": with one list, name it. */}
        {onlyList ? (
          // The section says "Combos": only the one-card-away list needs a name.
          tab === 'oneAway' && <p className="deck-combos-onlylist">{onlyList}</p>
        ) : (
          <Tabs
            ariaLabel="Combo bucket"
            variant="scrollable"
            value={tab}
            onChange={setTab}
            firstTabRef={firstButtonRef}
            tabs={[
              {
                id: 'inDeck',
                label: 'In deck',
                count: countsUnknown ? null : inDeckCount,
                ariaLabel: countsUnknown ? 'In deck' : `In deck, ${inDeckCount} combos`,
              },
              {
                id: 'oneAway',
                label: 'One card away',
                count: countsUnknown ? null : oneAwayCount,
                ariaLabel: countsUnknown
                  ? 'One card away'
                  : `One card away, ${oneAwayCount} combos`,
              },
            ]}
          />
        )}

        {tab === 'oneAway' && oneAwayCount > 0 && (
          <div
            className="deck-combos-ownership-filter"
            role="group"
            aria-label="Filter by ownership"
          >
            <Chip
              className="filter-chip"
              pressed={ownershipFilter === 'all'}
              onClick={() => setOwnershipFilter('all')}
              trailing={<span className="deck-combos-filter-count">{oneAwayCount}</span>}
            >
              All
            </Chip>
            <Chip
              className="filter-chip"
              pressed={ownershipFilter === 'owned'}
              onClick={() => setOwnershipFilter('owned')}
              icon={
                <CheckCircle2
                  className="deck-combos-filter-icon deck-combos-filter-icon--owned"
                  width={14}
                  height={14}
                  strokeWidth={1.8}
                />
              }
              trailing={<span className="deck-combos-filter-count">{oneAwayOwned.length}</span>}
            >
              In my collection
            </Chip>
            <Chip
              className="filter-chip"
              pressed={ownershipFilter === 'notOwned'}
              onClick={() => setOwnershipFilter('notOwned')}
              icon={
                <Circle
                  className="deck-combos-filter-icon deck-combos-filter-icon--not-owned"
                  width={14}
                  height={14}
                  strokeWidth={1.8}
                />
              }
              trailing={<span className="deck-combos-filter-count">{oneAwayNotOwned.length}</span>}
            >
              Need to buy
            </Chip>
          </div>
        )}

        {error && <LoadError message={error} onRetry={refetch} retrying={loading} />}

        {!error && uncheckedCount > 0 && (
          <LoadError
            tone="partial"
            message={
              uncheckedCount === 1
                ? "Couldn't check 1 combo that needs a certain kind of card."
                : `Couldn't check ${uncheckedCount} combos that need a certain kind of card.`
            }
            onRetry={() => void retryCardTags()}
          />
        )}

        {!error && matches.length === 0 && !loading && !checking && !uncheckedCount && (
          <div className="deck-combos-empty">
            {tab === 'inDeck' ? (
              !deckHasOracleIds ? (
                <p>This deck's cards don't have combo data yet. Re-import it or wait for sync.</p>
              ) : (
                <p>No complete combos in this deck.</p>
              )
            ) : ownedOracleIds.length === 0 ? (
              <p>Import cards to your collection to surface near-miss combos.</p>
            ) : (
              <p>No combos one card away. Try expanding your collection.</p>
            )}
          </div>
        )}

        {!error && tab === 'inDeck' && deck && reachOptions.length > 1 && (
          <ComboReachAny
            options={reachOptions}
            library={clockLibrary}
            tutors={reachTutors}
            onSeen={wantReach}
          />
        )}

        {!error && matches.length > 0 && (
          <ul className="deck-combos-lines" role="list">
            {(unfolded === tab ? matches : matches.slice(0, FOLDED_ROWS)).map((match) => (
              <ComboRow
                key={match.combo.id}
                match={match}
                isOneAway={tab === 'oneAway'}
                compact
                detailNote={tab === 'inDeck' && deck ? reachScope(reachTutors) : undefined}
                edhrec={statFor(match)}
                cardImageIndex={cardImageIndex}
                ownedOracleIds={ownedOracleIdSet}
                onAddMissing={
                  onAdd && match.missingOracleIds.length > 0
                    ? () => void handleAddMissing(match)
                    : undefined
                }
                onCardTap={(tapped) => void preview.open(match.combo.cards, tapped)}
                sideboardCardNames={
                  tab === 'inDeck' ? sideboardNamesByComboId.get(match.combo.id) : undefined
                }
                deckCards={deckCards}
                aside={
                  tab === 'inDeck' && deck ? (
                    <ComboReach
                      plan={reachPlan(match)}
                      library={clockLibrary}
                      tutors={reachTutors}
                      onSeen={wantReach}
                    />
                  ) : undefined
                }
              />
            ))}
          </ul>
        )}

        {!error && matches.length > FOLDED_ROWS && unfolded !== tab && (
          <Button className="deck-combos-more" onClick={() => setUnfolded(tab)}>
            Show all {matches.length} combos
          </Button>
        )}

        <div className="sr-only" role="status" aria-live="polite">
          {announce}
        </div>
      </div>

      {preview.cards && preview.cards.length > 0 && (
        <CardPreview
          source="suggestion"
          showRole
          cards={preview.cards}
          index={preview.index}
          binderName={preview.title}
          sectionLabels={preview.cards.map(() => 'Combo')}
          pageNumbers={preview.cards.map(() => 0)}
          totalPages={1}
          currentDeckId={_deckId}
          onIndexChange={preview.setIndex}
          onClose={preview.close}
        />
      )}
    </Surface>
  );
});
