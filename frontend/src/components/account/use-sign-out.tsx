import { useCallback, useRef, useState } from 'react';
import { useAuth } from '@/store/auth';
import { toast } from '@/store/toasts';
import { useConfirm } from '@/components/overlays/use-confirm';

/**
 * The person's own Sign out, for every control that offers it (the header's
 * account menu, Account › This device). Runs `logout()`; when changes on this
 * device never reached the account, asks before losing them; when the server
 * didn't confirm the sign-out, says so and leaves them signed in. `busy` is
 * true from the press until it settles, and a second press while busy does
 * nothing. Render `dialog` once in the caller.
 *
 * A sign-out the server started (an expired session, a 401 from /me, account
 * deletion) never comes through here: there is nothing left to ask about.
 */
export function useSignOut(onSignedOut?: () => void) {
  const logout = useAuth((s) => s.logout);
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const signOut = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      let result = await logout();
      if (!result.ok && 'unsynced' in result) {
        const n = result.unsynced;
        const discard = await confirm({
          title: 'Sign out and lose changes?',
          body:
            n === 1
              ? "1 change on this device hasn't been saved to your account. Signing out deletes it."
              : `${n.toLocaleString()} changes on this device haven't been saved to your account. Signing out deletes them.`,
          confirmLabel: 'Sign out anyway',
          cancelLabel: 'Stay signed in',
          danger: true,
        });
        if (!discard) return;
        result = await logout({ discardUnsynced: true });
      }
      if (result.ok) onSignedOut?.();
      else if ('error' in result) toast.show({ message: result.error, tone: 'error' });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, [logout, confirm, onSignedOut]);

  return { signOut, busy, dialog };
}
