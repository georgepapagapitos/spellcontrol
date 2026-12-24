import type { DeckView } from '@/lib/deck-analysis/deck-view';
import type { ComboMatch } from '@/types/combos';
import { comboEndsGame, winningResultsFirst } from '@/deck-builder/services/winConditions/detect';
import type { DeckPayoffs } from '@/deck-builder/services/winConditions/comboPayoffs';

/**
 * One ranked suggestion for a change the deck's own facts call for: a size
 * rule, a color nothing produces, a combo one card short, or the moves Bracket
 * Fit already has. Never a role count against a target or a guessed engine.
 * Tier orders priority; the UI shows at most the top 3.
 */
export interface NextBestMove {
  /** Stable identity — also the primary dedup key. */
  id: string;
  tier: 1 | 2 | 3;
  /** Short imperative headline, e.g. "Trim 2 cards". */
  title: string;
  /** Concrete, data-grounded explanation naming the role/phase/card/number. */
  detail: string;
  /** Named card the move recommends — second dedup key (one card, one move). */
  cardName?: string;
  /** Analysis view this move deep-links to. */
  navigateTo?: DeckView;
  /** After navigating to `navigateTo`, reveal a specific surface within that view.
   *  `'combos'` expands + scrolls the Power-tab Combos panel and opens its
   *  one-away tab; the lane ids expand + scroll the matching Tune intent lane. */
  focus?: NextBestMoveFocus;
}

/** Intent targets a move can deep-link to: the Power Combos panel, or one of the
 *  Tune intent lanes (so a within-Tune move opens the right lane). Includes
 *  'bracket-fit' for the third Tune lane (UX-313). */
export type NextBestMoveFocus =
  'combos' | 'fill-gaps' | 'upgrade' | 'budget' | 'collection' | 'bracket-fit';

export interface NextBestMoveInput {
  /** Current mainboard size (deck.cards.length). */
  cardCount: number;
  /** Target mainboard size, e.g. 99 (DECK_FORMAT_CONFIGS[format].mainboardSize). */
  deckTarget: number;
  /** Near-miss combos — the `oneAway` slice of ComboMatchResponse. */
  oneAwayCombos?: ComboMatch[];
  /** What the deck's own cards convert into a win (`deckComboPayoffs`, E578): a loop that
   *  only makes mana or untaps still counts as a combo when the deck holds its payoff. */
  deckPayoffs?: DeckPayoffs;
  /** Live owned card names, so a combo completion says when the player already
   *  has the card. Re-derived live — never the persisted `isOwned` snapshot. */
  ownedNames?: Set<string>;
  /** Whether Bracket Fit has card moves ready (bracketFit?.moves.length > 0). */
  bracketFitHasMoves?: boolean;
  /** Mirrors the Coach feed's "Owned only" toggle. When set, an unowned-only
   *  combo completion is dropped, so the hero never
   *  tells you to go buy a card while you've asked to see owned moves only. */
  ownedOnly?: boolean;
  /** A color some spell needs and nothing in the deck produces, as a word. */
  unsourcedColor?: string;
}

const MAX_MOVES = 3;

/**
 * Pure, isomorphic ranking of deck-improvement moves. Walks the tiers in
 * priority order, dedupes by id and by recommended card name, and returns the
 * top 3. No React/DOM/network — safe on server and client.
 */
export function buildNextBestMoves(input: NextBestMoveInput): NextBestMove[] {
  const { cardCount, deckTarget, oneAwayCombos, deckPayoffs, ownedOnly } = input;

  const moves: NextBestMove[] = [];
  // Card names already claimed by a move — prevents two moves recommending the
  // same card.
  const usedCards = new Set<string>();

  // ── Tier 1: structural — deck size vs target ────────────────────────────
  const excess = cardCount - deckTarget;
  if (excess > 0) {
    moves.push({
      id: 'size-over',
      tier: 1,
      title: `Trim ${excess} card${excess === 1 ? '' : 's'}`,
      detail: `Your deck has ${cardCount} card${cardCount === 1 ? '' : 's'}, ${excess} over the ${deckTarget}-card target. Cut your weakest ${excess === 1 ? 'card' : 'cards'}.`,
      navigateTo: 'deck',
    });
  } else if (excess < 0) {
    const short = -excess;
    moves.push({
      id: 'size-under',
      tier: 1,
      title: `Add ${short} card${short === 1 ? '' : 's'}`,
      detail: `Your deck has ${cardCount} card${cardCount === 1 ? '' : 's'}, ${short} under the ${deckTarget}-card target. Fill the remaining ${short === 1 ? 'slot' : 'slots'}.`,
      navigateTo: 'deck',
    });
  }

  // ── Tier 2: spells the mana can't cast ──────────────────────────────────
  if (input.unsourcedColor) {
    const color = input.unsourcedColor;
    moves.push({
      id: 'mana-colors',
      tier: 2,
      title: `Add ${color} sources`,
      detail: `Nothing in the deck makes ${color} mana.`,
      navigateTo: 'stats',
    });
  }

  // ── Tier 3: polish — near-miss combo (exactly 1 missing card) ───────────
  if (oneAwayCombos) {
    for (const match of oneAwayCombos) {
      if (match.missingOracleIds.length !== 1) continue;
      // A loop that doesn't win (infinite mana with no sink) is no "near-miss
      // combo" worth a top-three slot (E437).
      if (!comboEndsGame(match.combo.produces, deckPayoffs)) continue;
      const missingId = match.missingOracleIds[0];
      const missingCard = match.combo.cards.find((c) => c.oracleId === missingId);
      const missingName = missingCard?.cardName;
      if (!missingName || usedCards.has(missingName)) continue;
      const produces = winningResultsFirst(match.combo.produces, deckPayoffs)[0] ?? 'a combo';
      const partnerNames = match.combo.cards
        .filter((c) => c.oracleId !== missingId)
        .map((c) => c.cardName);
      const partnerStr =
        partnerNames.length <= 2
          ? partnerNames.join(' + ')
          : `${partnerNames.slice(0, 2).join(' + ')} +${partnerNames.length - 2} more`;
      const alreadyOwns = input.ownedNames?.has(missingName) ?? false;
      // Owned-only: can't complete this combo without buying — skip and keep
      // scanning for one the player can finish with cards in hand.
      if (ownedOnly && !alreadyOwns) continue;
      const detail =
        partnerNames.length === 0
          ? alreadyOwns
            ? `You already own ${missingName}. It does it alone: ${produces}.`
            : `${missingName} does it alone: ${produces}.`
          : alreadyOwns
            ? `You already own ${missingName}. Add it to complete ${partnerStr} → ${produces}.`
            : `Completes ${partnerStr} → ${produces}. Add ${missingName}.`;
      moves.push({
        id: `combo-${match.combo.id}`,
        tier: 3,
        title: `Add ${missingName}`,
        cardName: missingName,
        detail,
        navigateTo: 'power',
        focus: 'combos',
      });
      usedCards.add(missingName);
      break;
    }
  }

  // ── Tier 3: polish — bracket-fit (bracket stated, moves exist) ───────────
  if (input.bracketFitHasMoves && !moves.some((m) => m.focus === 'bracket-fit')) {
    moves.push({
      id: 'bracket-fit',
      tier: 3,
      title: 'Fit your power bracket',
      detail: 'Bracket Fit has card moves ready to close the gap to the bracket you set.',
      navigateTo: 'tune',
      focus: 'bracket-fit',
    });
  }

  // ── Dedup (by id, then by cardName), stable tier sort, top 3 ────────────
  const seenIds = new Set<string>();
  const seenCards = new Set<string>();
  const deduped = moves.filter((m) => {
    if (seenIds.has(m.id)) return false;
    seenIds.add(m.id);
    if (m.cardName) {
      if (seenCards.has(m.cardName)) return false;
      seenCards.add(m.cardName);
    }
    return true;
  });
  deduped.sort((a, b) => a.tier - b.tier);
  return deduped.slice(0, MAX_MOVES);
}
