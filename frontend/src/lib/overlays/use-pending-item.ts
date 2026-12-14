import { useEffect, useRef, useState } from 'react';
import type { PendingAction } from '@/lib/util/pending-action';

/** What an item that may wait returned: a wait, or anything else (it acted at once). */
function isPendingAction(value: unknown): value is PendingAction {
  return (
    typeof value === 'object' &&
    value !== null &&
    'done' in value &&
    'cancel' in value &&
    typeof value.cancel === 'function'
  );
}

/**
 * A menu item, sheet button or link that has to wait before it acts
 * (STYLE_GUIDE § Menus, "An item that has to wait stays open and busy"). The
 * surface stays open with the item busy until its wait ends, then closes.
 * While it waits:
 *
 * - a second click on the busy item does nothing;
 * - another item calls the wait off and does its own action;
 * - closing the surface any other way (`open` turns false: Escape, Tab out,
 *   an outside click, a scroll, a sheet's Close or backdrop), or the surface
 *   unmounting, calls the wait off.
 *
 * `run` takes the item's key, whether it may wait (it has a pending label),
 * its action (a wait is any {@link PendingAction} it returns), and how the
 * surface closes after an item. An item that may not wait closes the surface
 * first and then acts, the order every item had before.
 */
export function usePendingItem(open: boolean) {
  const [pending, setPending] = useState<string | null>(null);
  const action = useRef<PendingAction | null>(null);

  const callOff = () => {
    action.current?.cancel();
    action.current = null;
  };

  // Closed some other way than the wait ending: call it off. Its `done` then
  // settles and clears the busy label.
  useEffect(() => {
    if (open) return;
    action.current?.cancel();
    action.current = null;
  }, [open]);
  useEffect(
    () => () => {
      action.current?.cancel();
    },
    []
  );

  const run = (key: string, mayWait: boolean, onClick: () => unknown, close: () => void) => {
    if (key === pending) return;
    callOff();
    if (!mayWait) {
      close();
      onClick();
      return;
    }
    const wait = onClick();
    if (!isPendingAction(wait)) return close();
    action.current = wait;
    setPending(key);
    void wait.done.then((ran) => {
      if (action.current === wait) action.current = null;
      setPending((p) => (p === key ? null : p));
      if (ran) close();
    });
  };

  return { pending, run };
}
