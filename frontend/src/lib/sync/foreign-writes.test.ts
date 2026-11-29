// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetDeviceSessionForTests, markForeignSession } from './device-session';
import { setSettledOwner, settledOwnerMayPost } from './settled-owner';
import * as queue from './mutation-queue';
import { getValueHistory, recordValueSnapshot } from '@/lib/collection/value-history';

// A tab another tab has taken the device from writes nothing anywhere that
// outlives it (E1127): no game posts, no queued work, no value history. Each
// would land as, or show to, whoever holds the device now.
beforeEach(async () => {
  _resetDeviceSessionForTests(vi.fn());
  queue._resetDbPromiseForTests();
  await queue.clear();
});

describe('a foreign tab', () => {
  it('may not post the games waiting on the device, even with the owner settled', () => {
    setSettledOwner('user-a');
    expect(settledOwnerMayPost()).toBe(true);
    markForeignSession();
    expect(settledOwnerMayPost()).toBe(false);
    setSettledOwner(null);
  });

  it('queues nothing', async () => {
    markForeignSession();
    await queue.enqueue({ op: 'upsert', kind: 'binder', id: 'b-1', data: { id: 'b-1' } });
    await queue.enqueueBatch([{ op: 'delete', kind: 'binder', id: 'b-2' }]);
    expect(await queue.size()).toBe(0);
  });

  it('logs no collection value', async () => {
    const before = (await getValueHistory()).length;
    markForeignSession();
    await recordValueSnapshot(999, Date.UTC(2026, 10, 2));
    expect(await getValueHistory()).toHaveLength(before);
  });
});
