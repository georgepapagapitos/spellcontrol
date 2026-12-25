// @vitest-environment happy-dom
/** Sync woken while the sign-out wipes the device (test/signout-sweep.ts). */
import 'fake-indexeddb/auto';
import { beforeEach, describe, vi } from 'vitest';
import { resetFake } from '@/test/fake-sync-server';
import { signsOutAsTheTabWakes, sweep } from '@/test/signout-sweep';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/signout-sweep')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

beforeEach(resetFake);

describe('when the tab wakes during the sign-out', () => sweep(signsOutAsTheTabWakes, [0]));
