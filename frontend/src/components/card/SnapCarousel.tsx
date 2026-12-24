import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { IconButton } from '@/components/shared/Button';

export interface SnapCarouselHandle {
  /** Scroll slide `index` to the center of the track. */
  scrollTo: (index: number, behavior?: ScrollBehavior) => void;
}

interface Props {
  /** Parent-owned ref to the track element (swipe-dismiss + gutter measuring hook onto it). */
  trackRef: RefObject<HTMLDivElement | null>;
  count: number;
  /** Controlled: the centered slide. Reported back through `onIndexChange` as the user scrolls. */
  index: number;
  onIndexChange: (index: number) => void;
  /** Only slides within `windowRadius` of the focus are rendered; the rest are bare placeholder divs. */
  renderSlide: (index: number) => ReactNode;
  windowRadius: number;
  className: string;
  /** One class for every slide: they must all be the same width (see `DOM_RADIUS`). */
  slideClassName: string;
  /** Tapping a peeking neighbor always centers it; this fires on top for the active slide too. */
  onSlideClick?: (index: number, isActive: boolean) => void;
  /** Arrow keys page the carousel while true (parents turn it off under a stacked sheet). */
  keysEnabled?: boolean;
  prevLabel?: string;
  nextLabel?: string;
  /** The track's accessible name. The track is a focusable scroll region (axe: a scroller needs a keyboard stop). */
  label?: string;
}

// The scroller is "quiet" once no scroll event has arrived for this long.
// Only then does the render window move (placeholder ↔ full slide swaps are
// DOM mutations inside a snap scroller, and Chrome re-snaps on those — never
// mid-gesture) and `is-scrolling` come off the track (CSS pauses slide
// content animations while it is on, so a pan is a pure compositor scroll).
const SETTLE_MS = 150;

// Only slides this close to the focus exist in the DOM; the two edge spacers
// stand in for the rest, at the same total width. A few thousand slide divs
// made opening (measure them all) and closing (restyle them all) a preview
// slow. The DOM window recenters when the scroller settles, like the render
// window: a mutation mid-gesture makes the browser re-snap. A long run of input
// that never settles still moves it once the focus nears its edge.
// ponytail: the spacers have no snap points, so one instant native jump of more
// than DOM_RADIUS slides would snap back to the window's edge. No gesture makes
// one (`scroll-snap-stop: always`); add snap points to the spacers if one does.
export const DOM_RADIUS = 40;

// The widest the track may get, in device pixels. Past 2^24 (about 24,000 card
// slides on a desktop) positions round off and one arrow press runs away through
// the list, so the spacers stand in for only as much of a longer list as fits.
export const MAX_TRACK_PX = 12_000_000;

/** Where the slides sit in scroll coordinates: slide `i` is centered at `first + i * pitch`. */
export interface SlideGeometry {
  first: number;
  pitch: number;
}

/**
 * Index of the slide whose center is nearest `viewCenter`. Plain arithmetic,
 * since the slides are evenly spaced; an exact tie goes to the side nearer `from`.
 */
export function slideAt(
  { first, pitch }: SlideGeometry,
  viewCenter: number,
  count: number,
  from: number
): number {
  if (count === 0) return 0;
  const clamp = (i: number) => Math.min(Math.max(i, 0), count - 1);
  if (pitch <= 0) return clamp(from);
  const at = (viewCenter - first) / pitch;
  const low = Math.floor(at);
  return clamp(at - low === 0.5 ? (from <= low ? low : low + 1) : Math.round(at));
}

/**
 * The one centered scroll-snap carousel behind both card-inspect sheets
 * (`CardPreview`, `BinderPagePreview`). Swiping is native scroll-snap; this
 * never writes `scrollLeft` during a gesture. Slide geometry is measured from
 * the mounted slides (all one width), and the centered slide is then plain
 * arithmetic on `scrollLeft` — deterministic, no observer guessing. Edge
 * spacers take that width into account so the first and last snap points sit
 * exactly at the scroll extremes, and also stand in for the unmounted slides
 * (up to `MAX_TRACK_PX`).
 * Styling stays with the caller via `className` / `slideClassName`; this owns
 * behavior and structure only.
 */
export const SnapCarousel = forwardRef<SnapCarouselHandle, Props>(function SnapCarousel(
  {
    trackRef,
    count,
    index,
    onIndexChange,
    renderSlide,
    windowRadius,
    className,
    slideClassName,
    onSlideClick,
    keysEnabled = true,
    prevLabel = 'Previous',
    nextLabel = 'Next',
    label = 'Slides',
  },
  ref
) {
  const slideRefs = useRef<Array<HTMLDivElement | null>>([]);
  const beforeRef = useRef<HTMLDivElement>(null);
  const afterRef = useRef<HTMLDivElement>(null);
  const geometry = useRef<
    (SlideGeometry & { width: number; track: number; center: number; start: number }) | null
  >(null);
  // The slide the spacers' stretch of the list is centered on.
  const anchor = useRef(index);
  const indexRef = useRef(index);
  indexRef.current = index;
  const onIndexChangeRef = useRef(onIndexChange);
  onIndexChangeRef.current = onIndexChange;

  const [domCenter, setDomCenter] = useState(index);
  if (Math.abs(index - domCenter) > DOM_RADIUS * 0.75) setDomCenter(index);
  const lo = Math.max(0, Math.min(domCenter, count - 1) - DOM_RADIUS);
  const hi = Math.min(count - 1, domCenter + DOM_RADIUS);

  const show = (i: number, behavior: ScrollBehavior) => {
    slideRefs.current[i]?.scrollIntoView({ inline: 'center', block: 'nearest', behavior });
  };
  // A target beyond the DOM window has to be mounted before it can be scrolled
  // to: move the focus there first, and finish once that has rendered.
  const pending = useRef<{ from: number; to: number; behavior: ScrollBehavior } | null>(null);
  const scrollTo = (i: number, behavior: ScrollBehavior = 'smooth') => {
    if (i < 0 || i >= count) return;
    if (slideRefs.current[i]) return show(i, behavior);
    // A smooth scroll starts two slides short, so it still glides into place.
    const from = behavior === 'smooth' ? i - Math.sign(i - indexRef.current) * 2 : i;
    pending.current = { from, to: i, behavior };
    onIndexChangeRef.current(from);
  };
  useImperativeHandle(ref, () => ({ scrollTo }));

  const [windowCenter, setWindowCenter] = useState(index);

  // Geometry. Spacers: (content width − slide width) / 2 − gap, so scroll 0 /
  // scroll max are the first / last snap points, plus one pitch per unmounted
  // slide on that side. A list too long for `MAX_TRACK_PX` is represented by the
  // stretch `start`…`end` around the focus, which moves only after the focus has
  // crossed half of it. Reads two mounted slides, never the whole list, and
  // never runs per scroll event.
  const measure = () => {
    const track = trackRef.current;
    const before = beforeRef.current;
    const first = slideRefs.current[lo];
    const last = slideRefs.current[hi];
    if (!track || !before || !first || !last) return;
    const cs = getComputedStyle(track);
    const padLeft = parseFloat(cs.paddingLeft) || 0;
    const inner = track.clientWidth - padLeft - (parseFloat(cs.paddingRight) || 0);
    const box = first.getBoundingClientRect();
    const width = box.width;
    // Averaged over the whole window: it is multiplied by thousands.
    const pitch =
      hi > lo
        ? (last.getBoundingClientRect().left - box.left) / (hi - lo)
        : width + (parseFloat(cs.columnGap) || 0);
    const gap = pitch - width;
    const base = Math.max(0, (inner - width) / 2 - gap);
    // Slides each side of the anchor, never so few that the window outruns them.
    const reach = Math.max(
      4 * DOM_RADIUS,
      Math.floor(MAX_TRACK_PX / 2 / (pitch * (window.devicePixelRatio || 1)))
    );
    if (Math.abs(indexRef.current - anchor.current) > reach / 2) anchor.current = indexRef.current;
    const start = Math.max(0, anchor.current - reach);
    const end = Math.min(count - 1, anchor.current + reach);
    before.style.flexBasis = `${base + (lo - start) * pitch}px`;
    if (afterRef.current) afterRef.current.style.flexBasis = `${base + (end - hi) * pitch}px`;
    const was = geometry.current;
    const center = padLeft + base + gap + width / 2;
    geometry.current = {
      first: center - start * pitch,
      pitch,
      width,
      track: track.clientWidth,
      center,
      start,
    };
    // New slide sizes (rotation, window resize) or a moved stretch shift every
    // slide. Not every browser follows the snapped one through that (Firefox
    // keeps `scrollLeft`), so put the current one back in the middle.
    if (
      was &&
      (was.start !== start ||
        Math.abs(was.width - width) > 0.5 ||
        Math.abs(was.center - center) > 0.5)
    ) {
      show(indexRef.current, 'instant' as ScrollBehavior);
    }
  };
  const measureRef = useRef(measure);
  measureRef.current = measure;
  useLayoutEffect(() => {
    measureRef.current();
  }, [count, lo, hi]);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measureRef.current());
    ro.observe(track);
    return () => ro.disconnect();
  }, [trackRef]);

  useLayoutEffect(() => {
    const p = pending.current;
    if (!p || !slideRefs.current[p.to]) return;
    pending.current = null;
    if (p.from !== p.to) show(p.from, 'instant' as ScrollBehavior);
    show(p.to, p.behavior);
  });

  // Initial position: jump to the requested slide without animation (after
  // the spacers above are sized, so the target lands dead center).
  useLayoutEffect(() => {
    show(index, 'instant' as ScrollBehavior);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const countRef = useRef(count);
  countRef.current = count;
  // The one scroll listener: derive the centered slide, mark the track as
  // moving, and (re)arm the settle timer. Nothing here writes to the scroller.
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let timer = 0;
    const settle = () => {
      setWindowCenter(indexRef.current);
      setDomCenter(indexRef.current);
      track.classList.remove('is-scrolling');
    };
    const onScroll = () => {
      track.classList.add('is-scrolling');
      const g = geometry.current;
      const cur = indexRef.current;
      const width = slideRefs.current[cur]?.getBoundingClientRect().width;
      const resized =
        g &&
        width !== undefined &&
        (Math.abs(width - g.width) > 0.5 || track.clientWidth !== g.track);
      if (resized) {
        // Rotation or a window resize, and this scroll beat the ResizeObserver.
        // An index worked out from the old sizes could be far off and move the
        // DOM window away from the current slide: re-measure instead.
        measureRef.current();
      } else if (g) {
        const i = slideAt(g, track.scrollLeft + track.clientWidth / 2, countRef.current, cur);
        if (i !== cur) onIndexChangeRef.current(i);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(settle, SETTLE_MS);
    };
    track.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      track.removeEventListener('scroll', onScroll);
      window.clearTimeout(timer);
    };
  }, [trackRef]);

  // A parent-driven index change with no scroll behind it still moves the window.
  useEffect(() => {
    const t = window.setTimeout(() => setWindowCenter(index), SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [index]);

  // A tap on a slide centers it, and fires `onSlideClick` on top. Delegated on
  // the track rather than per slide so a slide stays a plain group. It never
  // stops the event: the controls inside a slide, and the sheet's own
  // empty-space check, still see it.
  const onSlideClickRef = useRef(onSlideClick);
  onSlideClickRef.current = onSlideClick;
  const scrollToRef = useRef(scrollTo);
  scrollToRef.current = scrollTo;
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const onClick = (e: MouseEvent) => {
      const t = e.target;
      const slide = t instanceof Element ? t.closest<HTMLElement>('[data-slide]') : null;
      if (!slide || !track.contains(slide)) return;
      const i = Number(slide.dataset.slide);
      const active = i === indexRef.current;
      if (!active) scrollToRef.current(i);
      onSlideClickRef.current?.(i, active);
    };
    track.addEventListener('click', onClick);
    return () => track.removeEventListener('click', onClick);
  }, [trackRef]);

  useEffect(() => {
    if (!keysEnabled) return;
    const onKey = (e: KeyboardEvent) => {
      const cur = indexRef.current;
      let next: number | null = null;
      if (e.key === 'ArrowLeft') next = Math.max(0, cur - 1);
      else if (e.key === 'ArrowRight') next = Math.min(count - 1, cur + 1);
      if (next === null) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName))
      ) {
        return;
      }
      // Focus is in a dialog that isn't ours (a keyword's popover, the rules
      // sheet it opens): the arrows belong to that layer, and paging the cards
      // underneath would pull its anchor out from under it.
      const layer = t instanceof Element ? t.closest('[role="dialog"]') : null;
      if (layer && !layer.contains(trackRef.current)) return;
      // Focus sits inside the sheet, so the browser's default arrow-key scroll
      // lands on the snap track and advances it one snap point on its own —
      // stacked on `scrollTo` below that skipped a card on every desktop press.
      e.preventDefault();
      if (next === cur) return;
      scrollToRef.current(next);
    };
    // Capture: the sheet is the topmost overlay, so a host page's own
    // document-level key handling never preempts it.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [keysEnabled, count, trackRef]);

  return (
    <>
      <div className={className} ref={trackRef} role="region" aria-label={label} tabIndex={0}>
        <div className="snap-spacer" ref={beforeRef} aria-hidden="true" />
        {Array.from({ length: hi - lo + 1 }, (_, n) => {
          const i = lo + n;
          const active = i === index;
          return (
            <div
              key={i}
              ref={(el) => {
                slideRefs.current[i] = el;
              }}
              className={`${slideClassName}${active ? ' is-active' : ''}`}
              // A slide holds the page's own controls (a binder page's tappable
              // cards), so it is a group, not a button: a button cannot contain
              // interactive content. Paging by keyboard is the arrow keys and
              // the prev / next buttons; a tap on a slide is a pointer
              // convenience, wired on the track below.
              role="group"
              aria-roledescription="slide"
              data-slide={i}
              aria-label={`Slide ${i + 1} of ${count}`}
            >
              {Math.abs(i - windowCenter) <= windowRadius ? renderSlide(i) : null}
            </div>
          );
        })}
        <div className="snap-spacer" ref={afterRef} aria-hidden="true" />
      </div>
      {count > 1 && (
        // Same grid cell as the track (see CSS), so the arrows center on the
        // slide area and ride with it as the panel below grows.
        <div className="carousel-nav-layer">
          <IconButton
            className="carousel-nav carousel-nav-prev"
            onClick={(e) => {
              e.stopPropagation();
              scrollTo(index - 1);
            }}
            disabled={index <= 0}
            label={prevLabel}
            icon={<ChevronLeft width={20} height={20} strokeWidth={1.8} />}
          />
          <IconButton
            className="carousel-nav carousel-nav-next"
            onClick={(e) => {
              e.stopPropagation();
              scrollTo(index + 1);
            }}
            disabled={index >= count - 1}
            label={nextLabel}
            icon={<ChevronRight width={20} height={20} strokeWidth={1.8} />}
          />
        </div>
      )}
    </>
  );
});
