import { useEffect, useMemo, useState } from 'react';
import { pickClosestDrop, type SortEntry } from '@spellcontrol/binder-routing';
import { memoByArgs } from '@/lib/util/memo-by-args';

/**
 * Secret Lair drop identification (E140). Scryfall lumps every Secret Lair
 * printing into the single flat `SLD` set, so which *drop* a card came from
 * is invisible to set metadata. `public/sld-drops.json` (built by
 * `scripts/refresh-sld-drops.mjs` from MTGJSON's sealed-product data) maps
 * each drop to its SLD collector numbers; this module loads it once per
 * page-load and answers "which drop(s) is this number from?".
 */

export const SLD_CODE = 'SLD';

/** Sentinel `?drop=` value for owned SLD cards not mapped to any drop. */
export const SLD_UNASSIGNED = '__unassigned';

export interface SldDrop {
  name: string;
  /** YYYY-MM-DD of the drop's first SKU; '' when unknown. */
  releasedAt: string;
  /** SLD collector numbers in this drop (checklist slots). */
  numbers: string[];
}

export interface SldDropsIndex {
  /** Newest release first (snapshot order). */
  drops: SldDrop[];
  byNumber: Map<string, SldDrop[]>;
}

/**
 * Base collector number for variant matching: "1627★" / "119a" → "1627" /
 * "119". Foil-variant printings share the drop of their base number.
 */
export function baseCollectorNumber(number: string): string {
  return number.replace(/[^0-9]+$/, '');
}

/** Validate + index the snapshot JSON. Returns null on any shape surprise. */
export function parseSldDrops(json: unknown): SldDropsIndex | null {
  const drops = (json as { drops?: unknown })?.drops;
  if (!Array.isArray(drops)) return null;
  const clean: SldDrop[] = [];
  const byNumber = new Map<string, SldDrop[]>();
  for (const d of drops) {
    const drop = d as Partial<SldDrop>;
    if (typeof drop.name !== 'string' || !Array.isArray(drop.numbers)) return null;
    const entry: SldDrop = {
      name: drop.name,
      releasedAt: typeof drop.releasedAt === 'string' ? drop.releasedAt : '',
      numbers: drop.numbers.map(String),
    };
    clean.push(entry);
    for (const n of entry.numbers) {
      const list = byNumber.get(n);
      if (list) list.push(entry);
      else byNumber.set(n, [entry]);
    }
  }
  return { drops: clean, byNumber };
}

/**
 * The drop(s) an SLD collector number belongs to — usually one; a handful of
 * numbers were sold in more than one drop (e.g. the Dan Frazier Talisman
 * pairs). Falls back to the base number for suffixed variants ("1627★").
 */
export function dropsForNumber(index: SldDropsIndex, collectorNumber: string): SldDrop[] {
  const exact = index.byNumber.get(collectorNumber);
  if (exact) return exact;
  const base = baseCollectorNumber(collectorNumber);
  return (base !== collectorNumber && index.byNumber.get(base)) || [];
}

/**
 * A drop's identity across spellings: lowercase, `&` read as "and", everything
 * but letters and digits dropped. Upstream respells drops without changing them
 * ("Jim Hensons" → "Jim Henson's", "Dungeons and Dragons" → "Dungeons &
 * Dragons"), so a `?drop=` link saved before the snapshot refreshed carries the
 * old spelling. Duplicated in scripts/sld-drop-merge.mjs `dropKey` (a Node
 * script can't import this module); change both together.
 */
export function sldDropKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Today's spelling of the drop a `?drop=` value names: the exact name when the
 * snapshot has it, else the one drop with the same `sldDropKey`, else the value
 * unchanged (an unknown drop still filters to nothing, as before).
 */
export function resolveSldDropName(index: SldDropsIndex | null | undefined, name: string): string {
  if (!index || index.drops.some((d) => d.name === name)) return name;
  const key = sldDropKey(name);
  return index.drops.find((d) => sldDropKey(d.name) === key)?.name ?? name;
}

/**
 * Stamp `sldDrop`/`sldDropReleasedAt` onto every SLD card so the binder engine
 * can section by drop. Reference decoration, exactly like the otag `tags`
 * field: never persisted or synced, applied just before materializing.
 *
 * Returns the input array by identity when the drop map is unavailable or the
 * collection holds no mappable Secret Lair cards — so an unloaded snapshot
 * degrades to today's flat-SLD behavior, and a `useMemo` over the result
 * doesn't invalidate for collections this can't affect.
 *
 * A number sold in more than one drop (the Dan Frazier Talisman pairs, or
 * Ral #523 in 2019-12 and again in 2020-01) takes the drop dated closest to the
 * printing's own `releasedAt`, since a physical card can only sit in one binder
 * section. With no `releasedAt` it falls back to the first (newest) drop. That
 * is why the release-date decoration runs BEFORE this one, here and in the
 * backend's shared-binder projection.
 */
export function decorateSldDrops<
  T extends { setCode: string; collectorNumber: string; releasedAt?: string },
>(cards: T[], index: SldDropsIndex | null | undefined): T[] {
  if (!index) return cards;
  let touched = false;
  const out = cards.map((card) => {
    if (card.setCode?.toUpperCase() !== SLD_CODE) return card;
    const drop = pickClosestDrop(dropsForNumber(index, card.collectorNumber), card.releasedAt);
    if (!drop) return card;
    touched = true;
    return { ...card, sldDrop: drop.name, sldDropReleasedAt: drop.releasedAt };
  });
  return touched ? out : cards;
}

let sldDropsPromise: Promise<SldDropsIndex | null> | null = null;
/** The settled map, once the load has finished (undefined until then). */
let sldDropsResolved: SldDropsIndex | null | undefined;

/**
 * Loads the drop map once per page-load. Resolves to null when the snapshot
 * is missing/unparseable (callers degrade to today's flat-SLD behavior); a
 * network failure resets the cache so a later call can retry.
 */
export function getSldDrops(): Promise<SldDropsIndex | null> {
  if (!sldDropsPromise) {
    sldDropsPromise = fetch('/sld-drops.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => (json ? parseSldDrops(json) : null))
      .then((index) => (sldDropsResolved = index))
      .catch(() => {
        sldDropsPromise = null;
        return null;
      });
  }
  return sldDropsPromise;
}

/**
 * True when any binder sorts by set — the gate for decorating. Either set sort
 * resolves a Secret Lair to its drop (binder-routing `setMeta`), so both need
 * the decoration; `sldDrop` is the retired field name, still stored on binders
 * saved before the fold (see `normalizeSorts`).
 */
export function bindersUseSldDrops(binders: { sorts: SortEntry[] }[]): boolean {
  return binders.some((b) =>
    b.sorts?.some(
      (s) =>
        s?.field === 'setName' ||
        s?.field === 'setReleaseDate' ||
        (s?.field as string) === 'sldDrop'
    )
  );
}

/**
 * Cards decorated with their Secret Lair drop, recomputed when the snapshot
 * loads. When `usesDrops` is false, returns `cards` by reference — zero cost.
 * Mirrors `useCardsWithTags`; pass `bindersUseSldDrops(binders)`.
 */
export function useCardsWithSldDrops<
  T extends { setCode: string; collectorNumber: string; releasedAt?: string },
>(cards: T[], usesDrops: boolean): T[] {
  const index = useSldDrops();
  return useMemo(
    () => (usesDrops ? (decorateSldDropsShared(cards, index) as T[]) : cards),
    [cards, usesDrops, index]
  );
}

// Shared across callers by (cards, drop index) (E1049).
const decorateSldDropsShared = memoByArgs(
  (
    cards: { setCode: string; collectorNumber: string; releasedAt?: string }[],
    index: SldDropsIndex | null | undefined
  ) => decorateSldDrops(cards, index)
);

/** React hook for the drop map: undefined while loading, null if unavailable. */
export function useSldDrops(): SldDropsIndex | null | undefined {
  // Starts from the loaded map when there is one: starting at undefined on every
  // mount re-derived and re-materialized each consumer once more (E1049).
  const [index, setIndex] = useState<SldDropsIndex | null | undefined>(sldDropsResolved);
  useEffect(() => {
    if (sldDropsResolved !== undefined) return;
    let cancelled = false;
    getSldDrops().then((i) => {
      if (!cancelled) setIndex(i);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return index;
}
