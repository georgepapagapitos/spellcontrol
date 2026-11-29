/**
 * The expired-session lock, kept on the device (E1125). The in-memory lock
 * (`wipe-epoch`'s `lockWrites`) lasts as long as the tab. This marker outlives
 * it, so a sign-in that follows a lock is known to be one even after a full
 * page load in between (Continue with Google leaves the app and comes back).
 * That sign-in hands the device over, so every other tab still showing the
 * lock reloads instead of offering to clear rows it no longer owns.
 *
 * Set when a tab locks; removed by the sign-in that follows, or by a wipe
 * that finished. Zero imports, so the driver and the stores can both read it.
 */
const LOCK_KEY = 'spellcontrol-session-locked';

export function isLockMarked(): boolean {
  try {
    return localStorage.getItem(LOCK_KEY) !== null;
  } catch {
    return false;
  }
}

export function markLock(): void {
  try {
    localStorage.setItem(LOCK_KEY, '1');
  } catch {
    /* no marker: the in-memory lock still holds this tab */
  }
}

export function clearLockMark(): void {
  try {
    localStorage.removeItem(LOCK_KEY);
  } catch {
    /* ignore */
  }
}
