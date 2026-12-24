// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef, useRef, useState } from 'react';
import {
  DOM_RADIUS,
  MAX_TRACK_PX,
  SnapCarousel,
  slideAt,
  type SnapCarouselHandle,
} from './SnapCarousel';

beforeAll(() => {
  // happy-dom has no layout: stub the scroll/observe APIs the carousel uses.
  Element.prototype.scrollIntoView = vi.fn();
});

/** The walk `slideAt` replaced, over a full list of centers: the oracle for it. */
function nearestOfAll(centers: readonly number[], viewCenter: number, from: number): number {
  if (centers.length === 0) return 0;
  const d = (k: number) => Math.abs(centers[k] - viewCenter);
  let i = Math.min(Math.max(from, 0), centers.length - 1);
  while (i < centers.length - 1 && d(i + 1) < d(i)) i++;
  while (i > 0 && d(i - 1) < d(i)) i--;
  return i;
}

describe('slideAt', () => {
  it('picks what a walk over every slide center would, ties and overshoot included', () => {
    const geometry = { first: 100, pitch: 200 };
    for (const count of [0, 1, 2, 7]) {
      const centers = Array.from({ length: count }, (_, i) => 100 + i * 200);
      for (let x = -500; x <= 1900; x += 25) {
        for (let from = 0; from < Math.max(1, count); from++) {
          expect(slideAt(geometry, x, count, from)).toBe(nearestOfAll(centers, x, from));
        }
      }
    }
  });
  it('stays put before there is any layout to measure', () => {
    expect(slideAt({ first: 0, pitch: 0 }, 50, 5, 3)).toBe(3);
  });
});

function Harness({
  index,
  count = 5,
  handle,
  onSlideClick,
  renderSlide = (i: number) => <span>slide {i}</span>,
}: {
  index: number;
  count?: number;
  handle?: React.Ref<SnapCarouselHandle>;
  onSlideClick?: (index: number, isActive: boolean) => void;
  renderSlide?: (index: number) => React.ReactNode;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  return (
    <SnapCarousel
      ref={handle}
      trackRef={trackRef}
      count={count}
      index={index}
      onIndexChange={() => {}}
      windowRadius={1}
      className="track"
      slideClassName="slide"
      onSlideClick={onSlideClick}
      renderSlide={renderSlide}
    />
  );
}

describe('SnapCarousel', () => {
  it('renders every slide slot plus two edge spacers, but only windowed content', () => {
    const { container } = render(<Harness index={2} />);
    expect(container.querySelectorAll('.slide').length).toBe(5);
    expect(container.querySelectorAll('.snap-spacer').length).toBe(2);
    expect(container.querySelector('.slide.is-active')?.textContent).toBe('slide 2');
    // windowRadius 1 → slides 1..3 rendered, 0 and 4 are bare placeholders.
    expect(screen.queryByText('slide 0')).toBeNull();
    expect(screen.getByText('slide 3')).toBeTruthy();
  });

  it('disables prev at the first slide and next at the last', () => {
    const { rerender } = render(<Harness index={0} />);
    expect((screen.getByLabelText('Previous') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Next') as HTMLButtonElement).disabled).toBe(false);
    rerender(<Harness index={4} />);
    expect((screen.getByLabelText('Next') as HTMLButtonElement).disabled).toBe(true);
  });

  it('marks the track is-scrolling while it moves and clears it once quiet', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<Harness index={0} />);
      const track = container.querySelector('.track') as HTMLDivElement;
      fireEvent.scroll(track);
      expect(track.classList.contains('is-scrolling')).toBe(true);
      vi.advanceTimersByTime(100);
      fireEvent.scroll(track); // still moving — the quiet window restarts
      vi.advanceTimersByTime(100);
      expect(track.classList.contains('is-scrolling')).toBe(true);
      vi.advanceTimersByTime(100);
      expect(track.classList.contains('is-scrolling')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('arrow keys and the ref handle scroll the target slide into view', () => {
    const handle = createRef<SnapCarouselHandle>();
    render(<Harness index={1} handle={handle} />);
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockClear();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(spy).toHaveBeenCalledTimes(1);
    handle.current?.scrollTo(3, 'instant');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1][0]).toMatchObject({ inline: 'center', behavior: 'instant' });
    spy.mockRestore();
  });

  it('arrow keys swallow the browser default so the snap track is not scrolled twice', () => {
    // Focus lives inside the sheet, so an un-prevented arrow press also runs the
    // browser's native scroll on the snap track: one snap point from that, one
    // from scrollTo — two cards per press on desktop.
    render(<Harness index={1} />);
    const right = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    window.dispatchEvent(right);
    expect(right.defaultPrevented).toBe(true);
    const other = new KeyboardEvent('keydown', { key: 'a', cancelable: true });
    window.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });

  it('leaves arrow keys alone while a text field has focus', () => {
    render(
      <>
        <input aria-label="note" />
        <Harness index={1} />
      </>
    );
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockClear();
    const input = screen.getByLabelText('note');
    const ev = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true, bubbles: true });
    input.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('leaves arrow keys to a dialog opened over it, and keeps them inside its own', () => {
    // A keyword's popover or the rules sheet over the card preview: paging the
    // cards underneath would pull the popover's anchor out from under it.
    render(
      <>
        <div role="dialog" aria-label="Split second">
          <button type="button">Read the full rule</button>
        </div>
        <div role="dialog" aria-label="Card preview">
          <button type="button">Close preview</button>
          <Harness index={1} />
        </div>
      </>
    );
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockClear();
    const press = (el: Element) => {
      const ev = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        cancelable: true,
        bubbles: true,
      });
      el.dispatchEvent(ev);
      return ev;
    };
    expect(press(screen.getByRole('button', { name: 'Read the full rule' })).defaultPrevented).toBe(
      false
    );
    expect(spy).not.toHaveBeenCalled();
    // Focus on the preview's own close button still pages the cards.
    expect(press(screen.getByRole('button', { name: 'Close preview' })).defaultPrevented).toBe(
      true
    );
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('a slide is a plain group, so the controls it holds are not nested in a button', () => {
    // A binder page's tappable cards live inside the slide: an ARIA button
    // cannot contain them (axe nested-interactive), so the slide is a group and
    // every button on screen is a real, separate one.
    render(
      <Harness index={1} renderSlide={(i) => <button type="button">card on page {i}</button>} />
    );
    expect(screen.queryByRole('button', { name: /^Slide / })).toBeNull();
    expect(screen.getByRole('group', { name: 'Slide 2 of 5' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'card on page 1' })).toBeTruthy();
  });

  it('the track is a labelled, focusable scroll region', () => {
    render(<Harness index={0} />);
    const track = screen.getByRole('region', { name: 'Slides' });
    expect(track.tabIndex).toBe(0);
  });

  it('a tap on a peeking slide centers it and reports it, a tap on the active slide only reports', () => {
    const onSlideClick = vi.fn();
    render(<Harness index={2} onSlideClick={onSlideClick} />);
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockClear();
    fireEvent.click(screen.getByText('slide 3'));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(onSlideClick).toHaveBeenLastCalledWith(3, false);
    spy.mockClear();
    fireEvent.click(screen.getByText('slide 2'));
    expect(spy).not.toHaveBeenCalled();
    expect(onSlideClick).toHaveBeenLastCalledWith(2, true);
    spy.mockRestore();
  });

  it('a tap on a control inside a slide still reaches that control', () => {
    const inner = vi.fn();
    render(
      <Harness
        index={2}
        renderSlide={(i) => (
          <button type="button" onClick={inner}>
            card on page {i}
          </button>
        )}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'card on page 2' }));
    expect(inner).toHaveBeenCalledTimes(1);
  });
});

/**
 * A list of thousands mounts a window of slides, not one per card: with all of
 * them, opening read layout for each and closing restyled each.
 */
describe('SnapCarousel DOM window', () => {
  const SLIDE = 300;
  const PITCH = 320;

  function Controlled({
    count,
    start,
    handle,
  }: {
    count: number;
    start: number;
    handle?: React.Ref<SnapCarouselHandle>;
  }) {
    const trackRef = useRef<HTMLDivElement>(null);
    const [index, setIndex] = useState(start);
    return (
      <SnapCarousel
        ref={handle}
        trackRef={trackRef}
        count={count}
        index={index}
        onIndexChange={setIndex}
        windowRadius={2}
        className="track"
        slideClassName="slide"
        renderSlide={(i) => <span>slide {i}</span>}
      />
    );
  }

  const slides = (c: HTMLElement) =>
    [...c.querySelectorAll<HTMLElement>('.slide')].map((el) => Number(el.dataset.slide));
  const spacers = (c: HTMLElement) =>
    [...c.querySelectorAll<HTMLElement>('.snap-spacer')].map((el) =>
      parseFloat(el.style.flexBasis)
    );

  /** happy-dom has no layout: lay slides out at a fixed pitch, in an 800px track by default. */
  let slideWidth = SLIDE;
  function withLayout(run: () => void, pitch = PITCH, slide = SLIDE, trackWidth = 800) {
    slideWidth = slide;
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const left = Number(this.dataset.slide ?? 0) * pitch;
        return { left, width: slideWidth } as DOMRect;
      });
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(trackWidth);
    try {
      run();
    } finally {
      rect.mockRestore();
      width.mockRestore();
    }
  }

  it.each([0, 12_500, 24_999])('mounts a bounded number of 25,000 slides, open at %i', (start) => {
    const { container } = render(<Controlled count={25_000} start={start} />);
    const mounted = slides(container);
    expect(mounted.length).toBeLessThanOrEqual(2 * DOM_RADIUS + 1);
    expect(mounted).toContain(start);
    // Position is still said out of the whole list.
    expect(screen.getByRole('group', { name: `Slide ${start + 1} of 25000` }).classList).toContain(
      'is-active'
    );
  });

  it.each([1, 2, 5])('mounts every slide of a list of %i', (count) => {
    const { container } = render(<Controlled count={count} start={0} />);
    expect(slides(container)).toHaveLength(count);
  });

  it('reads two slides to measure, however long the list is', () => {
    withLayout(() => {
      render(<Controlled count={25_000} start={100} />);
      expect(vi.mocked(HTMLElement.prototype.getBoundingClientRect).mock.calls.length).toBe(2);
    });
  });

  it('the spacers stand in for the unmounted slides, so every slide stays where it was', () => {
    withLayout(() => {
      // Full list: (800 − 300) / 2 − a 20px gap.
      const base = 230;
      const { container } = render(<Controlled count={1000} start={500} />);
      const [first] = slides(container);
      const last = slides(container).at(-1)!;
      expect(spacers(container)).toEqual([base + first * PITCH, base + (999 - last) * PITCH]);
    });
  });

  it('the window holds still mid-gesture and recenters once the scroller settles', () => {
    vi.useFakeTimers();
    try {
      withLayout(() => {
        const { container } = render(<Controlled count={1000} start={500} />);
        const track = container.querySelector('.track') as HTMLDivElement;
        const first = slides(container)[0];
        for (let i = 500; i <= 520; i++) {
          track.scrollLeft = i * PITCH;
          fireEvent.scroll(track);
        }
        expect(slides(container)[0]).toBe(first);
        act(() => {
          vi.advanceTimersByTime(200);
        });
        expect(slides(container)[0]).toBe(520 - DOM_RADIUS);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('input that never settles still finds its slides mounted ahead of it', () => {
    withLayout(() => {
      const { container } = render(<Controlled count={1000} start={0} />);
      const track = container.querySelector('.track') as HTMLDivElement;
      // Slide i is centered at i * PITCH + 400 (half the 800px track).
      for (let i = 0; i <= 200; i++) {
        track.scrollLeft = i * PITCH;
        fireEvent.scroll(track);
        const mounted = slides(container);
        expect(container.querySelector<HTMLElement>('.slide.is-active')?.dataset.slide).toBe(
          `${i}`
        );
        expect(mounted.length).toBeLessThanOrEqual(2 * DOM_RADIUS + 1);
        expect(mounted).toContain(i + DOM_RADIUS / 4);
        expect(mounted).toContain(Math.max(0, i - DOM_RADIUS / 4));
      }
      // A scroll reported far past the window still mounts where it landed.
      track.scrollLeft = 900 * PITCH;
      fireEvent.scroll(track);
      expect(container.querySelector('.slide.is-active')?.getAttribute('data-slide')).toBe('900');
    });
  });

  it('a scroll that arrives after the slides resized re-measures instead of guessing', () => {
    withLayout(() => {
      const { container } = render(<Controlled count={1000} start={500} />);
      const track = container.querySelector('.track') as HTMLDivElement;
      slideWidth = 200;
      const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockClear();
      // Where the browser re-snaps to under the new sizes, nonsense under the old.
      track.scrollLeft = 120 * PITCH;
      fireEvent.scroll(track);
      expect(container.querySelector('.slide.is-active')?.getAttribute('data-slide')).toBe('500');
      // ...and puts that slide back in the middle, for a browser that lost it.
      expect(spy.mock.contexts.map((el) => (el as HTMLElement).dataset.slide)).toEqual(['500']);
      spy.mockRestore();
      // Re-measured, so the next one is read normally.
      track.scrollLeft = 501 * PITCH;
      fireEvent.scroll(track);
      expect(container.querySelector('.slide.is-active')?.getAttribute('data-slide')).toBe('501');
    });
  });

  it('scrolls to a slide outside the window by mounting it first', () => {
    const handle = createRef<SnapCarouselHandle>();
    const { container } = render(<Controlled count={1000} start={0} handle={handle} />);
    const seen: Array<[string | undefined, ScrollBehavior | undefined]> = [];
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
      this: Element,
      opts
    ) {
      seen.push([(this as HTMLElement).dataset.slide, (opts as ScrollIntoViewOptions).behavior]);
    });
    act(() => handle.current?.scrollTo(700, 'instant'));
    expect(seen).toEqual([['700', 'instant']]);
    expect(slides(container)).toContain(700);
    seen.length = 0;
    // A smooth one still glides the last stretch.
    act(() => handle.current?.scrollTo(100));
    expect(seen).toEqual([
      ['102', 'instant'],
      ['100', 'smooth'],
    ]);
    spy.mockRestore();
  });

  // A desktop card preview 2560px wide: 620px cards, 96px apart.
  const WIDE = { pitch: 716, slide: 620, track: 2560 };
  const onWideTrack = (run: () => void) => withLayout(run, WIDE.pitch, WIDE.slide, WIDE.track);
  /** Where a mounted slide's center really is, from what is laid out before it. */
  const centerOf = (c: HTMLElement, i: number) =>
    spacers(c)[0] + (WIDE.pitch - WIDE.slide) + (i - slides(c)[0]) * WIDE.pitch + WIDE.slide / 2;
  const scrollWidth = (c: HTMLElement) =>
    spacers(c)[0] + spacers(c)[1] + slides(c).length * WIDE.pitch;

  it.each([
    [25_000, 0],
    [25_000, 12_500],
    [25_000, 24_999],
    [100_000, 0],
    [100_000, 50_000],
    [100_000, 99_999],
  ])('a wide track of %i slides stays inside the browser limit, open at %i', (count, start) => {
    onWideTrack(() => {
      const { container } = render(<Controlled count={count} start={start} />);
      const track = container.querySelector('.track') as HTMLDivElement;
      expect(scrollWidth(container)).toBeLessThan(MAX_TRACK_PX + WIDE.track);
      const active = () =>
        Number(container.querySelector<HTMLElement>('.slide.is-active')?.dataset.slide);
      // One slide either way lands on exactly the neighbor.
      for (const step of [-1, -1, 1, 1, 1]) {
        const next = Math.min(count - 1, Math.max(0, active() + step));
        track.scrollLeft = centerOf(container, next) - WIDE.track / 2;
        fireEvent.scroll(track);
        expect(active()).toBe(next);
      }
    });
  });

  it('a long continuous run moves the stretch the spacers cover, and keeps the slide centered', () => {
    onWideTrack(() => {
      const { container } = render(<Controlled count={100_000} start={50_000} />);
      const track = container.querySelector('.track') as HTMLDivElement;
      const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockClear();
      let i = 50_000;
      // Scroll one window step at a time until the stretch has to move.
      while (spy.mock.calls.length === 0 && i < 70_000) {
        i += DOM_RADIUS / 2;
        track.scrollLeft = centerOf(container, i) - WIDE.track / 2;
        fireEvent.scroll(track);
      }
      expect((spy.mock.contexts[0] as HTMLElement).dataset.slide).toBe(`${i}`);
      expect(scrollWidth(container)).toBeLessThan(MAX_TRACK_PX + WIDE.track);
      spy.mockRestore();
    });
  });

  it('keeps up when the list shrinks under it', () => {
    const { container, rerender } = render(<Controlled count={1000} start={999} />);
    rerender(<Controlled count={998} start={999} />);
    expect(slides(container).at(-1)).toBe(997);
    rerender(<Controlled count={3} start={999} />);
    expect(slides(container)).toEqual([0, 1, 2]);
  });
});

/**
 * The list under an open preview changes: a copy is removed or added, a filter
 * narrows it, a sync brings rows in. Slides are keyed by position, so the
 * window has to follow the new list without stranding the focus.
 */
describe('SnapCarousel with a list that changes while open', () => {
  function List({ cards, at }: { cards: string[]; at: number }) {
    const trackRef = useRef<HTMLDivElement>(null);
    const [index, setIndex] = useState(at);
    return (
      <SnapCarousel
        trackRef={trackRef}
        count={cards.length}
        index={index}
        onIndexChange={setIndex}
        windowRadius={2}
        className="track"
        slideClassName="slide"
        renderSlide={(i) => <span>{cards[i]}</span>}
      />
    );
  }
  const names = (n: number) => Array.from({ length: n }, (_, i) => `card ${i}`);
  const all = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.slide')];
  const current = (c: HTMLElement) => c.querySelector('.slide.is-active');

  /** The first and last mounted slides, the active one, and what the labels count to. */
  function expectList(c: HTMLElement, cards: string[], at: number) {
    const mounted = all(c);
    expect(mounted.length).toBe(
      Math.min(cards.length - 1, at + DOM_RADIUS) - Math.max(0, at - DOM_RADIUS) + 1
    );
    expect(current(c)?.textContent).toBe(cards[at]);
    expect(current(c)?.getAttribute('aria-label')).toBe(`Slide ${at + 1} of ${cards.length}`);
    expect((screen.getByLabelText('Next') as HTMLButtonElement | null)?.disabled).toBe(
      at >= cards.length - 1
    );
  }

  it.each([1, 2, 80, 81, 82])('pages a list of %i from either end', (count) => {
    for (const at of [0, count - 1]) {
      const { container, unmount } = render(<List cards={names(count)} at={at} />);
      expect(current(container)?.textContent).toBe(`card ${at}`);
      expect(all(container).length).toBe(Math.min(count, DOM_RADIUS + 1));
      if (count > 1) expectList(container, names(count), at);
      else expect(screen.queryByLabelText('Next')).toBeNull();
      unmount();
    }
  });

  it('follows a removal before, at and after the focus', () => {
    let cards = names(200);
    const { container, rerender } = render(<List cards={cards} at={100} />);
    // Before the focus, at it and after it: the position holds, the card shown is what moved into it.
    for (const gone of [10, 100, 150]) {
      cards = cards.filter((_, i) => i !== gone);
      rerender(<List cards={cards} at={100} />);
      expectList(container, cards, 100);
    }
  });

  it('shows an edited row in place (quantity, finish, printing)', () => {
    const cards = names(200);
    const { container, rerender } = render(<List cards={cards} at={100} />);
    const edited = cards.map((c, i) => (i === 101 || i === 100 ? `${c} x3` : c));
    rerender(<List cards={edited} at={100} />);
    expectList(container, edited, 100);
    expect(screen.getByText('card 101 x3')).toBeTruthy();
  });

  it('keeps up with a filter that narrows the list, then clears', () => {
    const cards = names(5000);
    const { container, rerender } = render(<List cards={cards} at={30} />);
    for (const n of [82, 81, 80, 2, 5000]) {
      // A focus past the end of a narrowed list is the parent's to correct;
      // the carousel must still have the last slides mounted.
      rerender(<List cards={cards.slice(0, n)} at={30} />);
      if (n > 30) expectList(container, cards.slice(0, n), 30);
      else expect(all(container).map((e) => Number(e.dataset.slide))).toEqual([...Array(n).keys()]);
    }
  });

  it('takes in rows a sync adds ahead of the focus', () => {
    const cards = names(100);
    const { container, rerender } = render(<List cards={cards} at={50} />);
    const synced = [...names(300).map((c) => `new ${c}`), ...cards];
    rerender(<List cards={synced} at={50} />);
    expectList(container, synced, 50);
  });
});
