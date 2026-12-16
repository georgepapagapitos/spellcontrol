// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pending } from '@/test/pending';
import { MAX_WAIT_MS, revealDelta, revealStackCard, SETTLE_SLACK_MS } from './reveal-stack-card';

// A phone: the scroller spans 160..840 under the 48px sticky tab strip, so the
// visible band is 208..840 (632px). A card is 480px tall; its strip is 53px.
const VIEW = { top: 208, bottom: 840 };

describe('revealDelta', () => {
  it('does not scroll a card that already shows whole', () => {
    expect(revealDelta({ top: 300, bottom: 780 }, VIEW, 53)).toBe(0);
    expect(revealDelta({ top: 208, bottom: 688 }, VIEW, 53)).toBe(0);
  });

  it('brings a card opened low on the screen up under the chrome, the previous strip peeking', () => {
    // Top lands at 208 + 53: the strip of the card above stays readable.
    expect(revealDelta({ top: 700, bottom: 1180 }, VIEW, 53)).toBe(700 - 261);
  });

  it('brings a card hidden under the chrome down below it', () => {
    expect(revealDelta({ top: 100, bottom: 580 }, VIEW, 53)).toBe(100 - 261);
  });

  it('gives the peek only the room the view has', () => {
    // 632 - 600 = 32px to spare, so 32px of the 53px strip.
    expect(revealDelta({ top: 500, bottom: 1100 }, VIEW, 53)).toBe(500 - 240);
  });

  it('puts the top of a card taller than the view just under the chrome', () => {
    // A short landscape phone: the card is taller than the band.
    expect(revealDelta({ top: 400, bottom: 1100 }, VIEW, 53)).toBe(400 - 208);
    expect(revealDelta({ top: 150, bottom: 850 }, VIEW, 53)).toBe(150 - 208);
  });
});

// The DOM the helper reads: a scroller with a sticky tab strip, then a stack
// with its heading.
function mount() {
  document.body.innerHTML = `
    <main class="scroller" style="overflow-y:auto">
      <nav class="tabs" style="position:sticky;top:0"></nav>
      <section><header class="h"></header><ul><li class="a"></li><li class="b"></li></ul></section>
    </main>`;
  const scroller = document.querySelector<HTMLElement>('.scroller')!;
  const tabs = document.querySelector<HTMLElement>('.tabs')!;
  const h = document.querySelector<HTMLElement>('.h')!;
  const a = document.querySelector<HTMLElement>('.a')!;
  const b = document.querySelector<HTMLElement>('.b')!;
  const rect = (top: number, height: number) =>
    ({ top, bottom: top + height, left: 0, right: 400, width: 400 }) as DOMRect;
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(rect(160, 680));
  Object.defineProperty(tabs, 'offsetHeight', { value: 48 });
  const scrollBy = vi.fn();
  scroller.scrollBy = scrollBy as unknown as typeof scroller.scrollBy;
  let running: unknown[] = [];
  scroller.getAnimations = () => running as Animation[];
  const animate = (...list: unknown[]) => (running = list);
  return { scroller, h, a, b, rect, scrollBy, animate };
}

// A CSS transition as getAnimations reports it: finite, with its own timing.
function transition(
  target: Element,
  finished: Promise<unknown>,
  { prop = 'transform', end = 320, now = 0 } = {}
) {
  return {
    effect: { target, getComputedTiming: () => ({ endTime: end }) },
    playState: 'running',
    transitionProperty: prop,
    currentTime: now,
    finished,
  };
}

// A looping keyframe animation (the foil drift): no transitionProperty, no end.
function looping(target: Element) {
  return {
    effect: { target, getComputedTiming: () => ({ endTime: Infinity }) },
    playState: 'running',
    animationName: 'foil-drift',
    currentTime: 0,
    finished: pending(),
  };
}

function deferred() {
  let settle!: () => void;
  const promise = new Promise<void>((r) => (settle = r));
  return { promise, settle };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('revealStackCard', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('keeps clear of the scroller’s scroll-padding, as the browser’s focus scroll does', () => {
    // .app-main keeps scroll-padding-bottom for the on-screen keyboard. A card
    // ending in that band is not whole, and one starting inside a top padding
    // deeper than the sticky tabs is not either.
    const { scroller, b, rect, scrollBy } = mount();
    const pad = { scrollPaddingTop: 'auto', scrollPaddingBottom: '56px' };
    const real = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const cs = real(el, pseudo);
      return el === scroller ? ({ ...cs, overflowY: 'auto', ...pad } as CSSStyleDeclaration) : cs;
    });
    // View 160..840, tabs to 208: whole without the padding, its bottom 16px
    // inside the 56px band with it.
    const box = vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(400, 400));
    revealStackCard(b);
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy.mock.calls[0][0].top).toBeGreaterThanOrEqual(16);

    scrollBy.mockClear();
    pad.scrollPaddingBottom = '0px';
    pad.scrollPaddingTop = '100px';
    box.mockImplementation(() => rect(230, 300));
    revealStackCard(b);
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy.mock.calls[0][0].top).toBeLessThanOrEqual(230 - 260);

    scrollBy.mockClear();
    pad.scrollPaddingTop = '0px';
    revealStackCard(b);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('measures the card where it comes to rest, after the card above it closes', async () => {
    // The reported case: A was open and B is tapped. B still rides A's tail a
    // card lower and slides up as A closes. At the tap it would need a 520px
    // scroll; at rest it needs 120px, and that is the scroll that happens.
    const { a, b, rect, scrollBy, animate } = mount();
    const { promise, settle } = deferred();
    let atRest = false;
    vi.spyOn(a, 'getBoundingClientRect').mockImplementation(() => rect(328, 480));
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(atRest ? 381 : 781, 480));
    animate(transition(b, promise));
    revealStackCard(b);
    await flush();
    expect(scrollBy).not.toHaveBeenCalled();
    atRest = true;
    settle();
    await flush();
    // Band 208..840; B's top lands at 208 + its 53px peek of A = 261.
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 381 - 261 });
  });

  it('waits on a stack above giving back its room, not on the tail below', async () => {
    const { scroller, a, b, rect, scrollBy, animate } = mount();
    const { promise, settle } = deferred();
    let atRest = false;
    vi.spyOn(a, 'getBoundingClientRect').mockImplementation(() => rect(atRest ? 600 : 1000, 480));
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(atRest ? 653 : 1053, 480));
    const above = document.createElement('div');
    scroller.insertBefore(above, scroller.querySelector('section'));
    animate(transition(above, promise, { prop: 'padding-bottom' }));
    revealStackCard(b);
    await flush();
    expect(scrollBy).not.toHaveBeenCalled();
    atRest = true;
    settle();
    await flush();
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 653 - 261 });
  });

  it('does not wait on its own container or on transforms elsewhere', () => {
    const { b, rect, scrollBy, animate } = mount();
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    animate(
      transition(b.parentElement!, pending(), { prop: 'padding-bottom' }),
      transition(b.previousElementSibling!, pending())
    );
    revealStackCard(b);
    expect(scrollBy).toHaveBeenCalledTimes(1);
  });

  it('never waits on a looping animation before the card (a foil card above)', () => {
    // The foil drift loops forever: its `finished` never settles. Waiting on
    // it left every card after a foil one unrevealed (review of #3355).
    const { scroller, b, rect, scrollBy, animate } = mount();
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    const foil = document.createElement('div');
    scroller.insertBefore(foil, scroller.querySelector('section'));
    animate(looping(foil));
    revealStackCard(b);
    expect(scrollBy).toHaveBeenCalledTimes(1);
  });

  it('stops waiting at the transition’s own end plus slack', () => {
    // A transition whose `finished` never arrives (a busy main thread, a
    // stalled tab) cannot hold the reveal back past its cap.
    vi.useFakeTimers();
    const { b, rect, scrollBy, animate } = mount();
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    animate(transition(b, pending(), { end: 320, now: 20 }));
    revealStackCard(b);
    vi.advanceTimersByTime(300 + SETTLE_SLACK_MS - 1);
    expect(scrollBy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(scrollBy).toHaveBeenCalledTimes(1);
  });

  it('never waits longer than the ceiling, whatever is running', () => {
    // A stray 3s layout transition above the card (review of #3355 round 2
    // measured a reveal 2104ms late) still lets the scroll start by 700ms.
    vi.useFakeTimers();
    const { scroller, b, rect, scrollBy, animate } = mount();
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    const above = document.createElement('div');
    scroller.insertBefore(above, scroller.querySelector('section'));
    animate(transition(above, pending(), { prop: 'padding-top', end: 3000 }));
    revealStackCard(b);
    vi.advanceTimersByTime(MAX_WAIT_MS - 1);
    expect(scrollBy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(scrollBy).toHaveBeenCalledTimes(1);
  });

  it('does not wait on a transition that only repaints', () => {
    const { scroller, b, rect, scrollBy, animate } = mount();
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    const above = document.createElement('div');
    scroller.insertBefore(above, scroller.querySelector('section'));
    animate(
      transition(above, pending(), { prop: 'color', end: 2100 }),
      transition(above, pending(), { prop: 'border-top-color', end: 2100 }),
      transition(above, pending(), { prop: 'opacity', end: 2100 }),
      transition(b, pending(), { prop: 'box-shadow', end: 2100 })
    );
    revealStackCard(b);
    expect(scrollBy).toHaveBeenCalledTimes(1);
  });

  it('keeps the stack heading above the first card when there is room', () => {
    const { h, a, rect, scrollBy } = mount();
    vi.spyOn(h, 'getBoundingClientRect').mockImplementation(() => rect(760, 30));
    vi.spyOn(a, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    revealStackCard(a);
    // The heading sits 40px above the card: the card lands at 208 + 40.
    expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 800 - 248 });
  });

  it('ignores a sticky column beside the card (the wide-screen inspector)', () => {
    const { scroller, b, rect, scrollBy } = mount();
    const aside = document.createElement('aside');
    aside.style.position = 'sticky';
    aside.style.top = '0px';
    scroller.insertBefore(aside, scroller.querySelector('section'));
    Object.defineProperty(aside, 'offsetHeight', { value: 600 });
    vi.spyOn(aside, 'getBoundingClientRect').mockReturnValue({
      top: 160,
      bottom: 760,
      left: 900,
      right: 1200,
      width: 300,
    } as DOMRect);
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(400, 300));
    revealStackCard(b);
    // Whole under the tabs (208..840): the aside covers none of it.
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('scrolls without smoothing under reduced motion', () => {
    const { b, rect, scrollBy } = mount();
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    revealStackCard(b);
    expect(scrollBy.mock.calls[0][0]).toMatchObject({ behavior: 'auto' });
  });

  describe('stands down', () => {
    // Each case starts a wait on B's own transition, then does one thing.
    async function waitThen(act: (ctx: ReturnType<typeof mount>, cancel: () => void) => void) {
      const ctx = mount();
      const { promise, settle } = deferred();
      vi.spyOn(ctx.b, 'getBoundingClientRect').mockImplementation(() => ctx.rect(800, 480));
      ctx.animate(transition(ctx.b, promise));
      const cancel = revealStackCard(ctx.b);
      act(ctx, cancel);
      settle();
      await flush();
      return ctx.scrollBy;
    }

    it('when cancelled after the wait has started (a newer open, an unmount)', async () => {
      expect(await waitThen((_, cancel) => cancel())).not.toHaveBeenCalled();
    });

    it('when the user touches or wheels the page first', async () => {
      const touch = await waitThen(({ scroller }) =>
        scroller.dispatchEvent(new Event('touchstart'))
      );
      expect(touch).not.toHaveBeenCalled();
      const wheel = await waitThen(({ scroller }) => scroller.dispatchEvent(new Event('wheel')));
      expect(wheel).not.toHaveBeenCalled();
    });

    it('when the user scrolls by keyboard', async () => {
      for (const key of ['PageDown', 'PageUp', ' ', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
        const scrolled = await waitThen(() =>
          document.dispatchEvent(new KeyboardEvent('keydown', { key }))
        );
        expect(scrolled, key).not.toHaveBeenCalled();
      }
      // Tab moves focus; it does not scroll, so the reveal still runs.
      const tab = await waitThen(() =>
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      );
      expect(tab).toHaveBeenCalledTimes(1);
    });

    it('when the user grabs the scrollbar, but not on a press on content', async () => {
      const bar = await waitThen(({ scroller }) =>
        scroller.dispatchEvent(new Event('pointerdown'))
      );
      expect(bar).not.toHaveBeenCalled();
      const content = await waitThen(({ a }) =>
        a.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      );
      expect(content).toHaveBeenCalledTimes(1);
    });

    it('when the tab is hidden during the wait, rather than scrolling on return', async () => {
      const hidden = vi.spyOn(document, 'hidden', 'get');
      const scrolled = await waitThen(() => {
        hidden.mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        hidden.mockReturnValue(false);
      });
      expect(scrolled).not.toHaveBeenCalled();
    });
  });
});
