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

function expiredCopy(unsynced: number | null): string {
  const after = 'Clearing this device, or signing in to a different account, deletes';
  if (unsynced === null) {
    return `This device couldn't confirm that all its changes reached your account. Sign in again to save any that didn't. ${after} them.`;
  }
  return unsynced === 1
    ? `1 change on this device hasn't reached your account. Sign in again to save it. ${after} it.`
    : `${unsynced.toLocaleString()} changes on this device haven't reached your account. Sign in again to save them. ${after} them.`;
}

/**
 * The session ended on the server with changes the account doesn't have yet
 * (E1125). The sync layer keeps them for that account and shows none of the
 * rows, so this holds the screen until the person signs back in (which saves
 * them) or clears the device. It can't be dismissed: behind it is an empty
 * app that writes nothing.
 */
function ExpiredSessionDialog({ lock }: { lock: ExpiredSession }) {
  const signInPath = useSignInPath();
  const clear = useAuth((s) => s.clearExpiredSession);
  return (
    <Modal onClose={() => {}} dismissable={false} labelledBy="session-ended-title">
      <h2 id="session-ended-title" className="choice-dialog-title">
        Your session ended
      </h2>
      <p className="choice-dialog-body">{expiredCopy(lock.unsynced)}</p>
      <div className="choice-dialog-actions">
        {/* Saving is the safe choice, so it takes focus. */}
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
