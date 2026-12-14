import type { ScryfallCard } from '@/deck-builder/types';
import { isCommanderEligibleFrom } from '@spellcontrol/binder-routing';
import { hasPdhUncommonPrinting } from './pdh-rarity';

/**
 * Commander-eligibility shim. The shape-agnostic core
 * (`isCommanderEligibleFrom`) and the binder-path `EnrichedCard` overload
 * (`isCommanderEligible`) live in the isomorphic `@spellcontrol/binder-routing`
 * package — re-exported here so existing import paths stay stable.
 *
 * `isValidCommander` stays frontend-only: it depends on the deck-builder's
 * `ScryfallCard` type, which the zero-dep package can't reference. It
 * delegates to the same core so the two definitions cannot drift.
 */
export {
  canBeCommanderByType,
  isCommanderEligibleFrom,
  isCommanderEligible,
} from '@spellcontrol/binder-routing';

/**
 * True if the card is a legal commander: the shared CR 903.3 type rule
 * (canBeCommanderByType: a legendary creature, Vehicle or Spacecraft with a
 * power/toughness box, or "can be your commander") and legal in the
 * Commander format on Scryfall.
 */
export function isValidCommander(card: ScryfallCard): boolean {
  const typeLine = card.type_line ?? card.card_faces?.[0]?.type_line ?? '';
  const oracleText =
    card.oracle_text ?? card.card_faces?.map((f) => f.oracle_text ?? '').join(' ') ?? '';
  return isCommanderEligibleFrom(typeLine, oracleText, card.legalities?.commander, {
    power: card.power ?? card.card_faces?.[0]?.power,
  });
}

/**
 * Pauper Commander (PDH) commander eligibility — DERIVED, because Scryfall
 * dropped the restricted=commander convention: uncommon commanders (Fynn, the
 * Fangbearer) read `not_legal` under the `paupercommander` legality key, so
 * neither `isValidCommander` nor `isCardLegal` can be reused here. The rule:
 * any creature printed at uncommon — deliberately NOT legendary-gated.
 *
 * "Printed at uncommon" means any paper or MTGO printing, not the one the deck
 * stores: Rishkar, Peema Renegade's default printing is rare and it still
 * qualifies (E1150). `hasPdhUncommonPrinting` owns that answer.
 */
export function isPdhCommanderEligible(card: ScryfallCard): boolean {
  const typeLine = card.type_line ?? card.card_faces?.[0]?.type_line ?? '';
  if (!typeLine.includes('Creature')) return false;
  if (card.legalities?.paupercommander === 'banned') return false;
  return hasPdhUncommonPrinting(card);
}
