import type { Deck, DeckZone } from '@/store/decks';
import { zoneSlots } from '@/store/deck-zones';
import type { EnrichedCard } from '@/types/index';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { deckColorIdentity, getMaxCopies } from '@/lib/deck/deck-validation';
import {
  compareCopyPreference,
  donorForCopy,
  type AllocationInfo,
  type StealableCopy,
} from './allocations';

// "Add to deck" from the collection (a row's menu, or the selection's bulk
// actions). The player points at physical copies, so the add claims THOSE
// copies: a free one binds straight away, and one that another deck or a
// physical cube holds is only pulled after the player says so (the same
// "nothing moves silently" contract as the deck editor's MovePrintingPrompt).
// Pure: the sheet commits the plan through the decks store's mutators.

/** The zones a collection add can land in. "In the box" is for what came
 *  with a product, so it stays an editor-only choice. */
export type AddToDeckZone = Extract<DeckZone, 'cards' | 'sideboard' | 'considering'>;

export const ADD_TO_DECK_ZONES: ReadonlyArray<{ value: AddToDeckZone; label: string }> = [
  { value: 'cards', label: 'Mainboard' },
  { value: 'sideboard', label: 'Sideboard' },
  { value: 'considering', label: 'Considering' },
];

/**
 * Why a copy is not added. `in-deck`: the deck already holds this copy, or
 * runs the card in a format that allows one. `limit`: past the format's copy
 * limit (four in 60-card formats). `kept`: another deck or a cube holds it
 * and the player chose not to move it.
 */
export type AddSkipReason = 'in-deck' | 'limit' | 'kept';

export interface AddToDeckPlan {
  /** Free copies to claim. */
  bind: EnrichedCard[];
  /** Copies another deck or a physical cube holds: added only with consent. */
  pull: Array<{ copy: EnrichedCard; donor: StealableCopy }>;
  /** `where` names the deck or cube still holding a `kept` copy. */
  skipped: Array<{ copy: EnrichedCard; reason: AddSkipReason; where?: string }>;
}

/** How many copies of `name` the zone already holds; the mainboard counts
 *  the commander seats too, as the deck editor's copy limit does. */
function heldInZone(deck: Deck, zone: AddToDeckZone, name: string): number {
  let n = zoneSlots(deck, zone).filter((s) => s.card.name === name).length;
  if (zone === 'cards') {
    if (deck.commander?.name === name) n++;
    if (deck.partnerCommander?.name === name) n++;
  }
  return n;
}

/**
 * What adding `copies` to `deck`'s `zone` does. Per card name: copies this
 * deck already holds are skipped, then free copies come first (`preferredCopyId`,
 * the one the player pointed at, before its twins), then copies held
 * elsewhere, up to the format's copy limit (basics and "any number" cards
 * have none; Considering has none). `quantity` caps the copies taken across
 * the whole plan (a stacked row's count); omit it to take every copy (a bulk
 * selection). Copies past the limit are skipped; copies past `quantity` were
 * never asked for and are left out of the plan.
 */
export function planAddToDeck({
  copies,
  deck,
  zone,
  decks,
  allocations,
  quantity,
  preferredCopyId,
}: {
  copies: readonly EnrichedCard[];
  deck: Deck;
  zone: AddToDeckZone;
  decks: Deck[];
  allocations: Map<string, AllocationInfo>;
  quantity?: number;
  preferredCopyId?: string;
}): AddToDeckPlan {
  const plan: AddToDeckPlan = { bind: [], pull: [], skipped: [] };
  const singleton = !!DECK_FORMAT_CONFIGS[deck.format]?.isSingleton;
  let wanted = quantity ?? Number.POSITIVE_INFINITY;

  const byName = new Map<string, EnrichedCard[]>();
  for (const c of copies) {
    const list = byName.get(c.name);
    if (list) list.push(c);
    else byName.set(c.name, [c]);
  }

  for (const [name, group] of byName) {
    const free: EnrichedCard[] = [];
    const held: Array<{ copy: EnrichedCard; donor: StealableCopy }> = [];
    for (const copy of group) {
      const claim = allocations.get(copy.copyId);
      if (claim?.ownerKind === 'deck' && claim.deckId === deck.id) {
        plan.skipped.push({ copy, reason: 'in-deck' });
        continue;
      }
      // A claim whose holder can't be found (its deck vanished mid-flight)
      // holds nothing, so the copy is as good as free.
      const donor = claim ? donorForCopy(copy.copyId, decks, allocations) : null;
      if (donor) held.push({ copy, donor });
      else free.push(copy);
    }
    free.sort(
      (a, b) =>
        Number(b.copyId === preferredCopyId) - Number(a.copyId === preferredCopyId) ||
        compareCopyPreference(a, b)
    );
    held.sort((a, b) => compareCopyPreference(a.copy, b.copy));

    const limit =
      zone === 'considering'
        ? Number.POSITIVE_INFINITY
        : getMaxCopies({ name, oracle_text: group[0].oracleText }, singleton);
    let room = Math.max(0, limit - heldInZone(deck, zone, name));
    const candidates = [
      ...free.map((copy) => ({ copy, donor: null as StealableCopy | null })),
      ...held,
    ];
    for (const { copy, donor } of candidates) {
      if (wanted <= 0) break;
      wanted--;
      if (room <= 0) {
        plan.skipped.push({ copy, reason: limit === 1 ? 'in-deck' : 'limit' });
        continue;
      }
      room--;
      if (donor) plan.pull.push({ copy, donor });
      else plan.bind.push(copy);
    }
  }
  return plan;
}

/** Copies the plan adds when the player agrees to every pull. */
export function planAddCount(plan: AddToDeckPlan): number {
  return plan.bind.length + plan.pull.length;
}

/**
 * Whether `card` sits badly in the deck's zone: not legal in the format
 * (the mainboard and sideboard; Considering feeds no legality), or outside
 * the commander's color identity (the mainboard only, as the editor warns).
 * A card with no legality data is never called illegal. Hints only: the
 * add still goes ahead.
 */
export function deckFitIssues(
  card: Pick<EnrichedCard, 'legalities' | 'colorIdentity'>,
  deck: Deck,
  zone: AddToDeckZone
): { illegal: boolean; offColor: boolean } {
  const cfg = DECK_FORMAT_CONFIGS[deck.format];
  const status = cfg?.legalityKey ? card.legalities?.[cfg.legalityKey] : undefined;
  const illegal =
    zone !== 'considering' && status !== undefined && status !== 'legal' && status !== 'restricted';
  let offColor = false;
  if (zone === 'cards' && cfg?.hasCommander && deck.commander) {
    const allowed = deckColorIdentity(deck.commander, deck.partnerCommander);
    offColor = (card.colorIdentity ?? []).some((c) => !allowed.has(c));
  }
  return { illegal, offColor };
}
