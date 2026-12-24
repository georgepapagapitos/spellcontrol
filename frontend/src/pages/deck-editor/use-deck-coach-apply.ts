import { useState } from 'react';
import { haptics } from '@/lib/util/haptics';
import { useNavigate } from 'react-router-dom';
import { useDecksStore, type Deck } from '@/store/decks';
import { useCubeStore } from '@/store/cube';
import { useDeckHistoryStore } from '@/store/deck-history';
import { type Change } from '@/lib/coach/deck-change';
import { type CrossDeckMove } from '@/lib/coach/cross-deck-moves';
import { buildAllocationMap, pickCollectionCopy } from '@/lib/collection/allocations';
import { useToastsStore } from '@/store/toasts';
import type { ScryfallCard } from '@/deck-builder/types';
import { addedMeanwhile, refusal } from '@/lib/deck/suggestion-rules';
import { useBanList } from '@/lib/deck/use-ban-list';
import { keptFromCuts } from '@/lib/deck/deck-locks';
import { noteRefusal } from '@/lib/coach/refused-suggestions';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { applyUpgradePlan, type PlanStep } from '@/lib/coach/apply-upgrade-plan';
import { userMessage } from '@/lib/util/user-error';
import { getCardByName } from '@/deck-builder/services/scryfall/client';
import type { EnrichedCard } from '@spellcontrol/binder-routing';
import type { Dispatch, SetStateAction } from 'react';
import { pickOwnedCopy } from '@/lib/collection/derived';

export function useDeckCoachApply({
  deck,
  collectionCards,
  crossDeckMoves,
  deckIsFull,
  setPendingMove,
  setPendingAdd,
  setPendingAddPrinting,
  setPendingAddGroup,
  commitCrossDeckMove,
  handleAddEngineCard,
  handleCutEngineCard,
  setPlanOpen,
}: {
  deck: Deck;
  collectionCards: EnrichedCard[];
  crossDeckMoves: CrossDeckMove[];
  deckIsFull: boolean;
  setPendingMove: Dispatch<SetStateAction<CrossDeckMove | null>>;
  setPendingAdd: Dispatch<SetStateAction<string | null>>;
  setPendingAddPrinting: Dispatch<SetStateAction<ScryfallCard | null>>;
  setPendingAddGroup: Dispatch<SetStateAction<string | null>>;
  commitCrossDeckMove: (
    move: CrossDeckMove,
    place: (deckId: string, card: ScryfallCard, copyId: string) => void,
    removingSlotId?: string
  ) => Promise<boolean | void>;
  handleAddEngineCard: (cardName: string) => Promise<boolean | void>;
  handleCutEngineCard: (cardName: string) => boolean | void;
  setPlanOpen: Dispatch<SetStateAction<boolean>>;
}) {
  const navigate = useNavigate();
  // The card data on this device can be older than a ban.
  const bannedNames = useBanList(DECK_FORMAT_CONFIGS[deck.format]?.legalityKey ?? 'commander');
  const renameDeck = useDecksStore((s) => s.renameDeck);
  const deleteDeck = useDecksStore((s) => s.deleteDeck);
  const addCard = useDecksStore((s) => s.addCard);
  const duplicateDeck = useDecksStore((s) => s.duplicateDeck);
  const swapCard = useDecksStore((s) => s.swapCard);
  const pushToast = useToastsStore((s) => s.push);
  const beginEdit = useDeckHistoryStore((s) => s.begin);
  const commitEdit = useDeckHistoryStore((s) => s.commit);
  const undoEdit = useDeckHistoryStore((s) => s.undo);
  // In-context "Swap this card" — its OWN loading gate (not addingEngineNames),
  // so a swap-in-flight never cross-disables the Engine/Substitution Add buttons.
  const [swappingSlot, setSwappingSlot] = useState<string | null>(null);
  // Bracket Fit swaps gate the row by the CUT card's name (the page-side swap
  // state is slot-keyed, which BracketFitLane can't see). Tracked separately so a
  // swap-in-flight disables only its own row.
  const [bracketFitSwapName, setBracketFitSwapName] = useState<string | null>(null);

  // In-context swap: cut the in-deck card at `slotId` and add `newName` in its
  // place (resolve → allocate → add). Removal runs BEFORE the add so the freed
  // physical copy is re-allocatable; net size is unchanged (1-for-1), keeping a
  // 99-card deck legal. `close()` dismisses the preview (the card it showed is
  // gone). Uses its own loading gate (swappingSlot).
  const handleSwapInDeck = async (
    slotId: string,
    oldName: string,
    newName: string,
    close: () => void,
    // Fit & cut: the player chose this card themselves, so only a change since
    // the panel opened can refuse it.
    byHand?: { openCopies: number }
  ): Promise<boolean> => {
    if (!deck) return false;
    setSwappingSlot(slotId);
    try {
      const scry = await getCardByName(newName);
      if (!scry) {
        pushToast({ message: `Couldn't find ${newName}`, tone: 'error' });
        return false;
      }
      const now = useDecksStore.getState().decks.find((d) => d.id === deck.id) ?? deck;
      const no = !now.cards.some((c) => c.slotId === slotId)
        ? `${oldName} is no longer in the deck.`
        : byHand
          ? addedMeanwhile(scry, now, byHand.openCopies)
            ? refusal(scry, now)
            : null
          : refusal(scry, now, { removingSlotId: slotId, bannedNames });
      if (no) {
        if (!byHand) noteRefusal(scry, now, bannedNames);
        pushToast({ message: no, tone: 'info' });
        close();
        return false;
      }
      const before = beginEdit(deck.id);
      const allocations = buildAllocationMap(
        useDecksStore.getState().decks,
        useCubeStore.getState().saved
      );
      const claim = pickCollectionCopy(newName, collectionCards, allocations, scry.id);
      // Atomic swap: one state update, so no transient "card removed" deck row.
      swapCard(deck.id, slotId, scry, claim?.copyId ?? null);
      if (before) commitEdit(deck.id, `swap ${oldName} → ${newName}`, before);
      pushToast({ message: `Swapped ${oldName} → ${newName}`, tone: 'success' });
      haptics.tap();
      close();
      return true;
    } catch {
      pushToast({ message: `Couldn't swap ${oldName}`, tone: 'error' });
      return false;
    } finally {
      setSwappingSlot(null);
    }
  };

  // CoachFeed unified apply handler — routes add/cut/swap changes from the
  // CoachFeed to the existing engine add/cut/swap flows.
  // Resolves false when nothing was applied, so the Coach row comes back.
  const handleApplyCoachMove = async (change: Change): Promise<boolean | void> => {
    if (!deck) return false;
    if (change.lane === 'decks') {
      // One move per card into this deck (the engine dedupes card × target).
      const move = crossDeckMoves.find((m) => m.cardName === change.name);
      if (!move) {
        pushToast({ message: `${change.name} has changed since this suggestion.`, tone: 'info' });
        return false;
      }
      if (deckIsFull) {
        setPendingMove(move);
        setPendingAdd(move.cardName);
        setPendingAddPrinting(null);
        setPendingAddGroup(null);
        return false;
      }
      return commitCrossDeckMove(move, addCard);
    }
    if (change.type === 'add') {
      return handleAddEngineCard(change.name);
    } else if (change.type === 'cut') {
      return handleCutEngineCard(change.name);
    } else if (change.type === 'swap' && change.inName) {
      if (bracketFitSwapName === change.inName) return false;
      const slot = deck.cards.find((c) => c.card.name === change.inName);
      if (!slot || keptNow().has(change.inName)) {
        const why = slot ? 'is locked in this deck' : 'is no longer in the deck';
        pushToast({ message: `${change.inName} ${why}.`, tone: 'info' });
        return false;
      }
      setBracketFitSwapName(change.inName);
      return handleSwapInDeck(slot.slotId, change.inName, change.name, () => {}).finally(() =>
        setBracketFitSwapName(null)
      );
    }
  };
  const keptNow = () =>
    keptFromCuts(useDecksStore.getState().decks.find((d) => d.id === deck.id) ?? deck);

  // Apply a batch of 1-for-1 swaps as ONE undo entry: each pair cuts the named
  // in-deck card and adds the replacement. Drives both the budget "Apply all
  // drop-ins" and the bracket "Converge to target" bulk actions — both are
  // swap-only, so the deck size never changes. `kind` only tunes the copy.
  const handleApplyCostSwaps = async (
    swaps: Array<{ removeName: string; addName: string }>,
    kind: 'budget' | 'bracket' | 'ai' = 'budget'
  ) => {
    if (!deck) return;
    const kindLabel = kind === 'ai' ? 'AI' : kind;
    try {
      const slotsByName = new Map<string, string[]>();
      for (const c of deck.cards) {
        const k = c.card.name.toLowerCase();
        const arr = slotsByName.get(k) ?? [];
        arr.push(c.slotId);
        slotsByName.set(k, arr);
      }
      // Bracket the whole batch as one undo entry (begin before the loop,
      // commit once after) — Cmd+Z reverts the entire budget plan at once.
      const before = beginEdit(deck.id);
      let done = 0;
      const skipped: string[] = [];
      for (const { removeName, addName } of swaps) {
        const slotId = slotsByName.get(removeName.toLowerCase())?.shift();
        if (!slotId) continue;
        try {
          const scry = await getCardByName(addName);
          if (!scry) continue;
          const now = useDecksStore.getState().decks.find((d) => d.id === deck.id) ?? deck;
          if (!now.cards.some((c) => c.slotId === slotId)) {
            skipped.push(`${removeName} is no longer in the deck.`);
            continue;
          }
          if (keptNow().has(removeName)) {
            skipped.push(`${removeName} is locked in this deck.`);
            continue;
          }
          const no = refusal(scry, now, { removingSlotId: slotId, bannedNames });
          if (no) {
            noteRefusal(scry, now, bannedNames);
            skipped.push(no);
            continue;
          }
          const allocations = buildAllocationMap(
            useDecksStore.getState().decks,
            useCubeStore.getState().saved
          );
          const claim = pickOwnedCopy(addName, collectionCards, allocations, scry.id);
          swapCard(deck.id, slotId, scry, claim?.copyId ?? null);
          done += 1;
        } catch {
          /* skip cards that won't resolve — leave the original in place */
        }
      }
      if (done === 0 && skipped.length > 0) {
        pushToast({ message: skipped[0], tone: 'info' });
        return;
      }
      if (before)
        commitEdit(deck.id, `apply ${done} ${kindLabel} swap${done === 1 ? '' : 's'}`, before);
      const applied = `Applied ${done} ${kindLabel} swap${done === 1 ? '' : 's'}`;
      pushToast({
        message: skipped.length > 0 ? `${applied}. Skipped: ${skipped[0]}` : applied,
        tone: 'success',
      });
    } catch {
      pushToast({ message: `Couldn't apply ${kindLabel} swaps`, tone: 'error' });
    }
  };

  // E458: apply the plan in place (one undo entry) or to a fresh copy, which
  // leaves this list as it was. The copy is made only once the card lookup has
  // answered, so a plan the user walks away from (E1122) leaves nothing
  // behind; a copy the plan then never reached is removed again.
  // Resolves with how many steps landed: 0 when nothing did, or when the
  // sheet closed first (`signal`), so the caller records only a real accept.
  const handleApplyPlan = async (
    steps: PlanStep[],
    toCopy: boolean,
    signal: AbortSignal
  ): Promise<number> => {
    if (!deck) return 0;
    const upgradedName = `${deck.name} (upgraded)`;
    let targetId: string | null = toCopy ? null : deck.id;
    const makeCopy = () => {
      targetId = duplicateDeck(deck.id);
      if (targetId) renameDeck(targetId, upgradedName);
      return targetId;
    };
    let done = 0;
    let failure = "Couldn't apply the plan. Try again.";
    const skipped: string[] = [];
    try {
      done = await applyUpgradePlan(deck.id, steps, {
        signal,
        onRefused: (message) => skipped.push(message),
        bannedNames,
        target: toCopy ? makeCopy : undefined,
      });
    } catch (err) {
      // The sheet closed before the lookup answered: nothing changed, and
      // there is nothing to say.
      if (signal.aborted) return 0;
      // A stalled card lookup rejects with its own copy (E1122); say that.
      failure = userMessage(err, failure);
    }
    // Why steps didn't land, when the deck couldn't take them.
    const left = skipped.length > 0 ? `. Skipped ${skipped.length}: ${skipped[0]}` : '';
    if (skipped.length > 0) failure = skipped[0];
    if (done === 0) {
      if (toCopy && targetId) deleteDeck(targetId);
      pushToast({ message: failure, tone: 'error' });
      return 0;
    }
    setPlanOpen(false);
    if (toCopy) {
      pushToast({
        message: `Saved as ${upgradedName}${left}`,
        tone: 'success',
        actionLabel: 'Open',
        onAction: () => navigate(`/decks/${targetId}`),
      });
    } else {
      pushToast({
        message: `Applied ${done} ${done === 1 ? 'swap' : 'swaps'}${left}`,
        tone: 'success',
        actionLabel: 'Undo',
        onAction: () => undoEdit(deck.id),
      });
    }
    return done;
  };

  return {
    handleApplyCoachMove,
    handleApplyCostSwaps,
    swappingSlot,
    handleSwapInDeck,
    bracketFitSwapName,
    handleApplyPlan,
  };
}
