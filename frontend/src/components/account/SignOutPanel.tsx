import { useAuth } from '@/store/auth';
import { Modal } from '@/components/overlays/Modal';
import { ConfirmDialog } from '@/components/overlays/ConfirmDialog';

const noop = () => {};

function askBody(unsynced: number | null): string {
  if (unsynced === null) {
    return 'Some changes on this device may not have reached your account yet. Signing out deletes them.';
  }
  if (unsynced === 1) {
    return "1 change on this device hasn't been saved to your account. Signing out deletes it.";
  }
  return `${unsynced.toLocaleString()} changes on this device haven't been saved to your account. Signing out deletes them.`;
}

/**
 * The person's own sign-out, shown once for the whole app (mounted in
 * `Layout`, like `ConflictPanel`), so the header menu and Account › This
 * device share one flow and one ask. While it works, a dialog that can't be
 * dismissed holds the screen: an edit made mid-sign-out would be sent after
 * the session ends and fail. Renders nothing while idle.
 */
export function SignOutPanel() {
  const state = useAuth((s) => s.signOutState);
  const answer = useAuth((s) => s.answerSignOut);

  if (state.phase === 'working') {
    return (
      <Modal key="sign-out-working" onClose={noop} dismissable={false} labelledBy="sign-out-title">
        <h2 id="sign-out-title" className="choice-dialog-title" aria-live="polite">
          Signing out…
        </h2>
      </Modal>
    );
  }
  if (state.phase === 'asking') {
    return (
      <ConfirmDialog
        key="sign-out-asking"
        title="Sign out and lose changes?"
        body={askBody(state.unsynced)}
        confirmLabel="Sign out anyway"
        cancelLabel="Stay signed in"
        danger
        onConfirm={() => answer(true)}
        onCancel={() => answer(false)}
      />
    );
  }
  return null;
}
