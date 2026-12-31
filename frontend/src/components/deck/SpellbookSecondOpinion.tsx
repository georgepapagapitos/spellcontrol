import { useEffect, useState, type JSX } from 'react';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/shared/Button';
import {
  SPELLBOOK_SITE_URL,
  SpellbookError,
  fetchSpellbookBracket,
  type SpellbookRequest,
} from '@/lib/deck-analysis/spellbook-bracket';
import { LoadError } from '@/components/shared/LoadError';
import { bracketsBelow } from '@spellcontrol/deck-metrics';

type State =
  | { status: 'loading' }
  | { status: 'ready'; bracket: number | null }
  | { status: 'unavailable' }
  | { status: 'failed' };

/** Edits land in bursts; wait for the list to settle before asking. */
const SETTLE_MS = 800;

/** What their answer says, in words: the start of the claim and its brackets. */
function verdict(bracket: number | null): [string, string] {
  if (bracket === 1) return ['allows', 'every bracket'];
  return ['rules this list out of', bracket === null ? 'every bracket' : bracketsBelow(bracket)];
}

/**
 * "Second opinion" in the Bracket panel: Commander Spellbook's own read of the
 * list, beside ours: which brackets their reading of the rules leaves it out
 * of, shown as theirs, credited and linked. It is a side note: while it loads or if it fails, the estimate above is untouched and
 * this line alone says so.
 */
export function SpellbookSecondOpinion({ request }: { request: SpellbookRequest }): JSX.Element {
  const [done, setDone] = useState<{
    id: string;
    result: Exclude<State, { status: 'loading' }>;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The list as a string so a new array with the same cards doesn't refetch.
  const key = JSON.stringify(request);
  const id = `${attempt}:${key}`;
  // An answer belongs to the list it was asked for; any other list reads as loading.
  const state: State = done?.id === id ? done.result : { status: 'loading' };

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      fetchSpellbookBracket(JSON.parse(key) as SpellbookRequest).then(
        (bracket) => live && setDone({ id, result: { status: 'ready', bracket } }),
        (err: unknown) =>
          live &&
          setDone({
            id,
            result: {
              status:
                err instanceof SpellbookError && err.kind === 'unavailable'
                  ? 'unavailable'
                  : 'failed',
            },
          })
      );
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, id]);

  return (
    <div className="bracket-breakdown-section spellbook-opinion">
      <h4 className="bracket-breakdown-heading">Second opinion</h4>
      <p className="spellbook-opinion-line" role="status" aria-live="polite">
        {state.status === 'loading' && (
          <span className="spellbook-opinion-muted">Asking Commander Spellbook…</span>
        )}
        {state.status === 'ready' && (
          <>
            {/* Their answer no longer says which cards it matched. */}
            Going by the cards it recognized, Commander Spellbook {verdict(state.bracket)[0]}{' '}
            <strong className="spellbook-opinion-verdict">{verdict(state.bracket)[1]}</strong>.
          </>
        )}
        {state.status === 'unavailable' && (
          <span className="spellbook-opinion-muted">Couldn&apos;t get a second opinion.</span>
        )}
      </p>
      {state.status === 'failed' && (
        <LoadError
          message="Couldn't get a second opinion."
          onRetry={() => setAttempt((n) => n + 1)}
        />
      )}
      {/* Not a failure: the service answered with nothing. Ask again, quietly. */}
      {state.status === 'unavailable' && (
        <Button variant="link" onClick={() => setAttempt((n) => n + 1)}>
          Ask again
        </Button>
      )}
      <p className="spellbook-opinion-note">
        Their reading of the rules, apart from the estimate above.{' '}
        <a
          href={SPELLBOOK_SITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-link"
        >
          Commander Spellbook
          <ExternalLink
            width={12}
            height={12}
            strokeWidth={2}
            aria-hidden
            className="spellbook-opinion-ext-icon"
          />
        </a>
      </p>
    </div>
  );
}
