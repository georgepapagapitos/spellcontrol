import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { StoredCollection } from './local-cards';

// saveCollection hands the snapshot to the sync layer, which answers with the
// kinds it couldn't write; mock it to drive that without touching IndexedDB.
// How the kinds fail one by one is import-order.test.ts.
vi.mock('./', () => ({ persistCollectionState: vi.fn() }));

// The store, reduced to the one flag saveCollection gates on, with a switch
// the tests flip to simulate the IndexedDB hydrate finishing.
let storeHydrating = false;
const storeListeners = new Set<(s: { hydrating: boolean }) => void>();
function finishHydration() {
  storeHydrating = false;
  for (const l of storeListeners) l({ hydrating: false });
}
vi.mock('@/store/collection', () => ({
  useCollectionStore: {
    getState: () => ({ hydrating: storeHydrating }),
    subscribe: (listener: (s: { hydrating: boolean }) => void) => {
      storeListeners.add(listener);
      return () => storeListeners.delete(listener);
    },
  },
}));

import * as sync from './';
import { saveCollection, SaveCollectionError } from './local-cards';

const data: StoredCollection = {
  fileName: 'x.csv',
  cards: [],
  scryfallHits: 0,
  scryfallMisses: 0,
  uploadedAt: 0,
  importHistory: [],
  lists: [],
};

describe('saveCollection (F25)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeHydrating = false;
    storeListeners.clear();
  });

  it('resolves when every kind persists', async () => {
    vi.mocked(sync.persistCollectionState).mockResolvedValue([]);
    await expect(saveCollection(data)).resolves.toBeUndefined();
  });

  it('throws SaveCollectionError naming only the failed kind (cards still saved)', async () => {
    // cards persisted fine — the error must NOT implicate cards (would trigger
    // the misleading "will be lost" toast).
    vi.mocked(sync.persistCollectionState).mockResolvedValue(['imports']);
    await expect(saveCollection(data)).rejects.toBeInstanceOf(SaveCollectionError);
    await expect(saveCollection(data)).rejects.toMatchObject({ kinds: ['imports'] });
  });
});

describe('saveCollection before the store has hydrated', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeListeners.clear();
    vi.mocked(sync.persistCollectionState).mockResolvedValue([]);
  });

  it('writes nothing until hydration finishes, then persists', async () => {
    storeHydrating = true;
    let settled = false;
    const pending = saveCollection(data).then(() => {
      settled = true;
    });
    // Give the gate every chance to (wrongly) fall through.
    await new Promise((r) => setTimeout(r, 0));
    expect(sync.persistCollectionState).not.toHaveBeenCalled();
    expect(settled).toBe(false);

    finishHydration();
    await pending;
    expect(sync.persistCollectionState).toHaveBeenCalledTimes(1);
    expect(settled).toBe(true);
  });

  it('drops its subscription once hydration lands', async () => {
    storeHydrating = true;
    const pending = saveCollection(data);
    await new Promise((r) => setTimeout(r, 0));
    expect(storeListeners.size).toBe(1);
    finishHydration();
    await pending;
    expect(storeListeners.size).toBe(0);
  });
});
