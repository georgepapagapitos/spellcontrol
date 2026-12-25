import type { DeckSynergy } from '../synergy/deckSynergy';
import type { StrategyEngineInput } from './planScore';

/**
 * Distil a DeckSynergy into the PlanScore strategy inputs: the primary engine
 * axis (busiest invested axis), its producer/payoff counts, and how many deck
 * cards participate in any invested axis. `primaryLabel` is null when the deck
 * has no real engine → the strategy dim scores `partial` and drops out.
 */
export function buildStrategyEngineInput(
  synergy: DeckSynergy,
  nonLandCount: number
): StrategyEngineInput {
  const primaryKey = synergy.invested[0];
  const primary = primaryKey ? synergy.axes.find((a) => a.axis === primaryKey) : undefined;
  const investedSet = new Set(synergy.invested);
  const engineNames = new Set<string>();
  for (const ax of synergy.axes) {
    if (!investedSet.has(ax.axis)) continue;
    for (const c of ax.producers) engineNames.add(c.name);
    for (const c of ax.payoffs) engineNames.add(c.name);
  }
  return {
    primaryLabel: primary?.label ?? null,
    primaryProducers: primary?.producers.length ?? 0,
    primaryPayoffs: primary?.payoffs.length ?? 0,
    engineCards: engineNames.size,
    nonLandCount,
  };
}
