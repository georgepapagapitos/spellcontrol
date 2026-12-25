// @vitest-environment happy-dom
/** An account switched, or expired, without a sign-out (test/signout-sweep.ts). */
import 'fake-indexeddb/auto';
import { beforeEach, describe, vi } from 'vitest';
import { resetFake } from '@/test/fake-sync-server';
import { expires, isSwitched, sweep } from '@/test/signout-sweep';

vi.mock('@/lib/account/auth-api', async () => (await import('@/test/signout-sweep')).authApi);
vi.mock('@/lib/cards/refresh-image-versions', () => ({
  refreshImageVersions: async () => {},
  applyImageVersionsToStores: () => {},
}));

beforeEach(resetFake);

describe('when the account is switched for another without signing out', () =>
  sweep(isSwitched, [0]));
describe('when the session ends and another signs in', () => sweep(expires, [0]));
