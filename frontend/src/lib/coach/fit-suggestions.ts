/**
 * The Add cards suggestions held to the deck's own settings, the same check
 * Coach and Next best move use: staples, one-away combos and hidden gems.
 */
import { useMemo } from 'react';
import type { GapAnalysisCard, HiddenGemRow } from '@/deck-builder/types';
import type { ComboMatch } from '@/types/combos';
import { fromGapCard, type Change, type ChangeOwnership } from './deck-change';
import { combosThatFit, gapsThatFit } from './deck-settings-fit';
import { buildSuggestionRows, type SuggestionFilter } from './deck-suggestions';

export interface SuggestionSources {
  suggestions?: GapAnalysisCard[];
  oneAwayCombos?: ComboMatch[];
  hiddenGems?: HiddenGemRow[];
}

export function fitSuggestions(
  sources: SuggestionSources,
  fit: ((change: Change) => boolean) | undefined,
  ownershipFor: ((name: string) => ChangeOwnership) | undefined
): SuggestionSources & { dropped: boolean } {
  if (!fit) return { ...sources, dropped: false };
  const own = (name: string): ChangeOwnership => ownershipFor?.(name) ?? 'unowned';
  const kept = {
    suggestions: gapsThatFit(sources.suggestions, fit, own),
    oneAwayCombos: combosThatFit(sources.oneAwayCombos, fit, own),
    hiddenGems: sources.hiddenGems?.filter((g) =>
      fit(fromGapCard(g as unknown as GapAnalysisCard, own(g.name)))
    ),
  };
  const dropped =
    (kept.suggestions?.length ?? 0) < (sources.suggestions?.length ?? 0) ||
    (kept.oneAwayCombos?.length ?? 0) < (sources.oneAwayCombos?.length ?? 0) ||
    (kept.hiddenGems?.length ?? 0) < (sources.hiddenGems?.length ?? 0);
  return { ...kept, dropped };
}

/** The Suggestions tab's rows: fitted to the settings, then grouped and filtered. */
export function useFittedRows(
  sources: SuggestionSources,
  fit: ((change: Change) => boolean) | undefined,
  view: {
    ownershipFor: (name: string) => ChangeOwnership;
    query: string;
    inDeck: Set<string>;
    show: SuggestionFilter;
    dismissed: ReadonlySet<string>;
  }
) {
  const { suggestions, oneAwayCombos, hiddenGems } = sources;
  const { ownershipFor, query, inDeck, show, dismissed } = view;
  const fitted = useMemo(
    () => fitSuggestions({ suggestions, oneAwayCombos, hiddenGems }, fit, ownershipFor),
    [suggestions, oneAwayCombos, hiddenGems, fit, ownershipFor]
  );
  const rows = useMemo(
    () =>
      buildSuggestionRows(fitted.suggestions, fitted.oneAwayCombos, {
        ownershipFor,
        query,
        inDeck,
        show,
        hiddenGems: fitted.hiddenGems,
        dismissed,
      }),
    [fitted, ownershipFor, query, inDeck, show, dismissed]
  );
  return { ...rows, dropped: fitted.dropped };
}
