/**
 * A store subscriber's save. The driver is loaded on demand (the stores are
 * imported by it), and what is saved is the account's: not for whoever is here
 * if they signed out while it loaded.
 */
import { sessionGuard } from './wipe-epoch';

export function persistLater(
  save: (sync: typeof import('@/lib/sync')) => Promise<void>
): Promise<void> {
  const live = sessionGuard();
  return import('@/lib/sync').then((sync) => (live() ? save(sync) : undefined));
}
