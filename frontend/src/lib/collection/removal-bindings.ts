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
    if (count(now.keys, key) > count(after.keys, key)) return;
    const at = ids.findIndex((other) => substitutes.includes(other) && keyOf(other) === key);
    if (at >= 0) ids[at] = id;
  });
  return ids;
}

function writeClaims(
  target: ReadonlyMap<string, string | null>,
  live: Map<string, Claim>,
  cards: readonly EnrichedCard[]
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
      const restored = cards.find((c) => c.copyId === copy);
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

/**
 * Call before a write that removes copies, then call the result straight after
 * it. What that returns is the Undo: give it the write that brings the copies
 * back (it must change the collection before it first awaits).
 */
export function holdBindings(store: BinderStore) {
  const claimsBefore = readClaims();
  const refsBefore = readRefs(store.getState().binders);

  return () => {
    const claimsAfter = readClaims();
    const refsAfter = readRefs(store.getState().binders);

    return (putBack: () => void): void => {
      const claimsAtUndo = readClaims();
      const refsAtUndo = readRefs(store.getState().binders);
      withAllocationHealDeferred(() => {
        putBack();
        restoreClaims(claimsBefore, claimsAfter, claimsAtUndo, store.getState().cards);
        restoreRefs(store, refsBefore, refsAfter, refsAtUndo);
      });
    };
  };
}

function restoreClaims(
  before: Map<string, Claim>,
  after: Map<string, Claim>,
  atUndo: Map<string, Claim>,
  cards: readonly EnrichedCard[]
): void {
  const live = readClaims();
  const target = new Map<string, string | null>();
  const reverts = new Map<string, string | null>();
  for (const [key, claim] of live) {
    const was = before.get(key);
    const left = after.get(key);
    const held = atUndo.get(key);
    target.set(key, claim.copy);
    if (!was || !left || !held) continue;
    if (was.copy === left.copy) {
      // The removal left it alone, so bringing the copies back must too.
      if (held.copy === was.copy) target.set(key, held.copy);
    } else if (held.copy === left.copy && held.card === left.card && claim.card === left.card) {
      reverts.set(key, was.copy);
    }
  }
  // A copy something else took up since the removal stays where it is.
  const takenSince = new Set(
    [...atUndo].flatMap(([key, c]) => (!reverts.has(key) && c.copy ? [c.copy] : []))
  );
  for (const [key, copy] of reverts) if (copy && takenSince.has(copy)) reverts.delete(key);
  const wanted = new Set(reverts.values());
  for (const [key, copy] of target) {
    if (!reverts.has(key) && copy && wanted.has(copy)) {
      target.set(key, atUndo.get(key)?.copy ?? null);
    }
  }
  for (const [key, copy] of reverts) target.set(key, copy);
  writeClaims(target, live, cards);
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
