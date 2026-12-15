import { Link } from 'react-router-dom';
import './ForkedFromBadge.css';

interface Props {
  forkedFrom: { slug: string; ownerUsername: string; deckName: string };
  /** The origin is an official precon. The caller decides what to trust: the
   *  owner's editor reads its own stamp (`isOfficialFork`), a public page only
   *  the server-verified flag. */
  official?: boolean;
}

/**
 * Copy-lineage line: "Forked from {deck} by @{username}", the whole sentence
 * one focusable link to the origin deck's public page. A copy of an official
 * precon names the product instead, "Copied from the {deck} precon", since the
 * house account that lists precons didn't build them (style-guide/social.md
 * § Official precons). Stamped once at copy time (see copy-shared-deck.ts) and
 * never re-resolved live — if the origin is later unpublished the link 404s,
 * the same point-in-time-snapshot tradeoff already accepted for game-night
 * RSVP display names.
 */
export function ForkedFromBadge({ forkedFrom, official = false }: Props) {
  return (
    <p className="forked-from-badge">
      <Link to={`/d/${forkedFrom.slug}`} className="forked-from-badge-link">
        {official
          ? `Copied from the ${forkedFrom.deckName} precon`
          : `Forked from ${forkedFrom.deckName} by @${forkedFrom.ownerUsername}`}
      </Link>
    </p>
  );
}
