import type { EnrichedCard } from '@/types/index';
import type { AllocationInfo } from '@/lib/collection/allocations-core';
import { compareRemoval, type CopyClaims } from '@/lib/collection/removal-order';
import {
  finishLabel,
  gradeLabel,
  gradeOf,
  languageLabel,
  languageOf,
} from '@/lib/collection/copy-kind';
import type { TradeCard, TradeCopy } from './trades-client';

/**
 * Turning an accepted trade into collection changes.
 *
 * Settlement is deliberately CLIENT-side: the server stores the deal but never
 * touches anybody's `user_cards`, so each person's own device removes what they
 * handed over and adds what they got, through the ordinary sync queue. That
 * keeps the local-first model intact — a trade is just another local mutation
 * that happens to have been agreed with someone else.
 *
 * Everything here is pure so the interesting part is testable without a store,
 * a network, or IndexedDB.
 */

/** One copy to remove from the collection, already matched to a real card. */
export interface SettlementRemoval {
  copyId: string;
  name: string;
}

/** One copy to add, with the printing that physically changed hands. */
export interface SettlementAddition {
  oracleId: string;
  name: string;
  copy: TradeCopy;
}

/** A card the plan could not fully cover from what is actually owned. */
export interface SettlementShortfall {
  name: string;
  /** How many copies are missing (1 or more). */
  missing: number;
}

/**
 * A copy a deck or physical cube held that the trade had to hand over, with no
 * free copy of the card left to rebind to. The collection remap leaves that
 * slot as a card still needed (the leave-gap outcome), and the settlement says
 * so rather than letting a finished deck lose a card without a word.
 */
export interface SettlementRelease {
  name: string;
  ownerName: string;
  /** The slot was not left empty: a proxy of the card takes it over. */
  proxy?: true;
}

export interface SettlementPlan {
  remove: SettlementRemoval[];
  add: SettlementAddition[];
  /**
   * Cards the person agreed to hand over but no longer owns — traded away,
   * edited down, or never entered. The settlement still proceeds for
   * everything else; this is surfaced so the UI can say so plainly rather
   * than silently under-removing.
   */
  short: SettlementShortfall[];
  /** Claimed copies that left with nothing free to replace them. */
  released: SettlementRelease[];
  /** Copies leaving that are not the kind agreed. */
  differs: AgreedMismatch[];
}

/**
 * Scores how well an owned copy matches a copy named in the trade. Higher is
 * better; -1 means "not this card at all".
 *
 * Printing is matched rather than copyId because copyIds are not stable across
 * an edit: someone who changed a card's quantity between proposing and settling
 * has different copyIds for the same physical cards. Matching on
 * scryfallId + finish survives that, and degrades to "any copy of this card"
 * only when the exact printing genuinely is not there. Then the grade, then the
 * language.
 */
function matchScore(owned: EnrichedCard, oracleId: string, copy: TradeCopy): number {
  const sameCard =
    (owned.oracleId && owned.oracleId === oracleId) || owned.scryfallId === copy.scryfallId;
  if (!sameCard) return -1;
  let score = 0;
  if (owned.scryfallId === copy.scryfallId) score += 8;
  if (owned.finish === copy.finish) score += 4;
  // A line that names no printing agreed no grade or language either.
  if (!copy.scryfallId) return score;
  if (gradeOf(owned) === gradeOf(copy)) score += 2;
  if (languageOf(owned) === languageOf(copy)) score += 1;
  return score;
}

/** Every bit of the score: the copy is the kind that was agreed. */
const AS_AGREED = 15;

/** A copy leaving that is not the kind agreed, because none of that kind was there. */
export interface AgreedMismatch {
  name: string;
  agreed: TradeCopy;
  leaving: EnrichedCard;
}

/** "Sol Ring: agreed Japanese, this one is English." */
export function describeMismatch({ name, agreed, leaving }: AgreedMismatch): string {
  const wanted: string[] = [];
  const got: string[] = [];
  const compare = (want: string, has: string) => {
    if (want === has) return;
    wanted.push(want);
    got.push(has);
  };
  if (leaving.scryfallId !== agreed.scryfallId) {
    wanted.push('another printing');
    got.push(`${leaving.setCode.toUpperCase()} #${leaving.collectorNumber}`);
  }
  compare(finishLabel(agreed.finish), finishLabel(leaving.finish));
  compare(gradeLabel(agreed), gradeLabel(leaving));
  compare(languageLabel(agreed), languageLabel(leaving));
  return `${name}: agreed ${wanted.join(', ')}; this one is ${got.join(', ')}.`;
}

/**
 * Works out exactly which copies leave the collection and which arrive, for
 * ONE side of an accepted trade.
 *
 * @param give   what this person hands over (their own side of the offer)
 * @param receive what they get (the counterparty's side, printings resolved)
 * @param owned  the person's current collection
 * @param allocated copies decks and physical cubes hold (`buildAllocationMap`).
 *   A free copy leaves before a claimed one of the same kind, so a trade never
 *   pulls a card out of a deck while an identical one sits in a binder. The
 *   agreed kind still outranks it: when that is only in a deck, that is the
 *   card that physically changed hands.
 * @param pinned copies pinned to a binder. Used only to break a tie between
 *   copies this ruling would otherwise treat alike (see `prefer`).
 *
 * Idempotency is the caller's job and is easy to get right: re-running against
 * a collection the plan was already applied to yields a `remove` list that
 * matches nothing (the copies are gone) — which is why the settlement flow can
 * safely apply first and report to the server second. `add` is NOT
 * self-cancelling, so the caller must not re-apply a plan it already applied;
 * `settled` on the offer is that guard.
 */
export function planSettlement(
  give: TradeCard[],
  receive: TradeCard[],
  owned: EnrichedCard[],
  allocated: ReadonlyMap<string, AllocationInfo> = new Map(),
  pinned: ReadonlySet<string> = new Set()
): SettlementPlan {
  const remove: SettlementRemoval[] = [];
  const short: SettlementShortfall[] = [];
  const differs: AgreedMismatch[] = [];
  // A copy may only be spent once across the whole plan — two lines asking for
  // the same printing must not both claim it.
  const claimed = new Set<string>();

  for (const card of give) {
    // A line with resolved copies names its printings; one without (which the
    // server only allows on an unresolved side) still has to give SOMETHING,
    // so fall back to any copy of the card.
    const wanted: TradeCopy[] =
      card.copies.length > 0
        ? card.copies
        : Array.from({ length: card.quantity }, () => ({ scryfallId: '', finish: '' }));

    let missing = 0;
    for (const copy of wanted) {
      let best: EnrichedCard | null = null;
      for (const candidate of owned) {
        // A proxy is never traded, so it never leaves in a real copy's place.
        if (claimed.has(candidate.copyId) || candidate.proxy) continue;
        if (matchScore(candidate, card.oracleId, copy) < 0) continue;
        if (!best || prefer(candidate, best, card.oracleId, copy, { allocated, pinned }))
          best = candidate;
      }
      if (!best) {
        missing += 1;
        continue;
      }
      claimed.add(best.copyId);
      remove.push({ copyId: best.copyId, name: best.name });
      if (copy.scryfallId && matchScore(best, card.oracleId, copy) < AS_AGREED) {
        differs.push({ name: card.name, agreed: copy, leaving: best });
      }
    }
    if (missing > 0) short.push({ name: card.name, missing });
  }

  // Which claimed removals leave a slot without a real card. The remap rebinds
  // a stripped slot to any free copy of the same name, a proxy last, so count
  // what stays free after this plan and spend it on the claimed removals.
  const released: SettlementRelease[] = [];
  const freeReal = new Map<string, number>();
  const freeProxy = new Map<string, number>();
  for (const c of owned) {
    if (claimed.has(c.copyId) || allocated.has(c.copyId)) continue;
    const free = c.proxy ? freeProxy : freeReal;
    free.set(c.name, (free.get(c.name) ?? 0) + 1);
  }
  const spend = (free: Map<string, number>, name: string) => {
    const left = free.get(name) ?? 0;
    if (left > 0) free.set(name, left - 1);
    return left > 0;
  };
  for (const r of remove) {
    const holder = allocated.get(r.copyId);
    if (!holder || spend(freeReal, r.name)) continue;
    const release = { name: r.name, ownerName: holder.ownerName };
    released.push(spend(freeProxy, r.name) ? { ...release, proxy: true } : release);
  }

  const add: SettlementAddition[] = [];
  for (const card of receive) {
    for (const copy of card.copies) {
      add.push({ oracleId: card.oracleId, name: card.name, copy });
    }
  }

  return { remove, add, short, released, differs };
}

/**
 * Whether `a` should leave before `b`. The agreed kind comes first (printing,
 * finish, grade, language: what physically changes hands), then a free copy
 * over one a deck or cube holds, then cheapest: the same ruling copiesByValue
 * applies to every automatic pick. Price only matters between copies that are
 * equally what was agreed, where collection order could silently hand over the
 * most valuable one.
 *
 * Only copies still level after all that are told apart by which is plainer
 * (`compareRemoval`). Plainness never outranks what was agreed, or the price.
 */
function prefer(
  a: EnrichedCard,
  b: EnrichedCard,
  oracleId: string,
  copy: TradeCopy,
  claims: CopyClaims
): boolean {
  const aScore = matchScore(a, oracleId, copy);
  const bScore = matchScore(b, oracleId, copy);
  if (aScore !== bScore) return aScore > bScore;
  const aFree = !claims.allocated.has(a.copyId);
  const bFree = !claims.allocated.has(b.copyId);
  if (aFree !== bFree) return aFree;
  const aPrice = a.purchasePrice || 0;
  const bPrice = b.purchasePrice || 0;
  if (aPrice !== bPrice) return aPrice < bPrice;
  return compareRemoval(a, b, claims) < 0;
}

/** Human summary for the settlement toast. Counts copies, not card lines —
 *  "3 cards in, 2 out" is what a person actually checks against the pile in
 *  their hand. */
export function describeSettlement(plan: SettlementPlan): string {
  const inCount = plan.add.length;
  const outCount = plan.remove.length;
  const parts: string[] = [];
  if (inCount > 0) parts.push(`${inCount} card${inCount === 1 ? '' : 's'} in`);
  if (outCount > 0) parts.push(`${outCount} out`);
  return parts.length > 0 ? parts.join(', ') : 'No collection changes';
}
