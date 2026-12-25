import type { LucideIcon } from 'lucide-react';
import { ClipboardPaste, Coins, FileText, Library, Package, RefreshCw } from 'lucide-react';
import type { DeckView } from '@/lib/deck-analysis/deck-view';
import type { ListAction } from '../../components/deck/DeckToolbar';

export interface DeckViewTab {
  id: DeckView;
  label: string;
}

/**
 * The page-top tabs: Deck, then Power and Coach on a Commander-format deck.
 * Power + Coach are Commander-only: their analysis (bracket fit, EDHREC-driven
 * Improve, command-zone-aware stats) doesn't apply to 60-card formats, where
 * it read as misleading (E2/T19). A commander format still shows them before
 * cards are added, for its early power signals.
 *
 * No tab carries a badge: a bare number on Coach read as a mystery (the in-deck
 * combo count), and a bracket number on Power repeated the header and the
 * tab's own heading. The checks verdict leads the Deck tab's stat strip.
 */
export function deckViewTabs(showAnalysisExtras: boolean): DeckViewTab[] {
  return [
    { id: 'deck', label: 'Deck' },
    ...(showAnalysisExtras
      ? [
          { id: 'power' as DeckView, label: 'Power' },
          { id: 'tune' as DeckView, label: 'Coach' },
        ]
      : []),
  ];
}

const action = (label: string, icon: LucideIcon, onClick: (() => void) | undefined) =>
  onClick ? [{ label, icon, onClick }] : [];

/**
 * The toolbar's Edit menu: changes to the card list (STYLE_GUIDE § Deck page
 * menus). The two printing fixes appear only when they would change
 * something: a bound copy of another printing, or a card with no owned copy.
 */
export function deckEditActions(handlers: {
  paste: () => void;
  bulkEdit: () => void;
  resync: () => void;
  matchCopies?: () => void;
  cheapestPrintings?: () => void;
  /** A deck built from a product whose In the box is empty. */
  boxExtras?: () => void;
}): ListAction[] {
  return [
    ...action('Paste cards', ClipboardPaste, handlers.paste),
    ...action('Bulk edit', FileText, handlers.bulkEdit),
    ...action('Resync from a list', RefreshCw, handlers.resync),
    ...action('Match my copies', Library, handlers.matchCopies),
    ...action('Cheapest printings for missing', Coins, handlers.cheapestPrintings),
    ...action('Add the rest of the box', Package, handlers.boxExtras),
  ];
}
