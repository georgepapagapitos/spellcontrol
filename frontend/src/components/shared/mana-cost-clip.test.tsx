// @vitest-environment happy-dom
//
// Guard: a mana cost cut at its row cell says so, and one that fits is left
// exactly as it was (board E1169).
//
// WHY. The row's cost cell drops whole symbols that don't fit (E1165), and
// nothing said any were gone: Progenitus read as 4 of its 10 symbols at
// 360px, "Fire // Ice" as "1R", and Esika's {1}{G} // {W}{U}{B}{R}{G} as
// "1". happy-dom does not lay out, so the symbols' boxes are stubbed here;
// the real widths are checked in a browser by the ui-audit data-variant
// harness.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssRules, decl } from '@/test/css-rules';
import { ManaCost } from './ManaCost';
import {
  costIsClipped,
  cueOffset,
  observeCostClip,
  settleCostClip,
  updateCostClip,
} from './mana-cost-clip';

type Box = { left: number; top: number; width: number; height: number };

function stub(el: Element, b: Box) {
  el.getBoundingClientRect = () =>
    ({
      ...b,
      x: b.left,
      y: b.top,
      right: b.left + b.width,
      bottom: b.top + b.height,
      toJSON: () => b,
    }) as DOMRect;
}

/** A cost cell 60px wide whose symbols (13px, 2px apart) wrap after `perLine`. */
function cell(cost: string, perLine: number): HTMLElement {
  const host = document.createElement('div');
  const root = createRoot(host);
  // As CardRow renders it.
  act(() =>
    root.render(
      <ManaCost cost={cost} className="mana-cost-row">
        <span className="mana-cost-more" aria-hidden>
          …
        </span>
      </ManaCost>
    )
  );
  const el = host.querySelector<HTMLElement>('.mana-cost-row')!;
  stub(el, { left: 100, top: 0, width: 60, height: 13 });
  el.querySelectorAll('.ms, .mana-cost-sep').forEach((leaf, i) => {
    const line = Math.floor(i / perLine);
    stub(leaf, { left: 100 + (i % perLine) * 15, top: line * 26, width: 13, height: 13 });
  });
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the clipped-cost cue', () => {
  it('a cost that fits gets no cue', () => {
    const el = cell('{2}{U}{R}', 4);
    expect(costIsClipped(el)).toBe(false);
    updateCostClip([el]);
    expect(el.classList.contains('is-clipped')).toBe(false);
    expect(el.style.getPropertyValue('--cost-cue-x')).toBe('');
  });

  it('a cost that wraps a symbol away is marked, the cue after the last symbol shown', () => {
    // Progenitus: ten symbols, four on the line.
    const el = cell('{W}{W}{U}{U}{B}{B}{R}{R}{G}{G}', 4);
    expect(costIsClipped(el)).toBe(true);
    updateCostClip([el]);
    expect(el.classList.contains('is-clipped')).toBe(true);
    // The fourth symbol ends 3 * 15 + 13 = 58px into the cell.
    expect(el.style.getPropertyValue('--cost-cue-x')).toBe('58px');
    expect(cueOffset(el)).toBe(58);
  });

  // The cue is placed with inset-inline-start, so in a right-to-left cell
  // its offset runs from the cell's right edge (PR #3358 review).
  it('in a right-to-left cell the offset runs from the right edge', () => {
    const el = cell('{W}{W}{U}{U}{B}{B}{R}{R}{G}{G}', 4);
    // happy-dom computes no `direction`; the browser reads it from the page.
    const real = window.getComputedStyle.bind(window);
    const spy = vi
      .spyOn(window, 'getComputedStyle')
      .mockImplementation((e, p) =>
        e === el ? ({ ...real(e, p), direction: 'rtl' } as CSSStyleDeclaration) : real(e, p)
      );
    // Mirror the symbols: the first sits at the cell's right edge (160).
    el.querySelectorAll('.ms, .mana-cost-sep').forEach((leaf, i) => {
      const line = Math.floor(i / 4);
      stub(leaf, { left: 160 - 13 - (i % 4) * 15, top: line * 26, width: 13, height: 13 });
    });
    updateCostClip([el]);
    expect(el.classList.contains('is-clipped')).toBe(true);
    // The fourth symbol's left edge is 58px in from the right.
    expect(el.style.getPropertyValue('--cost-cue-x')).toBe('58px');
    spy.mockRestore();
  });

  it("a two-faced cost whose second face wrapped away is marked (Fire // Ice as '1R')", () => {
    const el = cell('{1}{R} // {1}{U}', 2);
    updateCostClip([el]);
    expect(el.classList.contains('is-clipped')).toBe(true);
  });

  it('a cell that grew to hold its cost drops the cue', () => {
    const el = cell('{W}{W}{U}{U}{B}', 4);
    updateCostClip([el]);
    expect(el.classList.contains('is-clipped')).toBe(true);
    el.querySelectorAll('.ms').forEach((leaf, i) =>
      stub(leaf, { left: 100 + i * 15, top: 0, width: 13, height: 13 })
    );
    updateCostClip([el]);
    expect(el.classList.contains('is-clipped')).toBe(false);
    expect(el.style.getPropertyValue('--cost-cue-x')).toBe('');
  });

  it('a single symbol never counts as clipped', () => {
    expect(costIsClipped(cell('{1}', 1))).toBe(false);
  });

  it('one shared observer watches each cell while mounted, border box', () => {
    const observe = vi.fn();
    const unobserve = vi.fn();
    let callback: ResizeObserverCallback = () => {};
    const made = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          callback = cb;
          made();
        }
        observe = observe;
        unobserve = unobserve;
        disconnect() {}
      }
    );
    vi.resetModules();
    return import('./mana-cost-clip').then((mod) => {
      const a = cell('{W}{W}{U}{U}{B}', 4);
      const b = cell('{1}', 1);
      const stopA = mod.observeCostClip(a);
      const stopB = mod.observeCostClip(b);
      expect(made).toHaveBeenCalledTimes(1);
      expect(observe).toHaveBeenCalledWith(a, { box: 'border-box' });
      callback(
        [{ target: a }, { target: b }] as unknown as ResizeObserverEntry[],
        {} as ResizeObserver
      );
      expect(a.classList.contains('is-clipped')).toBe(true);
      expect(b.classList.contains('is-clipped')).toBe(false);
      stopA?.();
      stopB?.();
      expect(unobserve).toHaveBeenCalledWith(a);
      expect(mod.observeCostClip(null)).toBeUndefined();
      vi.unstubAllGlobals();
    });
  });

  it('the collection row renders the cue, hidden from assistive tech, and observes its cost', () => {
    const observe = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe;
        unobserve() {}
        disconnect() {}
      }
    );
    vi.resetModules();
    return Promise.all([import('./CardRow'), import('react-router-dom')]).then(
      ([{ CardRow }, { MemoryRouter }]) => {
        const host = document.createElement('div');
        const card = {
          copyId: 'c1',
          name: 'Progenitus',
          setCode: 'CON',
          setName: 'Conflux',
          collectorNumber: '121',
          rarity: 'mythic',
          scryfallId: 's1',
          purchasePrice: 4.5,
          sourceCategory: '',
          sourceFormat: 'plain',
          finish: 'nonfoil',
          foil: false,
          typeLine: 'Legendary Creature',
          // Its own art, so the row never looks a thumbnail up by name.
          imageSmall: 'https://example.test/progenitus.jpg',
          manaCost: '{W}{W}{U}{U}{B}{B}{R}{R}{G}{G}',
        } as const;
        act(() =>
          createRoot(host).render(
            <MemoryRouter>
              <CardRow card={card} qty={1} allocations={[]} menu={null} onActivate={() => {}} />
            </MemoryRouter>
          )
        );
        const cost = host.querySelector<HTMLElement>('.collection-list-row > .mana-cost-row')!;
        const cue = cost.querySelector('.mana-cost-more');
        expect(cue?.textContent).toBe('…');
        expect(cue?.getAttribute('aria-hidden')).toBe('true');
        expect(observe).toHaveBeenCalledWith(cost, { box: 'border-box' });
        vi.unstubAllGlobals();
      }
    );
  });
});

describe('the cue is styled only on a clipped cell', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const rules = cssRules(join(here, 'CardRow.css'));

  it('the ellipsis is hidden by default', () => {
    const base = rules.find((r) => r.selectors.includes('.mana-cost-more') && !r.at.length);
    expect(decl(base?.body ?? '', 'display')).toBe('none');
  });

  // A cost that fits must lay out exactly as before: every rule that touches
  // the cue or makes room for it keys off `.is-clipped`.
  it('every rule that shows the cue or makes room for it needs .is-clipped', () => {
    const touching = rules.filter((r) =>
      r.selectors.some((s) => s.includes('--cost-cue') || s.includes('is-clipped'))
    );
    expect(touching.length).toBeGreaterThan(0);
    for (const r of rules) {
      const usesCue = /--cost-cue-[wx]/.test(r.body);
      const showsMore = r.selectors.some((s) => s.includes('.mana-cost-more'));
      if (!usesCue && !showsMore) continue;
      const isDefaultHide = showsMore && decl(r.body, 'display') === 'none';
      if (isDefaultHide) continue;
      for (const s of r.selectors) expect(s, r.body).toContain('.is-clipped');
    }
  });

  it('the clipped cell keeps room for the cue and at least one symbol beside it', () => {
    const clipped = rules.find((r) =>
      r.selectors.includes('.collection-list-row > .mana-cost-row.is-clipped')
    );
    expect(decl(clipped?.body ?? '', 'padding-inline-end')).toContain('var(--cost-cue-w)');
    const floor = rules.find((r) =>
      r.selectors.includes(
        '.collection-list:not(.is-compact) .collection-list-row > .mana-cost-row.is-clipped:not(:empty)'
      )
    );
    expect(decl(floor?.body ?? '', 'min-width')).toContain('1.3em');
    expect(decl(floor?.body ?? '', 'min-width')).toContain('var(--cost-cue-w)');
  });
});

describe('settleCostClip', () => {
  // The observer's report comes after layout; a list that is about to be
  // scrolled needs the cue (and the height it costs) before that.
  it('cues the cells still waiting for the observer, at once', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const el = cell('{W}{U}{B}{R}{G}{C}{W}', 4);
    const release = observeCostClip(el);
    expect(el.classList.contains('is-clipped')).toBe(false);
    settleCostClip();
    expect(el.classList.contains('is-clipped')).toBe(true);
    release?.();
    vi.unstubAllGlobals();
  });

  // The cell can change size before the observer's first report (a font swap,
  // the sidebar opening), and that report is the only one it gets for it.
  it('leaves them to be measured again by the first report', async () => {
    let report: (cells: Element[]) => void = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: (entries: { target: Element }[]) => void) {
          report = (cells) => callback(cells.map((target) => ({ target })));
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.resetModules();
    const fresh = await import('./mana-cost-clip');
    const el = cell('{W}{U}{B}{R}{G}{C}{W}', 4);
    fresh.observeCostClip(el);
    fresh.settleCostClip();
    expect(el.classList.contains('is-clipped')).toBe(true);
    // The cell widens: every symbol is back on the first line.
    stub(el, { left: 100, top: 0, width: 200, height: 13 });
    el.querySelectorAll('.ms').forEach((symbol, i) => {
      stub(symbol, { left: 100 + i * 15, top: 0, width: 13, height: 13 });
    });
    report([el]);
    expect(el.classList.contains('is-clipped')).toBe(false);
    vi.unstubAllGlobals();
  });
});
