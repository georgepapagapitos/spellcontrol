import { useAuth, type ExpiredSession } from '@/store/auth';
import { useSignInPath } from '@/lib/account/sign-in-path';
import { Modal } from '@/components/overlays/Modal';
import { Button } from '@/components/shared/Button';
import { haptics } from '@/lib/util/haptics';

function askCopy(unsynced: number | null): { title: string; body: string } {
  if (unsynced === null) {
    return {
      title: 'Sign out before every change is saved?',
      body: "This device couldn't confirm that all its changes reached your account. Any that didn't are deleted when you sign out.",
    };
  }
  return {
    title: 'Sign out and lose changes?',
    body:
      unsynced === 1
        ? "1 change on this device hasn't been saved to your account. Signing out deletes it."
        : `${unsynced.toLocaleString()} changes on this device haven't been saved to your account. Signing out deletes them.`,
  };
}

function expiredCopy(lock: ExpiredSession): { title: string; body: string } {
  const after = 'Clearing this device, or signing in to a different account, deletes';
  if (lock.clearFailed) {
    return {
      title: "This device wasn't cleared",
      body: "Reload to finish clearing it. Signing in finishes clearing it first, so the account's data on this device can't be saved now.",
    };
  }
  if (lock.unsynced === null) {
    return {
      title: 'Your session ended',
      body: `This device couldn't confirm that all its changes reached your account. Sign in again to save any that didn't. ${after} them.`,
    };
  }
  if (lock.unsynced === 0) {
    return {
      title: 'Your session ended',
      body: "Sign in again to see your collection on this device, or clear this device to remove your account's data from it.",
    };
  }
  return {
    title: 'Your session ended',
    body:
      lock.unsynced === 1
        ? `1 change on this device hasn't reached your account. Sign in again to save it. ${after} it.`
        : `${lock.unsynced.toLocaleString()} changes on this device haven't reached your account. Sign in again to save them. ${after} them.`,
  };
}

/**
 * The session ended on the server (E1125). Sessions last a fixed 30 days, so
 * every device sees this. The sync layer keeps the account's rows and the
 * device's own data untouched, and `Layout` renders no page behind this, so it
 * holds the screen until the person signs back in (which restores everything)
 * or clears the device. It can't be dismissed. With unsaved changes it names
 * them; without, it only says to sign in. A clear that didn't finish says so
 * and offers Reload, which finishes it.
 */
function ExpiredSessionDialog({ lock }: { lock: ExpiredSession }) {
  const signInPath = useSignInPath();
  const clear = useAuth((s) => s.clearExpiredSession);
  const copy = expiredCopy(lock);
  return (
    <Modal onClose={() => {}} dismissable={false} labelledBy="session-ended-title">
      <h2 id="session-ended-title" className="choice-dialog-title">
        {copy.title}
      </h2>
      <p className="choice-dialog-body">{copy.body}</p>
      <div className="choice-dialog-actions">
        {lock.clearFailed ? (
          <Button variant="primary" onClick={() => location.reload()} autoFocus>
            Reload
          </Button>
        ) : (
          <>
            {/* Signing back in loses nothing, so it takes focus. */}
            <Button variant="primary" to={signInPath} autoFocus>
              Sign in
            </Button>
            <Button
              variant="danger"
              disabled={lock.clearing}
              onClick={() => {
                haptics.warning();
                void clear();
              }}
            >
              {lock.clearing ? 'Clearing…' : 'Clear this device'}
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}

/**
 * The person's own sign-out, shown once for the whole app (mounted in
 * `Layout`, like `ConflictPanel`), so the header menu and Account › This
 * device share one flow and one ask. While it works, a dialog that can't be
 * dismissed holds the screen: an edit made mid-sign-out would be sent after
 * the session ends and fail. Renders nothing while idle.
 *
 * One `Modal` for both phases, not a busy dialog swapped for a confirm: the
 * modal returns focus to whatever opened it, and a second modal opened from
 * the first would hand focus back to the one already gone. An expired
 * session's changes (`ExpiredSessionDialog`) use the same mount.
 */
export function SignOutPanel() {
  const state = useAuth((s) => s.signOutState);
  const answer = useAuth((s) => s.answerSignOut);
  const expired = useAuth((s) => (s.status === 'guest' ? s.expiredSession : null));

  if (state.phase === 'idle') return expired ? <ExpiredSessionDialog lock={expired} /> : null;
  const asking = state.phase === 'asking';
  const copy = asking ? askCopy(state.unsynced) : null;
  return (
    <Modal onClose={() => answer(false)} dismissable={asking} labelledBy="sign-out-title">
      {copy ? (
        <>
          <h2 id="sign-out-title" className="choice-dialog-title">
            {copy.title}
          </h2>
          <p className="choice-dialog-body">{copy.body}</p>
          <div className="choice-dialog-actions">
            {/* A destructive ask defaults to the safe choice, as in ConfirmDialog. */}
            <Button onClick={() => answer(false)} autoFocus>
              Stay signed in
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                haptics.warning();
                answer(true);
              }}
            >
              Sign out anyway
            </Button>
          </div>
        </>
      ) : (
        <h2 id="sign-out-title" className="choice-dialog-title" aria-live="polite">
          Signing out…
        </h2>
      )}
    </Modal>
  );
}
