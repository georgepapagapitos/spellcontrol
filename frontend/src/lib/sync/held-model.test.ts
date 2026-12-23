// @vitest-environment happy-dom
/**
 * Seeded histories of one device and another: deck edits and their undo, pushes
 * answered late or failing, a tab closing on an unsent delete, a collection
 * clear (mid-pull too). The other device marks each deck it writes; no history
 * may lose the latest mark, which is what an undo, an owed delete or a skipped
 * page each did (E1205). `HELD_SEEDS=1000` for a long run.
 *
 * Left out: a second save of a deck while its first is unanswered. A refused
 * first one hands the second the server's rev, and it overwrites (as before
 * E1205; a gap of its own).
 */
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import {
  deck,
  openTab,
  putDeck,
  resetFake,
  server,
  synced,
  type Tab,
} from '@/test/fake-sync-server';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/fake-sync-server')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

const IDS = ['d1', 'd2', 'd3'];
type Marked = { name: string; mark?: number };

function rng(seed: number) {
  let s = seed * 104729 + 17;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

const gate = () => {
  let open = () => {};
  return { shut: new Promise<void>((resolve) => (open = resolve)), open: () => open() };
};

async function history(seed: number, steps: number): Promise<{ bad: string[]; trail: string }> {
  const random = rng(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  const trail: string[] = [];
  /** The other device's latest mark on each deck, and the mark a delete saw. */
  const latest = new Map<string, number>();
  const sawAtDelete = new Map<string, number>();
  let mark = 0;

  let tab: Tab = await synced();
  let undoStore = (await import('@/store/deck-history')).useDeckHistoryStore;
  const reopen = async (clearMidPull: boolean) => {
    tab = await openTab();
    undoStore = (await import('@/store/deck-history')).useDeckHistoryStore;
    if (clearMidPull) {
      const t = tab;
      server.after.set(server.served + 1, () => t.sync.clearCollectionRemote());
    }
    await tab.sync.startSync('u1');
    await tab.settle();
  };
  const shown = (id: string) =>
    tab.useDecksStore.getState().decks.find((d) => d.id === id) as unknown as Marked | undefined;
  const live = (id: string) => {
    const row = server.rows.get(`deck:${id}`);
    return row && row.deletedAt == null ? (row.data as unknown as Marked) : undefined;
  };
  const remote = (id: string) => {
    const now = live(id);
    if (!now) return;
    latest.set(id, ++mark);
    putDeck({ ...(now as unknown as ReturnType<typeof deck>), mark } as never);
  };

  let held: ReturnType<typeof gate> | null = null;
  /** Decks saved since the answers were held. */
  const unanswered = new Set<string>();
  const release = async () => {
    unanswered.clear();
    server.answerGate = null;
    held?.open();
    held = null;
    await tab.settle();
  };

  for (let step = 0; step < steps; step++) {
    const id = pick(IDS);
    const op = pick([
      'edit',
      'edit',
      'undo',
      'remote',
      'remote',
      'pull',
      'pull',
      'holdAnswer',
      'release',
      'racedEdit',
      'racedEdit',
      'failedDelete',
      'closeOnDelete',
      'clear',
    ]);
    trail.push(`${op}:${id}`);
    const saves = op === 'edit' || op === 'undo';
    if (saves && held) {
      if (unanswered.has(id)) continue;
      unanswered.add(id);
    }
    if (op === 'edit' && shown(id)) {
      undoStore.getState().record(id, 'Rename', () => {
        tab.useDecksStore.getState().updateDeck(id, { name: `n${step}` });
      });
      await tab.settleIdb();
    } else if (op === 'undo') {
      undoStore.getState().undo(id);
      await tab.settleIdb();
    } else if (op === 'remote') {
      remote(id);
    } else if (op === 'pull') {
      server.pageSize = pick([1, 2, 10]);
      // Not awaited: it may be behind a push whose answer is held.
      void tab.sync.refreshNow();
      await tab.settleIdb();
    } else if (op === 'holdAnswer' && !held) {
      held = gate();
      server.answerGate = held.shut;
    } else if (op === 'release') {
      await release();
    } else if (op === 'racedEdit' && shown(id)) {
      // A save the server takes and answers late: the other device writes the
      // deck meanwhile, a pull brings that, and the person may then undo.
      await release();
      const answer = gate();
      server.answerGate = answer.shut;
      undoStore.getState().record(id, 'Rename', () => {
        tab.useDecksStore.getState().updateDeck(id, { name: `n${step}` });
      });
      await tab.settleIdb();
      remote(id);
      void tab.sync.refreshNow();
      await tab.settleIdb();
      server.answerGate = null;
      answer.open();
      await tab.settle();
      if (random() < 0.7) {
        undoStore.getState().undo(id);
        await tab.settle();
      }
    } else if (op === 'failedDelete' && shown(id)) {
      await release();
      const send = gate();
      server.pushGate = send.shut;
      tab.useDecksStore.getState().deleteDeck(id);
      await tab.settleIdb();
      if (random() < 0.8) remote(id);
      if (random() < 0.8) {
        void tab.sync.refreshNow();
        await tab.settleIdb();
      }
      server.pushFails = true;
      server.pushGate = null;
      send.open();
      await tab.settle();
      server.pushFails = false;
    } else if (op === 'closeOnDelete' && shown(id)) {
      await release();
      sawAtDelete.set(id, shown(id)!.mark ?? 0);
      server.dies = 'unsent';
      tab.useDecksStore.getState().deleteDeck(id);
      await tab.settleIdb();
      tab.kill();
      server.dies = null;
      if (random() < 0.7) remote(id);
      await reopen(random() < 0.5);
    } else if (op === 'clear') {
      if (random() < 0.5) {
        server.after.set(server.served + 1, () => tab.sync.clearCollectionRemote());
        void tab.sync.refreshNow();
      } else void tab.sync.clearCollectionRemote();
      await tab.settleIdb();
    }
  }
  await release();
  server.after.clear();
  server.pageSize = 10;
  for (let i = 0; i < 2; i++) {
    await tab.sync.refreshNow();
    await tab.settle();
  }

  const bad: string[] = [];
  for (const id of IDS) {
    const row = live(id);
    const newest = latest.get(id) ?? 0;
    if (row && (row.mark ?? 0) !== newest)
      bad.push(`${id}: server mark ${row.mark}, not ${newest}`);
    if (!row && newest !== (sawAtDelete.get(id) ?? -1) && latest.has(id))
      bad.push(`${id}: deleted over mark ${newest}, unseen by the delete`);
    if ((shown(id)?.name ?? null) !== (row?.name ?? null))
      bad.push(`${id}: device ${shown(id)?.name}, server ${row?.name}`);
  }
  return { bad, trail: trail.join(' ') };
}

describe('random histories with undo and collection clear', () => {
  const seeds = Number(process.env.HELD_SEEDS ?? 25);
  const from = Number(process.env.HELD_FROM ?? 1);
  it('loses no write of the other device', async () => {
    const failures: string[] = [];
    for (let seed = from; seed < from + seeds; seed++) {
      await resetFake();
      const { bad, trail } = await history(seed, 14);
      if (bad.length) failures.push(`seed ${seed}: ${bad.join('; ')} [${trail}]`);
    }
    expect(failures.slice(0, 8), `${failures.length} of ${seeds} seeds`).toEqual([]);
  }, 600_000);
});
