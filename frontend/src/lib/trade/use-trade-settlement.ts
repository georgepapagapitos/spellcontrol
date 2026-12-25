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
import { currentWipeEpoch, isStale } from '@/lib/sync/wipe-epoch';
import { pinnedCopies } from '@/lib/collection/removal-order';
import {
  planSettlement,
  describeSettlement,
  describeMismatch,
  type SettlementAddition,
  type SettlementRelease,
} from './trade-settlement';
import { DECK_SLOT_ZONES, zoneSlots } from '@/store/deck-zones';
import {
  announceTrade,
  clearNote,
  noteLanded,
  readNote,
  saveNote,
  tradeKey,
  type TradeNote,
} from './trade-notes';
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

/** Why the server would not take a side's settlement, until it does. */
const refused = new Map<string, string>();

/** What to show on an accepted offer that can't be settled, or nothing. */
export function settlementRefusal(offer: TradeOffer): string | undefined {
  return refused.get(tradeKey(offer));
}

/** Plans again when the collection moved between planning and writing. */
const MAX_PLANS = 3;

/**
 * Applies one accepted offer to the collection and records it.
 *
 * `session` is the wipe epoch the offer was fetched in: a plan is never made or
 * sent for another. Returns false when this call applied nothing: the offer was
 * not in a settleable state, it was already settled elsewhere, or the server
 * could not be reached or refused it (the next sweep tries again).
 */
export async function settleTrade(
  offer: TradeOffer,
  session: number = currentWipeEpoch()
): Promise<boolean> {
  if (offer.status !== 'accepted' || offer.settled) return false;
  if (settling.has(offer.id)) return false;
  settling.add(offer.id);
  try {
    return await applySettlement(offer, session);
  } catch (err) {
    logger.warn('[trades] Settlement did not go through:', err);
    if (!isStale(session)) reportRefusal(offer, err);
    return false;
  } finally {
    settling.delete(offer.id);
  }
}

/**
 * A full account (or a request the server won't read) does not fix itself, so
 * say why, once. Anything else (offline, a server fault) is silent: the next
 * sweep tries again.
 */
function reportRefusal(offer: TradeOffer, err: unknown): void {
  const status = (err as { status?: number })?.status;
  if (status !== 413 && status !== 400) return;
  const key = tradeKey(offer);
  clearNote(key);
  const why = (err as Error).message;
  if (refused.get(key) === why) return;
  refused.set(key, why);
  const who = offer.counterpartyDisplayName || `@${offer.counterpartyUsername}`;
  toast.show({
    message: `Couldn't add your trade with ${who} to your collection. ${why}`,
    tone: 'error',
  });
  notifyTradesChanged();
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

async function applySettlement(offer: TradeOffer, session: number): Promise<boolean> {
  // `hydrating` only covers the IDB read: on a fresh device it flips false
  // against an EMPTY store while the first pull is still landing pages, so the
  // plan must also wait for the pull to settle (playtest batch 9).
  await waitForCollectionHydration();
  await waitForPullQuiescent();
  const key = tradeKey(offer);
  // From an earlier try whose answer never came.
  const earlier = readNote(key);
  let received: Received | null = null;
  for (let attempt = 0; attempt < MAX_PLANS; attempt++) {
    // No plan from a view that isn't level with the server (E1238): an empty or
    // stale one gives nothing and still marks the side. The next sweep retries.
    if (isStale(session) || !(await catchUp()) || isPullPartial()) return false;
    const store = useCollectionStore.getState();
    // The received rows are here but the side is unmarked: a server with no
    // claim took them and the answer was lost. Running again would give twice.
    if (store.cards.some((c) => c.copyId.startsWith(`trade-${offer.id}-`))) {
      await markTradeSettled(offer.id);
      notifyTradesChanged();
      return false;
    }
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
    const removedIds = plan.remove.map((r) => r.copyId);
    // Pins move off the copies that leave in the same write, so no device is
    // left pointing at them.
    const gone = new Set(removedIds);
    const after = [...store.cards.filter((c) => !gone.has(c.copyId)), ...received.cards];
    const refiled = reconcileBinderRefs(store.binders, after, store.cards).binders;
    const note: TradeNote = {
      who: offer.counterpartyDisplayName || `@${offer.counterpartyUsername}`,
      // Counts what actually landed, not what the plan hoped for: an
      // unresolved card must not be announced as "in".
      summary: describeSettlement({ ...plan, add: received.applied }),
      removed: removedIds,
      added: received.cards.map((c) => c.copyId),
      short: plan.short.map((s) => s.name),
      differs: [...new Set(plan.differs.map(describeMismatch))],
      released: plan.released,
      substituted: received.substituted,
      unresolved: received.unresolved,
    };
    saveNote(key, note);
    const verdict = await commitTradeRows(
      {
        offerId: offer.id,
        counterpartyId: offer.counterpartyId,
        added: received.cards,
        removedIds,
        binders: refiled.filter((b, i) => b !== store.binders[i]),
      },
      session,
      () => {
        const now = useCollectionStore.getState();
        return now.cards === store.cards && now.binders === store.binders;
      }
    );
    if (verdict === 'stale' || verdict === 'changed' || verdict === 'abandoned') {
      clearNote(key);
      if (verdict === 'abandoned') return false;
      continue;
    }
    refused.delete(key);
    if (verdict === 'already') {
      // Settled by someone else, unless it was our own lost answer.
      clearNote(key);
      if (earlier) await sayIfLanded(key, earlier, session);
      // Whatever list is showing this offer should stop saying "Adding…".
      notifyTradesChanged();
      return false;
    }
    if (verdict === 'unclaimed') await markTradeSettled(offer.id);
    // The account was signed out meanwhile: the note waits for its next pass.
    if (isStale(session)) return true;
    clearNote(key);
    await catchUp();
    notifyTradesChanged();
    if (!isStale(session)) announceTrade(note);
    return true;
  }
  return false;
}

/** Say what an earlier try did, for whatever of it still applies. */
async function sayIfLanded(key: string, note: TradeNote, session: number): Promise<void> {
  if (!(await catchUp()) || isStale(session) || isPullPartial()) {
    saveNote(key, note);
    return;
  }
  clearNote(key);
  const { cards } = useCollectionStore.getState();
  if (!noteLanded(note, new Set(cards.map((c) => c.copyId)))) return;
  // A slot that has a real copy again no longer needs saying.
  const real = new Set(cards.filter((c) => !c.proxy).map((c) => c.copyId));
  const released = note.released.filter((r) => stillShort(r, real));
  announceTrade({ ...note, released });
}

/** Whether a deck or cube of that name still has a slot for it with no real copy. */
function stillShort(release: SettlementRelease, real: ReadonlySet<string>): boolean {
  const lacks = (copyId: string | null | undefined) => !copyId || !real.has(copyId);
  return (
    useDecksStore
      .getState()
      .decks.filter((d) => d.name === release.ownerName)
      .some(
        (d) =>
          (d.commander?.name === release.name && lacks(d.commanderAllocatedCopyId)) ||
          (d.partnerCommander?.name === release.name && lacks(d.partnerCommanderAllocatedCopyId)) ||
          DECK_SLOT_ZONES.some((zone) =>
            zoneSlots(d, zone).some((s) => s.card.name === release.name && lacks(s.allocatedCopyId))
          )
      ) ||
    useCubeStore
      .getState()
      .saved.filter((c) => c.name === release.ownerName)
      .some((c) =>
        (c.picks ?? []).some((p) => p.card.name === release.name && lacks(p.allocatedCopyId))
      )
  );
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
          // Read before the list: it is the session the offers belong to.
          const session = currentWipeEpoch();
          const { offers } = await listTrades();
          const next = offers.find(
            (o) => o.status === 'accepted' && !o.settled && !attempted.has(o.id)
          );
          if (next) {
            attempted.add(next.id);
            await settleTrade(next, session);
            continue;
          }
          // Sides settled while this device wasn't told (a lost answer).
          for (const offer of offers) {
            const note = offer.settled && readNote(tradeKey(offer));
            if (note) await sayIfLanded(tradeKey(offer), note, session);
          }
          break;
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
