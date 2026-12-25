// @vitest-environment happy-dom
/**
 * Undo of clear collection, delete import and Replace on import put the whole
 * old collection back, so everything added or changed in between was deleted,
 * on every device. These run the real store and sync against the fake server.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card, openTab, put, remove, resetFake, server, type Tab } from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

// The "restored as private" notice asks the publications API; not under test.
vi.mock('@/lib/social/restored-visibility', () => ({ noticeRestoredPrivate: async () => {} }));

type Copy = ReturnType<typeof card> & { notes?: string };

let tab: Tab;
/** The Undo of each toast that offered one, oldest first. */
let undos: Array<() => void> = [];
let signedIn = true;

async function open(): Promise<void> {
  tab = await openTab();
  const { toast } = await import('@/store/toasts');
  vi.spyOn(toast, 'show').mockImplementation(((t: {
    actionLabel?: string;
    onAction?: () => void;
  }) => {
    if (t.actionLabel === 'Undo') undos.push(t.onAction!);
    return '';
  }) as never);
  // An account with something in it, so the pull cursor moves off 0: a pull
  // from 0 is a fresh fetch and carries no tombstones.
  put('game', 'seed', { id: 'seed' });
  if (signedIn) await tab.sync.startSync('u1');
  else {
    await tab.sync.hydrateLocal();
    tab.sync._setAutoPushEnabledForTests(false);
  }
  await tab.settle();
}

beforeEach(async () => {
  await resetFake();
  server.pageSize = 10_000;
  undos = [];
  signedIn = true;
});
afterEach(() => vi.restoreAllMocks());

const col = () => tab.useCollectionStore.getState();
const cards = () => col().cards as unknown as Copy[];
const note = (id: string) => cards().find((c) => c.copyId === id)?.notes;

async function importCopies(list: Copy[], mode: 'replace' | 'merge', name = 'f.csv') {
  const id = await col().importCards(
    {
      cards: list,
      scryfallHits: list.length,
      scryfallMisses: 0,
      detectedFormat: 'plain',
      unresolvedNames: [],
      fetchErrors: [],
    } as never,
    name,
    mode
  );
  await tab.settle();
  return id;
}
const copies = (prefix: string, names: string[]): Copy[] =>
  names.map((n, i) => card(`${prefix}${i}`, n));

async function add(c: Copy) {
  await col().replaceAllCards([...cards(), c] as never);
  await tab.settle();
}
async function write(copyId: string, notes: string) {
  await col().updateCard(copyId, { notes });
  await tab.settle();
}
async function pull() {
  await tab.sync.refreshNow();
  await tab.settle();
}
async function undo(at = undos.length - 1) {
  const [run] = undos.splice(at, 1);
  run();
  await tab.settle();
}

const liveIds = (kind: string) =>
  [...server.rows.values()]
    .filter((r) => r.kind === kind && r.deletedAt == null)
    .map((r) => r.id)
    .sort();

/** Server, device and screen hold exactly these, and every import a card names is listed. */
async function expectCopies(want: string[]) {
  const ids = [...want].sort();
  const device = (await tab.estore.getAllLive('card')).map((r) => r.id).sort();
  expect(
    cards()
      .map((c) => c.copyId)
      .sort(),
    'on screen'
  ).toEqual(ids);
  expect(device, 'on the device').toEqual(ids);
  if (!signedIn) return;
  expect(server.conflicted).toEqual([]);
  expect(liveIds('card'), 'on the server').toEqual(ids);
}

type Kind = 'replace' | 'delete import' | 'clear';

/** Two copies under one import and a list, then the removal. Returns the old import. */
async function removed(kind: Kind): Promise<string> {
  const id = await importCopies(copies('old', ['Sol Ring', 'Opt']), 'replace', 'old.csv');
  col().createList('Wants');
  if (kind === 'delete import') await importCopies(copies('keep', ['Shock']), 'merge', 'keep.csv');
  await tab.settle();
  undos = [];
  if (kind === 'replace') await importCopies(copies('new', ['Sol Ring', 'Bolt']), 'replace');
  else if (kind === 'delete import') await col().deleteImports([id]);
  else await col().clearCards();
  await tab.settle();
  return id;
}
const restored = (kind: Kind) =>
  kind === 'delete import' ? ['old0', 'old1', 'keep0'] : ['old0', 'old1'];

describe.each([
  ['signed in', true],
  ['signed out', false],
])('Undo keeps what is newer, %s', (_name, account) => {
  beforeEach(async () => {
    signedIn = account;
    await open();
  });

  describe.each<Kind>(['replace', 'delete import', 'clear'])('%s', (kind) => {
    it('brings back exactly what was removed', async () => {
      await removed(kind);
      await undo();
      await expectCopies(restored(kind));
      expect(col().lists.map((l) => l.name)).toEqual(['Wants']);
    });

    it('keeps a card added since', async () => {
      await removed(kind);
      await add(card('later', 'Sol Ring'));
      await undo();
      await expectCopies([...restored(kind), 'later']);
    });

    it('keeps a note written since', async () => {
      await removed(kind);
      await add(card('later', 'Opt'));
      await write('later', 'signed');
      await undo();
      expect(note('later')).toBe('signed');
      await expectCopies([...restored(kind), 'later']);
    });

    it('keeps an import made since', async () => {
      await removed(kind);
      await importCopies(copies('more', ['Opt', 'Bolt']), 'merge', 'more.csv');
      await undo();
      await expectCopies([...restored(kind), 'more0', 'more1']);
      expect(col().importHistory.map((h) => h.name)).toContain('more.csv');
      if (kind !== 'delete import') expect(col().fileName).toBe('more.csv');
    });

    it('keeps a list made or edited since', async () => {
      await removed(kind);
      const made = col().createList('Later');
      await tab.settle();
      col().renameList(made, 'Renamed');
      await tab.settle();
      await undo();
      expect(
        col()
          .lists.map((l) => l.name)
          .sort()
      ).toEqual(['Renamed', 'Wants']);
    });
  });

  it('takes a Replace out, but not a copy written on since', async () => {
    await removed('replace');
    const added = col().importHistory[0].id;
    await write('new1', 'foil bend');
    await undo();
    await expectCopies(['old0', 'old1', 'new1']);
    expect(note('new1')).toBe('foil bend');
    // Its import stays listed: deleting the row would delete the copy.
    expect(col().importHistory.map((h) => h.id)).toContain(added);
  });

  it('keeps a copy moved to another import', async () => {
    await removed('replace');
    await importCopies(copies('more', ['Shock']), 'merge');
    const to = col().importHistory.at(-1)!.id;
    await col().updateCard('new1', { importId: to });
    await tab.settle();
    await undo();
    await expectCopies(['old0', 'old1', 'new1', 'more0']);
  });

  it('gives the file name and stats back only if nothing changed them', async () => {
    await removed('replace');
    await undo();
    expect(col().fileName).toBe('old.csv');
    expect(col().scryfallHits).toBe(2);
    expect(col().importHistory.map((h) => h.name)).toEqual(['old.csv']);
  });

  it.each([
    ['newest first', [1, 0]],
    ['oldest first', [0, 0]],
  ])('two imports deleted, undone %s', async (_order, order) => {
    const a = await importCopies(copies('a', ['Opt']), 'replace');
    const b = await importCopies(copies('b', ['Opt']), 'merge');
    await importCopies(copies('c', ['Opt']), 'merge');
    undos = [];
    await col().deleteImports([a]);
    await tab.settle();
    await col().deleteImports([b]);
    await tab.settle();
    for (const at of order) await undo(at);
    await expectCopies(['a0', 'b0', 'c0']);
  });

  it('a Replace undone before the clear that followed it', async () => {
    await removed('replace');
    await col().clearCards();
    await tab.settle();
    await undo(0);
    await expectCopies(['old0', 'old1']);
    await undo(0);
    await expectCopies(['old0', 'old1']);
    expect(col().importHistory.map((h) => h.name)).toEqual(['old.csv']);
  });

  it('two Replaces undone oldest first', async () => {
    await removed('replace');
    await importCopies(copies('third', ['Opt']), 'replace', 'third.csv');
    await undo(0);
    await undo(0);
    await expectCopies(['old0', 'old1']);
    expect(col().fileName).toBe('old.csv');
  });
});

describe('a removal and its Undo made signed out, then signing in', () => {
  it.each<Kind>(['replace', 'delete import', 'clear'])(
    '%s: the account gets it all',
    async (kind) => {
      signedIn = false;
      await open();
      await removed(kind);
      await add(card('later', 'Bolt'));
      await undo();
      signedIn = true;
      tab.sync._setAutoPushEnabledForTests(true);
      await tab.sync.startSync('u1');
      await tab.settle();
      await expectCopies([...restored(kind), 'later']);
      expect(liveIds('list')).toHaveLength(1);
    }
  );
});

describe("another device's changes, pulled before Undo", () => {
  beforeEach(open);

  it.each<Kind>(['replace', 'delete import', 'clear'])('%s: they stay', async (kind) => {
    await removed(kind);
    put('card', 'theirs', card('theirs', 'Opt'), '');
    put('list', 'their-list', { id: 'their-list', name: 'Theirs', entries: [], order: 9 });
    await pull();
    await undo();
    await expectCopies([...restored(kind), 'theirs']);
    expect(
      col()
        .lists.map((l) => l.name)
        .sort()
    ).toEqual(['Theirs', 'Wants']);
  });

  it('keeps their edit of a copy the Replace added', async () => {
    await removed('replace');
    const row = server.rows.get('card:new0')!;
    put('card', 'new0', { ...row.data, notes: 'theirs' }, row.importId);
    await pull();
    await undo();
    await expectCopies(['old0', 'old1', 'new0']);
    expect(note('new0')).toBe('theirs');
  });

  it('does not bring back a kept copy they removed', async () => {
    await removed('delete import');
    remove('card', 'keep0');
    await pull();
    await undo();
    await expectCopies(['old0', 'old1']);
  });
});

/** Random operations, newer edits and Undos, against a map of copy to note. */
describe('against a simple model', () => {
  interface Op {
    removed: Map<string, string>;
    added: Map<string, string>;
    lists: string[];
  }

  async function run(seed: number, account: boolean) {
    signedIn = account;
    await open();
    let state = seed;
    const roll = (n: number) => {
      state = (state * 48271) % 2147483647;
      return state % n;
    };
    const pick = <T>(xs: T[]) => xs[roll(xs.length)];
    const names = ['Sol Ring', 'Opt', 'Bolt'];
    let n = 0;
    const fresh = () => card(`s${seed}-${n++}`, pick(names), roll(3) === 0);
    const file = () => Array.from({ length: 1 + roll(3) }, fresh);

    const model = new Map<string, string>();
    let lists = new Set<string>();
    const pending: Op[] = [];
    const trace: string[] = [];

    const check = async (step: string) => {
      trace.push(step);
      const seen = (xs: Copy[]) => xs.map((c) => `${c.copyId}=${c.notes ?? ''}`).sort();
      const want = [...model].map(([id, text]) => `${id}=${text}`).sort();
      const why = `seed ${seed}: ${trace.join(', ')}`;
      expect(seen(cards()), why).toEqual(want);
      const device = (await tab.estore.getAllLive('card')).map((r) => r.data as Copy);
      expect(seen(device), why).toEqual(want);
      expect(
        col()
          .lists.map((l) => l.name)
          .sort(),
        why
      ).toEqual([...lists].sort());
      const listed = col().importHistory.map((h) => h.id);
      expect(new Set(listed).size, why).toBe(listed.length);
      if (!signedIn) return;
      expect(server.conflicted, why).toEqual([]);
      const live = [...server.rows.values()].filter(
        (r) => r.kind === 'card' && r.deletedAt == null
      );
      expect(seen(live.map((r) => r.data as unknown as Copy)), why).toEqual(want);
    };

    const destroy = (gone: string[], added: Copy[], takesLists: boolean) => {
      const op: Op = {
        removed: new Map(gone.map((id) => [id, model.get(id)!])),
        added: new Map(added.map((c) => [c.copyId, ''])),
        lists: takesLists ? [...lists] : [],
      };
      for (const id of gone) model.delete(id);
      for (const c of added) model.set(c.copyId, '');
      if (takesLists) lists = new Set();
      return op;
    };
    /** Only a removal that offered an Undo can be undone. */
    const offered = (op: Op, before: number) => {
      if (undos.length > before) pending.push(op);
    };

    const actions: Record<string, () => Promise<void>> = {
      async merge() {
        const list = file();
        await importCopies(list, 'merge');
        for (const c of list) model.set(c.copyId, '');
      },
      async replace() {
        const list = file();
        const before = undos.length;
        await importCopies(list, 'replace');
        offered(destroy([...model.keys()], list, false), before);
      },
      async deleteImport() {
        const history = col().importHistory;
        if (history.length === 0) return;
        const { id } = pick(history);
        const gone = cards()
          .filter((c) => c.importId === id)
          .map((c) => c.copyId);
        const wiped = history.length === 1 && gone.length === model.size;
        const before = undos.length;
        await col().deleteImports([id]);
        await tab.settle();
        offered(destroy(gone, [], wiped), before);
      },
      async clear() {
        const before = undos.length;
        await col().clearCards();
        await tab.settle();
        offered(destroy([...model.keys()], [], true), before);
      },
      async add() {
        const c = fresh();
        await add(c);
        model.set(c.copyId, '');
      },
      async write() {
        if (model.size === 0) return;
        const id = pick([...model.keys()]);
        const text = `n${n++}`;
        await write(id, text);
        model.set(id, text);
      },
      async drop() {
        if (model.size === 0) return;
        const id = pick([...model.keys()]);
        await col().replaceAllCards(cards().filter((c) => c.copyId !== id) as never);
        await tab.settle();
        model.delete(id);
      },
      async list() {
        const name = `l${n++}`;
        col().createList(name);
        await tab.settle();
        lists.add(name);
      },
      async theirs() {
        if (!signedIn) return;
        const move = model.size === 0 ? 0 : roll(3);
        if (move === 0) {
          const c = fresh();
          put('card', c.copyId, c, '');
          model.set(c.copyId, '');
        } else {
          const id = pick([...model.keys()]);
          if (move === 1) {
            const row = server.rows.get(`card:${id}`)!;
            const text = `t${n++}`;
            put('card', id, { ...row.data, notes: text }, row.importId);
            model.set(id, text);
          } else {
            remove('card', id);
            model.delete(id);
          }
        }
        await pull();
      },
      async undo() {
        if (pending.length === 0) return;
        const at = roll(pending.length);
        const [op] = pending.splice(at, 1);
        await undo(at);
        for (const [id, text] of op.added) {
          if (model.get(id) === text) model.delete(id);
        }
        for (const [id, text] of op.removed) if (!model.has(id)) model.set(id, text);
        for (const name of op.lists) lists.add(name);
        // A later removal saw what this one had added: that is taken back too.
        for (const later of pending.slice(at)) {
          for (const [id, text] of op.added) {
            if (later.removed.get(id) === text) later.removed.delete(id);
          }
        }
      },
    };
    const weighted = [
      'merge',
      'merge',
      'replace',
      'deleteImport',
      'clear',
      'add',
      'write',
      'drop',
      'list',
      'theirs',
      'undo',
      'undo',
      'undo',
    ];

    await actions.merge();
    for (let i = 0; i < 14; i++) {
      const action = pick(weighted);
      await actions[action]();
      await check(action);
    }
    while (pending.length > 0) {
      await actions.undo();
      await check('undo');
    }
    if (!signedIn) {
      signedIn = true;
      server.pageSize = 10_000;
      tab.sync._setAutoPushEnabledForTests(true);
      await tab.sync.startSync('u1');
      await tab.settle();
      await check('sign in');
    }
  }

  it.each(Array.from({ length: 24 }, (_, i) => i + 1))(
    'signed in, run %i',
    async (seed) => {
      await run(seed * 7919, true);
    },
    30_000
  );
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))(
    'signed out, run %i',
    async (seed) => {
      await run(seed * 104729, false);
    },
    30_000
  );
});
