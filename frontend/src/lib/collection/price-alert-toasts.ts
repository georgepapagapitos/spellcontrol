/**
 * The toasts a price refresh raises for price alerts. Split out of the
 * collection store, which calls both after `refreshPrices` lands new prices.
 */
import { toast } from '@/store/toasts';
import { appNavigate } from '@/lib/util/navigate-bridge';
import { getCurrency } from './currency';
import type { findPriceTargetHits } from './price-alerts';
import { saveOwnedAlertResult, type OwnedPriceHit } from './owned-price-alerts';

/**
 * T117 price-target alerts: one toast for every want-list entry that just
 * crossed under its target price this refresh (`filterNewPriceTargetHits`
 * already excludes repeats). Links into the affected list, or the Lists hub
 * when the hits span more than one.
 */
export function notifyPriceTargetHits(hits: ReturnType<typeof findPriceTargetHits>): void {
  if (hits.length === 0) return;
  const listIds = new Set(hits.map((h) => h.listId));
  const dest = listIds.size === 1 ? `/collection/lists/${hits[0].listId}` : '/collection/lists';
  const noun = hits.length === 1 ? 'want' : 'wants';
  toast.show({
    message: `${hits.length} ${noun} dropped under your target price.`,
    tone: 'info',
    actionLabel: 'View',
    onAction: () => appNavigate(dest),
  });
}

/**
 * E1102 owned-card price alerts: one toast for the cards you hold that moved
 * past your spike / dip threshold this refresh, and the result kept so Home's
 * "Waiting on you" shows it on the next open too.
 */
export function notifyOwnedPriceAlerts(hits: OwnedPriceHit[]): void {
  if (hits.length === 0) return;
  saveOwnedAlertResult(hits, getCurrency(), Date.now());
  const noun = hits.length === 1 ? 'card you own' : 'cards you own';
  toast.show({
    message: `${hits.length} ${noun} moved past your price alert.`,
    tone: 'info',
    actionLabel: 'View',
    onAction: () => appNavigate('/collection?stats'),
  });
}
