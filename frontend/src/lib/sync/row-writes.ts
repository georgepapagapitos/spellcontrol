/**
 * Whether any tab has written a synced row since a point in time. The boot read
 * (`boot-read.ts`) holds rows from before the session check, and may hand them
 * to the stores only if they are still what IndexedDB holds.
 *
 * A token in localStorage: a watcher reads it (writing one if there is none),
 * every row write removes it (`entity-store`), and a removed or replaced token
 * means "written". Removing can't fail on a full quota, and a watcher that
 * can't store a token is never told "unchanged". A leaf module.
 */
const KEY = 'spellcontrol-sync-rows-unwritten';

/** Start watching. The returned check is true while nothing has been written. */
export function watchRowWrites(): () => boolean {
  const read = () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  };
  let token = read();
  if (token === null) {
    try {
      localStorage.setItem(KEY, `${Date.now()}-${Math.random()}`);
      token = read();
    } catch {
      /* no token: the check below stays false */
    }
  }
  return () => token !== null && read() === token;
}

export function noteRowsWritten(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* no localStorage: no watcher could have stored a token either */
  }
}
