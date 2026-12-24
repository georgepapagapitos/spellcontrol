import { Layers, Boxes } from 'lucide-react';
// Binder card grid: sections, pages, slots, foil ring. Co-located here (not
// just in BinderView/BinderListView) so BinderEditorPreview/-Strip (a
// separate lazy chunk from BinderPage) also gets it.
import '@/styles/deck-builder-binder-slot.css';
import '@/styles/binder-grid-slots.css';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import type { EnrichedCard } from '@/types/index';
import { isLand } from '@spellcontrol/binder-routing';
import { truncateLongWords } from '@/lib/binder/slot-text';
import { getSafeViewport } from '@/lib/overlays/popover-placement';
import { CardPreviewContext } from './CardPreviewContext';
import { getSetMap, type SetMap } from '@/lib/api';
import { formatCardPrice } from '@/lib/collection/format-money';
import { useAllocations } from '@/lib/collection/allocations';
import { PriceOverrideBadge } from '@/components/shared/PriceOverrideBadge';
import { ArtBadge } from '@/components/shared/ArtBadge';
import { SeparatedList } from '@/components/shared/SeparatedList';

interface Props {
  card: EnrichedCard | null;
  showImage?: boolean;
}

interface TooltipPos {
  x: number;
  y: number;
}

const TIP_MARGIN = 8;
const VIEWPORT_PAD = 6;

// Hover-capable pointers (real mouse/trackpad) get the floating tooltip on
// mouseenter. Click/tap opens the CardPreview modal on every device.
//
// `(hover: hover)` alone is unreliable on Chrome/Android, which often reports
// hover capability as true because the device *could* connect a stylus or
// mouse — even when the user is tapping with a finger. Combine with
// `(pointer: coarse)` so a coarse primary pointer (finger) suppresses the
// hover tooltip regardless.
const hasHover =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(hover: hover)').matches &&
  !window.matchMedia('(pointer: coarse)').matches;

export function CardSlot({ card, showImage }: Props) {
  const preview = useContext(CardPreviewContext);
  const previewOpen = preview?.isPreviewOpen ?? false;
  const allocations = useAllocations();
  const [hovered, setHovered] = useState(false);

  // Mouseenter from a slot underneath the preview modal still fires (the
  // backdrop doesn't capture pointer events from React's synthetic system),
  // so a stale tooltip would float over the carousel. Force-hide whenever
  // a preview is open.
  const [prevPreviewOpen, setPrevPreviewOpen] = useState(previewOpen);
  if (prevPreviewOpen !== previewOpen) {
    setPrevPreviewOpen(previewOpen);
    if (previewOpen) setHovered(false);
  }
  const [pos, setPos] = useState<TooltipPos | null>(null);
  const [imgError, setImgError] = useState(false);
  const [setMap, setSetMap] = useState<SetMap | null>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);

  const [prevImageNormal, setPrevImageNormal] = useState(card?.imageNormal);
  if (prevImageNormal !== card?.imageNormal) {
    setPrevImageNormal(card?.imageNormal);
    setImgError(false);
  }

  // Lazy-load the set map the first time a tooltip actually opens, so binder
  // pages that never get hovered don't trigger the fetch.
  useEffect(() => {
    if (!hovered || setMap) return;
    let cancelled = false;
    getSetMap()
      .then((m) => {
        if (!cancelled) setSetMap(m);
      })
      .catch(() => {
        /* fall back to text-only set line */
      });
    return () => {
      cancelled = true;
    };
  }, [hovered, setMap]);

  // Measure the rendered tooltip and pick the best placement around the slot:
  // right → left → below → above, with viewport clamping. Measuring the real DOM
  // (instead of estimating) keeps tall tooltips from getting cut off after the
  // card image loads.
  const reposition = useCallback(() => {
    const slot = slotRef.current;
    const tip = tooltipRef.current;
    if (!slot || !tip) return;
    const slotRect = slot.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const tipW = tipRect.width;
    const tipH = tipRect.height;
    const safe = getSafeViewport();
    const vw = safe.right;
    const vh = safe.bottom;
    const safeTop = safe.top;

    const fitsRight = slotRect.right + TIP_MARGIN + tipW <= vw - VIEWPORT_PAD;
    const fitsLeft = slotRect.left - TIP_MARGIN - tipW >= VIEWPORT_PAD;
    const fitsBelow = slotRect.bottom + TIP_MARGIN + tipH <= vh - VIEWPORT_PAD;

    let x: number;
    let y: number;
    if (fitsRight) {
      x = slotRect.right + TIP_MARGIN;
      y = slotRect.top;
    } else if (fitsLeft) {
      x = slotRect.left - TIP_MARGIN - tipW;
      y = slotRect.top;
    } else {
      x = Math.round(slotRect.left + slotRect.width / 2 - tipW / 2);
      y = fitsBelow ? slotRect.bottom + TIP_MARGIN : slotRect.top - TIP_MARGIN - tipH;
    }

    x = Math.max(VIEWPORT_PAD, Math.min(x, vw - tipW - VIEWPORT_PAD));
    y = Math.max(safeTop + VIEWPORT_PAD, Math.min(y, vh - tipH - VIEWPORT_PAD));

    setPos((prev) => (prev && prev.x === x && prev.y === y ? prev : { x, y }));
  }, []);

  // Position once after render, and again whenever something that affects size changes.
  useLayoutEffect(() => {
    if (!hovered) return;
    reposition();
  }, [hovered, card, imgError, reposition]);

  // Close the tooltip on scroll (any scrollable ancestor) and reposition on resize.
  useEffect(() => {
    if (!hovered) return;
    const onScroll = () => setHovered(false);
    const onResize = () => reposition();
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [hovered, reposition]);

  const show = () => {
    if (hasHover && !previewOpen) setHovered(true);
  };
  const hide = () => {
    setHovered(false);
    setPos(null);
  };
  const handleClick = () => {
    if (card) preview?.openCard(card);
  };
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleClick();
    }
  };

  if (!card) return <div className="slot empty" />;

  const cls = getSlotClass(card);
  const displayName = truncateLongWords(card.name);
  const allocation = allocations.get(card.copyId);
  // Group-printings mode: paint a small ×N badge in the corner when the
  // slot is standing in for multiple copies of the same printing. Mirrors
  // the collection grid's qty pill so the affordance is consistent.
  const groupedQty = preview?.qtyByCopyId?.get(card.copyId) ?? 1;

  const menu = preview?.cardMenu?.(card);

  return (
    <>
      {/* The pocket is itself role="button", so its ⋮ and its deck link are
          siblings rather than children (axe nested-interactive); the cell is
          the grid item and the right-click host. */}
      <div className={`slot-cell${menu ? ' has-menu' : ''}`}>
        <div
          ref={slotRef}
          className={`slot ${cls}${card.foil ? ' foil' : ''}${allocation ? ' is-allocated' : ''}`}
          onMouseEnter={show}
          onMouseLeave={hide}
          // Any press ends the glance: a click opens the card, a right-click its
          // menu, and neither wants the tooltip floating beside it.
          onPointerDown={hide}
          onFocus={show}
          onBlur={hide}
          onClick={handleClick}
          onKeyDown={handleKeyDown}
          tabIndex={0}
          role="button"
          aria-label={`Open details for ${card.name}${card.foil ? ' (foil)' : ''}${
            allocation
              ? allocation.ownerKind === 'cube'
                ? ` (in cube: ${allocation.ownerName})`
                : ` (in deck: ${allocation.ownerName})`
              : ''
          }`}
        >
          {showImage && card.imageSmall ? (
            <img
              src={card.imageSmall}
              alt={card.name}
              className="slot-img"
              loading="lazy"
              decoding="async"
            />
          ) : (
            <span className="slot-name">{displayName}</span>
          )}
          {groupedQty > 1 && (
            <ArtBadge
              className="slot-qty-badge"
              corner="bottom-start"
              label={`${groupedQty} copies`}
            >
              ×{groupedQty}
            </ArtBadge>
          )}
        </div>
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
            title={
              allocation.ownerKind === 'cube'
                ? `In cube: ${allocation.ownerName}`
                : `In deck: ${allocation.ownerName}`
            }
            onClick={(e) => e.stopPropagation()}
            aria-label={
              allocation.ownerKind === 'cube'
                ? `Open cube ${allocation.ownerName}`
                : `Open deck ${allocation.ownerName}`
            }
          >
            {allocation.ownerKind === 'cube' ? (
              <Boxes width={9} height={9} strokeWidth={2.2} aria-hidden />
            ) : (
              <Layers width={9} height={9} strokeWidth={2.2} aria-hidden />
            )}
          </Link>
        )}
        {menu}
      </div>
      {hovered &&
        createPortal(
          // Portaled to <body>: `.slot` sets `container-type: inline-size`, which
          // traps `position: fixed` to the slot's box (the coords below are
          // viewport-space). Portaling escapes that containing block.
          <div
            ref={tooltipRef}
            className="tooltip"
            role="tooltip"
            style={{
              left: pos ? pos.x : 0,
              top: pos ? pos.y : 0,
              visibility: pos ? 'visible' : 'hidden',
            }}
          >
            <div className="tooltip-name">{card.name}</div>
            <div className="tooltip-meta">
              <SeparatedList>
                <span>
                  <span className={`tooltip-rarity rarity-${(card.rarity || '').toLowerCase()}`}>
                    {card.rarity}
                  </span>
                  {card.foil && <span className="tooltip-foil">Foil</span>}
                </span>
                <span>
                  {formatCardPrice(card.purchasePrice, card)}
                  <PriceOverrideBadge card={card} />
                </span>
              </SeparatedList>
            </div>
            {(card.setName || card.setCode) && (
              <div className="tooltip-set">
                {card.setCode && setMap?.[card.setCode.toUpperCase()]?.iconSvgUri ? (
                  <img
                    src={setMap[card.setCode.toUpperCase()].iconSvgUri}
                    alt=""
                    aria-hidden="true"
                    className="tooltip-set-icon"
                  />
                ) : null}
                <span>{card.setName || card.setCode}</span>
              </div>
            )}
            {card.imageNormal && !imgError && (
              <div className="tooltip-image-wrap">
                <img
                  src={card.imageNormal}
                  alt={card.name}
                  className="tooltip-image"
                  loading="lazy"
                  onError={() => setImgError(true)}
                  onLoad={reposition}
                />
                {allocation && (
                  <ArtBadge
                    corner="bottom-end"
                    className="slot-deck-badge tooltip-deck-badge"
                    data-identity="one"
                    style={
                      {
                        '--identity-color':
                          allocation.ownerKind === 'cube'
                            ? 'var(--cube-color)'
                            : allocation.ownerColor || 'var(--accent)',
                      } as React.CSSProperties
                    }
                    title={
                      allocation.ownerKind === 'cube'
                        ? `In cube: ${allocation.ownerName}`
                        : `In deck: ${allocation.ownerName}`
                    }
                    aria-hidden="true"
                  >
                    {allocation.ownerKind === 'cube' ? (
                      <Boxes width={14} height={14} strokeWidth={1.8} aria-hidden />
                    ) : (
                      <Layers width={14} height={14} strokeWidth={1.8} aria-hidden />
                    )}
                  </ArtBadge>
                )}
              </div>
            )}
            {card.imageNormal && imgError && (
              <div className="tooltip-img-fallback">Image unavailable</div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}

function getSlotClass(card: EnrichedCard): string {
  if (isLand(card)) return 'land';
  return card.rarity.toLowerCase() || 'common';
}
