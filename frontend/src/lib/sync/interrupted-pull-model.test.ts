/**
 * A fixed-seed model of a pull interrupted by everything at once: another
 * device's adds, renames and deletes, this person's own (some undone) at page
 * boundaries, failed pages and reloads. Whatever the order, the server, the
 * device and the stores end holding exactly what both people meant.
 */
// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import {
  card,
  deck,
  openTab,
  put,
  remove,
  resetFake,
  server,
  type Tab,
} from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const KINDS = ['card', 'deck', 'binder'] as const;
type Kind = (typeof KINDS)[number];
type Named = { id?: string; copyId?: string; name: string };

const rowFor = (kind: Kind, id: string): Named =>
  kind === 'card' ? card(id, id) : kind === 'deck' ? deck(id, []) : { id, name: `Binder ${id}` };

async function run(seed: number): Promise<string[]> {
  let state = seed * 104729 + 17;
  const random = () => (state = (Math.imul(state, 48271) >>> 0) % 0x7fffffff || 1) / 0x7fffffff;
  const int = (n: number) => Math.floor(random() * n);
  const pick = <T>(xs: T[]) => xs[int(xs.length)];
  /** What the two people meant: `kind:id` → its name, or null once deleted. */
  const want = new Map<string, string | null>();
  let uid = 0;

  const serverPut = (kind: Kind, id: string, data: Named) => {
    put(kind, id, data);
    want.set(`${kind}:${id}`, data.name);
  };
  for (let i = 0; i < 6; i++) serverPut('card', `c${i}`, rowFor('card', `c${i}`));
  for (let i = 0; i < 4; i++) serverPut('binder', `b${i}`, rowFor('binder', `b${i}`));
  for (let i = 0; i < 4; i++) serverPut('deck', `d${i}`, rowFor('deck', `d${i}`));
  // Scramble the rev order, so a page boundary can fall anywhere.
  for (const key of [...server.rows.keys()].sort(() => random() - 0.5)) {
    const r = server.rows.get(key)!;
    put(r.kind, r.id, r.data);
  }

  const alive = (kind: Kind) =>
    [...server.rows.values()].filter((r) => r.kind === kind && r.deletedAt == null);

  const remote = () => {
    const kind = pick([...KINDS]);
    const what = int(3);
    if (what === 0 || alive(kind).length === 0) {
      const id = `r${++uid}`;
      return serverPut(kind, id, rowFor(kind, id));
    }
    const row = pick(alive(kind));
    if (what === 1) {
      remove(kind, row.id);
      want.set(`${kind}:${row.id}`, null);
    } else {
      serverPut(kind, row.id, { ...(row.data as Named), name: `R${++uid}` });
    }
  };

  let tab: Tab = await openTab();
  const inStore = (kind: Kind) =>
    (kind === 'card'
      ? tab.useCollectionStore.getState().cards
      : kind === 'deck'
        ? tab.useDecksStore.getState().decks
        : tab.useCollectionStore.getState().binders) as unknown as Named[];
  const idOf = (row: Named) => (row.copyId ?? row.id)!;

  // Deck mutators are never awaited: see betweenPages.
  const local = async () => {
    const kind = pick([...KINDS]);
    const before = inStore(kind);
    const what = before.length === 0 ? 0 : int(3);
    const target = before.length ? pick(before) : undefined;
    const id = what === 0 ? `l${++uid}` : idOf(target!);
    const undone = what === 1 && random() < 0.6;
    const name = what === 0 ? rowFor(kind, id).name : `L${++uid}`;
    want.set(`${kind}:${id}`, what === 1 ? null : name);
    const next =
      what === 0
        ? [...before, rowFor(kind, id)]
        : what === 1
          ? before.filter((r) => idOf(r) !== id)
          : before.map((r) => (idOf(r) === id ? { ...r, name } : r));
    const write = (rows: Named[]) => {
      if (kind === 'card') return tab.useCollectionStore.getState().replaceAllCards(rows as never);
      tab.useCollectionStore.setState({ binders: rows as never });
    };
    if (kind !== 'deck') {
      await write(next);
      if (undone) {
        await tab.settle();
        await write(before);
      }
    } else {
      const decks = tab.useDecksStore.getState();
      if (what === 0) tab.useDecksStore.setState({ decks: next as never });
      else if (what === 2) void decks.updateDeck(id, { name });
      else void decks.deleteDeck(id);
      if (undone) {
        await tab.settle();
        const { useToastsStore } = await import('@/store/toasts');
        const toasts = useToastsStore.getState().toasts.filter((t) => t.onAction);
        void toasts.at(-1)!.onAction!();
      }
    }
    if (undone) want.set(`${kind}:${id}`, target!.name);
    await tab.settle();
  };

  // A rejected stale deck write is the designed outcome: the server copy wins.
  const concede = () => {
    for (const key of server.conflicted.splice(0)) {
      const r = server.rows.get(key);
      want.set(key, r && r.deletedAt == null ? (r.data as Named).name : null);
    }
  };

  server.pageSize = 3 + int(12);
  if (random() < 0.4) server.failAt = 1 + int(3);
  await tab.sync.startSync('u1');
  server.failAt = 0;
  await tab.settle();

  for (let step = 0; step < 8; step++) {
    for (let i = int(3); i > 0; i--) remote();
    const action = int(5);
    server.pageSize = 1 + int(5);
    server.before.clear();
    if (action === 0) {
      await local();
      concede();
      continue;
    }
    for (let page = 1; page <= 8; page++) {
      if (random() >= 0.3) continue;
      server.before.set(server.served + page, async () => {
        if (random() < 0.4) remote();
        await local();
        concede();
      });
    }
    if (random() < 0.4) server.failAt = server.served + 1 + int(4);
    if (action === 1) {
      tab = await openTab();
      await tab.sync.startSync('u1');
    } else if (tab.sync.getSyncState() === 'idle') await tab.sync.startSync('u1');
    else await tab.sync.refreshNow();
    server.failAt = 0;
    await tab.settle();
    server.before.clear();
    concede();
  }
  server.pageSize = 4;
  for (let i = 0; i < 2; i++) {
    await tab.sync.refreshNow();
    await tab.settle();
  }
  concede();

  const bad: string[] = [];
  for (const [key, name] of want) {
    const r = server.rows.get(key);
    const held = r && r.deletedAt == null ? (r.data as Named).name : null;
    if (held !== name) bad.push(`${key}: server has ${held}, meant ${name}`);
  }
  const list = (rows: Named[]) =>
    rows
      .map((r) => `${idOf(r)}=${r.name}`)
      .sort()
      .join();
  for (const kind of KINDS) {
    const truth = list(alive(kind).map((r) => r.data as Named));
    const device = list((await tab.estore.getAllLive(kind)).map((r) => r.data as Named));
    if (device !== truth) bad.push(`${kind} device [${device}] server [${truth}]`);
    if (list(inStore(kind)) !== truth)
      bad.push(`${kind} store [${list(inStore(kind))}] server [${truth}]`);
  }
  return bad;
}

// The first thirty, and those that lost an Undo before rows were compared by
// content and removals counted (of 600).
const SEEDS = [
  ...Array.from({ length: 30 }, (_, i) => i + 1),
  38,
  94,
  113,
  295,
  300,
  302,
  514,
  549,
];

describe('interrupted pulls, modeled', () => {
  it.each(SEEDS)('seed %i', async (seed) => {
    await resetFake();
    expect(await run(seed)).toEqual([]);
  });
});
