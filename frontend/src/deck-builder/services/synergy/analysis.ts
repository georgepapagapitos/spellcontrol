/**
 * Persistable synergy analysis: the lean, deck-storable summary the UI renders —
 * the engine headline, lopsided-engine warnings, per-axis producer/payoff counts,
 * and the off-meta suggestions. Holds names + primitives only (no ScryfallCards)
 * so it can live on the deck in IndexedDB without bloating it.
 */
import { feedsOnFood } from './deaths';
import type { CardLike } from './text';
import { cardCount, type DeckSynergy } from './deckSynergy';
import { suggestOffMeta, type SynergyCandidate, type SynergySuggestion } from './suggest';
import type { AxisKey } from './axes';

export interface SynergyAxisView {
  axis: AxisKey;
  label: string;
  producers: number;
  payoffs: number;
  /** Counted, never named as the deck's engine (a Food commander's sacrifice). */
  unnamed?: boolean;
}

export interface SynergyAnalysis {
  /** e.g. "Primary engine: Tokens / go-wide (10 producers / 8 payoffs)." */
  headline: string;
  /** Lopsided-engine notes, e.g. "Tokens: 9 producers but no payoff…". */
  warnings: string[];
  /** Busiest axes with counts (for a compact balance readout). */
  axes: SynergyAxisView[];
  /** Off-meta cards that fill the deck's engine gaps, each with a reason. */
  suggestions: SynergySuggestion[];
}

const MAX_AXES_SHOWN = 6;
/** Reserve a couple of slots per need for genuinely off-meta (oracle-sourced) fills. */
const OFFMETA_QUOTA = 2;

/** Compose the persistable analysis from an already-computed DeckSynergy. */
export function buildSynergyAnalysis(
  deck: DeckSynergy,
  candidates: SynergyCandidate[],
  commanders: readonly CardLike[] = []
): SynergyAnalysis {
  const food = feedsOnFood(commanders);
  return {
    headline: deck.headline,
    warnings: deck.warnings,
    axes: deck.axes.slice(0, MAX_AXES_SHOWN).map((a) => ({
      axis: a.axis,
      label: a.label,
      producers: cardCount(a.producers),
      payoffs: cardCount(a.payoffs),
      ...(food && a.axis === 'sacrifice' ? { unnamed: true } : {}),
    })),
    suggestions: suggestOffMeta(deck, candidates, { offMetaQuota: OFFMETA_QUOTA }),
  };
}

export type { SynergyCandidate, SynergySuggestion };
