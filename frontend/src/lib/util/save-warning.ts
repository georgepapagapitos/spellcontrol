import { toast } from '@/store/toasts';

let warned = false;

/** A save that didn't fit (or isn't allowed) is said once per page load, not on
 *  every turn after it. */
export function warnSaveFailed(): void {
  if (warned) return;
  warned = true;
  toast.show({
    message: "Couldn't save this game on this device. A reload could lose recent turns.",
    tone: 'error',
    durationMs: 0,
  });
}
