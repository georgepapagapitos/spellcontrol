import { useAuth } from '@/store/auth';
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

/**
 * The person's own sign-out, shown once for the whole app (mounted in
 * `Layout`, like `ConflictPanel`), so the header menu and Account › This
 * device share one flow and one ask. While it works, a dialog that can't be
 * dismissed holds the screen: an edit made mid-sign-out would be sent after
 * the session ends and fail. Renders nothing while idle.
 *
 * One `Modal` for both phases, not a busy dialog swapped for a confirm: the
 * modal returns focus to whatever opened it, and a second modal opened from
 * the first would hand focus back to the one already gone.
 */
export function SignOutPanel() {
  const state = useAuth((s) => s.signOutState);
  const answer = useAuth((s) => s.answerSignOut);

  if (state.phase === 'idle') return null;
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
