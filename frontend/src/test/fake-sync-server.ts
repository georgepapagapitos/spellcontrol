/**
 * An in-memory `/api/sync` that pages, fails on demand and records every push,
 * with the helpers the interrupted-pull tests share. State lives on
 * `globalThis` so it survives the `vi.resetModules()` that opens a new tab.
 * Each test file mocks `@/lib/account/auth-api` with `authApi`.
 */
import { expect, vi } from 'vitest';
import { pending } from '@/test/pending';

interface Row {
  kind: string;
  id: string;
  data: Data;
  rev: number;
  deletedAt: number | null;
  importId?: string;
}
type Claim = { card: { name: string }; allocatedCopyId: string | null };
/** The fields this file reads from a card, deck or binder row. */
type Data = { id: string; copyId?: string; name: string; cards: Claim[] };
type Op = { kind: string; id: string; data?: Data; importId?: string; clientRev?: number };

interface FakeServer {
  rows: Map<string, Row>;
  rev: number;
  pageSize: number;
  /** Page requests served; `failAt` makes that one (and no other) reject. */
  served: number;
  failAt: number;
  /** Runs before page N is read: another device's writes, or a test's hold. */
  before: Map<number, () => unknown>;
  /** Runs after page N and its counts are read, before the client gets them. */
  after: Map<number, () => unknown>;
  /** The cursor each page request asked from; 0 is a whole-account fetch. */
  asked: number[];
  pushed: { upserts: Op[]; deletions: Op[] }[];
  conflicted: string[];
  /** While set, a push waits for it before the server takes it. */
  pushGate: null | Promise<void>;
  /** While set, the server has taken a push and its answer waits for this. */
  answerGate: null | Promise<void>;
  /**
   * The next push is never answered: the tab is about to go. `unsent`: the
   * server never got it; `unanswered`: it took it.
   */
  dies: null | 'unsent' | 'unanswered';
  /** Every push rejects, as when the network drops. */
  pushFails: boolean;
  /** This many pushes are applied, then reject: the answer never arrives. */
  lostAnswers: number;
}

export const server = ((globalThis as { __fakeSync?: FakeServer }).__fakeSync ??= {
  rows: new Map<string, Row>(),
  rev: 0,
  pageSize: 2,
  /** Page requests served; `failAt` makes that one (and no other) reject. */
  served: 0,
  failAt: 0,
  /** Runs before page N is read: another device's writes, or a test's hold. */
  before: new Map<number, () => unknown>(),
  after: new Map<number, () => unknown>(),
  asked: [] as number[],
  pushed: [] as { upserts: Op[]; deletions: Op[] }[],
  conflicted: [] as string[],
  pushFails: false,
  lostAnswers: 0,
  pushGate: null as null | Promise<void>,
  answerGate: null as null | Promise<void>,
  dies: null as null | 'unsent' | 'unanswered',
});

export const authApi = {
  clearCollectionSync: async () => {
    for (const r of [...server.rows.values()]) {
      if (['card', 'import', 'list'].includes(r.kind) && r.deletedAt == null) remove(r.kind, r.id);
    }
  },
  pullSync: async (since: number, _limit: unknown, fresh?: boolean) => {
    const n = ++server.served;
    server.asked.push(since);
    await server.before.get(n)?.();
    if (server.failAt === n) throw new Error('network');
    // The server's own rules: by rev, tombstones skipped only on a fresh first page.
    const all = [...server.rows.values()]
      .filter((r) => r.rev > since && (since > 0 || !fresh || r.deletedAt == null))
      .sort((a, b) => a.rev - b.rev);
    const rows = structuredClone(all.slice(0, server.pageSize));
    const hasMore = all.length > rows.length;
    const counts: Record<string, number> = {};
    for (const r of server.rows.values()) {
      if (r.deletedAt == null) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
    }
    await server.after.get(n)?.();
    return {
      rows,
      hasMore,
      cursor: rows.at(-1)?.rev ?? since,
      ...(hasMore ? {} : { counts }),
    };
  },
  pushSync: async ({ upserts, deletions }: { upserts: Op[]; deletions: Op[] }) => {
    await server.pushGate;
    const dies = server.dies;
    server.dies = null;
    if (dies === 'unsent') return pending();
    if (server.pushFails) throw new Error('network');
    server.pushed.push(structuredClone({ upserts, deletions }));
    const applied: unknown[] = [];
    const conflicts: unknown[] = [];
    for (const u of upserts) {
      const prior = server.rows.get(`${u.kind}:${u.id}`);
      if (u.kind === 'deck' && u.clientRev && prior && prior.rev !== u.clientRev) {
        server.conflicted.push(`${u.kind}:${u.id}`);
        conflicts.push({
          kind: u.kind,
          id: u.id,
          serverRev: prior.rev,
          serverData: prior.deletedAt == null ? prior.data : null,
        });
        continue;
      }
      put(u.kind, u.id, structuredClone(u.data), u.importId);
      applied.push({ kind: u.kind, id: u.id, rev: server.rev, deletedAt: null });
    }
    for (const d of deletions) {
      remove(d.kind, d.id);
      applied.push({ kind: d.kind, id: d.id, rev: server.rev, deletedAt: 1 });
    }
    if (dies === 'unanswered') return pending();
    if (server.lostAnswers > 0) {
      server.lostAnswers--;
      throw new Error('network');
    }
    const cursor = server.rev;
    await server.answerGate;
    return { applied, conflicts, cursor };
  },
};

export function put(kind: string, id: string, data: unknown, importId?: string): void {
  server.rows.set(`${kind}:${id}`, {
    kind,
    id,
    data: data as Data,
    rev: ++server.rev,
    deletedAt: null,
    ...(kind === 'card' ? { importId: importId ?? '' } : {}),
  });
}
export function remove(kind: string, id: string): void {
  server.rows.set(`${kind}:${id}`, {
    kind,
    id,
    data: null as unknown as Data,
    rev: ++server.rev,
    deletedAt: 1,
  });
}

export const card = (copyId: string, name: string, foil = false) => ({
  copyId,
  name,
  scryfallId: `sf-${name}`,
  finish: foil ? 'foil' : 'nonfoil',
  foil,
  importId: '',
});
export const slot = (deckId: string, i: number, name: string, copyId: string | null) => ({
  slotId: `${deckId}-s${i}`,
  card: { id: `sf-${name}`, name },
  allocatedCopyId: copyId,
});
export const deck = (id: string, slots: [name: string, copyId: string | null][]) => ({
  id,
  name: `Deck ${id}`,
  color: '#000',
  format: 'commander',
  commander: null,
  partnerCommander: null,
  commanderAllocatedCopyId: null,
  partnerCommanderAllocatedCopyId: null,
  cards: slots.map(([name, copyId], i) => slot(id, i, name, copyId)),
  sideboard: [],
  createdAt: 1,
  updatedAt: 1,
});
export const putDeck = (d: ReturnType<typeof deck>) => put('deck', d.id, d);
export const putCard = (c: ReturnType<typeof card>) => put('card', c.copyId, c);

/** How to retire each tab `openTab` made. On `globalThis`, like the server. */
const retirers = ((globalThis as { __fakeTabs?: (() => Promise<void>)[] }).__fakeTabs ??= []);

/**
 * Close every tab opened so far. `vi.resetModules()` does not: an earlier
 * test's tab stays signed in, over the same IndexedDB, and its push debounce
 * would send the next test's signed-out queue. The real sign-out can't be
 * used (it wipes), so its parts are: no timer, every write stale, and the work
 * already under way awaited.
 */
async function retireTabs(): Promise<void> {
  await vi.dynamicImportSettled(); // saves a store subscriber has started
  for (const retire of retirers.splice(0)) await retire();
  vi.resetModules(); // what follows must not import a retired tab's modules
}

/** A tab: fresh modules over the same IndexedDB and localStorage. */
export async function openTab() {
  vi.resetModules();
  const sync = await import('@/lib/sync');
  const estore = await import('@/lib/sync/entity-store');
  const { lockWrites } = await import('@/lib/sync/wipe-epoch');
  const { takeSaveTurn } = await import('@/lib/sync/held-rows');
  /** The tab is closed where it stands: nothing it has under way is waited for. */
  const kill = () => {
    sync._setAutoPushEnabledForTests(false);
    lockWrites();
    retirers.splice(retirers.indexOf(retire), 1);
  };
  const retire = async () => {
    sync._setAutoPushEnabledForTests(false);
    lockWrites();
    for (const kind of estore.SYNCED_KINDS) (await takeSaveTurn(kind))();
    await sync.writeThroughSettled();
  };
  retirers.push(retire);
  const { useDecksStore } = await import('@/store/decks');
  const { useCollectionStore } = await import('@/store/collection');
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 10));
      await sync.writeThroughSettled();
    }
  };
  /** Lets saves reach IndexedDB and the wire, without waiting for any answer. */
  const settleIdb = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
  };
  return { sync, estore, useDecksStore, useCollectionStore, settle, settleIdb, kill };
}
export type Tab = Awaited<ReturnType<typeof openTab>>;

/** Every live row the server has, against the device and the stores. */
export async function expectConverged(tab: Tab): Promise<void> {
  for (const kind of ['card', 'deck', 'binder'] as const) {
    const truth = [...(server.rows.values() as Iterable<Row>)]
      .filter((r) => r.kind === kind && r.deletedAt == null)
      .map((r) => r.data);
    const idb = (await tab.estore.getAllLive(kind)).map((r) => r.data as Data);
    const key = (d: Data) => d.copyId ?? d.id;
    const sorted = (xs: Data[]) => [...xs].sort((a, b) => key(a).localeCompare(key(b)));
    expect(sorted(idb), `${kind} rows on the device`).toEqual(sorted(truth));
    const store =
      kind === 'deck'
        ? tab.useDecksStore.getState().decks
        : kind === 'card'
          ? tab.useCollectionStore.getState().cards
          : tab.useCollectionStore.getState().binders;
    const held = store as unknown as Data[];
    expect(held.map(key).sort(), `${kind} rows in the store`).toEqual(truth.map(key).sort());
    if (kind === 'deck') {
      const claims = (xs: Data[]) =>
        sorted(xs).map((d) => [d.id, d.name, d.cards.map((c) => c.allocatedCopyId)]);
      expect(claims(held)).toEqual(claims(truth));
    }
  }
}

export const pushedUpserts = () => server.pushed.flatMap((p) => p.upserts);
export const pushedDeletions = () => server.pushed.flatMap((p) => p.deletions);
export const ids = (ops: { kind: string; id: string }[]) => ops.map((o) => `${o.kind}:${o.id}`);

export async function resetFake(): Promise<void> {
  await retireTabs(); // first: nothing may write what is cleared below
  vi.stubGlobal('BroadcastChannel', undefined);
  localStorage.clear();
  const { wipeAll } = await import('@/lib/sync/entity-store');
  await wipeAll();
  // The signed-out queue is shared too.
  await (await import('@/lib/sync/mutation-queue')).clear();
  server.rows.clear();
  server.rev = 0;
  server.pageSize = 2;
  server.served = 0;
  server.failAt = 0;
  server.before.clear();
  server.after.clear();
  server.asked.length = 0;
  server.pushed.length = 0;
  server.conflicted.length = 0;
  server.pushFails = false;
  server.lostAnswers = 0;
  server.pushGate = null;
  server.answerGate = null;
  server.dies = null;
}

/** A signed-in tab that already holds two cards and three decks. */
export async function synced(): Promise<Tab> {
  putCard(card('ring', 'Sol Ring'));
  putCard(card('spare', 'Opt'));
  putDeck(deck('d1', [['Sol Ring', 'ring']]));
  putDeck(deck('d2', []));
  putDeck(deck('d3', []));
  server.pageSize = 10;
  const tab = await openTab();
  await tab.sync.startSync('u1');
  await tab.settle();
  server.pushed.length = 0;
  return tab;
}

/**
 * Run `act` after page 1 has been applied and before page 2 is served. A deck
 * store mutator returns its persist promise, which waits for this very pull:
 * `act` must not return or await one.
 */
export async function betweenPages(tab: Tab, act: () => unknown): Promise<void> {
  server.pageSize = 1;
  server.before.set(server.served + 2, async () => {
    await act();
    await tab.settle();
  });
  await tab.sync.refreshNow();
  await tab.settle();
}
