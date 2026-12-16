// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pending } from '@/test/pending';
import { revealDelta, revealStackCard } from './reveal-stack-card';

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

// The DOM the helper reads: a scroller with a sticky tab strip, then a stack.
function mount() {
  document.body.innerHTML = `
    <main class="scroller" style="overflow-y:auto">
      <nav class="tabs" style="position:sticky;top:0"></nav>
      <section><ul><li class="a"></li><li class="b"></li></ul></section>
    </main>`;
  const scroller = document.querySelector<HTMLElement>('.scroller')!;
  const tabs = document.querySelector<HTMLElement>('.tabs')!;
  const a = document.querySelector<HTMLElement>('.a')!;
  const b = document.querySelector<HTMLElement>('.b')!;
  const rect = (top: number, h: number) => ({ top, bottom: top + h }) as DOMRect;
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(rect(160, 680));
  Object.defineProperty(tabs, 'offsetHeight', { value: 48 });
  const scrollBy = vi.fn();
  scroller.scrollBy = scrollBy as unknown as typeof scroller.scrollBy;
  return { scroller, a, b, rect, scrollBy };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('revealStackCard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('measures the card where it comes to rest, after the card above it closes', async () => {
    // The reported case: card A was open, B is tapped. B is still on A's
    // translated tail (low on the screen) and slides up a card's height as A
    // closes. Measured now it needs a scroll; at rest it shows whole.
    const { scroller, a, b, rect, scrollBy } = mount();
    let settle!: () => void;
    const finished = new Promise<void>((r) => (settle = r));
    let atRest = false;
    vi.spyOn(a, 'getBoundingClientRect').mockImplementation(() => rect(300, 480));
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() =>
      atRest ? rect(353, 480) : rect(780, 480)
    );
    scroller.getAnimations = () =>
      [
        {
          effect: { target: b },
          playState: 'running',
          transitionProperty: 'transform',
          finished,
        },
      ] as unknown as Animation[];
    revealStackCard(b);
    await flush();
    expect(scrollBy).not.toHaveBeenCalled();
    atRest = true;
    settle();
    await flush();
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('scrolls by the resting position, under the sticky tabs, with the previous strip above', async () => {
    const { scroller, a, b, rect, scrollBy } = mount();
    let settle!: () => void;
    const finished = new Promise<void>((r) => (settle = r));
    let atRest = false;
    vi.spyOn(a, 'getBoundingClientRect').mockImplementation(() => rect(atRest ? 600 : 1000, 480));
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(atRest ? 653 : 1053, 480));
    // A stack above gives back the room it reserved: a layout transition on
    // an earlier element moves B; the tail's transforms do not.
    const above = document.createElement('div');
    scroller.insertBefore(above, scroller.querySelector('section'));
    scroller.getAnimations = () =>
      [
        {
          effect: { target: above },
          playState: 'running',
          transitionProperty: 'padding-bottom',
          finished,
        },
      ] as unknown as Animation[];
    revealStackCard(b);
    await flush();
    expect(scrollBy).not.toHaveBeenCalled();
    atRest = true;
    settle();
    await flush();
    // Visible band starts at 160 + 48 = 208; B's top lands at 208 + 53.
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 653 - 261 });
  });

  it('does not wait on its own container or on transforms elsewhere', async () => {
    const { scroller, b, rect, scrollBy } = mount();
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    const never = pending();
    scroller.getAnimations = () =>
      [
        {
          effect: { target: b.parentElement },
          playState: 'running',
          transitionProperty: 'padding-bottom',
          finished: never,
        },
        {
          effect: { target: b.nextElementSibling ?? b.previousElementSibling },
          playState: 'running',
          transitionProperty: 'transform',
          finished: never,
        },
      ] as unknown as Animation[];
    revealStackCard(b);
    expect(scrollBy).toHaveBeenCalledTimes(1);
  });

  it('scrolls without smoothing under reduced motion', () => {
    const { b, rect, scrollBy } = mount();
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    revealStackCard(b);
    expect(scrollBy.mock.calls[0][0]).toMatchObject({ behavior: 'auto' });
  });

  it('stands down when the user scrolls before the stack settles', async () => {
    const { scroller, b, rect, scrollBy } = mount();
    let settle!: () => void;
    const finished = new Promise<void>((r) => (settle = r));
    vi.spyOn(b, 'getBoundingClientRect').mockImplementation(() => rect(800, 480));
    scroller.getAnimations = () =>
      [{ effect: { target: b }, playState: 'running', finished }] as unknown as Animation[];
    revealStackCard(b);
    scroller.dispatchEvent(new Event('touchstart'));
    settle();
    await flush();
    expect(scrollBy).not.toHaveBeenCalled();
  });
});
