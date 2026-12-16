import '@/styles/social-shared.css';
import './PodsIndexPage.css';
import { HubPage } from '@/components/app-shell/HubPage';
import { useCallback, useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useSignInPath } from '@/lib/account/sign-in-path';
import { Plus } from 'lucide-react';
import { useAuth } from '../store/auth';
import { toast } from '../store/toasts';
import { Modal } from '@/components/overlays/Modal';
import { UserAvatar } from '@/components/profile/UserAvatar';
import { EmptyState } from '../components/shared/EmptyState';
import { useAnimatedNumber } from '@/lib/util/use-animated-number';
import { listFriends, type Friend } from '@/lib/social/friends-client';
import {
  acceptPodInvite,
  createPod,
  declinePodInvite,
  invitePodMembers,
  listPods,
  type Pod,
} from '@/lib/social/pods-client';

import { userMessage } from '@/lib/util/user-error';
import { Button } from '@/components/shared/Button';
import { useFocusOnOpen } from '@/lib/overlays/focus-intent';
import { LoadError } from '@/components/shared/LoadError';
const POD_NAME_MAX = 60;

/* Legacy useAnimatedNumber (no revealKey) — tweens changes while mounted,
   never reveals-on-mount (STYLE_GUIDE "Live values"). Its own component so
   the hook isn't called inside a .map(). */
function PodMemberCount({ count }: { count: number }) {
  const { display } = useAnimatedNumber(count);
  return (
    <>
      {display} {display === 1 ? 'member' : 'members'}
    </>
  );
}

function PodsSkeleton() {
  return (
    <div className="pods-skeleton" role="status" aria-label="Loading" aria-busy="true">
      <span className="pods-skeleton-bar" />
      <span className="pods-skeleton-bar" />
      <span className="pods-skeleton-bar" />
    </div>
  );
}

/** Every return path of the body, guest gate included, is a HubPage, so the
 *  Social header and strip never move between Friends, Trades and Pods. */
export function PodsIndexPage() {
  return (
    <>
      <PodsIndexPageBody />
    </>
  );
}

function PodsIndexPageBody() {
  const status = useAuth((s) => s.status);
  const signInHref = useSignInPath();
  const navigate = useNavigate();

  const [pods, setPods] = useState<Pod[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [createOpen, setCreateOpen] = useState(false);

  const setBusy = (id: string, busy: boolean) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });

  // Retry after a failed load: the skeleton while it asks again, and never
  // "No pods yet" off a failure (LoadError's contract).
  const retryPods = useCallback(() => {
    setPods(null);
    setLoadError(null);
    listPods()
      .then(setPods)
      .catch((err: unknown) => {
        setLoadError(userMessage(err, "Couldn't load your pods. Check your connection."));
      });
  }, []);

  // Imperative reload for post-mutation refetches (accept/decline/create).
  const loadPods = useCallback(() => {
    setLoadError(null);
    listPods()
      .then(setPods)
      .catch((err: unknown) => {
        setLoadError(userMessage(err, "Couldn't load your pods. Check your connection."));
      });
  }, []);

  useEffect(() => {
    if (status !== 'authed') return;
    let cancelled = false;
    listPods()
      .then((next) => {
        if (!cancelled) setPods(next);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(userMessage(err, "Couldn't load your pods. Check your connection."));
      });
    return () => {
      cancelled = true;
    };
  }, [status]);

  // Same cadence as /trades and /friends: an invite that lands while this
  // page sits open never showed — the strip's badge (its own fetch) could
  // say 1 over an index still reading "No pods yet" (playtest batch 9).
  useEffect(() => {
    if (status !== 'authed') return;
    window.addEventListener('focus', loadPods);
    return () => window.removeEventListener('focus', loadPods);
  }, [status, loadPods]);

  async function handleAccept(pod: Pod) {
    setBusy(pod.id, true);
    try {
      await acceptPodInvite(pod.id);
      toast.show({ message: `You joined ${pod.name}.`, tone: 'success' });
      loadPods();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't accept the invite. Try again."),
        tone: 'error',
      });
    } finally {
      setBusy(pod.id, false);
    }
  }

  async function handleDecline(pod: Pod) {
    setBusy(pod.id, true);
    try {
      await declinePodInvite(pod.id);
      toast.show({ message: `Declined the invite to ${pod.name}.`, tone: 'info' });
      loadPods();
    } catch (err) {
      toast.show({
        message: userMessage(err, "Couldn't decline the invite. Try again."),
        tone: 'error',
      });
    } finally {
      setBusy(pod.id, false);
    }
  }

  function handleCreated(newPod: Pod) {
    setCreateOpen(false);
    setPods((prev) => (prev ? [newPod, ...prev] : [newPod]));
    navigate(`/pods/${newPod.id}`);
  }

  // ── Guest gate — same sign-in-prompt pattern as FriendsManagement's own
  // guest branch (the closest precedent — Pods is a sibling destination to
  // /friends). ──────────────────────────────────────────────────────────────
  if (status === 'guest') {
    return (
      <HubPage hub="social" section="Pods" className="pods-index-page">
        <div className="friends-signin-prompt">
          <p className="friends-signin-title">Sign in to set up your pod</p>
          <Button variant="primary" to={signInHref}>
            Sign in
          </Button>
        </div>
      </HubPage>
    );
  }

  const loading = pods === null;
  const podsList = pods ?? [];
  const invited = podsList.filter((p) => p.myStatus === 'invited');
  const yours = podsList.filter((p) => p.myStatus === 'member');
  const isEmpty = !loading && invited.length === 0 && yours.length === 0;

  return (
    <HubPage
      hub="social"
      section="Pods"
      className="pods-index-page"
      // The empty state says the same thing with an action; one voice, not two.
      intro={isEmpty ? undefined : 'Your regular tables: games and trades in one place.'}
    >
      {/* A failed load takes the place of the list. A refresh that fails over
          a list that did load keeps the list under the strip. */}
      {loadError && (
        <LoadError message={loadError} onRetry={pods === null ? retryPods : loadPods} />
      )}

      {loadError && (pods === null || isEmpty) ? null : loading ? (
        <PodsSkeleton />
      ) : isEmpty ? (
        <EmptyState
          status
          tagline="No pods yet."
          hint="Create one to track games and trades with your regular table."
          actions={
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              Create pod
            </Button>
          }
        />
      ) : (
        <>
          {invited.length > 0 && (
            <section className="pods-index-section" aria-label="Pending pod invites">
              <h2 className="pods-index-section-title">Invited</h2>
              <ul className="list-stack pods-invited-list">
                {invited.map((pod) => (
                  <li key={pod.id} className="pods-invited-row">
                    <UserAvatar name={pod.ownerUsername} size={36} />
                    <div className="text-stack text-stack--auto">
                      <span className="pods-invited-name">{pod.name}</span>
                      <span className="pods-invited-meta">
                        <PodMemberCount count={pod.memberCount} /> · hosted by {pod.ownerUsername}
                      </span>
                    </div>
                    <div className="pods-invited-actions">
                      <Button
                        variant="primary"
                        onClick={() => void handleAccept(pod)}
                        disabled={busyIds.has(pod.id)}
                        aria-label={`Accept invite to ${pod.name}`}
                      >
                        {busyIds.has(pod.id) ? 'Accepting…' : 'Accept'}
                      </Button>
                      <Button
                        onClick={() => void handleDecline(pod)}
                        disabled={busyIds.has(pod.id)}
                        aria-label={`Decline invite to ${pod.name}`}
                      >
                        Decline
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="pods-index-section" aria-label="Your pods">
            <h2 className="pods-index-section-title">Your pods</h2>
            <div className="deck-bento">
              {yours.map((pod) => (
                <Link key={pod.id} to={`/pods/${pod.id}`} className="pods-index-card">
                  <UserAvatar name={pod.ownerUsername} size={36} />
                  <span className="pods-index-card-body">
                    <span className="pods-index-card-name">{pod.name}</span>
                    <span className="pods-index-card-meta">
                      <PodMemberCount count={pod.memberCount} />
                    </span>
                  </span>
                </Link>
              ))}
              <button
                type="button"
                className="pods-index-card pods-index-card-create"
                onClick={() => setCreateOpen(true)}
              >
                <Plus width={14} height={14} strokeWidth={1.8} aria-hidden />
                <span>Create pod</span>
              </button>
            </div>
          </section>
        </>
      )}

      {createOpen && (
        <CreatePodDialog onClose={() => setCreateOpen(false)} onCreated={handleCreated} />
      )}
    </HubPage>
  );
}

function CreatePodDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (pod: Pod) => void;
}) {
  const focusName = useFocusOnOpen('type');
  const titleId = useId();
  const countId = useId();
  const [name, setName] = useState('');
  const [friendsFetch, setFriendsFetch] = useState<
    { status: 'loading' } | { status: 'error' } | { status: 'ready'; friends: Friend[] }
  >({ status: 'loading' });
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [friendsAttempt, setFriendsAttempt] = useState(0);
  const retryFriends = () => {
    setFriendsFetch({ status: 'loading' });
    setFriendsAttempt((n) => n + 1);
  };
  useEffect(() => {
    let cancelled = false;
    listFriends()
      .then((friends) => {
        if (!cancelled) setFriendsFetch({ status: 'ready', friends });
      })
      .catch(() => {
        // No friends list ≠ no dialog — the pod can still be created and
        // people invited later from its hub page.
        if (!cancelled) setFriendsFetch({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [friendsAttempt]);

  function toggleFriend(id: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError('Pod name is required.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const pod = await createPod(trimmed);
      if (checked.size > 0) {
        try {
          await invitePodMembers(pod.id, Array.from(checked));
        } catch {
          // The pod itself was created successfully — never strand it or
          // block navigation over the secondary invite call failing.
          toast.show({
            message: 'Pod created, but invites failed. Invite from the pod page.',
            tone: 'error',
          });
        }
      }
      onCreated(pod);
    } catch (err) {
      setFormError(userMessage(err, "Couldn't create the pod. Try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} labelledBy={titleId} dismissable={!saving}>
      <form
        className="pods-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id={titleId} className="pods-dialog-title">
          Create a pod
        </h2>

        <label className="pods-dialog-field">
          <span>Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={POD_NAME_MAX}
            placeholder="Friday commander table"
            aria-describedby={countId}
            autoFocus={focusName}
          />
          <span id={countId} className="pods-dialog-counter">
            {name.length}/{POD_NAME_MAX}
          </span>
        </label>

        <fieldset className="pods-dialog-invites">
          <legend>Invite friends</legend>
          {friendsFetch.status === 'loading' ? (
            <p className="pods-dialog-hint">Loading friends…</p>
          ) : friendsFetch.status === 'error' ? (
            <LoadError
              message="Couldn't load your friends list. Invite people from the pod page instead."
              onRetry={retryFriends}
            />
          ) : friendsFetch.friends.length === 0 ? (
            <p className="pods-dialog-hint">No friends yet.</p>
          ) : (
            <ul className="pods-dialog-friend-list">
              {friendsFetch.friends.map((f) => (
                <li key={f.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked.has(f.id)}
                      disabled={saving}
                      onChange={() => toggleFriend(f.id)}
                    />
                    <span>{f.username}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>

        {formError && (
          <p className="pods-form-error" role="alert">
            {formError}
          </p>
        )}

        <div className="pods-dialog-actions">
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={saving}>
            {saving ? 'Creating…' : 'Create pod'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
