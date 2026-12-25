/**
 * The AI refine pool held to the deck's settings, as the Coach feed's rows are:
 * a card over the price cap, or with no price to show it fits, is not offered.
 */
import type { RefinePoolSources } from '@/lib/ai/ai-refine';
import {
  fromGapCard,
  fromLandUpgradeMove,
  fromSubstituteRow,
  fromSynergySuggestion,
  parsePrice,
  type Change,
  type ChangeOwnership,
} from './deck-change';

type Sources = Required<Omit<RefinePoolSources, 'deckNames' | 'ownedNames'>>;

export function poolThatFits(
  pool: Sources,
  fit: ((change: Change) => boolean) | undefined,
  ownedNames: ReadonlySet<string>
): Sources {
  if (!fit) return pool;
  const owns = (name: string): ChangeOwnership => (ownedNames.has(name) ? 'owned' : 'unowned');
  return {
    gaps: pool.gaps.filter((g) => fit(fromGapCard(g, owns(g.name)))),
    synergy: pool.synergy.filter((s) => fit(fromSynergySuggestion(s, owns(s.cardName)))),
    substitutes: pool.substitutes.filter((r) =>
      fit({ ...fromSubstituteRow(r), ownership: 'owned' })
    ),
    hiddenGems: pool.hiddenGems.filter((g) =>
      fit({
        id: `gem:${g.name}`,
        type: 'add',
        lane: 'similar',
        name: g.name,
        deltaPrice: parsePrice(g.price) ?? undefined,
        priceCurrency: g.priceCurrency,
        ownership: owns(g.name),
      })
    ),
    landUpgrades: pool.landUpgrades.filter((m) => fit(fromLandUpgradeMove(m, owns(m.inName)))),
  };
}
