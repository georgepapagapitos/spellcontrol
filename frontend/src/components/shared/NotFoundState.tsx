import { EmptyState } from './EmptyState';
import { Button } from './Button';
import { useDocumentTitle } from '@/lib/util/use-document-title';

interface Props {
  /** The page's h1 and the tab's title: what is missing, no trailing period
   *  ("Deck not found", "Link not found"). */
  title: string;
  /** One sentence: why it might be gone. */
  hint: string;
  /** The one way back, to the place that lists what was missing. */
  action: { label: string; to: string };
}

/**
 * The one not-found state (STYLE_GUIDE components § Empty states, "Not
 * found"): an unknown route, a deck, binder, list, cube or pod that is gone,
 * a dead share link or profile. Heading, one sentence, one action back to a
 * useful place, on the shared `EmptyState`, so every dead end reads the same
 * inside the app and on a public page. The tab says what the page says.
 * `src/test/not-found-state.test.ts` fails on a not-found surface that skips it.
 */
export function NotFoundState({ title, hint, action }: Props) {
  useDocumentTitle(title);
  return (
    <EmptyState
      taglineAs="h1"
      tagline={title}
      hint={hint}
      actions={
        <Button variant="primary" to={action.to}>
          {action.label}
        </Button>
      }
    />
  );
}
