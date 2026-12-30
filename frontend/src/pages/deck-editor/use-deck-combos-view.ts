import { useCallback, useMemo } from 'react';
import { type Deck } from '@/store/decks';
import { type DeckCombosPanelHandle } from '@/components/deck/DeckCombosPanel';
import { useDeckCombos } from '@/lib/deck-analysis/use-deck-combos';
import { isWholeAnswer } from '@/lib/deck-analysis/combo-answer';
import {
  partitionCombosByZone,
  toMainboardComboData,
} from '@/lib/deck-analysis/combo-zone-partition';
import { useCompleteCombos } from '@/lib/deck-analysis/combo-complete';
import type { ScryfallCard } from '@/deck-builder/types';
import type { ComboMatch } from '@/types/combos';
import type { RefObject } from 'react';

export function useDeckCombosView({
  deckOracleIds,
  ownedOracleIds,
  deck,
  comboColorIdentity,
  mainboardOracleIds,
  ownedOracleIdSet,
  combosRef,
  wanted,
}: {
  deckOracleIds: string[];
  ownedOracleIds: string[];
  deck: Deck;
  comboColorIdentity: string[] | undefined;
  mainboardOracleIds: Set<string>;
  ownedOracleIdSet: Set<string>;
  combosRef: RefObject<DeckCombosPanelHandle | null>;
  /** A surface that states which combos the deck can run is on screen. */
  wanted: boolean;
}) {
  const comboData = useDeckCombos({
    deckOracleIds,
    ownedOracleIds,
    format: deck?.format,
    colorIdentity: comboColorIdentity,
  });

  // Commander(s) + mainboard view of `comboData` — every analysis/coach/hero/
  // badge consumer below reads THIS, never the raw response, so a combo
  // completed only via a sideboard card never sets a bracket floor, never
  // counts toward a total, and is never offered as "one card away" (see
  // combo-zone-partition.ts). The Combos panel keeps the raw `comboData` for
  // its own list (still shows the sideboard-completed combo, marked).
  const partitionedCombos = useMemo(
    () => partitionCombosByZone(comboData.data, mainboardOracleIds),
    [comboData.data, mainboardOracleIds]
  );
  const zoneComboData = useMemo(
    () => toMainboardComboData(comboData.data, partitionedCombos),
    [comboData.data, partitionedCombos]
  );
  const deckCards = useMemo(
    () =>
      [deck?.commander, deck?.partnerCommander, ...(deck?.cards.map((c) => c.card) ?? [])].filter(
        (c): c is ScryfallCard => !!c
      ),
    [deck?.commander, deck?.partnerCommander, deck?.cards]
  );
  // A combo short a named card AND a card it doesn't name is two cards away,
  // so it is in no "one card away" count, badge or Coach move.
  const oneAwaySplit = useCompleteCombos(zoneComboData?.oneAway, deckCards, wanted);
  const oneCardShort = oneAwaySplit.complete;
  const mainboardComboData = useMemo(
    () => zoneComboData && { ...zoneComboData, oneAway: oneCardShort },
    [zoneComboData, oneCardShort]
  );

  // Complete means every card is in: a combo still waiting for a card it
  // doesn't name counts with the one-card-away ones, as in the Combos panel.
  const inDeckSplit = useCompleteCombos(zoneComboData?.inDeck, deckCards, wanted);
  const comboInDeckCount = inDeckSplit.complete.length;
  const comboOneAwayCount = oneCardShort.length + inDeckSplit.needsCard.length;
  const combosPending = inDeckSplit.pending.length + oneAwaySplit.pending.length > 0;
  const combosUnchecked = inDeckSplit.unchecked.length + oneAwaySplit.unchecked.length;

  // What "Tell your pod" may say about combos: only a finished, whole answer
  // about cards the matcher could identify.
  const known =
    !!comboData.data &&
    !!zoneComboData &&
    isWholeAnswer(comboData.data) &&
    deckOracleIds.length > 0 &&
    !combosPending &&
    combosUnchecked === 0;
  const podCombos = useMemo(
    () =>
      known
        ? inDeckSplit.complete.map((m) => ({
            cards: m.combo.cards.map((c) => c.cardName),
            produces: m.combo.produces,
          }))
        : undefined,
    [known, inDeckSplit]
  );

  // Mainboard-scoped combo data already buckets combos into in-deck / one-away
  // — reused here rather than a second match, keyed by oracle id so each deck
  // row's inline "CB"/"CB2" badge can look itself up in O(1). The badge names a
  // combo's pieces and claims nothing about unnamed ones, so it asks nothing.
  const combosByOracle = useMemo(() => {
    const map = new Map<string, ComboMatch[]>();
    const all = [...(zoneComboData?.inDeck ?? []), ...(zoneComboData?.oneAway ?? [])];
    for (const match of all) {
      for (const c of match.combo.cards) {
        const list = map.get(c.oracleId);
        if (list) list.push(match);
        else map.set(c.oracleId, [match]);
      }
    }
    return map;
  }, [zoneComboData]);

  // Count one-away combos whose missing piece the user already owns.
  // Uses the `oneAway` bucket (not `almostInCollection`, which is empty for
  // decks with oracle IDs — see match.ts:112) filtered against the owned set.
  const comboOwnedMissingCount = useMemo(
    () =>
      (mainboardComboData?.oneAway ?? []).filter((m) => {
        const id = m.missingOracleIds[0];
        return id && ownedOracleIdSet.has(id);
      }).length,
    [mainboardComboData?.oneAway, ownedOracleIdSet]
  );

  // The build-time nudge and the hotkeys deep-link to Power tab sections.
  // Bracket and How it wins are always on the page, so a scroll suffices; Combos
  // has a reveal() handle (scroll + focus), landing on the one-away list when
  // the user owns completable pieces or the deck has no complete combo.
  const scrollToPowerPanel = useCallback((id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);
  const handleViewBracket = useCallback(
    () => scrollToPowerPanel('deck-power-bracket'),
    [scrollToPowerPanel]
  );
  const handleViewWinConditions = useCallback(
    () => scrollToPowerPanel('deck-power-wincon'),
    [scrollToPowerPanel]
  );
  const handleViewCombos = useCallback(() => {
    combosRef.current?.reveal(
      comboOwnedMissingCount > 0 || comboInDeckCount === 0 ? 'oneAway' : 'inDeck'
    );
  }, [combosRef, comboOwnedMissingCount, comboInDeckCount]);

  return {
    zoneComboData,
    mainboardComboData,
    combosPending,
    combosUnchecked,
    podCombos,
    comboData,
    comboInDeckCount,
    comboOneAwayCount,
    handleViewCombos,
    handleViewWinConditions,
    handleViewBracket,
    combosByOracle,
    comboOwnedMissingCount,
  };
}
