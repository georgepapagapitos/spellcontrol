/**
 * Undo of a removal (E1242). Removing a copy moves the deck slot, commander
 * seat, cube pick or binder pin that held it, and putting the copy back did
 * not move them back. Record what each held before and after the removal, and
 * put those back one at a time, only where nothing newer has changed it (the
 * rule of lib/deck/revert-move.ts). Never a whole-deck or whole-binder
 * snapshot: under last-write-wins sync that wipes edits made since.
 */
import type { BinderDef, EnrichedCard } from '@/types/index';
import { useDecksStore, withAllocationHealDeferred } from '@/store/decks';
import { DECK_SLOT_ZONES } from '@/store/deck-zones';
import { useCubeStore } from '@/store/cube';
import { printingFinishKey } from './collection-mutations';

/** The collection store, passed in because the store itself calls this. */
export interface BinderStore {
  getState(): { binders: BinderDef[]; cards: EnrichedCard[] };
  setState(patch: { binders: BinderDef[] }): void;
}

const SEATS = [
  { seat: 'commander', copy: 'commanderAllocatedCopyId', released: 'commanderReleased' },
  {
    seat: 'partnerCommander',
    copy: 'partnerCommanderAllocatedCopyId',
    released: 'partnerCommanderReleased',
  },
] as const;

/** A deck slot, commander seat or cube pick, and the copy it holds. */
interface Claim {
  copy: string | null;
  /** The card's name: only a copy of it can stand in. */
  name: string;
  /** What must not have changed for the copy to go back. */
  card: string;
  at:
    | { kind: 'slot'; deckId: string; slotId: string }
    | { kind: 'seat'; deckId: string; seat: 'commander' | 'partnerCommander' }
    | { kind: 'pick'; cubeId: string; slotId: string; finishKey: string | null };
}

function readClaims(): Map<string, Claim> {
  const out = new Map<string, Claim>();
  for (const deck of useDecksStore.getState().decks) {
    for (const zone of DECK_SLOT_ZONES) {
      for (const c of deck[zone] ?? []) {
        out.set(`${deck.id}|${c.slotId}`, {
          copy: c.allocatedCopyId ?? null,
          name: c.card.name,
          card: `${c.card.id}|${!!c.proxy}|${!!c.released}`,
          at: { kind: 'slot', deckId: deck.id, slotId: c.slotId },
        });
      }
    }
    for (const s of SEATS) {
      const card = deck[s.seat];
      if (!card) continue;
      out.set(`${deck.id}|${s.seat}`, {
        copy: deck[s.copy] ?? null,
        name: card.name,
        card: `${card.id}|${!!deck[s.released]}`,
        at: { kind: 'seat', deckId: deck.id, seat: s.seat },
      });
    }
  }
  for (const cube of useCubeStore.getState().saved) {
    if (!cube.isPhysical) continue;
    // A pick's slotId is its position, renumbered by every remove and swap, so
    // it is named by its card and which of that card's picks it is.
    const seen = new Map<string, number>();
    for (const p of cube.picks ?? []) {
      const name = `${p.card.oracleId}|${p.card.name}`;
      const n = seen.get(name) ?? 0;
      seen.set(name, n + 1);
      out.set(`${cube.id}|${name}|${n}`, {
        copy: p.allocatedCopyId,
        name: p.card.name,
        card: '',
        at: { kind: 'pick', cubeId: cube.id, slotId: p.slotId, finishKey: p.printingFinishKey },
      });
    }
  }
  return out;
}

const REF_LISTS = [
  { ids: 'pinnedCopyIds', keys: 'pinnedKeys' },
  { ids: 'excludedCopyIds', keys: 'excludedKeys' },
  { ids: 'manualOrder', keys: 'manualKeys' },
] as const;
type IdField = (typeof REF_LISTS)[number]['ids'];

/** One binder's pins, exclusions or hand order. */
interface Refs {
  ids: string[];
  keys: string[];
}

function readRefs(binders: readonly BinderDef[]): Map<string, Refs> {
  const out = new Map<string, Refs>();
  for (const b of binders) {
    for (const f of REF_LISTS) {
      out.set(`${b.id}|${f.ids}`, { ids: b[f.ids] ?? [], keys: b[f.keys] ?? [] });
    }
  }
  return out;
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * `now` with each copy the removal dropped put back: in place of the copy that
 * stood in for it, or where it was when its place is still empty. A copy whose
 * pin the person has removed since stays out.
 */
function mergeRefs(
  before: Refs,
  after: Refs,
  now: Refs,
  keyOf: (id: string) => string | undefined
): string[] {
  const ids = [...now.ids];
  const substitutes = after.ids.filter((id) => !before.ids.includes(id));
  const count = (list: readonly (string | undefined)[], key: string) =>
    list.filter((k) => k === key).length;
  before.ids.forEach((id, index) => {
    const key = keyOf(id);
    if (!key || after.ids.includes(id) || ids.includes(id)) return;
    if (count(ids.map(keyOf), key) < count(now.keys, key)) {
      ids.splice(Math.min(index, ids.length), 0, id);
      return;
    }
    const at = ids.findIndex((other) => substitutes.includes(other) && keyOf(other) === key);
    if (at >= 0) ids[at] = id;
  });
  return ids;
}

function writeClaims(
  target: ReadonlyMap<string, string | null>,
  live: Map<string, Claim>,
  cards: ReadonlyMap<string, EnrichedCard>
): void {
  const slots = new Map<string, { slotId: string; copyId: string | null }[]>();
  for (const [key, copy] of target) {
    const claim = live.get(key)!;
    if (claim.copy === copy) continue;
    const at = claim.at;
    if (at.kind === 'slot') {
      slots.set(at.deckId, [...(slots.get(at.deckId) ?? []), { slotId: at.slotId, copyId: copy }]);
    } else if (at.kind === 'seat') {
      const decks = useDecksStore.getState();
      const card = decks.decks.find((d) => d.id === at.deckId)?.[at.seat];
      if (!card) continue;
      if (at.seat === 'commander') decks.setCommander(at.deckId, card, copy);
      else decks.setPartnerCommander(at.deckId, card, copy);
    } else {
      const { saved, updateSaved } = useCubeStore.getState();
      const cube = saved.find((c) => c.id === at.cubeId);
      const restored = copy ? cards.get(copy) : undefined;
      if (!cube) continue;
      updateSaved(at.cubeId, {
        picks: cube.picks.map((p) =>
          p.slotId === at.slotId
            ? {
                ...p,
                allocatedCopyId: copy,
                printingFinishKey: restored ? printingFinishKey(restored) : p.printingFinishKey,
              }
            : p
        ),
      });
    }
  }
  for (const [deckId, binds] of slots) useDecksStore.getState().setCardAllocations(deckId, binds);
}

/** What every holder had on each side of one removal. */
interface Held {
  claims: { before: Map<string, Claim>; after: Map<string, Claim> };
  refs: { before: Map<string, Refs>; after: Map<string, Refs> };
}

// Removals not undone yet, oldest first.
// ponytail: the last 10; an Undo further back misses the hand-down below.
const pending: Held[] = [];

/**
 * Undone out of order, a holder has moved on: a later removal took it from the
 * stand-in the earlier one left. Give that later Undo the earlier starting
 * point, so it ends where the holder began.
 */
function handDown<V>(
  undone: { before: Map<string, V>; after: Map<string, V> },
  later: readonly { before: Map<string, V>; after: Map<string, V> }[],
  atUndo: ReadonlyMap<string, V>,
  same: (a: V, b: V) => boolean
): void {
  for (const [key, left] of undone.after) {
    const was = undone.before.get(key);
    if (was === undefined || same(was, left)) continue;
    let value = left;
    let first: (typeof later)[number] | undefined;
    for (const next of later) {
      const from = next.before.get(key);
      const to = next.after.get(key);
      if (from === undefined || to === undefined || same(from, to) || !same(from, value)) continue;
      first ??= next;
      value = to;
    }
    const held = atUndo.get(key);
    if (first && held !== undefined && same(held, value)) first.before.set(key, was);
  }
}

/**
 * Call before a write that removes copies, then call the result straight after
 * it. What that returns is the Undo: give it the write that brings the copies
 * back (it must change the collection before it first awaits).
 */
export function holdBindings(store: BinderStore) {
  const claimsBefore = readClaims();
  const refsBefore = readRefs(store.getState().binders);

  return () => {
    const held: Held = {
      claims: { before: claimsBefore, after: readClaims() },
      refs: { before: refsBefore, after: readRefs(store.getState().binders) },
    };
    pending.push(held);
    if (pending.length > 10) pending.shift();

    return (putBack: () => void): void => {
      const claimsAtUndo = readClaims();
      const refsAtUndo = readRefs(store.getState().binders);
      const at = pending.indexOf(held);
      if (at >= 0) {
        const later = pending.splice(at).slice(1);
        pending.push(...later);
        handDown(
          held.claims,
          later.map((h) => h.claims),
          claimsAtUndo,
          (a, b) => a.copy === b.copy && a.card === b.card
        );
        handDown(
          held.refs,
          later.map((h) => h.refs),
          refsAtUndo,
          (a, b) => sameIds(a.ids, b.ids)
        );
      }
      withAllocationHealDeferred(() => {
        putBack();
        restoreClaims(held.claims, claimsAtUndo, store.getState().cards);
        restoreRefs(store, held.refs.before, held.refs.after, refsAtUndo);
      });
    };
  };
}

function restoreClaims(
  { before, after }: Held['claims'],
  atUndo: Map<string, Claim>,
  cards: readonly EnrichedCard[]
): void {
  const live = readClaims();
  const owned = new Map(cards.map((c) => [c.copyId, c]));
  // What each holder nothing has changed since the removal gets back.
  const restored = new Map<string, string | null>();
  for (const [key, claim] of live) {
    const was = before.get(key);
    const left = after.get(key);
    const held = atUndo.get(key);
    if (!was || !left || !held) continue;
    if (held.copy !== left.copy || held.card !== left.card || claim.card !== left.card) continue;
    if (was.copy === null || owned.has(was.copy)) restored.set(key, was.copy);
  }
  // A copy something else took up since the removal stays where it is.
  const takenSince = new Set(
    [...live.keys()].flatMap((key) => {
      const copy = restored.has(key) ? null : atUndo.get(key)?.copy;
      return copy ? [copy] : [];
    })
  );
  for (const [key, copy] of restored) if (copy && takenSince.has(copy)) restored.delete(key);

  // One copy, one holder, settled before anything is written: whoever the
  // write above handed a copy that is going back gets another one.
  const wanted = new Set(restored.values());
  const target = new Map<string, string | null>();
  const used = new Set<string>();
  const displaced: [string, Claim][] = [];
  for (const [key, claim] of live) {
    const back = restored.get(key);
    const copy = back !== undefined ? back : claim.copy;
    if (back === undefined && copy && wanted.has(copy)) displaced.push([key, claim]);
    else {
      target.set(key, copy);
      if (copy) used.add(copy);
    }
  }
  for (const [key, claim] of displaced) {
    const fits = (id: string | null | undefined): id is string =>
      !!id && !used.has(id) && owned.get(id)?.name === claim.name;
    const spare =
      [atUndo.get(key)?.copy, before.get(key)?.copy].find(fits) ??
      cards.find((c) => fits(c.copyId))?.copyId ??
      null;
    target.set(key, spare);
    if (spare) used.add(spare);
  }
  writeClaims(target, live, owned);
}

function restoreRefs(
  store: BinderStore,
  before: Map<string, Refs>,
  after: Map<string, Refs>,
  atUndo: Map<string, Refs>
): void {
  const { binders, cards } = store.getState();
  const byId = new Map(cards.map((c) => [c.copyId, c]));
  const keyOf = (id: string) => {
    const card = byId.get(id);
    return card && printingFinishKey(card);
  };
  let changed = false;
  const next = binders.map((b) => {
    const patch: Partial<Record<IdField, string[]>> = {};
    for (const f of REF_LISTS) {
      const key = `${b.id}|${f.ids}`;
      const was = before.get(key);
      const left = after.get(key);
      const held = atUndo.get(key);
      if (!was || !left || !held) continue;
      let ids: string[];
      if (sameIds(was.ids, left.ids)) {
        if (!sameIds(held.ids, was.ids)) continue;
        ids = was.ids;
      } else {
        ids = sameIds(held.ids, left.ids) ? was.ids : mergeRefs(was, left, held, keyOf);
      }
      ids = ids.filter((id) => byId.has(id));
      if (!sameIds(ids, b[f.ids] ?? [])) patch[f.ids] = ids;
    }
    if (Object.keys(patch).length === 0) return b;
    changed = true;
    return { ...b, ...patch, updatedAt: Date.now() };
  });
  if (changed) store.setState({ binders: next });
}
