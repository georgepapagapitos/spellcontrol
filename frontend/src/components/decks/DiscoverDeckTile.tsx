import './DiscoverDeckTile.css';
import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { ColorPip } from '@/components/shared/ManaSymbol';
import { Chip } from '@/components/shared/Chip';
import { MeterBar } from '@/components/shared/MeterBar';
import { UserAvatar } from '@/components/profile/UserAvatar';
import { useCardThumb } from '@/lib/cards/card-thumbs';
import { scryfallArtCrop } from '@/lib/offline/slim-to-scryfall';
import { formatMoney } from '@/lib/collection/format-money';
import { formatSocialCount } from '@/lib/social/social-proof';
import { formatRelativeTime } from '@/lib/util/format-time';
import { formatIdentity } from '@/lib/social/display-name';
import {
  officialSourceLabel,
  officialSourceLine,
  PRECONS_SHELF_PATH,
} from '@/lib/social/official-source';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import {
  bracketBadge,
  bracketAriaWithEstimate,
  formatBracketLabel,
} from '@/lib/deck-analysis/format-bracket-label';
import { LikeButton } from './LikeButton';
import { BookmarkButton } from './BookmarkButton';
import { ColorIdentityBar } from '@/components/shared/ColorIdentityBar';
import { Surface } from '@/components/shared/Surface';
import { SeparatedList } from '@/components/shared/SeparatedList';
import type { DeckFormat } from '@/deck-builder/types/index';
import type { DiscoverDeck } from '@/lib/discover/discover-client';

export type DiscoverTileView = 'grid' | 'list';

function formatLabel(format: string): string {
  return DECK_FORMAT_CONFIGS[format as DeckFormat]?.label ?? format;
}

/** List view's in-body stats facts: views, copies and likes, each
 *  individually thresholded. Rendered through SeparatedList, so a dot never
 *  ends a line ("123k views · 9.9k copies ·" over "4.3k likes", E1169). */
function socialFacts(deck: DiscoverDeck): string[] {
  const views = formatSocialCount(deck.viewCount);
  const copies = formatSocialCount(deck.copyCount);
  const likes = formatSocialCount(deck.likeCount);
  return [
    views && `${views} views`,
    copies && `${copies} copies`,
    likes && `${likes} likes`,
  ].filter((s): s is string => s != null);
}

/**
 * Grid banner's on-art overlay facts: views/copies (thresholded exactly like
 * `socialFacts`) plus recency, which has no floor (a publish date is never
 * "noise", unlike a single-digit view count). Likes are dropped here:
 * LikeButton already carries that state via its own aria-pressed heart, so
 * the banner spends its one line on recency instead of repeating a count
 * that's shown nowhere else as a number anyway (LikeButton itself never
 * renders one). Never empty: `formatRelativeTime` always returns something.
 */
function bannerFacts(deck: DiscoverDeck): string[] {
  const views = formatSocialCount(deck.viewCount);
  const copies = formatSocialCount(deck.copyCount);
  const parts = [views && `${views} views`, copies && `${copies} copies`].filter(
    (s): s is string => s != null
  );
  parts.push(formatRelativeTime(deck.publishedAt));
  return parts;
}

function tileAriaLabel(
  deck: DiscoverDeck,
  social: string | null,
  buildablePercent: number | null
): string {
  const parts = [deck.name, formatLabel(deck.format)];
  if (deck.bracket != null) {
    parts.push(
      deck.estimatedBracket != null && deck.estimatedBracket !== deck.bracket
        ? bracketAriaWithEstimate(deck.bracket, deck.estimatedBracket, deck.estimatedBracketFloor)
        : formatBracketLabel(deck.bracket)
    );
  }
  if (deck.colorIdentity.length > 0) parts.push(deck.colorIdentity.join(''));
  // usd: a dollar estimate
  parts.push(formatMoney(deck.estimatedValueUsd, { currency: 'USD' }));
  if (social) parts.push(social);
  if (buildablePercent != null) parts.push(`${buildablePercent}% buildable from your collection`);
  return parts.join(', ');
}

interface Props {
  deck: DiscoverDeck;
  view: DiscoverTileView;
  /** Percent of the deck's distinct cards the viewer already owns — null
   *  when the viewer is a guest or has an empty collection (no meter). */
  buildablePercent?: number | null;
  /** Fired after a confirmed unbookmark (w2-likes-bookmarks). SavedDecksPage
   *  passes this to splice the tile out of its list immediately; Discover
   *  leaves it undefined — a like/bookmark there never removes the tile. */
  onUnsaved?: (slug: string) => void;
  /** Rendered on the precons shelf (`?source=precons`): an official precon's
   *  credit is plain text there, not a link back to the same page. */
  onPreconsShelf?: boolean;
}

/**
 * One public-deck tile — the real `DecksIndexPage`/`PublicProfilePage`
 * card precedent (`.decks-index-card` family), not the invented
 * stretched-link mechanic: `position: relative` on the `<li>`, an in-flow
 * `<Link>` wrapping the tile's real visible content (art/name/badges/
 * pips/stats), and the owner attribution as a genuinely separate sibling
 * `<Link>` — never nested inside the first (nesting `<a>` inside `<a>` is
 * invalid HTML and would double-fire navigation). The Like/Bookmark corner
 * actions (w2-likes-bookmarks) are a third sibling for the same reason, and
 * the buildable/value footer (tile system v2) a fourth, so the visual stack
 * (banner → colorbar → name/chips → owner → footer) can render bottom-to-top
 * in DOM order with zero JS reordering.
 *
 * `view` drives the parent `<ul>`'s `is-grid`/`is-list` class. List stays the
 * original compact-row design (thumbnail + text) unchanged; grid is the art-
 * banner tile (tile system v2, pass 2a of the visual-richness program) — art
 * banner with on-art overlay stats, a segmented color-identity bar, an
 * avatar-attributed owner line, and a buildable-or-value footer. Hover quick-
 * actions (Open + relocated Like/Bookmark) are grid + hover-capable only.
 */
export function DiscoverDeckTile({
  deck,
  view,
  buildablePercent = null,
  onUnsaved,
  onPreconsShelf = false,
}: Props) {
  // The deck's own printing first; the by-name lookup lands on Scryfall's
  // default printing, which is the wrong art for a Secret Lair commander.
  // A deck with no commander at all (any non-Commander format) has neither,
  // so the last resort is the deck's own cover art (`ogArtCrop` — #2449's
  // "every deck gets cover art": the owner's pick, else the commander, else
  // the deck's signature card) rather than the colorless swatch (E482).
  // The art crop, as every other deck tile shows: the full card put the
  // printed title bar at the top of the banner, under the quick actions.
  const direct = deck.commanderImageNormal ? scryfallArtCrop(deck.commanderImageNormal) : undefined;
  const resolved = useCardThumb(direct ? undefined : (deck.commanderName ?? undefined), 'art_crop');
  const thumb = direct ?? resolved ?? deck.ogArtCrop ?? undefined;
  const social = socialFacts(deck);
  const isGrid = view === 'grid';
  const ownerName = formatIdentity({
    username: deck.ownerUsername,
    displayName: deck.ownerDisplayName,
  }).primary;

  return (
    <Surface as="li" variant="sleeve" className="decks-index-card discover-tile">
      <Link
        to={`/d/${deck.slug}`}
        className="decks-index-card-link discover-tile-link"
        aria-label={tileAriaLabel(
          deck,
          social.length > 0 ? social.join(' · ') : null,
          buildablePercent
        )}
      >
        {isGrid ? (
          <span className="discover-tile-banner">
            {thumb ? (
              <img
                className="decks-index-card-art"
                src={thumb}
                alt=""
                aria-hidden="true"
                loading="lazy"
              />
            ) : (
              <span className="decks-index-card-banner" aria-hidden="true">
                {/* Pips only when the colours are known. An empty
                    colorIdentity on a no-commander deck means the listing
                    derives colours from a commander only (deckColorIdentity
                    on the backend), not that the deck is colourless, so a
                    colorless pip here would be false. Such decks get their
                    cover art (ogArtCrop) above instead (E482). */}
                {deck.colorIdentity.length > 0 && (
                  <span className="decks-index-card-banner-pips">
                    {deck.colorIdentity.map((c) => (
                      <ColorPip key={c} color={c} />
                    ))}
                  </span>
                )}
              </span>
            )}
            <span className="discover-tile-banner-stats" aria-hidden="true">
              <SeparatedList truncate plain>
                {bannerFacts(deck).map((fact) => (
                  <span key={fact}>{fact}</span>
                ))}
              </SeparatedList>
            </span>
          </span>
        ) : (
          thumb && (
            <img
              className="decks-index-card-art"
              src={thumb}
              alt=""
              aria-hidden="true"
              loading="lazy"
            />
          )
        )}
        {isGrid && <ColorIdentityBar colors={deck.colorIdentity} />}
        <div className="decks-index-card-body">
          <div className="decks-index-card-name">
            <span className="discover-tile-name" title={deck.name}>
              {deck.name}
            </span>
          </div>
          <div className="decks-index-card-meta">
            {deck.colorIdentity.length > 0 && (
              <span className="decks-index-card-pips">
                {deck.colorIdentity.map((c) => (
                  <ColorPip key={c} color={c} />
                ))}
              </span>
            )}
            <Chip className="deck-format-badge">{formatLabel(deck.format)}</Chip>
            {deck.bracket != null && (
              <Chip className="deck-bracket-badge">
                {bracketBadge(deck.bracket, deck.estimatedBracket, deck.estimatedBracketFloor)}
              </Chip>
            )}
          </div>
          {!isGrid && (
            <div className="discover-tile-stats">
              <span className="discover-tile-value">
                {/* usd: a dollar estimate */}
                {formatMoney(deck.estimatedValueUsd, { currency: 'USD' })}
              </span>
              {/* Plain: the link's aria-label already names these. */}
              <SeparatedList plain className="discover-tile-social">
                {social.map((fact) => (
                  <span key={fact}>{fact}</span>
                ))}
              </SeparatedList>
            </div>
          )}
          {!isGrid && buildablePercent != null && (
            <div className="discover-tile-buildable">
              <MeterBar value={buildablePercent} className="discover-tile-buildable-bar" />
              <span className="discover-tile-buildable-label">{buildablePercent}% buildable</span>
            </div>
          )}
        </div>
      </Link>
      {deck.officialSource ? (
        // An official precon credits its product, not the account that lists
        // it: no avatar, no profile link (style-guide/social.md § Official
        // precons). On the precons shelf itself it is plain text, since a link
        // there would lead back to the page the visitor is on. The text sits
        // bare, outside the `> span` a handle truncates in, so a long product
        // line wraps in full instead of losing its set name or year.
        onPreconsShelf ? (
          <p className="discover-tile-owner discover-tile-owner--official">
            {officialSourceLine(deck.officialSource)}
          </p>
        ) : (
          <Link
            to={PRECONS_SHELF_PATH}
            className="discover-tile-owner discover-tile-owner--official"
            aria-label={officialSourceLabel(deck.officialSource)}
          >
            {officialSourceLine(deck.officialSource)}
          </Link>
        )
      ) : isGrid ? (
        <Link
          to={`/u/${deck.ownerUsername}`}
          className="discover-tile-owner"
          aria-label={`By ${ownerName}`}
        >
          <UserAvatar imageUrl={deck.ownerAvatarUrl} name={ownerName} size={20} />
          <span>{ownerName}</span>
        </Link>
      ) : (
        <Link to={`/u/${deck.ownerUsername}`} className="discover-tile-owner">
          {/* In a span so a long handle ends in an ellipsis, not a clip. */}
          <span>by {ownerName}</span>
        </Link>
      )}
      {isGrid &&
        (buildablePercent != null ? (
          <div className="discover-tile-footer discover-tile-buildable">
            <MeterBar value={buildablePercent} className="discover-tile-buildable-bar" />
            <span className="discover-tile-buildable-label">{buildablePercent}% buildable</span>
          </div>
        ) : deck.estimatedValueUsd != null ? (
          <div className="discover-tile-footer discover-tile-value-footer">
            {/* usd: a dollar estimate */}
            {formatMoney(deck.estimatedValueUsd, { currency: 'USD' })}
          </div>
        ) : null)}
      <div className="tile-actions">
        {isGrid && (
          <Link
            to={`/d/${deck.slug}`}
            className="discover-tile-open-pill"
            aria-hidden="true"
            tabIndex={-1}
          >
            <ArrowUpRight width={12} height={12} strokeWidth={2} aria-hidden />
            Open
          </Link>
        )}
        <LikeButton
          slug={deck.slug}
          initialLiked={deck.likedByViewer}
          initialCount={deck.likeCount}
        />
        <BookmarkButton
          slug={deck.slug}
          initialBookmarked={deck.bookmarkedByViewer}
          onChange={onUnsaved ? (bookmarked) => !bookmarked && onUnsaved(deck.slug) : undefined}
        />
      </div>
    </Surface>
  );
}

/** 8-12 skeleton tiles reads as a real grid row or two, not a guess at the
 *  page's eventual length. */
export const DISCOVER_SKELETON_COUNT = 10;

/** Skeleton tile matching the real tile's box dimensions (art band + name/
 *  meta/stats lines), so the loading grid doesn't jump when real tiles
 *  swap in. Shares the app's one `skeleton-shimmer` keyframe. `view` picks
 *  the grid-banner vs list-thumbnail art shape, mirroring the real tile —
 *  the grid art shape is the same `aspect-ratio: 16/9` box the real banner
 *  reserves, so there's no swap-in size jump either. */
export function DiscoverTileSkeleton({ view }: { view: DiscoverTileView }) {
  return (
    <Surface
      as="li"
      variant="sleeve"
      className={`decks-index-card discover-tile-skeleton${view === 'list' ? ' discover-tile-skeleton--list' : ''}`}
      aria-hidden="true"
    >
      <span className="discover-tile-skeleton-art" />
      <div className="discover-tile-skeleton-body">
        <span className="discover-tile-skeleton-bar discover-tile-skeleton-bar--name" />
        <span className="discover-tile-skeleton-bar discover-tile-skeleton-bar--meta" />
        <span className="discover-tile-skeleton-bar discover-tile-skeleton-bar--stats" />
      </div>
    </Surface>
  );
}
