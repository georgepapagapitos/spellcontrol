import { useEffect, useRef } from 'react';
import { useAuth } from '@/store/auth';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore } from '@/store/decks';
import { useCubeStore } from '@/store/cube';
import { buildAllocationMap } from '@/lib/collection/allocations-core';
import { toast } from '@/store/toasts';
import { getCardById } from '@/lib/api';
import { getCardsByNames } from '@/deck-builder/services/scryfall/client';
import { logger } from '@/lib/util/logger';
import { waitForCollectionHydration } from '@/lib/sync/local-cards';
import { waitForPullQuiescent } from '@/lib/sync';
import { isPullPartial } from '@/lib/sync/partial-pull';
import { pinnedCopies } from '@/lib/collection/removal-order';
import {
  planSettlement,
  describeSettlement,
  describeMismatch,
  type SettlementAddition,
  type SettlementPlan,
} from './trade-settlement';
import { catchUp, commitTradeRows } from '@/lib/sync/trade-commit';
import { seedCardPrices } from '@/lib/sync/card-rows';
import { keepEuroPrice } from '@/lib/collection/picked-printing';
import { landedFinish } from '@/lib/import-export/add-card-message';
import { scryfallToEnrichedCard } from '@/lib/cards/scryfall-to-enriched';
import { reconcileBinderRefs } from '@/lib/binder/binder-refs';
import {
  listTrades,
  markTradeSettled,
  notifyTradesChanged,
  type TradeOffer,
} from './trades-client';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Condition, EnrichedCard, Finish } from '@/types/index';

/**
 * Applying an accepted trade to the collection, exactly once per side.
 *
 * The device plans its own side from its own collection, then sends the card
 * changes and asks the server to mark the side settled in the same
 * transaction. Nothing changes here first. A second tab, a second device or a
 * retry after a lost response finds the side marked and writes nothing; a tab
 * closed before the write leaves the trade unsettled for the next pass.
 *
 * Settlement matches copies by kind, not by id, so running a plan twice is NOT
 * harmless: it takes the next copy and adds the received cards again. The
 * server's mark is the only thing that may decide whether it has run.
 */

const VALID_FINISHES: readonly string[] = ['nonfoil', 'foil', 'etched'];
const VALID_CONDITIONS: readonly string[] = ['nm', 'lp', 'mp', 'hp', 'damaged'];

function asFinish(raw: string): Finish {
  return (VALID_FINISHES.includes(raw) ? raw : 'nonfoil') as Finish;
}

function asCondition(raw: string | undefined): Condition | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  return VALID_CONDITIONS.includes(lower) ? (lower as Condition) : undefined;
}

/**
 * Offers a settlement is currently being applied for, in this tab. The server
 * decides whether a side is settled; this only spares it the second call.
 */
const settling = new Set<string>();

/** Plans again when a copy left between planning and writing. */
const MAX_PLANS = 3;

/**
 * Applies one accepted offer to the collection and records it.
 *
 * Returns false when this call applied nothing: the offer was not in a
 * settleable state, it was already settled elsewhere, or the server could not
 * be reached (the next sweep tries again).
 */
export async function settleTrade(offer: TradeOffer): Promise<boolean> {
  if (offer.status !== 'accepted' || offer.settled) return false;
  if (settling.has(offer.id)) return false;
  settling.add(offer.id);
  try {
    return await applySettlement(offer);
  } catch (err) {
    // Offline or a refused write. Nothing changed; not an error to show.
    logger.warn('[trades] Settlement did not go through:', err);
    return false;
  } finally {
    settling.delete(offer.id);
  }
}

interface Received {
  cards: EnrichedCard[];
  applied: SettlementAddition[];
  unresolved: string[];
  substituted: string[];
}

/**
 * The rows for what arrives, one per copy, with the printing that changed
 * hands. Their ids come from the offer, so the same trade can never add the
 * same copy under two names. Throws when no lookup could be reached at all, so
 * the trade stays unsettled rather than losing the card.
 */
async function receivedRows(offerId: string, add: SettlementAddition[]): Promise<Received> {
  const out: Received = { cards: [], applied: [], unresolved: [], substituted: [] };
  // Fetched lazily, once, only when a pinned printing fails to resolve.
  let byName: Map<string, ScryfallCard> | null = null;
  for (const [i, addition] of add.entries()) {
    let card: ScryfallCard | null = null;
    let exact = true;
    let failed = false;
    try {
      card = await getCardById(addition.copy.scryfallId);
    } catch (err) {
      failed = true;
      logger.warn('[trades] Could not resolve a traded printing:', err);
    }
    if (!card) {
      // The pinned printing can stop resolving: a placeholder id, a printing
      // Scryfall later merged away. A different printing of the right card
      // beats losing the card, so fall back by name and SAY so.
      try {
        byName ??= await getCardsByNames(add.map((a) => a.name));
      } catch (err) {
        if (failed) throw err;
        logger.warn('[trades] By-name fallback failed:', err);
        byName = new Map();
      }
      card = byName.get(addition.name) ?? null;
      exact = false;
    }
    if (!card) {
      out.unresolved.push(addition.name);
      continue;
    }
    const finish = landedFinish(card, asFinish(addition.copy.finish));
    const row: EnrichedCard = {
      ...scryfallToEnrichedCard(card, { finish, priceIn: 'USD' }),
      copyId: `trade-${offerId}-${i}`,
      updatedAt: Date.now(),
    };
    const condition = asCondition(addition.copy.condition);
    if (condition && condition !== 'nm') row.condition = condition;
    if (addition.copy.language) row.language = addition.copy.language;
    // The synced row carries no price: keep this device's copy of it.
    seedCardPrices([row]);
    keepEuroPrice({ card, finish });
    out.cards.push(row);
    out.applied.push(addition);
    if (!exact) out.substituted.push(addition.name);
  }
  return out;
}

async function applySettlement(offer: TradeOffer): Promise<boolean> {
  // `hydrating` only covers the IDB read: on a fresh device it flips false
  // against an EMPTY store while the first pull is still landing pages, so the
  // plan must also wait for the pull to settle (playtest batch 9).
  await waitForCollectionHydration();
  await waitForPullQuiescent();
  let received: Received | null = null;
  for (let attempt = 0; attempt < MAX_PLANS; attempt++) {
    await catchUp();
    // A pull that failed partway has settled, but the cards owed may be in the
    // pages that never came. Left unsettled; the next sweep tries again.
    if (isPullPartial()) return false;
    const store = useCollectionStore.getState();
    // Copies decks and physical cubes hold leave last, so a trade takes the
    // free copy in the binder before it pulls one out of a deck (E542).
    const allocated = buildAllocationMap(
      useDecksStore.getState().decks,
      useCubeStore.getState().saved
    );
    const plan = planSettlement(
      offer.give,
      offer.receive,
      store.cards,
      allocated,
      pinnedCopies(store.binders)
    );
    received ??= await receivedRows(offer.id, plan.add);
    const verdict = await commitTradeRows(
      offer.id,
      received.cards,
      plan.remove.map((r) => r.copyId)
    );
    if (verdict === 'stale') continue;
    // Whatever list is showing this offer should stop saying "Adding…".
    if (verdict === 'already') {
      notifyTradesChanged();
      return false;
    }
    if (verdict === 'unclaimed') await markTradeSettled(offer.id);
    refileBinders(store.cards);
    notifyTradesChanged();
    announce(offer, plan, received);
    return true;
  }
  return false;
}

/** A pull delivers the removal but does not re-point binder pins: do it here. */
function refileBinders(before: EnrichedCard[]): void {
  const { binders, cards } = useCollectionStore.getState();
  if (binders.length === 0) return;
  const result = reconcileBinderRefs(binders, cards, before);
  if (result.changed) useCollectionStore.setState({ binders: result.binders });
}

function announce(offer: TradeOffer, plan: SettlementPlan, received: Received): void {
  const { applied, substituted, unresolved } = received;
  const who = offer.counterpartyDisplayName || `@${offer.counterpartyUsername}`;
  toast.show({
    // Counts what actually landed, not what the plan hoped for — an unresolved
    // card must not be announced as "in".
    message: `Trade with ${who} settled: ${describeSettlement({ ...plan, add: applied })}`,
    tone: 'success',
  });

  if (plan.short.length > 0) {
    toast.show({
      message: `You no longer had ${plan.short
        .map((s) => s.name)
        .join(', ')}. Removed what was there instead.`,
      tone: 'warn',
    });
  }
  if (plan.differs.length > 0) {
    const lines = [...new Set(plan.differs.map(describeMismatch))];
    toast.show({ message: `Gave a different copy. ${lines.join(' ')}`, tone: 'warn' });
  }
  // The remap has already left each slot as a card still needed (the deck
  // editor's leave-gap outcome) or put a proxy in it; say which happened, and
  // which deck or cube it happened to.
  for (const proxy of [false, true]) {
    const lost = plan.released.filter((r) => !!r.proxy === proxy);
    if (lost.length === 0) continue;
    const owners = [...new Set(lost.map((r) => r.ownerName))].join(', ');
    const names = lost.map((r) => r.name).join(', ');
    const then = proxy
      ? lost.length === 1
        ? 'where your proxy holds its place'
        : 'where your proxies hold their places'
      : 'which now needs a copy';
    toast.show({
      message:
        !proxy && lost.length > 1
          ? `${names} left ${owners}. Each needs a copy there now.`
          : `${names} left ${owners}, ${then}.`,
      tone: 'warn',
    });
  }

  if (substituted.length > 0) {
    toast.show({
      message: `Added ${substituted.join(', ')} as a different printing. The exact one couldn't be looked up.`,
      tone: 'warn',
    });
  }
  if (unresolved.length > 0) {
    toast.show({
      message: `Couldn't look up ${unresolved.join(', ')}. Add ${
        unresolved.length === 1 ? 'it' : 'them'
      } by hand.`,
      tone: 'warn',
    });
  }
}

/**
 * App-level runner: settles any accepted trade this device hasn't applied yet.
 *
 * The accepting side settles inline the moment they click Accept, so this is
 * really for the PROPOSER — they were not in the app when their offer was
 * accepted, and their collection should be right by the time they next look at
 * it. Runs on mount and on window focus, the same cadence useActivity uses.
 */
export function useTradeSettlement(): void {
  const status = useAuth((s) => s.status);
  // A settlement pass mutates the collection, which can re-render whatever
  // mounted this hook — the ref keeps a second pass from overlapping the first
  // and double-adding the same cards.
  const running = useRef(false);

  useEffect(() => {
    if (status !== 'authed') return;
    let cancelled = false;

    async function sweep() {
      if (running.current || cancelled) return;
      running.current = true;
      try {
        // Never plan a settlement before the collection is in memory — see
        // waitForCollectionHydration. Mount and window focus both fire this
        // while a fresh page load is still reading IndexedDB.
        await waitForCollectionHydration();
        await waitForPullQuiescent();
        if (cancelled) return;
        // Re-list before EVERY settle rather than iterating one snapshot: a
        // settle takes real time (one lookup per received copy), and another
        // device can settle a later offer in that window — trusting the stale
        // snapshot would re-apply its additive half. `attempted` bounds the
        // loop when a settle couldn't be recorded server-side (that offer
        // would otherwise list as unsettled forever).
        const attempted = new Set<string>();
        for (;;) {
          if (cancelled) break;
          const { offers } = await listTrades();
          const next = offers.find(
            (o) => o.status === 'accepted' && !o.settled && !attempted.has(o.id)
          );
          if (!next) break;
          attempted.add(next.id);
          await settleTrade(next);
        }
      } catch (err) {
        // Offline or a transient failure — the next focus retries. Never
        // surfaced: the user did not ask for this and nothing is lost.
        logger.warn('[trades] Settlement sweep failed:', err);
      } finally {
        running.current = false;
      }
    }

    void sweep();
    window.addEventListener('focus', sweep);
    // A trade that could not be written while offline goes as soon as it can.
    window.addEventListener('online', sweep);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', sweep);
      window.removeEventListener('online', sweep);
    };
  }, [status]);
}
