/**
 * The owner key: which account the device's rows belong to, kept in
 * localStorage beside the sync cursor. Split out of the driver (`index.ts`)
 * to keep it under its size ceiling.
 */
const OWNER_KEY = 'spellcontrol-sync-owner';
const SIGNED_OUT_KEY = 'spellcontrol-sync-signed-out';
export const CURSOR_KEY = 'spellcontrol-sync-cursor';

export function loadOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}
/** False when the owner key couldn't be written (no localStorage). */
export function saveOwner(id: string): boolean {
  try {
    localStorage.setItem(OWNER_KEY, id);
    localStorage.removeItem(SIGNED_OUT_KEY);
    return true;
  } catch {
    return false;
  }
}
/**
 * Left by a finished sign-out, gone once someone signs in: a server-confirmed
 * row found meanwhile is the last account's. A missing owner key alone does not
 * say that (storage evicted or refused reads the same).
 */
export function isSignedOutDevice(): boolean {
  try {
    return localStorage.getItem(SIGNED_OUT_KEY) !== null;
  } catch {
    return false;
  }
}
export function clearOwner(): void {
  try {
    localStorage.removeItem(OWNER_KEY);
    localStorage.setItem(SIGNED_OUT_KEY, '1');
  } catch {
    /* ignore */
  }
}
