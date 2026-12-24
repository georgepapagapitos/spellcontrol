// @vitest-environment happy-dom
/**
 * Two tabs on one database and another device, over a network the seed orders:
 * pushes are taken and answered late and out of order, pages are read at one
 * moment and land at another. Every data loss found in E1205 past the first
 * needed two tabs, so a one-tab test can't stand in for this.
 *
 * Holds, once everything is quiet: the server never takes back a value it had
 * replaced or deletes a row nobody asked it to, and the device and both tabs
 * agree with it. Left out, because main does not hold them either: requests
 * that fail, and tabs that close.
 *
 * A tab is the driver and its stores as one bundle, evaluated once per tab: a
 * module registry reset would hand one tab's late imports to the other.
 */
import 'fake-indexeddb/auto';
import path from 'node:path';
import { build, type Rollup } from 'vite';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const SEEDS = 200;
const STEPS = 30;
const IDS = ['x', 'y'];

type Data = Record<string, unknown>;
interface Row {
  kind: string;
  id: string;
  data: Data | null;
  rev: number;
  deletedAt: number | null;
}
interface Request {
  type: 'push' | 'pull';
  tab: number;
  body?: { upserts: Array<Data & { data: Data }>; deletions: Array<{ kind: string; id: string }> };
  since?: number;
  fresh?: boolean;
  /** Set once the server has done its part; the answer is still on its way. */
  result?: unknown;
  resolve: (value: unknown) => void;
}

type Module = typeof import('@/lib/sync');
interface Bundle {
  sync: Module;
  estore: typeof import('@/lib/sync/entity-store');
  queue: typeof import('@/lib/sync/mutation-queue');
  applying: typeof import('@/lib/sync/applying-server');
  useCollectionStore: typeof import('@/store/collection').useCollectionStore;
  useDecksStore: typeof import('@/store/decks').useDecksStore;
  useDeckHistoryStore: typeof import('@/store/deck-history').useDeckHistoryStore;
}
type Tab = Bundle & { n: number; undo: Map<string, Array<Data | null>> };

let load: (server: object, tabs: object) => Bundle;

/** The driver and stores as one CommonJS chunk, with the network and tab channel passed in. */
async function bundle() {
  const src = path.resolve(__dirname, '../..');
  const stubs: Record<string, string> = {
    entry: `export * as sync from '@/lib/sync';
      export * as estore from '@/lib/sync/entity-store';
      export * as queue from '@/lib/sync/mutation-queue';
      export * as applying from '@/lib/sync/applying-server';
      export { useCollectionStore } from '@/store/collection';
      export { useDecksStore } from '@/store/decks';
      export { useDeckHistoryStore } from '@/store/deck-history';`,
    'auth-api': `export const pullSync = (...a) => __server.pull(...a);
      export const pushSync = (...a) => __server.push(...a);
      export const clearCollectionSync = async () => {};`,
    'tab-messages': `export const listenToTabs = (h) => __tabs.listen(h);
      export const stopListeningToTabs = () => {};
      export const tellTabs = (m) => __tabs.tell(m);`,
    'refresh-image-versions': `export const refreshImageVersions = async () => {};
      export const applyImageVersionsToStores = () => {};`,
  };
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: { '@': src } },
    define: { 'import.meta.env': '{"DEV":false,"PROD":true}' },
    plugins: [
      {
        name: 'stubs',
        enforce: 'pre',
        resolveId(id: string) {
          // Library mode turns the entry into a path.
          const name = id.endsWith('virtual:entry') ? 'entry' : id.slice(id.lastIndexOf('/') + 1);
          return name in stubs ? `\0stub:${name}` : null;
        },
        load: (id: string) => (id.startsWith('\0stub:') ? stubs[id.slice(6)] : null),
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: { entry: 'virtual:entry', formats: ['cjs'] },
      rolldownOptions: {
        // Names the stubs don't have are never called here.
        onwarn: () => {},
        output: { codeSplitting: false },
      },
    },
  })) as Rollup.RollupOutput[];
  const factory = new Function(
    'module',
    'exports',
    '__server',
    '__tabs',
    out[0].output[0].code
  ) as (...args: unknown[]) => void;
  return (server: object, tabs: object) => {
    const module = { exports: {} as Bundle };
    factory(module, module.exports, server, tabs);
    return module.exports;
  };
}

/** Lets IndexedDB and everything waiting on it run. */
const tick = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise<void>((done) => setImmediate(done));
};

async function history(seed: number, kind: 'binder' | 'deck'): Promise<string[]> {
  let s = (seed * 104729 + 17) % 2147483647;
  const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const int = (n: number) => Math.floor(random() * n);

  const rows = new Map<string, Row>();
  let rev = 0;
  let pageSize = 10;
  const queue: Request[] = [];
  const bad: string[] = [];
  const field = kind === 'deck' ? 'name' : 'tok';
  const value = (d: Data | null | undefined) => (d ? String(d[field]) : null);

  // What the server has held, and how often each value or delete was asked for.
  const held = new Map<string, Set<string>>();
  const asked = new Map<string, number>();
  const taken = new Map<string, number>();
  const count = (m: Map<string, number>, key: string, by = 1) => m.set(key, (m.get(key) ?? 0) + by);

  const write = (key: string, data: Data | null) => {
    const [k, id] = key.split(':');
    rows.set(key, { kind: k, id, data, rev: ++rev, deletedAt: data ? null : 1 });
    if (data) held.set(key, (held.get(key) ?? new Set()).add(value(data)!));
  };
  const commit = ({ upserts, deletions }: NonNullable<Request['body']>) => {
    const applied: object[] = [];
    const conflicts: object[] = [];
    for (const u of upserts) {
      const key = `${u.kind}:${u.id}`;
      const prior = rows.get(key);
      if (u.kind === 'deck' && u.clientRev && prior && prior.rev !== u.clientRev) {
        const serverData = prior.deletedAt === null ? structuredClone(prior.data) : null;
        conflicts.push({ kind: u.kind, id: u.id, serverRev: prior.rev, serverData });
        continue;
      }
      const next = value(u.data)!;
      const current = prior?.deletedAt === null ? value(prior.data) : null;
      if (current !== next) {
        const g = `${key}=${next}`;
        if (held.get(key)?.has(next) && (asked.get(g) ?? 0) <= (taken.get(g) ?? 0))
          bad.push(`${key} took ${next} back over ${current ?? 'a delete'}`);
        count(taken, g);
      }
      write(key, structuredClone(u.data));
      applied.push({ kind: u.kind, id: u.id, rev, deletedAt: null });
    }
    for (const d of deletions) {
      const key = `${d.kind}:${d.id}`;
      if (rows.get(key)?.deletedAt === null) {
        if ((asked.get(key) ?? 0) <= 0) bad.push(`${key} deleted unasked`);
        count(asked, key, -1);
      }
      write(key, null);
      applied.push({ kind: d.kind, id: d.id, rev, deletedAt: 1 });
    }
    return { applied, conflicts, cursor: rev };
  };
  const page = (since: number, fresh: boolean) => {
    const all = [...rows.values()]
      .filter((r) => r.rev > since && (since > 0 || !fresh || r.deletedAt === null))
      .sort((a, b) => a.rev - b.rev);
    const out = structuredClone(all.slice(0, pageSize));
    const hasMore = all.length > out.length;
    const counts: Record<string, number> = {};
    for (const r of rows.values())
      if (r.deletedAt === null) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
    return {
      rows: out,
      hasMore,
      cursor: out.at(-1)?.rev ?? since,
      ...(hasMore ? {} : { counts }),
    };
  };
  /** One step of one request: the server takes it, or its answer lands. */
  const network = async (i: number) => {
    const r = queue[i];
    if (r.result === undefined) {
      r.result = r.type === 'push' ? commit(r.body!) : page(r.since!, !!r.fresh);
    } else {
      queue.splice(i, 1);
      r.resolve(r.result);
    }
  };

  const listeners = new Map<number, (message: unknown) => void>();
  const tabs: Tab[] = [];
  const open = (n: number) => {
    const ask = (request: Omit<Request, 'resolve' | 'tab'>) =>
      new Promise((resolve) => queue.push({ ...request, tab: n, resolve }));
    const m = load(
      {
        push: (body: Request['body']) => ask({ type: 'push', body: structuredClone(body) }),
        pull: (since: number, _limit: unknown, fresh?: boolean) =>
          ask({ type: 'pull', since, fresh }),
      },
      {
        listen: (handler: (message: unknown) => void) => listeners.set(n, handler),
        tell: (message: object) => {
          for (const [to, handler] of listeners) {
            if (to !== n) setImmediate(() => handler({ ...message, sourceId: String(n) }));
          }
        },
      }
    );
    m.sync._setAutoPushEnabledForTests(false);
    const tab: Tab = { ...m, n, undo: new Map() };
    tabs.push(tab);
    return tab;
  };

  const shown = (t: Tab, id: string) =>
    (kind === 'deck'
      ? t.useDecksStore.getState().decks
      : t.useCollectionStore.getState().binders
    ).find((r) => r.id === id) as unknown as Data | undefined;
  const list = (t: Tab) =>
    (kind === 'deck'
      ? t.useDecksStore.getState().decks
      : t.useCollectionStore.getState().binders) as unknown as Data[];
  /** Put `next` (null: gone) in place of a binder, as a person's action does. */
  const save = (t: Tab, id: string, next: Data | null) => {
    const binders = list(t).filter((r) => r.id !== id);
    if (next) binders.push(next);
    t.applying.setApplyingServer(true); // the store's own subscriber stays out
    t.useCollectionStore.setState({ binders: binders as never });
    t.applying.setApplyingServer(false);
    void t.sync.persistBindersState(binders as never);
  };
  const meant = (id: string, next: Data | null) =>
    count(asked, next ? `${kind}:${id}=${value(next)}` : `${kind}:${id}`);

  let values = 0;
  const shape = (id: string, v: string): Data =>
    kind === 'deck'
      ? {
          id,
          name: v,
          color: '#000',
          format: 'commander',
          commander: null,
          partnerCommander: null,
          commanderAllocatedCopyId: null,
          partnerCommanderAllocatedCopyId: null,
          cards: [],
          sideboard: [],
          createdAt: 1,
          updatedAt: 1,
        }
      : { id, tok: v };

  function act(t: Tab, what: 'edit' | 'delete' | 'undo' | 'create', id: string) {
    const now = shown(t, id);
    const before = now ? structuredClone(now) : null;
    const stack = t.undo.get(id) ?? t.undo.set(id, []).get(id)!;
    const next = `${t.n}.${++values}`;
    if (what === 'undo' && kind === 'deck') {
      if (!now) return;
      t.useDeckHistoryStore.getState().undo(id);
      const after = shown(t, id);
      if (after && after.name !== before!.name) meant(id, after);
    } else if (what === 'undo') {
      const prior = stack.pop();
      if (prior === undefined || (!prior && !now)) return;
      save(t, id, prior);
      meant(id, prior);
    } else if (what === 'edit' && now) {
      if (kind === 'deck') {
        t.useDeckHistoryStore
          .getState()
          .record(id, 'Rename', () => t.useDecksStore.getState().updateDeck(id, { name: next }));
      } else {
        stack.push(before);
        save(t, id, { ...now, tok: next });
      }
      meant(id, shown(t, id)!);
    } else if (what === 'delete' && now) {
      stack.push(before);
      if (kind === 'deck') t.useDecksStore.getState().deleteDeck(id);
      else save(t, id, null);
      meant(id, null);
    } else if (what === 'create' && !now) {
      const made = shape(id, next);
      if (kind === 'deck') {
        const decks = [...list(t), made];
        t.applying.setApplyingServer(true);
        t.useDecksStore.setState({ decks: decks as never });
        t.applying.setApplyingServer(false);
        void t.sync.persistDecksState(decks as never);
      } else save(t, id, made);
      meant(id, made);
    }
  }

  const settle = () => tick(60);
  const quiet = async () => {
    for (let i = 0; i < 300; i++) {
      await settle();
      if (!queue.length) return;
      await network(0);
    }
    bad.push('the network never went quiet');
  };

  for (const id of IDS) write(`${kind}:${id}`, shape(id, `seed.${id}`));
  for (const n of [1, 2]) {
    void open(n).sync.startSync('u1');
    await quiet();
  }

  for (let step = 0; step < STEPS; step++) {
    const t = tabs[int(2)];
    const id = IDS[int(IDS.length)];
    const roll = int(100);
    if (roll < 45) {
      // Oldest first more often than not; anything can overtake.
      if (queue.length) await network(random() < 0.5 ? 0 : int(queue.length));
    } else if (roll < 68) {
      act(t, (['edit', 'edit', 'edit', 'delete', 'undo', 'create'] as const)[int(6)], id);
    } else if (roll < 76) {
      const key = `${kind}:${id}`;
      const live = rows.get(key)?.deletedAt === null;
      if (random() < 0.3) {
        if (live) write(key, null);
      } else {
        const next = `r.${++values}`;
        write(key, live ? { ...rows.get(key)!.data, [field]: next } : shape(id, next));
      }
    } else if (roll < 92) {
      pageSize = [1, 2, 10][int(3)];
      void t.sync.refreshNow();
    } else if (queue.length) {
      // Something is typed while an answer or a page is being applied.
      await network(int(queue.length));
      await tick(int(12));
      act(tabs[int(2)], random() < 0.7 ? 'edit' : 'delete', id);
    }
    // Sometimes the next thing happens before this one is through.
    if (random() < 0.75) await settle();
    else await tick(int(8));
  }

  pageSize = 10;
  for (let round = 0; round < 3; round++) {
    await quiet();
    for (const t of tabs) {
      void t.sync.refreshNow();
      await quiet();
    }
  }

  const view = (all: Array<[unknown, Data | null]>) =>
    all
      .map(([id, data]) => `${String(id)}=${value(data)}`)
      .sort()
      .join();
  const server = view(
    [...rows.values()].filter((r) => r.deletedAt === null).map((r) => [r.id, r.data])
  );
  const device = view((await tabs[0].estore.getAllLive(kind)).map((r) => [r.id, r.data as Data]));
  if (device !== server) bad.push(`device [${device}], server [${server}]`);
  for (const t of tabs) {
    const screen = view(list(t).map((r) => [r.id, r]));
    if (screen !== server) bad.push(`tab ${t.n} [${screen}], server [${server}]`);
  }
  return bad;
}

/** Everything the tabs share, empty again. */
async function reset() {
  const m = load({}, { listen: () => {}, tell: () => {} });
  await tick(20);
  localStorage.clear();
  await m.estore.wipeAll();
  await m.queue.clear();
}

beforeAll(async () => {
  // The driver warns at each resync it starts, hundreds of times over a run.
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  load = await bundle();
}, 60_000);

describe.each(['binder', 'deck'] as const)('two tabs and another device: %s', (kind) => {
  it('ends agreeing, with nothing taken back or deleted unasked', async () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      await reset();
      const bad = await history(seed, kind);
      if (bad.length) failures.push(`seed ${seed}: ${bad[0]}`);
    }
    expect(failures.slice(0, 5), `${failures.length} of ${SEEDS} seeds`).toEqual([]);
  }, 120_000);
});
