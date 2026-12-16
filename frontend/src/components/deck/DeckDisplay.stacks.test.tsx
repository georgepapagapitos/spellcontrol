// @vitest-environment happy-dom
// Stacks view (2026-09-19): the Moxfield/Archidekt visual-stacks layout —
// one column per group, the grid's own tile overlapped so only each name
// strip shows. See style-guide/decks.md § Deck list on a wide screen.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import { DeckDisplay, type DeckDisplayCard } from './DeckDisplay';
import { packStacks, stackLayout } from './DeckCardGrid';
import { readStoredViewMode } from './deck-display-rows';

vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));

function card(name: string, type_line: string): ScryfallCard {
  return {
    id: `id-${name}`,
    oracle_id: `oracle-${name}`,
    name,
    mana_cost: '{1}{R}',
    cmc: 2,
    type_line,
    color_identity: ['R'],
    keywords: [],
    rarity: 'common',
    set: 'lea',
    collector_number: '1',
    set_name: 'Test Set',
    prices: { usd: '1.00' },
    legalities: {},
    image_uris: { normal: `https://img/${name}.jpg` },
  } as unknown as ScryfallCard;
}

const DECK: DeckDisplayCard[] = [
  { slotId: 's1', card: card('Goblin Lackey', 'Creature — Goblin') },
  { slotId: 's2', card: card('Skirk Prospector', 'Creature — Goblin') },
  { slotId: 's3', card: card('Lightning Bolt', 'Instant') },
];

function setWide() {
  window.matchMedia = ((query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
}

function renderDeck(cards: DeckDisplayCard[] = DECK) {
  setWide();
  return render(
    <MemoryRouter>
      <DeckDisplay title="Test deck" commander={null} format="commander" cards={cards} />
    </MemoryRouter>
  );
}

describe('deck Stacks view', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders one overlapped column per group, using the grid tile', () => {
    localStorage.setItem('mtg-decks-view-mode', 'stacks');
    const { container } = renderDeck();
    const stacks = container.querySelectorAll('.deck-card-stack');
    expect(stacks.length).toBe(2); // Creature, Instant
    // Same tile as the grid: qty/alloc/legality/badges all come along.
    expect(container.querySelectorAll('.deck-card-stack .deck-card-grid-tile').length).toBe(3);
    expect(container.querySelector('.deck-card-grid-sections--stacks')).not.toBeNull();
    // No list rows — this is a card-forward view. (The card inspector is a
    // separate, width-gated surface; this viewport is below its gate.)
    expect(container.querySelector('.deck-row')).toBeNull();
    expect(container.querySelector('.deck-card-inspector')).toBeNull();
  });

  it('carries no collapse chevron — a stack is already its own collapse', () => {
    localStorage.setItem('mtg-decks-view-mode', 'stacks');
    const { container } = renderDeck();
    expect(container.querySelectorAll('.deck-grid-section--stack').length).toBeGreaterThan(0);
    expect(
      container.querySelector('.deck-grid-section--stack .deck-section-collapse'),
      'the column shows one strip per card and opens one at a time; a chevron that hides the whole column is a second control in a header trying to be a label'
    ).toBeNull();
    // And a section collapsed in the grid must not arrive here as an empty
    // column with no way to open it.
    expect(container.querySelector('.deck-card-stack[hidden]')).toBeNull();
  });

  it('drops the type glyph from a stack header, keeping the words', () => {
    localStorage.setItem('mtg-decks-view-mode', 'stacks');
    const { container } = renderDeck();
    expect(container.querySelectorAll('.deck-grid-section--stack').length).toBeGreaterThan(0);
    expect(
      container.querySelector('.deck-grid-section--stack .deck-section-icon'),
      'the column is already a wall of card art; the header above it reads as words alone'
    ).toBeNull();
    expect(
      container.querySelector('.deck-grid-section--stack .deck-section-title')?.textContent
    ).toContain('Creature');
  });

  it('shows the out-zone as ONE stack, not a stack per type', () => {
    localStorage.setItem('mtg-decks-view-mode', 'stacks');
    const { container } = render(
      <MemoryRouter>
        <DeckDisplay
          title="Test deck"
          commander={null}
          format="commander"
          cards={DECK}
          considering={[
            { slotId: 'c1', card: card('Sol Ring', 'Artifact') },
            { slotId: 'c2', card: card('Counterspell', 'Instant') },
          ]}
        />
      </MemoryRouter>
    );
    const zone = container.querySelector('.deck-outzone')!;
    // A holding pile of a handful of cards: one column, not one per type, under
    // the same header a deck stack has. The sideboard is empty, so it is a
    // header and its one line, with no stack under it.
    expect(zone.querySelectorAll('.deck-card-stack')).toHaveLength(1);
    expect(zone.querySelectorAll('.deck-card-grid-tile')).toHaveLength(2);
    const titles = [...zone.querySelectorAll('.deck-section-title')].map((t) => t.textContent);
    expect(titles).toEqual(['Sideboard (0)', 'Considering (2)']);
    expect(zone.querySelector('.deck-section-empty')?.textContent).toBe('No sideboard cards yet');
    expect(zone.querySelector('.deck-row')).toBeNull();
  });

  it('sets a per-zoom card width on each stack', () => {
    localStorage.setItem('mtg-decks-view-mode', 'stacks');
    const { container } = renderDeck();
    const section = container.querySelector<HTMLElement>('.deck-grid-section--stack')!;
    expect(section.style.getPropertyValue('--stack-w-desktop')).toMatch(/^\d+px$/);
    expect(section.style.getPropertyValue('--stack-w-mobile')).toMatch(/^\d+px$/);
  });

  it('is the middle option of the view toggle and persists like the others', () => {
    localStorage.setItem('mtg-decks-view-mode', 'grid');
    const { getByRole, container } = renderDeck();
    const group = getByRole('group', { name: /Deck view mode/ });
    const labels = Array.from(group.querySelectorAll('button')).map((b) =>
      b.getAttribute('aria-label')
    );
    expect(labels).toEqual(['Grid view', 'Stacks view', 'List view']);

    fireEvent.click(getByRole('button', { name: 'Stacks view' }));
    expect(container.querySelector('.deck-card-stack')).not.toBeNull();
    expect(readStoredViewMode()).toBe('stacks');
  });

  describe('on touch, where there is no hover to open a card', () => {
    const tap = (el: Element) => {
      fireEvent.pointerDown(el, { pointerType: 'touch' });
      fireEvent.click(el, { detail: 1 });
    };
    const tile = (container: HTMLElement, name: string) =>
      container.querySelector(`.deck-card-stack [data-peek-name="${name}"]`)!;
    const open = (container: HTMLElement) =>
      [...container.querySelectorAll('.deck-card-stack .is-open')].map((li) =>
        li.querySelector('[data-peek-name]')?.getAttribute('data-peek-name')
      );
    const carousel = () => document.querySelector('[role="dialog"]');

    beforeEach(() => localStorage.setItem('mtg-decks-view-mode', 'stacks'));

    it('opens a buried card in the stack first, and the carousel on a second tap', () => {
      const { container } = renderDeck();
      tap(tile(container, 'Goblin Lackey'));
      expect(open(container)).toEqual(['Goblin Lackey']);
      expect(carousel()).toBeNull();
      tap(tile(container, 'Goblin Lackey'));
      expect(carousel()).not.toBeNull();
    });

    it('goes straight to the carousel for a card that already shows whole', () => {
      const { container } = renderDeck();
      // Skirk Prospector is the last card of its stack, Bolt the only one of its.
      tap(tile(container, 'Skirk Prospector'));
      expect(open(container)).toEqual([]);
      expect(carousel()).not.toBeNull();
    });

    it('closes the open card on a tap outside the stacks', () => {
      const { container } = renderDeck();
      tap(tile(container, 'Goblin Lackey'));
      fireEvent.click(document.body);
      expect(open(container)).toEqual([]);
    });

    it('keeps the mouse on the one-step path', () => {
      const { container } = renderDeck();
      fireEvent.pointerDown(tile(container, 'Goblin Lackey'), { pointerType: 'mouse' });
      fireEvent.click(tile(container, 'Goblin Lackey'), { detail: 1 });
      expect(carousel()).not.toBeNull();
    });

    describe('scrolls the opened card into view', () => {
      // Three creatures so a card can sit between an open card and the last.
      const THREE: DeckDisplayCard[] = [
        { slotId: 's1', card: card('Goblin Lackey', 'Creature — Goblin') },
        { slotId: 's4', card: card('Goblin Matron', 'Creature — Goblin') },
        { slotId: 's2', card: card('Skirk Prospector', 'Creature — Goblin') },
      ];
      // A fake layout. happy-dom lays nothing out, so each card's box comes
      // from `boxes` (by name), and the page scroller records its scrolls.
      let boxes: Record<string, { top: number; bottom: number }>;
      let running: Animation[];
      let scrollBy: ReturnType<typeof vi.fn>;
      let scrollIntoView: MockInstance;
      beforeEach(() => {
        boxes = {};
        running = [];
        scrollBy = vi.fn();
        const root = document.scrollingElement as HTMLElement;
        root.scrollBy = scrollBy as unknown as typeof root.scrollBy;
        root.getAnimations = () => running;
        scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
          this: Element
        ) {
          const name = this.querySelector?.('[data-peek-name]')?.getAttribute('data-peek-name');
          const b = (name && boxes[name]) || { top: 0, bottom: 0 };
          return { ...b, left: 0, right: 0, width: 0, height: b.bottom - b.top } as DOMRect;
        });
      });
      afterEach(() => vi.restoreAllMocks());
      const cell = (container: HTMLElement, name: string) =>
        tile(container, name).parentElement as HTMLElement;
      const flush = () => new Promise((r) => setTimeout(r, 0));
      // The tapped card's own slide, as the browser reports a CSS transition.
      const sliding = (target: Element, finished: Promise<unknown>) =>
        [
          {
            effect: { target, getComputedTiming: () => ({ endTime: 320 }) },
            playState: 'running',
            transitionProperty: 'transform',
            currentTime: 0,
            finished,
          },
        ] as unknown as Animation[];
      const stackScrolls = () =>
        scrollIntoView.mock.contexts.filter((el) =>
          (el as Element).matches('.deck-card-stack .deck-card-grid-cell')
        );

      it('measures where the card comes to rest, not where it was tapped', async () => {
        // The reported case (2026-12-16): Lackey is open, so Matron rides its
        // tail a whole card down the screen. Tapped there it slides up as
        // Lackey closes. Scrolling by the box it had at the tap sent the page
        // a card too far; the scroll it gets is the one its resting box needs.
        const { container } = renderDeck(THREE);
        tap(tile(container, 'Goblin Lackey'));
        await flush();
        scrollBy.mockClear();
        let settle!: () => void;
        const finished = new Promise<void>((r) => (settle = r));
        boxes = {
          'Goblin Lackey': { top: 300, bottom: 780 },
          'Goblin Matron': { top: 700, bottom: 1180 },
        };
        running = sliding(cell(container, 'Goblin Matron'), finished);
        tap(tile(container, 'Goblin Matron'));
        expect(open(container)).toEqual(['Goblin Matron']);
        await flush();
        expect(scrollBy).not.toHaveBeenCalled();
        // At rest: one 53px name strip below Lackey, its foot 65px past the
        // 768px window. Lackey's strip stays above it: 353 - 53.
        boxes['Goblin Matron'] = { top: 353, bottom: 833 };
        running = [];
        settle();
        await flush();
        expect(scrollBy).toHaveBeenCalledTimes(1);
        expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 353 - 53 });
        expect(stackScrolls()).toEqual([]);
      });

      it('does not move the page when the card at rest already shows whole', async () => {
        const { container } = renderDeck(THREE);
        tap(tile(container, 'Goblin Lackey'));
        await flush();
        scrollBy.mockClear();
        let settle!: () => void;
        const finished = new Promise<void>((r) => (settle = r));
        let reads = 0;
        let atRest = false;
        boxes = { 'Goblin Lackey': { top: 100, bottom: 580 } };
        // Count the reads at rest: the reveal has to run and find nothing to do.
        Object.defineProperty(boxes, 'Goblin Matron', {
          get: () => {
            if (!atRest) return { top: 600, bottom: 1080 };
            reads++;
            return { top: 153, bottom: 633 };
          },
          enumerable: true,
        });
        running = sliding(cell(container, 'Goblin Matron'), finished);
        tap(tile(container, 'Goblin Matron'));
        await flush();
        atRest = true;
        running = [];
        settle();
        await flush();
        expect(reads).toBeGreaterThan(0);
        expect(scrollBy).not.toHaveBeenCalled();
        expect(stackScrolls()).toEqual([]);
      });

      it('moves a card opened low on the screen up by the least that shows it whole', async () => {
        const { container } = renderDeck(THREE);
        boxes = {
          'Goblin Lackey': { top: 690, bottom: 1170 },
          'Goblin Matron': { top: 743, bottom: 1223 },
        };
        tap(tile(container, 'Goblin Matron'));
        await flush();
        // The window is 768px with no chrome: Matron's top lands with
        // Lackey's 53px strip still showing above it.
        expect(scrollBy).toHaveBeenCalledTimes(1);
        expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 743 - 53 });
        expect(stackScrolls()).toEqual([]);
      });

      it('only on the tap that opens it', async () => {
        const { container } = renderDeck(THREE);
        boxes = { 'Skirk Prospector': { top: 900, bottom: 1380 } };
        // Last card: straight to the carousel, nothing opened, nothing scrolled.
        tap(tile(container, 'Skirk Prospector'));
        // The mouse opens by hover; a click never moves the page.
        fireEvent.pointerDown(tile(container, 'Goblin Lackey'), { pointerType: 'mouse' });
        fireEvent.click(tile(container, 'Goblin Lackey'), { detail: 1 });
        await flush();
        expect(scrollBy).not.toHaveBeenCalled();
        expect(stackScrolls()).toEqual([]);
      });

      it('drops a pending reveal when a newer tap opens another card', async () => {
        const { container } = renderDeck(THREE);
        let settle!: () => void;
        const finished = new Promise<void>((r) => (settle = r));
        boxes = {
          'Goblin Lackey': { top: 700, bottom: 1180 },
          'Goblin Matron': { top: 900, bottom: 1380 },
        };
        running = sliding(cell(container, 'Goblin Lackey'), finished);
        tap(tile(container, 'Goblin Lackey'));
        running = [];
        tap(tile(container, 'Goblin Matron'));
        await flush();
        settle();
        await flush();
        // Only Matron's reveal ran: Lackey's never scrolls after it.
        expect(scrollBy).toHaveBeenCalledTimes(1);
        expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 900 - 200 });
      });

      it('drops a pending reveal on unmount', async () => {
        const { container, unmount } = renderDeck(THREE);
        let settle!: () => void;
        const finished = new Promise<void>((r) => (settle = r));
        boxes = { 'Goblin Lackey': { top: 700, bottom: 1180 } };
        running = sliding(cell(container, 'Goblin Lackey'), finished);
        tap(tile(container, 'Goblin Lackey'));
        await flush();
        unmount();
        settle();
        await flush();
        expect(scrollBy).not.toHaveBeenCalled();
      });

      describe('on keyboard focus', () => {
        // :focus-visible for whatever is focused; happy-dom's relatedTarget is
        // set on the events below by hand.
        beforeEach(() => {
          const matches = Element.prototype.matches;
          vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
            this: Element,
            sel: string
          ) {
            return sel === ':focus-visible' ? true : matches.call(this, sel);
          });
          boxes = {
            'Goblin Lackey': { top: 690, bottom: 1170 },
            'Goblin Matron': { top: 743, bottom: 1223 },
          };
        });
        // One focusin per move, carrying the given relatedTarget: blurring
        // first makes happy-dom's own focusin a no-origin one, which the
        // grid ignores.
        const focusFrom = (el: Element, from: Element | null) => {
          (document.activeElement as HTMLElement | null)?.blur();
          (el as HTMLElement).focus();
          fireEvent.focusIn(el, { relatedTarget: from });
        };

        it('reveals the card focus moved to, and leaves focus on it', async () => {
          const { container } = renderDeck(THREE);
          const matron = tile(container, 'Goblin Matron');
          focusFrom(matron, tile(container, 'Goblin Lackey'));
          await flush();
          expect(scrollBy).toHaveBeenCalledTimes(1);
          expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 743 - 53 });
          expect(document.activeElement).toBe(matron);
        });

        it('reveals a card whose ⋮ took the focus, from another card', async () => {
          const { container } = renderDeck(THREE);
          // A second control inside the card stands in for its ⋮ button.
          const kebab = document.createElement('button');
          cell(container, 'Goblin Matron').appendChild(kebab);
          focusFrom(kebab, tile(container, 'Skirk Prospector'));
          await flush();
          expect(scrollBy).toHaveBeenCalledTimes(1);
          expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 743 - 53 });
        });

        it('a move inside the same card (tile to ⋮) leaves a whole card where it is', async () => {
          const { container } = renderDeck(THREE);
          boxes = { 'Goblin Matron': { top: 100, bottom: 580 } };
          const kebab = document.createElement('button');
          cell(container, 'Goblin Matron').appendChild(kebab);
          focusFrom(kebab, tile(container, 'Goblin Matron'));
          await flush();
          expect(scrollBy).not.toHaveBeenCalled();
        });

        it('a move inside the same card puts back the browser’s jump while its reveal is owed', async () => {
          // Holding Tab reaches the ⋮ before the tile's reveal has run: the
          // browser's own jump to the ⋮ is put back and the reveal runs once
          // more, so the page still moves in one direction.
          const { container } = renderDeck(THREE);
          const root = document.scrollingElement as HTMLElement;
          const scrollTo = vi.fn();
          root.scrollTo = scrollTo as unknown as typeof root.scrollTo;
          const kebab = document.createElement('button');
          cell(container, 'Goblin Matron').appendChild(kebab);
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
          focusFrom(kebab, tile(container, 'Goblin Matron'));
          await flush();
          expect(scrollTo).toHaveBeenCalledTimes(1);
          expect(scrollBy).toHaveBeenCalledTimes(1);
          expect(scrollBy.mock.calls[0][0]).toMatchObject({ top: 743 - 53 });
        });

        it('not on a window refocus or a programmatic restore (no relatedTarget)', async () => {
          const { container } = renderDeck(THREE);
          focusFrom(tile(container, 'Goblin Matron'), null);
          await flush();
          expect(scrollBy).not.toHaveBeenCalled();
        });

        it('not when focus comes back from the carousel', async () => {
          const { container } = renderDeck(THREE);
          const dialog = document.createElement('div');
          dialog.setAttribute('role', 'dialog');
          const close = document.createElement('button');
          dialog.appendChild(close);
          document.body.appendChild(dialog);
          focusFrom(tile(container, 'Goblin Matron'), close);
          dialog.remove();
          await flush();
          expect(scrollBy).not.toHaveBeenCalled();
        });

        it('not while a modal sits over the grid', async () => {
          const { container } = renderDeck(THREE);
          const modal = document.createElement('div');
          modal.setAttribute('aria-modal', 'true');
          document.body.appendChild(modal);
          focusFrom(tile(container, 'Goblin Matron'), tile(container, 'Goblin Lackey'));
          modal.remove();
          await flush();
          expect(scrollBy).not.toHaveBeenCalled();
        });

        it('reveals the card again when focus left it and the keyboard brings it back', async () => {
          // Tab to the last card, on out of the grid, Shift-Tab back: the
          // card opens again and must be revealed again, or it stays cut off.
          const { container } = renderDeck(THREE);
          const outside = document.createElement('button');
          document.body.appendChild(outside);
          focusFrom(tile(container, 'Goblin Matron'), tile(container, 'Goblin Lackey'));
          await flush();
          outside.focus();
          focusFrom(tile(container, 'Goblin Matron'), outside);
          await flush();
          outside.remove();
          expect(scrollBy).toHaveBeenCalledTimes(2);
        });

        it('puts back the browser’s own focus scroll so the reveal is the only move', async () => {
          const { container } = renderDeck(THREE);
          const root = document.scrollingElement as HTMLElement;
          const scrollTo = vi.fn();
          root.scrollTo = scrollTo as unknown as typeof root.scrollTo;
          let top = 1500;
          Object.defineProperty(root, 'scrollTop', { get: () => top, configurable: true });
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
          top = 2400; // the browser's jump to the newly focused card
          focusFrom(tile(container, 'Goblin Matron'), tile(container, 'Goblin Lackey'));
          expect(scrollTo).toHaveBeenCalledWith({ top: 1500, behavior: 'instant' });
          // The reveal runs after the put-back.
          expect(scrollTo.mock.invocationCallOrder[0]).toBeLessThan(
            scrollBy.mock.invocationCallOrder[0] ?? Infinity
          );
          delete (root as { scrollTop?: number }).scrollTop;
        });
      });

      it('leaves a pointer focus to the tap', async () => {
        const { container } = renderDeck(THREE);
        boxes = { 'Goblin Matron': { top: 743, bottom: 1223 } };
        // A tap's focus is not :focus-visible.
        const matches = Element.prototype.matches;
        vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
          this: Element,
          sel: string
        ) {
          return sel === ':focus-visible' ? false : matches.call(this, sel);
        });
        (tile(container, 'Goblin Matron') as HTMLElement).focus();
        await flush();
        expect(scrollBy).not.toHaveBeenCalled();
      });
    });

    it('never lets a keyboard press inherit an earlier tap', () => {
      const { container } = renderDeck();
      fireEvent.pointerDown(tile(container, 'Goblin Lackey'), { pointerType: 'touch' });
      // Enter on a focused button: a click with detail 0.
      fireEvent.click(tile(container, 'Goblin Lackey'), { detail: 0 });
      expect(open(container)).toEqual([]);
      expect(carousel()).not.toBeNull();
    });
  });

  it('shows the card-size stepper in stacks, as in the grid', () => {
    localStorage.setItem('mtg-decks-view-mode', 'stacks');
    const { queryByRole } = renderDeck();
    expect(queryByRole('button', { name: 'Bigger cards' })).not.toBeNull();
  });
});

// Packing is pure and computed from the stack width, so it is checked here
// rather than through a render: happy-dom reports a 0px container, which is
// the unmeasured case the component deliberately falls back to a flat row for.
describe('packStacks', () => {
  const g = (title: string, n: number) => ({ title, rows: new Array(n).fill(0) });

  it('balances the columns, so a tall stack never holds a row hostage', () => {
    // The flex-wrap bug: Creature (28) made its whole row 28 cards tall, and
    // Sorcery/Land landed below all of it. Here Sorcery sits beside it, and
    // the columns still read in the deck's order.
    const packed = packStacks([g('Commander', 1), g('Creature', 28), g('Sorcery', 2)], 2, 210);
    expect(packed.map((c) => c.map((s) => s.title))).toEqual([
      ['Commander', 'Creature'],
      ['Sorcery'],
    ]);
  });

  it('reads, column by column, in the deck order the list and the carousel use', () => {
    // Shortest-column filling interleaved the groups (Commander, then
    // Planeswalker in column 2, Creature in 3, …) so the stacks, the list and
    // the carousel each put the deck in a different order.
    const groups = [
      g('Commander', 1),
      g('Planeswalker', 4),
      g('Creature', 21),
      g('Instant', 2),
      g('Sorcery', 2),
      g('Artifact', 20),
      g('Land', 30),
    ];
    for (const cols of [1, 2, 3, 4, 5, 8]) {
      expect(packStacks(groups, cols, 210).flat()).toEqual(groups);
    }
  });

  it('keeps every group exactly once, and drops the columns it did not need', () => {
    const groups = [g('a', 3), g('b', 3), g('c', 3)];
    const packed = packStacks(groups, 8, 210);
    expect(packed.flat()).toHaveLength(3);
    expect(packed).toHaveLength(3);
  });

  it('never renders zero columns', () => {
    expect(packStacks([g('a', 1)], 0, 210)).toEqual([[g('a', 1)]]);
  });
});

describe('stackLayout', () => {
  it('gives a phone one stack, as wide as the screen', () => {
    // Two 154px columns put four cards on the first screen and made every
    // name strip a squint.
    const { phone, columns, stackW } = stackLayout(390, 374, 1);
    expect(phone).toBe(true);
    expect(columns).toBe(1);
    expect(stackW).toBe(374 - 27);
  });

  it('keeps the size stepper in charge on anything wider', () => {
    const narrow = stackLayout(900, 860, 1).stackW;
    const wide = stackLayout(1440, 1400, 1).stackW;
    expect(narrow).toBe(154); // the mobile ladder, at the default step
    expect(wide).toBe(210); // the desktop ladder
    expect(stackLayout(1440, 1400, 4).stackW).toBeGreaterThan(wide); // + is still +
  });

  it('fits as many columns as the CONTAINER holds, never the viewport', () => {
    // A 1400px container of 210px stacks: 237px a column including its chrome,
    // 16px between them.
    expect(stackLayout(1440, 1400, 1).columns).toBe(5);
    expect(stackLayout(1440, 700, 1).columns).toBe(2);
    expect(stackLayout(1440, 0, 1).columns).toBe(1);
  });
});
