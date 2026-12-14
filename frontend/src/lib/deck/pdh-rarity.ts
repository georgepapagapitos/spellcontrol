import { frontFaceName } from '@/lib/cards/card-text';
import { logger } from '@/lib/util/logger';

/**
 * Was this card ever printed at uncommon in paper or on MTGO? That, not the
 * rarity of the one printing a deck stores, is what lets a card lead a Pauper
 * Commander deck (pdhhomebase.com/rules: rarity counts paper and MTGO
 * printings, Arena excluded). Rishkar, Peema Renegade's default printing is
 * rare, but Commander Masters printed it at uncommon, so it qualifies.
 *
 * Scryfall's `paupercommander` legality can't answer it: that key is the
 * mainboard rule (printed at common), so it reads `not_legal` for Rishkar and
 * for Fynn, the Fangbearer alike.
 *
 * For most cards the stored printing gives the right answer. The snapshot
 * (`pdh-rarity.json`, written by `scripts/refresh-pdh-rarity.mjs`) lists the
 * two kinds where it doesn't:
 *   - `mixed`: printed at uncommon in paper or on MTGO, and at some other
 *     rarity (or at uncommon on Arena only) too. Qualifies from any printing.
 *   - `digitalOnly`: printed at uncommon only on Arena. Doesn't qualify, even
 *     from a printing that reads uncommon.
 * A card released after the snapshot falls back to its printing's rarity.
 *
 * The snapshot is about 11 KB gzipped and a first-time visitor never needs it,
 * so it is its own chunk, kept off the boot path. Every route that judges a
 * PDH commander waits for it (`withPdhRarity` in App.tsx), the generator and
 * the offline finder await `loadPdhRarity()`, and the first check anywhere
 * else starts the load (and, in development, warns: that caller can read a
 * stale verdict).
 */
interface Snapshot {
  mixed: ReadonlySet<string>;
  digitalOnly: ReadonlySet<string>;
}

let snapshot: Snapshot | null = null;
let loading: Promise<void> | null = null;
/** A failed load isn't retried by every check, only by the next route entry
 *  or an explicit `loadPdhRarity()`. */
let failed = false;
let warnedEarly = false;

export function loadPdhRarity(): Promise<void> {
  loading ??= import('./pdh-rarity.json')
    .then(({ default: data }) => {
      snapshot = { mixed: new Set(data.mixed), digitalOnly: new Set(data.digitalOnly) };
      failed = false;
    })
    .catch((e: unknown) => {
      logger.warn('PDH rarity snapshot unavailable; the stored printing decides', e);
      failed = true;
      loading = null;
    });
  return loading;
}

/** Resolves a route module once the snapshot has loaded too. */
export function withPdhRarity<T>(page: Promise<T>): Promise<T> {
  return Promise.all([page, loadPdhRarity()]).then(([m]) => m);
}

function snapshotKey(name: string): string {
  return frontFaceName(name).trim().toLowerCase();
}

function snapshotOrLoad(): Snapshot | null {
  if (snapshot) return snapshot;
  if (import.meta.env.DEV && !warnedEarly) {
    // A caller outside withPdhRarity and loadPdhRarity: its verdict can be stale.
    warnedEarly = true;
    logger.warn('PDH commander judged before the rarity snapshot loaded; await loadPdhRarity()');
  }
  if (!failed) void loadPdhRarity();
  return null;
}

export function hasPdhUncommonPrinting(card: { name: string; rarity?: string | null }): boolean {
  const known = snapshotOrLoad();
  const key = snapshotKey(card.name);
  if (known?.mixed.has(key)) return true;
  if (known?.digitalOnly.has(key)) return false;
  return card.rarity === 'uncommon';
}

/** Printed at uncommon only on Arena, which PDH doesn't count (Boon Satyr).
 *  Lets a refusal say why, instead of denying the uncommon the card shows. */
export function isPdhUncommonOnlyOnArena(card: { name: string }): boolean {
  return !!snapshotOrLoad()?.digitalOnly.has(snapshotKey(card.name));
}

/**
 * Scryfall query for a PDH commander: a creature with a printing that is
 * uncommon AND in paper or on MTGO (`r:` and `game:` judge the same printing).
 * A card printed at uncommon only on Arena (Boon Satyr) stays out.
 * `unique=cards` keeps a printing that matches, so results come back as their
 * uncommon printing.
 */
export const PDH_COMMANDER_QUERY = 't:creature r:uncommon (game:paper or game:mtgo)';
