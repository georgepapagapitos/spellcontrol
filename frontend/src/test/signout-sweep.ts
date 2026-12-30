/**
 * Work started for one account must write nothing once that account is gone.
 *
 * Each writer is started, the account leaves at every point of its run (one
 * event-loop turn and microtask at a time), and someone else signs in: no row
 * of the first account may be on the device, on screen, in the queue or sent.
 * Every row of account A is named `a-…`. A test file mocks
 * `@/lib/account/auth-api` with `authApi` from here, and calls `sweep`.
 */
import { expect, it } from 'vitest';
import { card, deck, openTab, put, putCard, putDeck, server, type Tab } from './fake-sync-server';
import { authApi as fake } from './fake-sync-server';

/** Whose cookie the browser holds. */
// On globalThis: the mock is built afresh for each tab's modules.
const session = ((globalThis as { __cookie?: { user: string } }).__cookie ??= { user: 'A' });

// The server refuses a request whose tab names another account than the cookie's
// (owner-header.ts, backend owner-guard.ts).
async function ownerGuard(): Promise<void> {
  const { settledOwner } = await import('@/lib/sync/settled-owner');
  const named = settledOwner();
  if (named && named !== session.user) {
    throw Object.assign(new Error('owner_mismatch'), { status: 412 });
  }
}
export const authApi = {
  ...fake,
  pushSync: async (body: Parameters<typeof fake.pushSync>[0]) => {
    await ownerGuard();
    return fake.pushSync(body);
  },
  clearCollectionSync: async () => {
    await ownerGuard();
    return fake.clearCollectionSync();
  },
};

/** Everything the server holds for A, one of each kind. */
function seed(): void {
  putCard(card('a-ring', 'Sol Ring'));
  putCard(card('a-opt', 'Opt'));
  put('import', 'a-imp', { id: 'a-imp', name: 'mine', count: 2 });
  put('list', 'a-list', { id: 'a-list', name: 'wants', entries: [] });
  put('binder', 'a-binder', { id: 'a-binder', name: 'trade', filterGroups: [], sorts: [] });
  putDeck(deck('a-deck', [['Sol Ring', 'a-ring']]));
  put('cube', 'a-cube', { id: 'a-cube', name: 'cube', cards: [] });
}

const turn = () => new Promise<void>((r) => setImmediate(r));
async function reach(turns: number, micro: number): Promise<void> {
  for (let i = 0; i < turns; i++) await turn();
  for (let i = 0; i < micro; i++) await null;
}

/** Let what is under way finish, without the fake harness timed waits. */
async function quiet(tab: Tab): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await reach(25, 0);
    await tab.sync.writeThroughSettled();
  }
}

const aIn = (value: unknown) => /"a-[a-z]/.test(JSON.stringify(value));

async function stores(tab: Tab) {
  const { useCubeStore } = await import('@/store/cube');
  const c = tab.useCollectionStore.getState();
  return {
    cards: c.cards,
    imports: c.importHistory,
    lists: c.lists,
    binders: c.binders,
    decks: tab.useDecksStore.getState().decks,
    cubes: useCubeStore.getState().saved,
  };
}

/** Where A's rows still are. Empty is the only right answer. */
async function leftovers(tab: Tab): Promise<string[]> {
  const found: string[] = [];
  const queue = await import('@/lib/sync/mutation-queue');
  for (const kind of tab.estore.ALL_KINDS) {
    const live = await tab.estore.getAllLive(kind);
    if (live.some((r) => r.id.startsWith('a-'))) found.push(`device:${kind}`);
  }
  if (aIn(await queue.peekBatch(5000))) found.push('queue');
  for (const [name, rows] of Object.entries(await stores(tab))) {
    if (aIn(rows)) found.push(`store:${name}`);
  }
  if (aIn(server.pushed)) found.push('sent');
  if (aIn([...server.rows.values()])) found.push('on the other account');
  return found;
}

type Held = Awaited<ReturnType<typeof stores>>;

interface Writer {
  /** Ends signed in as A, or signed out as a guest with work of A's kind. */
  setup?: (tab: Tab) => Promise<unknown>;
  /**
   * The work under test. `held` is what the screen showed: a mutator saves it
   * at once, never after the account has gone.
   */
  start: (tab: Tab, held: Held) => unknown;
  /** A guest's work: it is nobody's until the device is A's. */
  guestWork?: boolean;
}

const signedIn = async (tab: Tab) => {
  await tab.sync.startSync('A');
  await tab.settle();
};
const addBinder = (t: Tab, s: Held, id: string) =>
  t.sync.persistBindersState([...s.binders, { id, name: 'new' } as never]);

const WRITERS: Record<string, Writer> = {
  'the first pull': { start: (t) => t.sync.startSync('A') },
  'a later pull': {
    setup: async (t) => {
      await signedIn(t);
      putCard(card('a-new', 'Ponder'));
      putDeck(deck('a-deck2', []));
    },
    start: (t) => t.sync.refreshNow(),
  },
  'a save and its answer': { setup: signedIn, start: (t, s) => addBinder(t, s, 'a-binder2') },
  'a collection save': {
    setup: signedIn,
    start: (t, s) =>
      t.sync.persistCollectionState({
        cards: [...s.cards.slice(1), card('a-new', 'Ponder')],
        importHistory: [...s.imports, { id: 'a-imp2' }],
        lists: [],
      }),
  },
  'a deck save': {
    setup: signedIn,
    start: (t, s) => t.sync.persistDecksState([...s.decks, deck('a-deck2', []) as never]),
  },
  'a refused deck save': {
    setup: async (t) => {
      await signedIn(t);
      putDeck({ ...deck('a-deck', []), name: 'theirs' });
    },
    start: (t, s) => t.sync.persistDecksState(s.decks.map((d) => ({ ...d, name: 'mine' }))),
  },
  'a single upsert': {
    setup: signedIn,
    start: (t) => t.sync.recordUpsert('binder', 'a-one', { id: 'a-one' }),
  },
  'the drain of queued work at sign-in': {
    guestWork: true,
    setup: async (t) => {
      await t.sync.hydrateLocal();
      await t.sync.recordUpsert('binder', 'a-guest', { id: 'a-guest' });
      await t.sync.recordUpsert('card', 'a-guestcard', card('a-guestcard', 'Opt'));
    },
    start: (t) => t.sync.startSync('A'),
  },
  're-sending unsent rows': {
    setup: async (t) => {
      await signedIn(t);
      server.pushFails = true;
      await addBinder(t, await stores(t), 'a-unsent');
      server.pushFails = false;
    },
    start: (t) => t.sync.refreshNow(),
  },
  'a failed delete being put back': {
    setup: async (t) => {
      await signedIn(t);
      server.pushFails = true;
    },
    start: (t) => t.sync.persistBindersState([]),
  },
  'the screen regaining focus': {
    setup: async (t) => {
      await signedIn(t);
      putCard(card('a-new', 'Ponder'));
    },
    start: () => window.dispatchEvent(new Event('focus')),
  },
  'clearing the collection': {
    setup: signedIn,
    start: (t) => t.useCollectionStore.getState().clearCards(),
  },
  'deleting an import': {
    setup: signedIn,
    start: (t) => t.useCollectionStore.getState().deleteImports(['a-imp']),
  },
  'an import': {
    setup: signedIn,
    start: (t) =>
      t.useCollectionStore.getState().importCards(
        {
          cards: [card('a-imported', 'Ponder') as never],
          scryfallHits: 1,
          scryfallMisses: 0,
          unresolvedNames: [],
          fetchErrors: [],
          detectedFormat: 'plain',
        } as never,
        'a-file',
        'replace'
      ),
  },
  'editing a card': {
    setup: signedIn,
    start: (t) => t.useCollectionStore.getState().updateCard('a-ring', { condition: 'lp' }),
  },
};

/** The toasts' actions, as the person next at the device could press them. */
async function pressEveryToast(): Promise<void> {
  const { useToastsStore } = await import('@/store/toasts');
  for (const t of [...useToastsStore.getState().toasts]) {
    t.onAction?.();
    useToastsStore.getState().dismiss(t.id);
  }
}

/** How the account leaves, and someone else arrives. */
export const signsOut = async (tab: Tab): Promise<void> => {
  await tab.sync.stopSyncAndWipeLocal();
  becomeB();
  await quiet(tab);
  await tab.sync.startSync('B');
};

/** The same, with the things that wake sync arriving while the device is wiped. */
export const signsOutAsTheTabWakes = async (tab: Tab): Promise<void> => {
  const wiping = tab.sync.stopSyncAndWipeLocal();
  for (let i = 0; i < 6; i++) {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    void tab.sync.refreshNow();
    await reach(1, 0);
  }
  await wiping;
  becomeB();
  await quiet(tab);
  await tab.sync.startSync('B');
};

export const isSwitched = async (tab: Tab): Promise<void> => {
  becomeB();
  await tab.sync.startSync('B');
};

/** The server ended the session: the rows are held back until someone signs in. */
export const expires = async (tab: Tab): Promise<void> => {
  await tab.sync.hydrateLocal();
  becomeB();
  await tab.sync.startSync('B');
};

function becomeB(): void {
  session.user = 'B';
  server.rows.clear();
  server.pushed.length = 0;
  server.pushFails = false;
}

/** Event-loop turns after which every writer here has finished. */
const TURNS = 60;

/** One test per writer: nothing of account A is left, wherever `leave` lands. */
export function sweep(leave: (tab: Tab) => Promise<void>, micros: number[]): void {
  it.each(Object.entries(WRITERS))(
    'nothing of it survives %s',
    { timeout: 120_000 },
    async (_writer, writer) => {
      const tab = await openTab();
      const { useToastsStore } = await import('@/store/toasts');
      const bad = new Map<string, string>();
      let finishedIn = 0;
      for (let turns = 0; turns <= TURNS && finishedIn < 3 && bad.size === 0; turns++) {
        for (const micro of micros) {
          session.user = 'A';
          server.rows.clear();
          server.pushed.length = 0;
          server.pushFails = false;
          seed();
          server.pageSize = 2;
          await writer.setup?.(tab);
          const held = await stores(tab);
          let done = false;
          const work = Promise.resolve(writer.start(tab, held))
            .catch(() => {})
            .finally(() => (done = true));
          await reach(turns, micro);
          if (done && micro === micros[0]) finishedIn++;
          // Left before A adopted it, a guest's work rightly goes to the next one.
          const nobodys =
            writer.guestWork && localStorage.getItem('spellcontrol-sync-owner') !== 'A';
          // The auth store drops every action toast as the account changes.
          useToastsStore.getState().dropAccountActions();
          await leave(tab);
          await work;
          await quiet(tab);
          await pressEveryToast();
          await quiet(tab);
          const found = await leftovers(tab);
          if (found.length && !nobodys)
            bad.set(found.join(' '), `first at turn ${turns}, micro ${micro}`);
          await tab.sync.stopSyncAndWipeLocal();
          // Each run starts from an empty device, even after a failed one.
          await tab.estore.wipeAll();
          await (await import('@/lib/sync/mutation-queue')).clear();
          if (bad.size > 0) break;
        }
      }
      expect(Object.fromEntries(bad)).toEqual({});
    }
  );
}
