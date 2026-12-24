/**
 * The owner key: which account the device's rows belong to, kept in
 * localStorage beside the sync cursor. Split out of the driver (`index.ts`)
 * to keep it under its size ceiling.
 */
const OWNER_KEY = 'spellcontrol-sync-owner';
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
    return true;
  } catch {
    return false;
  }
}
export function clearOwner(): void {
  try {
    localStorage.removeItem(OWNER_KEY);
  } catch {
    /* ignore */
  }
}
