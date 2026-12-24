/**
 * A format's ban list: the live Scryfall search, or the offline oracle store.
 */
import { offlineSearchCards } from '@/lib/offline';
import { scryfallFetch } from '@/lib/cards/scryfall-fetch';
import type { ScryfallSearchResponse } from '@/deck-builder/types';

const banListCache = new Map<string, { names: string[]; timestamp: number }>();
const BAN_CACHE_TTL = 60 * 60 * 1000; // 1 hour

/**
 * Live fetch of all cards banned in a given format, paginated.
 */
const banListInflight = new Map<string, Promise<string[]>>();
export function liveGetBanList(format: string): Promise<string[]> {
  const cached = banListCache.get(format);
  if (cached && Date.now() - cached.timestamp < BAN_CACHE_TTL) {
    return Promise.resolve(cached.names);
  }
  // Several hooks on one deck page ask at once: share the request, or each one
  // takes a 500 ms search slot ahead of the analysis' own lookups.
  let pending = banListInflight.get(format);
  if (!pending) {
    pending = fetchBanList(format).finally(() => banListInflight.delete(format));
    banListInflight.set(format, pending);
  }
  return pending;
}

async function fetchBanList(format: string): Promise<string[]> {
  const names: string[] = [];
  let page = 1;
  let hasMore = true;

  while (hasMore) {
    try {
      const response = await scryfallFetch<ScryfallSearchResponse>(
        `/cards/search?q=${encodeURIComponent(`banned:${format}`)}&unique=cards&order=name&page=${page}`
      );
      for (const card of response.data) {
        names.push(card.name);
      }
      hasMore = response.has_more;
      page++;
    } catch {
      return names; // a failure is not the list: ask again next time
    }
  }

  banListCache.set(format, { names, timestamp: Date.now() });
  return names;
}

/**
 * Offline ban list: walk the local oracle store and pluck rows where the
 * format's legality is "banned". Single pass, no pagination.
 */
export async function offlineGetBanList(format: string): Promise<string[]> {
  const cached = banListCache.get(format);
  if (cached && Date.now() - cached.timestamp < BAN_CACHE_TTL) {
    return cached.names;
  }
  const resp = await offlineSearchCards(`banned:${format}`, {
    skipFormatFilter: true,
    skipColorFilter: true,
    order: 'name',
  });
  const names = resp.data.map((c) => c.name);
  banListCache.set(format, { names, timestamp: Date.now() });
  return names;
}
