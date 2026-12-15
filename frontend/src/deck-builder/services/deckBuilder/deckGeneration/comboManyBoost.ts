// "Many" combos (comboCount 3): the pre-pick combo boost, kept as it was before
// E1128. The top combos for the commander get a static priority boost on every
// piece, their pieces join the batch fetch, the type pools and the trim/converge
// protection (`comboCardNames`), and `comboCards` feeds the dynamic boost
// (state.ts getComboBoosts). "Normal" and "A few extra" seed instead
// (comboSeeding.ts); this path is Many's own and E1128 left its output unchanged.
// The target bracket holds here as it does for seeding (E1142): a combo the
// bracket refuses gets no boost, so the picks never assemble it only for
// bracket convergence to cut it again.
import { logger } from '@/lib/util/logger';
import type { GenerationState } from './state';
import { comboSeedSliceCount, fitWithinBracket } from './comboSeeding';

/** The comboCount setting this path serves. */
export const MANY_COMBOS = 3;

/** Returns the ids of the top combos the target bracket kept out. */
export function boostManyCombos(
  state: GenerationState,
  deckSize: number,
  bannedCards: ReadonlySet<string>
): string[] {
  if (state.cfg.comboCountSetting < MANY_COMBOS || state.combos.length === 0) return [];
  const { comboCards, comboCardNames, staticComboBoosts } = state;
  const sliceCount = comboSeedSliceCount(MANY_COMBOS, deckSize);
  // Prefer combos whose pieces this commander's decks run over globally popular ones.
  const inclusion = new Map<string, number>();
  for (const c of state.edhrecData?.cardlists.allNonLand ?? []) inclusion.set(c.name, c.inclusion);
  const scored = state.combos
    .filter((combo) => !combo.cards.some((c) => bannedCards.has(c.name)))
    .map((combo) => {
      const avgInclusion =
        combo.cards.reduce((sum, c) => sum + (inclusion.get(c.name) ?? 0), 0) / combo.cards.length;
      // Lower EDHREC rank is better; fewer pieces are easier to assemble.
      const rankScore = Math.max(0, 100 - combo.rank);
      const pieceBonus = combo.cards.length <= 2 ? 10 : 0;
      return { combo, score: rankScore + avgInclusion * 2 + pieceBonus };
    })
    .sort((a, b) => b.score - a.score);
  const { commander, partnerCommander } = state.context;
  const commanderNames = [commander?.name, partnerCommander?.name].filter((n): n is string => !!n);
  const { kept, heldIds } = fitWithinBracket(scored, sliceCount, {
    targetBracket: state.cfg.targetBracket,
    seatedNames: new Set(state.usedNames),
    gameChangerNames: state.gameChangerNames,
    commanderNames,
  });
  const staticBoost = 75 * MANY_COMBOS;
  for (const { combo } of kept) {
    comboCards.set(combo.comboId, new Set(combo.cards.map((c) => c.name)));
    for (const card of combo.cards) {
      comboCardNames.add(card.name);
      staticComboBoosts.set(card.name, (staticComboBoosts.get(card.name) ?? 0) + staticBoost);
    }
  }
  logger.debug(
    `[DeckGen] Many combos: boost ${staticBoost} on ${staticComboBoosts.size} cards from ${kept.length} of ${scored.length}, ${heldIds.length} held for the bracket`
  );
  return heldIds;
}
