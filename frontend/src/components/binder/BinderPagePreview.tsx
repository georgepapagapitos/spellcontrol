import { createPortal } from 'react-dom';
import { Boxes, Layers, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { BinderPage, EnrichedCard, PocketSize } from '@/types/index';
import { CardPreview, type CardPreviewAction } from '@/components/card/CardPreview';
import { useLockBodyScroll } from '@/lib/overlays/use-lock-body-scroll';
import { SnapCarousel, type SnapCarouselHandle } from '@/components/card/SnapCarousel';
import { useSwipeDownDismiss } from '@/lib/overlays/use-swipe-down-dismiss';
import { useSheetExit } from '@/lib/overlays/use-sheet-exit';
import { useAllocations, type AllocationInfo } from '@/lib/collection/allocations';
import { classifyFoil } from '@/lib/cards/foil-style';
import { IconButton } from '@/components/shared/Button';
import { FoilShimmer } from '@/components/shared/FoilShimmer';
import '@/styles/deck-builder-binder-slot.css';
import './BinderPagePreview.css';

export interface InnerCardScope {
  cards: EnrichedCard[];
  index: number;
  sectionLabels: string[];
  pageNumbers: number[];
  totalPages: number;
}

interface Props {
  pages: BinderPage[];
  /** Per-page sub-label (e.g. section name). Parallel array to `pages`. */
  pageLabels: string[];
  /**
   * Per-page "Vol N" label, parallel to `pages` — present only when the
   * binder is over its fixed capacity and so reads as more than one physical
   * book (`lib/binder/binder-volumes.ts`). Omitted entirely for a binder that fits
   * in one book, so a single-volume binder never shows "Vol 1".
   */
  volumeLabels?: string[];
  startPageIndex: number;
  pocketSize: PocketSize;
  binderName: string;
  /**
   * Resolve a tapped card to the scope used by the inner CardPreview
   * (which list to walk for prev/next, where to start, etc). Return null
   * to no-op the tap.
   */
  resolveCard: (card: EnrichedCard) => InnerCardScope | null;
  onClose: () => void;
  /** Forwarded to the inner CardPreview's Edit button. */
  onEditCard?: (card: EnrichedCard) => void;
  /** Extra per-card actions (e.g. "Set cover") forwarded to the inner CardPreview's icon bar. */
  getCardActions?: (card: EnrichedCard | undefined) => CardPreviewAction[];
  /** The inner card preview's lead section (why the card is in this binder). */
  renderCardMeta?: (card: EnrichedCard | undefined) => ReactNode;
  /** Group-printings qty by copyId — forwarded to inner CardPreview's ×N tag. */
  qtyByCopyId?: Map<string, number>;
  /**
   * The copy a "where is my copy" link opened the viewer for. Its pocket is
   * marked for as long as the viewer is open.
   */
  locatedCopyId?: string;
}

// Pages within this many slides of the focus mount their full pocket grid;
// the rest render as bare placeholder slides that hold the scroll slot only.
// Mirrors CardPreview's windowing — keeps the carousel light on large binders
// without disturbing native scroll-snap (every page keeps a sized slide div).
const PAGE_WINDOW_RADIUS = 5;

/** Clicks on these are clicks on empty space — they close the page viewer. */
function isEmptySpace(el: EventTarget): boolean {
  return (
    el instanceof HTMLElement &&
    (el.classList.contains('binder-pages-backdrop') ||
      el.classList.contains('binder-pages-stage') ||
      el.classList.contains('binder-pages-track') ||
      el.classList.contains('binder-pages-topbar'))
  );
}

export function BinderPagePreview({
  pages,
  pageLabels,
  volumeLabels,
  startPageIndex,
  pocketSize,
  binderName,
  resolveCard,
  onClose,
  onEditCard,
  getCardActions,
  renderCardMeta,
  qtyByCopyId,
  locatedCopyId,
}: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const carousel = useRef<SnapCarouselHandle>(null);

  // Each page is one carousel slide. (Double-sided binders are modeled as
  // pocketSize-per-side already; the back of a sheet is its own page in the
  // pages[] list.)
  const cols = pocketSize === 4 ? 2 : pocketSize === 12 ? 4 : 3;
  const rows = pocketSize === 4 ? 2 : 3;
  // Page rectangle aspect = (cols × card-w) : (rows × card-h). Lets each
  // pocket land at the natural 5:7 card aspect regardless of pocket count
  // (4-pocket → 5:7, 9-pocket → 5:7, 12-pocket → 20:21 wide).
  const slideAspect = `${cols * 5} / ${rows * 7}`;
  // Same ratio expressed as width÷height — used by --slide-size to bound
  // the slide width by viewport height, so 12-pocket (wider) pages can
  // grow more on short viewports than tall 9-pocket pages.
  const pageAspectRatio = (cols * 5) / (rows * 7);

  const [selected, setSelected] = useState(startPageIndex);

  const [innerCard, setInnerCard] = useState<InnerCardScope | null>(null);

  // O(1) lookup from card → flat page index, so we can keep the flipbook in
  // sync as the user navigates cards in the inner CardPreview.
  const cardToPageIndex = useMemo(() => {
    const m = new Map<EnrichedCard, number>();
    pages.forEach((p, i) => {
      p.slots.forEach((slot) => {
        if (slot && !m.has(slot)) m.set(slot, i);
      });
    });
    return m;
  }, [pages]);

  // Follow-along: when the user navigates to a card on a DIFFERENT page in the
  // inner CardPreview, snap the background flipbook to that page. Instant
  // (not smooth) so the background change reads as "stays in sync with the
  // foreground" rather than as its own scrolling animation.
  useEffect(() => {
    if (!innerCard) return;
    const card = innerCard.cards[innerCard.index];
    if (!card) return;
    const targetPage = cardToPageIndex.get(card);
    if (targetPage === undefined || targetPage === selected) return;
    carousel.current?.scrollTo(targetPage, 'instant');
  }, [innerCard, cardToPageIndex, selected]);

  useLockBodyScroll();

  // Symmetric exit: every flipbook dismiss path plays sheet-fall, then
  // unmounts — same treatment as the inner CardPreview.
  const { isClosing, beginClose, onAnimationEnd, exitStyle } = useSheetExit(onClose);

  const { isDragging, touchHandlers } = useSwipeDownDismiss({
    onDismiss: beginClose,
    sheetRef,
    trackRef,
  });

  // The hook drives the drag offset imperatively on the sheet. Clear that
  // inline transform once the gesture ends (and we're not dismissing) so the
  // CSS snap-back transition animates the sheet home; a dismiss leaves it for
  // the sheet-fall keyframe. Mirrors CardPreview.
  useLayoutEffect(() => {
    if (isDragging || isClosing) return;
    const sheet = sheetRef.current;
    if (sheet) sheet.style.transform = '';
  }, [isDragging, isClosing]);

  const allocations = useAllocations();

  const handleCardTap = (card: EnrichedCard) => {
    const scope = resolveCard(card);
    if (scope) setInnerCard(scope);
  };

  if (pages.length === 0) return null;

  // Same model as CardPreview: the sheet is a transparent transform carrier
  // (only the opaque binder page + info panel rise); the dim sits on the
  // backdrop, which stays put, fades in/out (.is-closing), and carries the
  // page shape (--page-w-ratio drives --bp-page-w).
  const backdropStyle = { ['--page-w-ratio' as string]: pageAspectRatio } as React.CSSProperties;

  // Where this page sits (the top bar) and what's on it (the panel), each said
  // once. A search leaves only matching pages, so the physical page number and
  // the position in this run diverge; say both only then.
  const current = pages[selected];
  const unfiltered = pages[pages.length - 1]?.pageNum === pages.length;
  const pagePos = unfiltered
    ? `Page ${current?.pageNum} of ${pages.length}`
    : `Page ${current?.pageNum} · ${selected + 1} of ${pages.length} shown`;
  const currentVolume = volumeLabels?.[selected];
  const where = currentVolume ? `${currentVolume} · ${pagePos}` : pagePos;
  const currentLabel = pageLabels[selected] ?? '';
  // Said in the live region while the marked pocket's page is showing.
  const locatedSlot = locatedCopyId
    ? (current?.slots.findIndex((c) => c?.copyId === locatedCopyId) ?? -1)
    : -1;
  const locatedCard = locatedSlot >= 0 ? current?.slots[locatedSlot] : null;
  const located = locatedCard ? `${locatedCard.name} in pocket ${locatedSlot + 1}` : '';
  const context = [currentLabel, located].filter(Boolean).join(' · ');
  const announced = [where, currentLabel, located].filter(Boolean).join(', ');

  return createPortal(
    <>
      <div
        className={`binder-pages-backdrop${isClosing ? ' is-closing' : ''}`}
        // Empty space closes — the backdrop, the stage around the page, the
        // gaps between pages, the top bar (as in CardPreview). A pocket opens
        // its card; nothing in the panel is empty space.
        onClick={(e) => {
          e.stopPropagation();
          if (isEmptySpace(e.target)) beginClose();
        }}
        role="presentation"
        style={backdropStyle}
      >
        <div
          ref={sheetRef}
          className={`binder-pages-sheet${isDragging ? ' is-dragging' : ''}${
            isClosing ? ' is-closing' : ''
          }`}
          role="dialog"
          aria-modal="true"
          aria-label={`${binderName} pages`}
          style={exitStyle}
          onAnimationEnd={onAnimationEnd}
          {...touchHandlers}
        >
          <IconButton
            className="card-preview-close"
            onClick={(e) => {
              e.stopPropagation();
              beginClose();
            }}
            label="Close pages"
            icon={<X width={20} height={20} strokeWidth={1.8} />}
          />
          <div className="binder-pages-stage">
            <div className="binder-pages-topbar">
              <span className="binder-pages-pos">{where}</span>
              <span className="card-preview-grabber" aria-hidden="true" />
            </div>
            <SnapCarousel
              ref={carousel}
              trackRef={trackRef}
              count={pages.length}
              index={selected}
              onIndexChange={setSelected}
              windowRadius={PAGE_WINDOW_RADIUS}
              keysEnabled={!innerCard}
              className="binder-pages-track"
              prevLabel="Previous page"
              nextLabel="Next page"
              slideClassName="binder-pages-slide"
              label="Binder pages"
              renderSlide={(i) => (
                <SlideGrid
                  slots={pages[i].slots}
                  cols={cols}
                  rows={rows}
                  aspect={slideAspect}
                  allocations={allocations}
                  locatedCopyId={locatedCopyId}
                  onTapCard={handleCardTap}
                />
              )}
            />
          </div>

          {/* A fixed-height panel: its text wraps or clips inside it and can
              never size the layout (a long section line once widened the
              whole sheet and pushed the page off-screen). */}
          <div className="binder-pages-panel">
            <div className="binder-pages-name" title={binderName}>
              {binderName}
            </div>
            <div className="binder-pages-context">{context}</div>
            {pages.length > 2 && (
              // Jump anywhere in a long binder without swiping page by page.
              // Its own touches never reach the sheet's swipe-down dismiss.
              <input
                type="range"
                className="binder-pages-scrubber"
                min={0}
                max={pages.length - 1}
                value={selected}
                aria-label="Page"
                aria-valuetext={where}
                onChange={(e) => carousel.current?.scrollTo(Number(e.target.value), 'instant')}
                onTouchStart={(e) => e.stopPropagation()}
              />
            )}
          </div>
          <div className="sr-only" aria-live="polite">
            {announced}
          </div>
        </div>
      </div>

      {innerCard && (
        <CardPreview
          source="binder"
          cards={innerCard.cards}
          index={innerCard.index}
          binderName={binderName}
          sectionLabels={innerCard.sectionLabels}
          pageNumbers={innerCard.pageNumbers}
          totalPages={innerCard.totalPages}
          getStackAllocations={(i) => {
            const c = innerCard.cards[i];
            const a = c ? allocations.get(c.copyId) : null;
            return a ? [a] : [];
          }}
          getStackQty={(i) => {
            const c = innerCard.cards[i];
            return c ? (qtyByCopyId?.get(c.copyId) ?? 1) : 1;
          }}
          getActions={getCardActions ? (i) => getCardActions(innerCard.cards[i]) : undefined}
          renderPanelMeta={renderCardMeta ? (i) => renderCardMeta(innerCard.cards[i]) : undefined}
          onIndexChange={(i) => setInnerCard((prev) => (prev ? { ...prev, index: i } : prev))}
          onClose={() => setInnerCard(null)}
          onEdit={
            onEditCard
              ? (c) => {
                  setInnerCard(null);
                  onEditCard(c);
                }
              : undefined
          }
        />
      )}
    </>,
    document.body
  );
}

function SlideGrid({
  slots,
  cols,
  rows,
  aspect,
  allocations,
  locatedCopyId,
  onTapCard,
}: {
  slots: (EnrichedCard | null)[];
  cols: number;
  rows: number;
  aspect: string;
  allocations: Map<string, AllocationInfo>;
  locatedCopyId?: string;
  onTapCard: (card: EnrichedCard) => void;
}) {
  return (
    <div
      className="binder-pages-page"
      style={{
        gridTemplateColumns: `repeat(${cols}, 1fr)`,
        gridTemplateRows: `repeat(${rows}, 1fr)`,
        aspectRatio: aspect,
      }}
    >
      {slots.map((card, i) => (
        <Cell
          key={i}
          card={card}
          allocation={card ? (allocations.get(card.copyId) ?? null) : null}
          located={!!card && card.copyId === locatedCopyId}
          onTap={onTapCard}
        />
      ))}
    </div>
  );
}

function Cell({
  card,
  allocation,
  located,
  onTap,
}: {
  card: EnrichedCard | null;
  allocation: AllocationInfo | null;
  located: boolean;
  onTap: (card: EnrichedCard) => void;
}) {
  if (!card) return <div className="binder-pages-cell empty" />;
  const foilStyle = classifyFoil(card);
  // The deck link is the pocket button's sibling, not its child: a link inside
  // a button fails axe nested-interactive. The wrapper is the grid item.
  return (
    <div className={`binder-pages-cell-wrap${located ? ' is-located' : ''}`}>
      <button
        type="button"
        aria-current={located || undefined}
        className={`binder-pages-cell${card.foil ? ` is-foil foil-${foilStyle}` : ''}${
          allocation ? ' is-allocated' : ''
        }`}
        onClick={() => onTap(card)}
        aria-label={`Open ${card.name}${card.foil ? ' (foil)' : ''}${
          allocation
            ? ` (in ${allocation.ownerKind === 'cube' ? 'cube' : 'deck'}: ${allocation.ownerName})`
            : ''
        }`}
      >
        {card.imageNormal ? (
          <CellImage src={card.imageNormal} alt={card.name} />
        ) : (
          <span className="binder-pages-cell-fallback">{card.name}</span>
        )}
        {card.foil && <FoilShimmer seed={card.copyId} />}
      </button>
      {allocation && (
        <Link
          to={
            allocation.ownerKind === 'cube'
              ? `/decks/cube/${allocation.ownerId}`
              : `/decks/${allocation.ownerId}`
          }
          className="art-badge slot-deck-badge"
          data-identity="one"
          style={
            {
              '--identity-color':
                allocation.ownerKind === 'cube'
                  ? 'var(--cube-color)'
                  : allocation.ownerColor || 'var(--accent)',
            } as React.CSSProperties
          }
          title={`In ${allocation.ownerKind === 'cube' ? 'cube' : 'deck'}: ${allocation.ownerName}`}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Open ${allocation.ownerKind === 'cube' ? 'cube' : 'deck'} ${allocation.ownerName}`}
        >
          {allocation.ownerKind === 'cube' ? (
            <Boxes width={9} height={9} strokeWidth={2.2} aria-hidden />
          ) : (
            <Layers width={9} height={9} strokeWidth={2.2} aria-hidden />
          )}
        </Link>
      )}
    </div>
  );
}

// Pocket thumbnail with a skeleton placeholder until the art loads — the
// grid analogue of CardPreview's hero skeleton (shared skeleton-shimmer
// keyframe). One image per cell and binder slots are immutable while the
// flipbook is open, so a local boolean is the per-cell equivalent of
// CardPreview's id-keyed imgLoaded map.
function CellImage({ src, alt }: { src: string; alt: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <>
      {!loaded && <div className="binder-pages-cell-skeleton" aria-hidden="true" />}
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        draggable={false}
        // Cached images can be complete before onLoad attaches — mark
        // loaded on mount so the skeleton doesn't linger forever.
        ref={(el) => {
          if (el?.complete && el.naturalWidth > 0) setLoaded(true);
        }}
        onLoad={() => setLoaded(true)}
      />
    </>
  );
}
