// @vitest-environment happy-dom
/**
 * Two tabs over one IndexedDB: a tab that hasn't heard of another tab's change
 * must not push its old copy over it, bring back a row it deleted, or lose its
 * own edit (E1186). Two real driver instances; a mock of the sync server.
 *
 * Only the newest tab can re-read IndexedDB into its stores here (a driver's
 * dynamic store imports resolve to the newest module registry), so older tabs
 * are made deaf, or have their re-read suspended. They stay stale, which is
 * the case under test.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pending } from '@/test/pending';

interface Op {
  kind: string;
  id: string;
  data?: unknown;
  clientRev?: number;
}

const server = vi.hoisted(() => ({
  rows: new Map<string, { kind: string; id: string; data: unknown; rev: number }>(),
  rev: 0,
  down: false,
  /** While set, a pull's response (read when asked) waits for it. */
  gate: null as null | Promise<void>,
  /** While set, the next pull is two pages and the second waits for it. */
  second: null as null | Promise<void>,
  pages: 0,
}));

/** The cross-tab nudge: delivered at once, held until `flush`, or dropped. */
const bus = vi.hoisted(() => ({
  mode: 'normal' as 'normal' | 'late' | 'never',
  channels: new Set<{ on: ((e: { data: unknown }) => void)[] }>(),
  held: [] as (() => void)[],
  flush() {
    for (const send of this.held.splice(0)) send();
  },
}));

vi.mock('@/lib/account/auth-api', () => ({
  clearCollectionSync: vi.fn(),
  pullSync: async (since: number) => {
    if (server.down) throw new Error('network');
    const rows = [...server.rows.values()]
      .filter((r) => r.rev > since)
      .sort((a, b) => a.rev - b.rev)
      .map((r) => ({ ...structuredClone(r), deletedAt: r.data === null ? 1 : null }));
    await server.gate;
    const first = server.second !== null && server.pages++ === 0;
    if (!first) await server.second;
    return { rows, hasMore: first, cursor: rows.at(-1)?.rev ?? since };
  },
  pushSync: async ({ upserts, deletions }: { upserts: Op[]; deletions: Op[] }) => {
    if (server.down) throw new Error('network');
    const applied: unknown[] = [];
    const conflicts: unknown[] = [];
    for (const [op, gone] of [
      ...upserts.map((u) => [u, false] as const),
      ...deletions.map((d) => [d, true] as const),
    ]) {
      const prior = server.rows.get(`${op.kind}:${op.id}`);
      // The server's optimistic-concurrency check for decks.
      if (!gone && op.kind === 'deck' && op.clientRev && prior && prior.rev !== op.clientRev) {
        conflicts.push({ kind: op.kind, id: op.id, serverRev: prior.rev, serverData: prior.data });
        continue;
      }
      const data = gone ? null : structuredClone(op.data);
      server.rows.set(`${op.kind}:${op.id}`, { kind: op.kind, id: op.id, data, rev: ++server.rev });
      applied.push({ kind: op.kind, id: op.id, rev: server.rev, deletedAt: gone ? 1 : null });
    }
    return { applied, conflicts, cursor: server.rev };
  },
}));
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

vi.mock('@/lib/api/combos', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/combos')>()),
  fetchOracleIds: async (ids: string[]) => Object.fromEntries(ids.map((i) => [i, `o-${i}`])),
}));

class FakeChannel {
  on: ((e: { data: unknown }) => void)[] = [];
  constructor() {
    bus.channels.add(this);
  }
  addEventListener(_type: string, fn: (e: { data: unknown }) => void) {
    this.on.push(fn);
  }
  removeEventListener() {}
  postMessage(data: unknown) {
    for (const other of bus.channels) {
      if (other === this || bus.mode === 'never') continue;
      const send = () => other.on.forEach((fn) => fn({ data: structuredClone(data) }));
      if (bus.mode === 'late') bus.held.push(send);
      else setTimeout(send, 0);
    }
  }
  close() {
    bus.channels.delete(this);
  }
}

const KINDS = ['card', 'import', 'list', 'binder', 'deck', 'cube'] as const;
type Kind = (typeof KINDS)[number];
type Row = { id?: string; copyId?: string; name?: string };
const idOf = (r: Row) => (r.copyId ?? r.id)!;

const make = (kind: Kind, id: string) => ({
  ...(kind === 'card' ? { copyId: id, scryfallId: `sf-${id}`, importId: '' } : { id }),
  name: id,
  cards: [],
  sideboard: [],
});

/** A tab: fresh modules over the same IndexedDB and localStorage. */
async function openTab() {
  vi.resetModules();
  const sync = await import('./');
  const estore = await import('./entity-store');
  const queue = await import('./mutation-queue');
  const { useCollectionStore } = await import('@/store/collection');
  const { useDecksStore } = await import('@/store/decks');
  const { useCubeStore } = await import('@/store/cube');
  const { setApplyingServer } = await import('./applying-server');
  /** The tab's own edit, as its store holds it afterwards. */
  const hold = (kind: Kind, next: Row[]) => {
    const rowsNow = next as never;
    // Guarded so the store's subscriber stays out: it resolves `@/lib/sync`
    // to whichever tab opened last, so `save` calls this tab's own persist.
    setApplyingServer(true);
    try {
      if (kind === 'deck') useDecksStore.setState({ decks: rowsNow });
      else if (kind === 'cube') useCubeStore.setState({ saved: rowsNow });
      else {
        const field = { card: 'cards', import: 'importHistory', list: 'lists', binder: 'binders' };
        useCollectionStore.setState({ [field[kind]]: rowsNow });
      }
    } finally {
      setApplyingServer(false);
    }
  };
  const rows = (kind: Kind): Row[] => {
    const c = useCollectionStore.getState();
    return {
      card: c.cards,
      import: c.importHistory,
      list: c.lists,
      binder: c.binders,
      deck: useDecksStore.getState().decks,
      cube: useCubeStore.getState().saved,
    }[kind] as Row[];
  };
  const held = await import('./held-rows');
  const { useConflictsStore } = await import('@/store/conflicts');
  const settle = async (turns = 6, ms = 10) => {
    for (let i = 0; i < turns; i++) {
      await new Promise((r) => setTimeout(r, ms));
      await sync.writeThroughSettled();
    }
  };
  const persistFn = (kind: Kind) =>
    ({
      card: (r: Row[]) => sync.persistCardsState(r as never),
      import: sync.persistImportsState,
      list: sync.persistListsState,
      binder: sync.persistBindersState,
      deck: sync.persistDecksState,
      cube: sync.persistCubesState,
    })[kind] as (r: Row[]) => Promise<void>;
  /** The tab's edit: its store takes it and its save runs. */
  const write = async (kind: Kind, next: Row[]) => {
    hold(kind, next);
    await persistFn(kind)(next);
  };
  /** A write nobody made by hand, the way the stores mark one. */
  const derive = async (kind: Kind, id: string, value: string) => {
    const before = rows(kind);
    const next = before.map((r) => (idOf(r) === id ? { ...r, derived: value } : r));
    held.carryDerived(kind, before, next);
    await write(kind, next);
  };
  const save = async (kind: Kind, next: Row[]) => {
    await write(kind, next);
    await settle();
  };
  const rename = (kind: Kind, id: string, name: string) =>
    save(
      kind,
      rows(kind).map((r) => (idOf(r) === id ? { ...r, name } : r))
    );
  const drop = (kind: Kind, id: string) =>
    save(
      kind,
      rows(kind).filter((r) => idOf(r) !== id)
    );
  const conflicts = () => useConflictsStore.getState().queue.map((c) => c.id);
  return { sync, estore, queue, rows, save, rename, drop, write, derive, settle, conflicts };
}
type Tab = Awaited<ReturnType<typeof openTab>>;

beforeEach(async () => {
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  bus.mode = 'normal';
  bus.channels.clear();
  bus.held.length = 0;
  localStorage.clear();
  const { wipeAll } = await import('./entity-store');
  const { clear } = await import('./mutation-queue');
  await wipeAll();
  await clear();
  server.rows.clear();
  server.rev = 0;
  server.down = false;
  server.gate = null;
  server.second = null;
  server.pages = 0;
});

/*
 * Only the newest tab may listen. A driver's dynamic imports of the stores
 * resolve to the newest module registry, so an older tab that rehydrated would
 * write into the newest tab's stores and make it look fresh (or save through
 * it). Older tabs are made deaf; they can still post to the newest one.
 */
async function twoTabs(kind: Kind, boot: (t: Tab) => Promise<unknown>) {
  return tabsWith({ [kind]: [make(kind, 'x'), make(kind, 'y')] }, boot);
}
async function tabsWith(data: Partial<Record<Kind, object[]>>, boot: (t: Tab) => Promise<unknown>) {
  const seed = await openTab();
  await boot(seed);
  for (const [kind, rows] of Object.entries(data)) await seed.save(kind as Kind, rows as Row[]);
  bus.channels.clear();
  const a = await openTab();
  await boot(a);
  await a.settle();
  bus.channels.clear();
  const b = await openTab();
  await boot(b);
  await b.settle();
  return { a, b };
}
const signedIn = (t: Tab) => t.sync.startSync('u1');
const guest = (t: Tab) => {
  t.sync._setAutoPushEnabledForTests(false);
  return t.sync.hydrateLocal();
};
const serverName = (kind: Kind, id: string) =>
  (server.rows.get(`${kind}:${id}`)?.data as Row | null)?.name ?? null;
const idbName = async (tab: Tab, kind: Kind, id: string) =>
  ((await tab.estore.getById(kind, id))?.data as Row | null | undefined)?.name ?? null;

describe.each(KINDS)('%s', (kind) => {
  it('control: B that has heard holds A’s edit in its own store', async () => {
    const { a, b } = await twoTabs(kind, signedIn);
    await a.rename(kind, 'x', 'A edit');
    await b.settle();
    expect(b.rows(kind).find((r) => idOf(r) === 'x')?.name).toBe('A edit');
  });

  describe.each(['normal', 'late', 'never'] as const)('signed in, nudge %s', (mode) => {
    it('edit: B saving another row keeps A’s edit', async () => {
      const { a, b } = await twoTabs(kind, signedIn);
      bus.mode = mode;
      await a.rename(kind, 'x', 'A edit');
      await b.settle();
      await b.rename(kind, 'y', 'B edit');
      bus.flush();
      await b.settle();
      expect(serverName(kind, 'x')).toBe('A edit');
      expect(serverName(kind, 'y')).toBe('B edit');
    });

    it('delete: B saving another row does not bring it back', async () => {
      const { a, b } = await twoTabs(kind, signedIn);
      bus.mode = mode;
      await a.drop(kind, 'x');
      await b.settle();
      await b.rename(kind, 'y', 'B edit');
      bus.flush();
      await b.settle();
      expect(serverName(kind, 'x')).toBeNull();
    });
  });

  it('signed in, A could not send: B keeps A’s unsent edit (nudge normal)', async () => {
    const { a, b } = await twoTabs(kind, signedIn);
    server.down = true;
    await a.rename(kind, 'x', 'A edit');
    await b.settle();
    await b.rename(kind, 'y', 'B edit');
    expect(await idbName(b, kind, 'x')).toBe('A edit');
  });

  it('signed out, edit: B saving another row keeps A’s edit', async () => {
    const { a, b } = await twoTabs(kind, guest);
    bus.mode = 'never'; // the save must be safe even if B is never told
    await a.rename(kind, 'x', 'A edit');
    await b.rename(kind, 'y', 'B edit');
    expect(await idbName(b, kind, 'x')).toBe('A edit');
  });

  it('signed out, delete: B saving another row does not bring it back', async () => {
    const { a, b } = await twoTabs(kind, guest);
    bus.mode = 'never'; // the save must be safe even if B is never told
    await a.drop(kind, 'x');
    await b.rename(kind, 'y', 'B edit');
    expect(await idbName(b, kind, 'x')).toBeNull();
  });

  const nameIn = (t: Tab, id: string) => t.rows(kind).find((r) => idOf(r) === id)?.name ?? null;

  it('signed out: the other tab re-reads after a save', async () => {
    const { a, b } = await twoTabs(kind, guest);
    await a.rename(kind, 'x', 'A edit');
    await a.drop(kind, 'y');
    await b.settle();
    expect([nameIn(b, 'x'), nameIn(b, 'y')]).toEqual(['A edit', null]);
  });

  it('signed in: the other tab re-reads a save the server never got', async () => {
    const { a, b } = await twoTabs(kind, signedIn);
    server.down = true;
    await a.rename(kind, 'x', 'A edit');
    await b.settle();
    expect(nameIn(b, 'x')).toBe('A edit');
  });

  it('a nudge that arrives during a pull is not dropped', async () => {
    const { a, b } = await twoTabs(kind, signedIn);
    let release = () => {};
    server.gate = new Promise<void>((done) => (release = done));
    const pulling = b.sync.refreshNow(); // its response is read now, before A's write
    await b.settle();
    await a.rename(kind, 'x', 'A edit');
    await b.settle();
    server.gate = null;
    release();
    await pulling;
    await b.settle();
    expect(nameIn(b, 'x')).toBe('A edit');
  });

  it('different fields edited in both tabs, B never heard: both are kept', async () => {
    const { a, b } = await twoTabs(kind, signedIn);
    bus.mode = 'never';
    const edit = (tab: Tab, patch: object) =>
      tab.save(
        kind,
        tab.rows(kind).map((r) => (idOf(r) === 'x' ? { ...r, ...patch } : r))
      );
    await edit(a, { name: 'A edit' });
    await edit(b, { shade: 'B edit' });
    const stored = (server.rows.get(`${kind}:x`)!.data ?? {}) as Record<string, unknown>;
    // A deck has no field merge: the clash is the server's conflict.
    if (kind === 'deck') expect(b.conflicts()).toHaveLength(1);
    else expect(stored).toMatchObject({ name: 'A edit', shade: 'B edit' });
  });

  it('edit against delete: the edited row wins and comes back', async () => {
    const { a, b } = await twoTabs(kind, signedIn);
    bus.mode = 'never';
    await a.drop(kind, 'x');
    await b.rename(kind, 'x', 'B edit');
    // Losing someone's edit is worse than one extra row.
    expect(serverName(kind, 'x')).toBe('B edit');
  });

  it('same row edited in both tabs, B never heard', async () => {
    const { a, b } = await twoTabs(kind, signedIn);
    bus.mode = 'never';
    await a.rename(kind, 'x', 'A edit');
    await b.rename(kind, 'x', 'B edit');
    if (kind === 'deck') {
      // Decks carry the rev the edit was made on: the server keeps A's and
      // B gets the conflict panel.
      expect(serverName(kind, 'x')).toBe('A edit');
      expect(b.conflicts()).toContain('x');
    } else {
      // Every other kind is last write wins, per row, as between devices.
      expect(serverName(kind, 'x')).toBe('B edit');
    }
  });

  it('same row edited in both tabs, signed out', async () => {
    const { a, b } = await twoTabs(kind, guest);
    bus.mode = 'never'; // the save must be safe even if B is never told
    await a.rename(kind, 'x', 'A edit');
    await b.rename(kind, 'x', 'B edit');
    // No server to hold a rev: last write wins, decks included.
    expect(await idbName(b, kind, 'x')).toBe('B edit');
  });

  it('Undo after a delete writes the row back, even before the delete lands', async () => {
    const { b } = await twoTabs(kind, signedIn);
    const before = b.rows(kind);
    const gone = b.write(
      kind,
      before.filter((r) => idOf(r) !== 'x')
    );
    const back = b.write(kind, before);
    await Promise.all([gone, back]);
    await b.settle();
    expect(serverName(kind, 'x')).toBe('x');
    expect(await idbName(b, kind, 'x')).toBe('x');
  });

  it('Undo of an edit, before the edit lands, ends on the old value', async () => {
    const { b } = await twoTabs(kind, signedIn);
    const before = b.rows(kind);
    const edit = b.write(
      kind,
      before.map((r) => (idOf(r) === 'x' ? { ...r, name: 'B edit' } : r))
    );
    const undo = b.write(kind, before);
    await Promise.all([edit, undo]);
    await b.settle();
    expect(serverName(kind, 'x')).toBe('x');
  });

  it('a derived write is saved while the shared row is the one it came from', async () => {
    const { b } = await twoTabs(kind, signedIn);
    await b.derive(kind, 'x', 'worked out');
    await b.settle();
    expect(server.rows.get(`${kind}:x`)?.data).toMatchObject({ name: 'x', derived: 'worked out' });
  });

  it('a derived write on a row another tab changed is dropped', async () => {
    const { a, b } = await twoTabs(kind, signedIn);
    bus.mode = 'never';
    await a.rename(kind, 'x', 'A edit');
    await b.derive(kind, 'x', 'worked out');
    await b.rename(kind, 'y', 'B edit');
    expect(serverName(kind, 'x')).toBe('A edit');
    expect(b.conflicts()).toEqual([]);
  });

  it('a derived write on a row another tab deleted does not bring it back', async () => {
    const { a, b } = await twoTabs(kind, signedIn);
    bus.mode = 'never';
    await a.drop(kind, 'x');
    await b.derive(kind, 'x', 'worked out');
    expect(serverName(kind, 'x')).toBeNull();
  });

  it('a save that failed to reach IndexedDB is made again', async () => {
    const { b } = await twoTabs(kind, signedIn);
    const put = vi.spyOn(b.estore, 'rewriteMany').mockRejectedValueOnce(new Error('quota'));
    await expect(
      b.write(
        kind,
        b.rows(kind).map((r) => (idOf(r) === 'x' ? { ...r, name: 'B edit' } : r))
      )
    ).rejects.toThrow('quota');
    put.mockRestore();
    await b.save(kind, b.rows(kind));
    expect(serverName(kind, 'x')).toBe('B edit');
  });
});

// ── The real derived writers ────────────────────────────────────────────────

const slot = (copyId: string | null) => ({
  slotId: 's',
  card: { name: 'Opt', color_identity: [] },
  allocatedCopyId: copyId,
});
const deck = (id: string, copyId: string | null) => ({
  ...make('deck', id),
  color: '#000000',
  format: 'commander',
  commander: null,
  partnerCommander: null,
  cards: [slot(copyId)],
  considering: [],
});
const cube = (id: string, copyId: string) => ({
  id,
  name: id,
  isPhysical: true,
  picks: [{ slotId: 's', card: { name: 'Opt' }, allocatedCopyId: copyId, printingFinishKey: null }],
});
const art = 'https://cards.scryfall.io/normal/front/a/a/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg';
const card = (id: string) => ({
  ...make('card', id),
  name: id,
  importId: 'imp',
  finish: 'nonfoil',
  imageNormal: art,
});

/** B runs the writer in the app; A's change to the row it re-makes must stand. */
describe('derived writers in a tab that has not heard', () => {
  async function stale(data: Partial<Record<Kind, object[]>>, kind: Kind, id: string) {
    const tabs = await tabsWith(data, signedIn);
    bus.mode = 'never';
    await tabs.a.rename(kind, id, 'A edit');
    return tabs;
  }
  const serverRow = (kind: Kind, id: string) =>
    server.rows.get(`${kind}:${id}`)!.data as Record<string, never>;

  const copies = ['c1', 'c2', 'c3', 'c4'].map((id) => ({ ...card(id), name: 'Opt' }));

  it('allocation re-matching: saved for an untouched deck and cube, dropped for A’s', async () => {
    const { b } = await stale(
      {
        card: copies,
        deck: [deck('x', 'c1'), deck('y', 'c2')],
        cube: [cube('k', 'c3'), cube('l', 'c4')],
      },
      'deck',
      'x'
    );
    const { remapAllAllocations } = await import('@/lib/cube/remap-cube-allocations');
    remapAllAllocations([]); // B's collection lost every copy
    await b.settle();
    expect(serverRow('deck', 'x')).toMatchObject({
      name: 'A edit',
      cards: [{ allocatedCopyId: 'c1' }],
    });
    expect(serverRow('deck', 'y')).toMatchObject({ cards: [{ allocatedCopyId: null }] });
    for (const id of ['k', 'l']) {
      expect(serverRow('cube', id)).toMatchObject({ picks: [{ allocatedCopyId: null }] });
    }
  });

  it('cube re-matching on a cube A renamed', async () => {
    const { b } = await stale({ card: copies, cube: [cube('k', 'c1')] }, 'cube', 'k');
    const { remapAllAllocations } = await import('@/lib/cube/remap-cube-allocations');
    remapAllAllocations([]);
    await b.settle();
    expect(serverRow('cube', 'k')).toMatchObject({
      name: 'A edit',
      picks: [{ allocatedCopyId: 'c1' }],
    });
  });

  it('deck double-claim heal', async () => {
    const { b } = await stale(
      { card: copies, deck: [deck('x', null), deck('y', 'c1')] },
      'deck',
      'y'
    );
    const { useDecksStore } = await import('@/store/decks');
    // B's own edit claims the copy A's renamed deck holds.
    useDecksStore.setState({
      decks: useDecksStore
        .getState()
        .decks.map((d) => (d.id === 'x' ? ({ ...d, cards: [slot('c1')] } as never) : d)),
    });
    await b.settle();
    expect(serverRow('deck', 'x')).toMatchObject({ cards: [{ allocatedCopyId: 'c1' }] });
    expect(serverRow('deck', 'y')).toMatchObject({
      name: 'A edit',
      cards: [{ allocatedCopyId: 'c1' }],
    });
  });

  it('cube double-claim heal', async () => {
    const { b } = await stale(
      { card: copies, deck: [deck('x', null)], cube: [cube('k', 'c1')] },
      'cube',
      'k'
    );
    const { installCubeClaimHeal } = await import('@/lib/cube/remap-cube-allocations');
    installCubeClaimHeal();
    const { useDecksStore } = await import('@/store/decks');
    useDecksStore.setState({
      decks: useDecksStore.getState().decks.map((d) => ({ ...d, cards: [slot('c1')] }) as never),
    });
    await b.settle();
    expect(serverRow('cube', 'k')).toMatchObject({
      name: 'A edit',
      picks: [{ allocatedCopyId: 'c1' }],
    });
  });

  it('binder pins re-resolved after a collection delete', async () => {
    const binder = (id: string) => ({
      id,
      name: id,
      position: 0,
      pinnedCopyIds: ['c1'],
    });
    const imports = ['imp', 'kept'].map((id) => ({ id, name: id }));
    const { b } = await stale(
      {
        card: [card('c1'), { ...card('c2'), importId: 'kept' }],
        import: imports,
        binder: [binder('x'), binder('y')],
      },
      'binder',
      'x'
    );
    const { useCollectionStore } = await import('@/store/collection');
    await useCollectionStore.getState().deleteImports(['imp']);
    await b.settle();
    expect(useCollectionStore.getState().binders[0].pinnedCopyIds).toEqual([]);
    expect(serverRow('binder', 'x')).toMatchObject({ name: 'A edit', pinnedCopyIds: ['c1'] });
    expect(serverRow('binder', 'y')).toMatchObject({ pinnedCopyIds: [] });
  });

  it('deck analysis: rides along on the next save, unless A changed the deck', async () => {
    const { b } = await stale({ deck: [deck('x', null), deck('y', null)] }, 'deck', 'x');
    const { setApplyingAnalysis } = await import('@/lib/sync/applying-analysis');
    const { useDecksStore } = await import('@/store/decks');
    setApplyingAnalysis(true);
    for (const id of ['x', 'y']) {
      useDecksStore.getState().updateDeck(id, { edhrecNumDecks: 7 } as never, true);
    }
    setApplyingAnalysis(false);
    // Not awaited: the mutator's promise is the legacy store's own.
    void useDecksStore.getState().updateDeck('y', { name: 'B edit' });
    await b.settle();
    expect(serverRow('deck', 'x')).toMatchObject({ name: 'A edit' });
    expect(serverRow('deck', 'x')).not.toHaveProperty('edhrecNumDecks');
    expect(serverRow('deck', 'y')).toMatchObject({ name: 'B edit', edhrecNumDecks: 7 });
    // Analysis taken for an edit would reach A's row as a conflict.
    const { useConflictsStore } = await import('@/store/conflicts');
    expect(useConflictsStore.getState().queue).toEqual([]);
  });

  it('oracle id backfill', async () => {
    const { b } = await stale({ card: [card('x'), card('y')] }, 'card', 'x');
    const { backfillOracleIds } = await import('./oracle-backfill');
    await backfillOracleIds();
    await b.rename('card', 'y', 'B edit');
    expect(serverRow('card', 'x')).toMatchObject({ name: 'A edit' });
    expect(serverRow('card', 'y')).toMatchObject({ name: 'B edit', oracleId: 'o-sf-y' });
  });

  it.each([
    ['a price refresh', { purchasePrice: 5, pricedAt: 1 }],
    ['a fresher image stamp', { imageNormal: `${art}?999` }],
  ])('%s is not an edit', async (_what, patch) => {
    const { b } = await stale({ card: [card('x'), card('y')] }, 'card', 'x');
    const { setImageVersions } = await import('@/lib/cards/card-image-versions');
    setImageVersions({ 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa': '999' });
    const rows = b.rows('card').map((row) => ({ ...row, ...patch }));
    await b.save(
      'card',
      rows.map((row) => (idOf(row) === 'y' ? { ...row, name: 'B edit' } : row))
    );
    expect(serverRow('card', 'x')).toMatchObject({ name: 'A edit' });
    expect(serverRow('card', 'y')).toMatchObject({ name: 'B edit' });
  });
});

// ── Random histories ────────────────────────────────────────────────────────

/** mulberry32: the same history every run. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const stable = (v: unknown) =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x
  );

/**
 * A stays stale for the whole history; B hears nudges, pulls, and has pulls
 * left open across other writes. Both edit, delete, add, Undo and make derived
 * writes. The truth is the last write a person made to each row, except a deck
 * edit made on a copy the server has moved past, which it refuses. After every
 * step the server holds exactly the truth.
 */
async function history(kind: Kind, seed: number, steps: number) {
  const next = rng(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const { a, b } = await twoTabs(kind, signedIn);
  // A never re-reads IndexedDB, not even for a conflict.
  void a.sync.withSuspendedHydration(() => pending());
  bus.mode = pick(['normal', 'late', 'never'] as const);
  const truth = new Map<string, string | null>([
    ['x', 'x'],
    ['y', 'y'],
  ]);
  const undo = { a: [] as [string, Row | null][], b: [] as [string, Row | null][] };
  const trail: string[] = [];
  let release = () => {};
  let pulling: Promise<void> | null = null;
  let added = 0;

  const person = async (who: 'a' | 'b', id: string, row: Row | null, record = true) => {
    const tab = who === 'a' ? a : b;
    const mine = tab.rows(kind).find((r) => idOf(r) === id) ?? null;
    // Putting back what the tab already shows changes nothing.
    if ((mine?.name ?? null) === (row?.name ?? null)) return;
    const theirs = server.rows.get(`${kind}:${id}`)?.data ?? null;
    const refused =
      kind === 'deck' && !!row && !!mine && !!theirs && stable(mine) !== stable(theirs);
    if (record) undo[who].push([id, mine]);
    const rest = tab.rows(kind);
    await tab.write(
      kind,
      row
        ? mine
          ? rest.map((r) => (idOf(r) === id ? row : r))
          : [...rest, row]
        : rest.filter((r) => idOf(r) !== id)
    );
    await tab.settle(1, 1);
    if (!refused) truth.set(id, row?.name ?? null);
  };

  for (let step = 0; step < steps; step++) {
    const who = pick(['a', 'b'] as const);
    const tab = who === 'a' ? a : b;
    const mine = tab.rows(kind);
    const op = pick(['edit', 'edit', 'edit', 'delete', 'add', 'undo', 'derive', 'pull', 'gate']);
    const target = mine.length > 0 ? pick(mine) : null;
    trail.push(`${step}:${who}:${op}:${target ? idOf(target) : ''}`);
    if (op === 'edit' && target) {
      await person(who, idOf(target), { ...target, name: `${who}${step}` });
    } else if (op === 'delete' && target) {
      await person(who, idOf(target), null);
    } else if (op === 'add') {
      const id = `${who}-new${added++}`;
      await person(who, id, make(kind, id) as Row);
    } else if (op === 'undo') {
      const last = undo[who].pop();
      if (last) await person(who, last[0], last[1], false);
    } else if (op === 'derive' && target) {
      await tab.derive(kind, idOf(target), `d${step}`);
      await tab.settle(1, 1);
    } else if (op === 'pull' && !pulling) {
      bus.flush();
      await b.sync.refreshNow();
      await b.settle(2, 1);
    } else if (op === 'gate') {
      if (pulling) {
        release();
        await pulling;
        pulling = null;
        server.gate = null;
        // The response just applied may predate a write: the next pull heals.
        await b.sync.refreshNow();
      } else {
        server.gate = new Promise<void>((done) => (release = done));
        pulling = b.sync.refreshNow();
      }
      await b.settle(2, 1);
    }
    const wrong = [...truth].filter(([id, name]) => serverName(kind, id) !== name);
    expect(
      wrong.map(([id, name]) => `${id}: server ${serverName(kind, id)}, truth ${name}`),
      `${kind} seed ${seed}: ${trail.join(' ')}`
    ).toEqual([]);
  }
  release();
  server.gate = null;
  await pulling;
}

describe('random two-tab histories', () => {
  const seeds = Array.from({ length: Number(process.env.STALE_SEEDS ?? 25) }, (_, i) => i + 1);
  it.each(['card', 'list', 'deck', 'cube'] as const)(
    '%s: no history loses or revives a row',
    async (kind) => {
      for (const seed of seeds) {
        server.rows.clear();
        // `server.rev` runs on: a server never reissues a rev, and an earlier
        // seed's tabs are still alive.
        server.gate = null;
        localStorage.clear();
        const { wipeAll } = await import('./entity-store');
        await wipeAll();
        bus.channels.clear();
        bus.held.length = 0;
        bus.mode = 'normal';
        await history(kind, seed, 24);
      }
    },
    240_000
  );
});

describe.each(KINDS)('%s: an edit made as the page carrying its row lands', (kind) => {
  /** Another device writes x; this tab edits it while that page is landing. */
  async function race(theirs: object | null) {
    const tab = await openTab();
    await signedIn(tab);
    await tab.save(kind, [make(kind, 'x'), make(kind, 'y')]);
    server.rows.set(`${kind}:x`, { kind, id: 'x', data: theirs, rev: ++server.rev });
    const held = await import('./held-rows');
    let release = () => {};
    server.second = new Promise<void>((done) => (release = done));
    // The save is made, and reads IndexedDB only after the page has landed.
    const done = await held.takeSaveTurn(kind);
    const saving = tab.rename(kind, 'x', 'Mine');
    const pulling = tab.sync.refreshNow();
    await new Promise((r) => setTimeout(r, 100));
    done();
    await new Promise((r) => setTimeout(r, 100));
    release();
    await Promise.all([saving, pulling]);
    await tab.settle();
    return tab;
  }

  it('renamed elsewhere', async () => {
    const tab = await race({ ...make(kind, 'x'), name: 'Theirs' });
    if (kind === 'deck') {
      expect(tab.conflicts()).toHaveLength(1);
      expect(serverName(kind, 'x')).toBe('Theirs');
    } else expect(serverName(kind, 'x')).toBe('Mine');
  });

  it('deleted elsewhere', async () => {
    await race(null);
    expect(serverName(kind, 'x')).toBe('Mine');
  });
});
