import { useAuth, type ExpiredSession } from '@/store/auth';
import { useSignInPath } from '@/lib/account/sign-in-path';
import { Modal } from '@/components/overlays/Modal';
import { Button } from '@/components/shared/Button';
import { haptics } from '@/lib/util/haptics';

/**
 * What is unsaved, in plain words (E1125): changes, games played offline
 * that are still waiting to post, or both. `total` counts both; the verb and
 * the pronoun agree with it.
 */
function unsavedPhrase(total: number, games: number): { what: string; one: boolean } {
  const changes = Math.max(0, total - games);
  const count = (n: number, one: string, many: string) =>
    n === 1 ? `1 ${one}` : `${n.toLocaleString()} ${many}`;
  const parts = [
    changes > 0 ? count(changes, 'change', 'changes') : null,
    games > 0 ? count(games, 'game played offline', 'games played offline') : null,
  ].filter(Boolean);
  return { what: parts.join(' and '), one: total === 1 };
}

function askCopy(unsynced: number | null, games: number): { title: string; body: string } {
  if (unsynced === null) {
    return {
      title: 'Sign out before every change is saved?',
      body: "This device couldn't confirm that all its changes reached your account. Any that didn't are deleted when you sign out.",
    };
  }
  const { what, one } = unsavedPhrase(unsynced, games);
  return {
    title: 'Sign out and lose changes?',
    body: `${what} on this device ${one ? "hasn't" : "haven't"} been saved to your account. Signing out deletes ${one ? 'it' : 'them'}.`,
  };
}

function expiredCopy(lock: ExpiredSession): { title: string; body: string } {
  const after = 'Clearing this device, or signing in to a different account, deletes';
  if (lock.clearFailed) {
    return {
      title: "This device wasn't cleared",
      body: "Some of the last account's data is still on this device. Reload or sign in to finish clearing it, or clear it now.",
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
  const { what, one } = unsavedPhrase(lock.unsynced, lock.games);
  return {
    title: 'Your session ended',
    body: `${what} on this device ${one ? "hasn't" : "haven't"} reached your account. Sign in again to save ${one ? 'it' : 'them'}. ${after} ${one ? 'it' : 'them'}.`,
  };
}

/**
 * The session ended on the server (E1125). Sessions last a fixed 30 days, so
 * every device sees this. The sync layer keeps the account's rows and the
 * device's own data untouched, and `Layout` renders no page behind this, so it
 * holds the screen until the person signs back in (which restores everything)
 * or clears the device. It can't be dismissed. With unsaved changes it names
 * them (changes, games played offline); without, it only says to sign in.
 * When there is nothing to sign in to save (a clear or a sign-out's wipe that
 * didn't finish), it says the device wasn't cleared and offers Reload, Sign in
 * (which finishes the clear first) and Clear again, never a blank screen.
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
          <>
            <Button variant="primary" onClick={() => location.reload()} autoFocus>
              Reload
            </Button>
            {/* The header's Sign in sits under this dialog, and with a store
                that never clears, Reload and Clear both fail: signing in
                retries the clear and gets the person into their account. */}
            <Button to={signInPath}>Sign in</Button>
          </>
        ) : (
          /* Signing back in loses nothing, so it takes focus. */
          <Button variant="primary" to={signInPath} autoFocus>
            Sign in
          </Button>
        )}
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
  const copy = asking ? askCopy(state.unsynced, state.games) : null;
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
