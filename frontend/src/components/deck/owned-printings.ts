// The printings of one card the player owns, for the deck add panel's
// Collection tab: which copies are free to go in this deck and which are
// already in another deck or a cube. Pure, so the counting is what the tests
// pin down and the component only lays it out.
import type { AllocationInfo } from '@/lib/collection/allocations';
import type { Deck } from '@/store/decks';
import type { EnrichedCard, Finish } from '@/types/index';

export interface OwnedPrinting {
  /** `${scryfallId}|${finish}`: a foil and a non-foil copy are different picks. */
  key: string;
  scryfallId: string;
  finish: Finish;
  setCode: string;
  setName: string;
  collectorNumber: string;
  image?: string;
  /** Copies of this printing and finish the player owns. */
  owned: number;
  /** Of those, the real cards no deck or cube holds. */
  free: number;
  /** Free copies flagged as proxies, counted apart: a tile never passes one
   *  off as the real card. */
  freeProxies: number;
  /** Where the rest are, in first-seen order: one entry per deck or cube. */
  heldBy: Array<{ id: string; name: string; count: number; thisDeck: boolean; cube?: boolean }>;
}

export function ownedPrintingsOf(
  name: string,
  collection: readonly EnrichedCard[],
  allocations: ReadonlyMap<string, AllocationInfo>,
  deckId: string
): OwnedPrinting[] {
  const byKey = new Map<string, OwnedPrinting>();
  for (const c of collection) {
    if (c.name !== name) continue;
    const key = `${c.scryfallId}|${c.finish}`;
    let p = byKey.get(key);
    if (!p) {
      p = {
        key,
        scryfallId: c.scryfallId,
        finish: c.finish,
        setCode: (c.setCode || '').toUpperCase(),
        setName: c.setName || '',
        collectorNumber: c.collectorNumber || '',
        image: c.imageNormal,
        owned: 0,
        free: 0,
        freeProxies: 0,
        heldBy: [],
      };
      byKey.set(key, p);
    }
    p.owned += 1;
    const holder = allocations.get(c.copyId);
    if (!holder) {
      if (c.proxy) p.freeProxies += 1;
      else p.free += 1;
      continue;
    }
    const thisDeck = holder.ownerKind === 'deck' && holder.ownerId === deckId;
    // By id, not name: two decks can share a name ("Krenko" twice).
    const entry = p.heldBy.find((h) => h.id === holder.ownerId);
    if (entry) entry.count += 1;
    else
      p.heldBy.push({
        id: holder.ownerId,
        name: holder.ownerName,
        count: 1,
        thisDeck,
        cube: holder.ownerKind === 'cube',
      });
  }
  // By set and number, so the list reads like a binder page and holds still:
  // a tap that uses a printing's last free copy dims that tile in place
  // rather than moving the next tile under the finger (or the focus).
  return [...byKey.values()].sort(
    (a, b) =>
      a.setCode.localeCompare(b.setCode) ||
      a.collectorNumber.localeCompare(b.collectorNumber, undefined, { numeric: true }) ||
      a.finish.localeCompare(b.finish)
  );
}

/** A tile can add a copy: a free real card, else a free proxy. */
export const canAddPrinting = (p: OwnedPrinting) => p.free + p.freeProxies > 0;

function freeParts(p: OwnedPrinting): string[] {
  const parts: string[] = [];
  if (p.free > 0) parts.push(`${p.free} free`);
  if (p.freeProxies > 0)
    parts.push(`${p.freeProxies} free ${p.freeProxies === 1 ? 'proxy' : 'proxies'}`);
  return parts;
}

/** "decks", or "decks and cubes" once a cube is among the holders. */
const holdersNoun = (holders: OwnedPrinting['heldBy']) =>
  holders.some((h) => h.cube) ? 'decks and cubes' : 'decks';

/**
 * The tile's status line, short enough for two lines under a narrow tile:
 * "3 free", "3 free · 2 in this deck", "1 in Big Red", "8 in 3 other decks".
 * One other holder is named; several are counted (`ownedPrintingDetail`
 * names up to three, for the label and the tooltip).
 */
export function ownedPrintingStatus(p: OwnedPrinting): string {
  const parts = freeParts(p);
  const here = p.heldBy.find((h) => h.thisDeck);
  if (here) parts.push(`${here.count} in this deck`);
  const others = p.heldBy.filter((h) => !h.thisDeck);
  if (others.length === 1) parts.push(`${others[0].count} in ${others[0].name}`);
  else if (others.length > 1) {
    const n = others.reduce((sum, h) => sum + h.count, 0);
    parts.push(`${n} in ${others.length} other ${holdersNoun(others)}`);
  }
  return parts.join(' · ');
}

/**
 * The label and tooltip: "3 free · 2 in this deck · 4 in Burn · 1 in Big Red",
 * naming the three largest other holders and counting the rest
 * ("· 9 in 6 more decks").
 */
const DETAIL_HOLDERS = 3;

export function ownedPrintingDetail(p: OwnedPrinting): string {
  const parts = freeParts(p);
  const mine = p.heldBy.find((h) => h.thisDeck);
  if (mine) parts.push(`${mine.count} in this deck`);
  // Named up to three holders, largest first; a basic land can sit in dozens
  // of decks, and an accessible name that reads them all is unusable.
  const others = p.heldBy.filter((h) => !h.thisDeck).sort((a, b) => b.count - a.count);
  for (const h of others.slice(0, DETAIL_HOLDERS)) parts.push(`${h.count} in ${h.name}`);
  const rest = others.slice(DETAIL_HOLDERS);
  if (rest.length) {
    const n = rest.reduce((sum, h) => sum + h.count, 0);
    const noun = rest.length === 1 ? (rest[0].cube ? 'cube' : 'deck') : holdersNoun(rest);
    parts.push(`${n} in ${rest.length} more ${noun}`);
  }
  return parts.join(' · ');
}

/**
 * The printing the "+" claims a copy of for a quick add: the first printing
 * this deck already runs of the card that still has a free copy, so a 23rd
 * Mountain joins the 22 you already sleeved. Otherwise the caller's own
 * pick (the row's printing), and pickCollectionCopy's ranking after that.
 */
export function quickAddPrinting(
  name: string,
  deck: Deck | undefined,
  collection: readonly EnrichedCard[],
  allocations: ReadonlyMap<string, AllocationInfo>,
  fallbackId?: string
): string | undefined {
  if (!deck) return fallbackId;
  const slots = [
    ...deck.cards,
    ...(deck.sideboard ?? []),
    ...(deck.considering ?? []),
    ...(deck.extras ?? []),
  ];
  const copies = collection.filter((c) => c.name === name);
  // A real card, never a proxy: the "+" plays the card you own over a stand-in.
  const hasFree = (id: string) =>
    copies.some((c) => c.scryfallId === id && !c.proxy && !allocations.has(c.copyId));
  for (const slot of slots) {
    if (slot.card.name !== name) continue;
    // A bound slot shows its copy's printing, which is the one on the table.
    const bound = slot.allocatedCopyId
      ? copies.find((c) => c.copyId === slot.allocatedCopyId)?.scryfallId
      : undefined;
    for (const id of [bound, slot.card.id]) if (id && hasFree(id)) return id;
  }
  return fallbackId;
}
