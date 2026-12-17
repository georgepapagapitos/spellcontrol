import { findIdea, type useIdeaIndex } from '@/lib/deck/idea-index';
import { LoadError } from '@/components/shared/LoadError';

/**
 * What the finder says when the deck ideas aren't there: the idea list failed to
 * load (with Retry), or a `?idea=` link (or an old idea-page bookmark) names an
 * idea that left the list. `slug` is the link's, while the player hasn't picked.
 */
export function IdeaIndexNotes({
  state,
  slug,
}: {
  state: ReturnType<typeof useIdeaIndex>;
  slug: string | null;
}) {
  if (state.status === 'error') {
    return (
      <LoadError
        message="Couldn't load the deck ideas. Commanders still work."
        onRetry={state.retry}
      />
    );
  }
  if (state.status === 'ready' && slug && !findIdea(state.index, slug)) {
    return (
      <p className="commander-finder-note" role="status">
        That deck idea isn&apos;t on the list any more. Showing every commander.
      </p>
    );
  }
  return null;
}
