// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { OpeningHandSheet } from './OpeningHandSheet';
import type { PlaytestCard } from '@/lib/playtest';

/** Hooks under this tree read `window.matchMedia`, which happy-dom does not
 *  provide. The fan is the treatment at every width; the sheet only asks
 *  the pointer type, to word its enlarge hint. */
function stubViewport() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function hand(n = 7): PlaytestCard[] {
  return Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name: `Card ${i}` }));
}

type Overrides = Partial<React.ComponentProps<typeof OpeningHandSheet>>;

function renderSheet(overrides: Overrides = {}) {
  const props = {
    phase: 'opening' as const,
    hand: hand(),
    mulliganCount: 0,
    cardsOwedToBottom: 0,
    freeMulligan: false,
    onFreeMulliganChange: vi.fn(),
    onDraw: false,
    onOnDrawChange: vi.fn(),
    onKeep: vi.fn(),
    onMulligan: vi.fn(),
    onConfirmBottom: vi.fn(),
    ...overrides,
  };
  const result = render(<OpeningHandSheet {...props} />);
  return { ...result, props };
}

function root() {
  return document.querySelector('.playtest-opening-root');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/**
 * The hand is a fan over the felt at every width. A phone used to get a
 * bottom sheet with a grid of seven card images and a scroll — a form to
 * fill in rather than a hand to read, and it hid the board it was dealt on.
 */
describe('OpeningHandSheet', () => {
  it('is the fan at every width, naming the deck and keeping the peek', () => {
    stubViewport();
    renderSheet({ deckName: 'Atraxa' });
    expect(root()?.className).toContain('is-takeover');
    expect(screen.getByRole('heading', { name: 'Atraxa' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View battlefield' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep hand' })).toBeTruthy();
  });

  it('gives every card a fan index so the geometry has something to read', () => {
    stubViewport();
    renderSheet();
    const slots = document.querySelectorAll<HTMLElement>('.playtest-opening-slot');
    expect(slots).toHaveLength(7);
    expect(slots[0].style.getPropertyValue('--oh-i')).toBe('0');
    expect(slots[0].style.getPropertyValue('--oh-n')).toBe('7');
    // Middle card sits highest in the arc; the ends hang below it.
    expect(slots[3].style.getPropertyValue('--oh-lift')).toBe('0px');
    expect(slots[0].style.getPropertyValue('--oh-lift')).toBe('36px');
  });
});

describe('OpeningHandSheet peek', () => {
  it('pulls the takeover aside and back again', () => {
    stubViewport();
    renderSheet();
    fireEvent.click(screen.getByRole('button', { name: 'View battlefield' }));
    expect(root()?.className).toContain('is-peeking');

    fireEvent.click(screen.getByRole('button', { name: 'Back to hand' }));
    expect(root()?.className).not.toContain('is-peeking');
  });

  it('ends on Escape — the only thing Escape does here', () => {
    stubViewport();
    renderSheet();
    fireEvent.keyDown(window, { key: 'Escape' });
    // Nothing to end yet: the opening hand is non-dismissable.
    expect(root()).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'View battlefield' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(root()?.className).not.toContain('is-peeking');
    expect(root()).toBeTruthy();
  });
});

describe('OpeningHandSheet horde row (E387 PR 5)', () => {
  it('is absent with no horde prop (an online table)', () => {
    stubViewport();
    renderSheet();
    expect(screen.queryByText('Fight a horde')).toBeNull();
  });

  it('opens the setup sheet and reads off/armed labels', () => {
    stubViewport();
    const onOpen = vi.fn();
    renderSheet({
      horde: {
        label: 'Fight a horde',
        desc: 'A deck that plays itself attacks you every turn.',
        onOpen,
      },
    });
    const row = screen.getByRole('button', { name: /Fight a horde/ });
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('labels the row with the armed horde', () => {
    stubViewport();
    renderSheet({
      horde: {
        label: 'Horde: Zombies, Standard',
        desc: 'Arrives after your turn 3.',
        onOpen: vi.fn(),
      },
    });
    expect(screen.getByRole('button', { name: /Horde: Zombies, Standard/ })).toBeTruthy();
  });
});

describe('OpeningHandSheet online curtain', () => {
  type Online = React.ComponentProps<typeof OpeningHandSheet>['online'];

  function withTable(view: ReturnType<typeof renderSheet>) {
    return (online: Online) =>
      view.rerender(<OpeningHandSheet {...view.props} phase="playing" online={online} />);
  }

  /** A board that kept its hand while this sheet was up. */
  function keepHand(online: Online) {
    const table = withTable(renderSheet());
    table(online);
    return table;
  }

  /** A board that comes up with the hand already kept: Resume, a reload. */
  function rejoin(online: Online) {
    return withTable(renderSheet({ phase: 'playing', online }));
  }

  function countDown() {
    // One second per act: each tick's successor is scheduled by the effect
    // that runs after that render, so the clock can't be jumped in one go.
    act(() => void vi.advanceTimersByTime(1000));
    act(() => void vi.advanceTimersByTime(1000));
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByText('Game has started')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(800));
  }

  it('waits on the seats still choosing, counts the table in, then lifts', () => {
    vi.useFakeTimers();
    stubViewport();
    const table = keepHand({ waitingOn: ['Bo', 'Cy'], allKept: false });
    expect(root()?.className).toContain('is-waiting');
    expect(screen.getByText('Waiting for Bo and Cy')).toBeTruthy();
    // The decision is already made — no way back to it.
    expect(screen.queryByRole('button', { name: 'Mulligan' })).toBeNull();

    table({ waitingOn: [], allKept: true });
    expect(screen.getByText('Game starts in 3s')).toBeTruthy();
    countDown();
    expect(root()).toBeNull();
  });

  it('waits for arrivals, never counts itself in, when nobody else is seated', () => {
    vi.useFakeTimers();
    stubViewport();
    // PlaytestBoard checks the opponent COUNT before `every()` — an empty
    // table would otherwise report itself all-kept and start the countdown.
    keepHand({ waitingOn: [], allKept: false });
    expect(screen.getByText('Waiting for players to join')).toBeTruthy();

    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.getByText('Waiting for players to join')).toBeTruthy();
    expect(root()).toBeTruthy();
  });

  // E1202: the cover stayed over the board for good.
  it('covers nothing when the board comes back after everyone has kept', () => {
    stubViewport();
    rejoin({ waitingOn: [], allKept: true });
    expect(root()).toBeNull();
  });

  it('covers nothing on a rejoin until a seat says it is still choosing', () => {
    vi.useFakeTimers();
    stubViewport();
    // Boards arrive after a reload: none yet is not "still choosing".
    const table = rejoin({ waitingOn: ['Bo'], allKept: false });
    expect(root()).toBeNull();
    table({ waitingOn: ['Bo'], allKept: false, someoneChoosing: true });
    expect(screen.getByText('Waiting for Bo')).toBeTruthy();
    table({ waitingOn: [], allKept: true });
    countDown();
    expect(root()).toBeNull();
  });

  it('covers nothing once the game is under way, whoever has not kept', () => {
    stubViewport();
    keepHand({ waitingOn: ['Bo'], allKept: false, someoneChoosing: true, started: true });
    expect(root()).toBeNull();
  });

  it('is nothing at all once the phase moves on solo', () => {
    stubViewport();
    renderSheet({ phase: 'playing' });
    expect(root()).toBeNull();
  });
});

describe('the mulligan rule in force', () => {
  it('bottoms the count it is given, not the mulligan count', () => {
    // A commander-rule table on its second mulligan owes one, not two.
    renderSheet({ phase: 'mulligan-bottom', mulliganCount: 2, cardsOwedToBottom: 1 });
    expect(screen.getByText(/Tap the card you want on the bottom/)).toBeTruthy();
  });

  it('offers the free-mulligan switch solo, and states the table rule instead when seated', () => {
    const solo = renderSheet();
    expect(solo.getByRole('checkbox', { name: 'Free mulligans' })).toBeTruthy();
    solo.unmount();

    renderSheet({ tableMulligan: 'Table rule: the first mulligan is free.' });
    expect(screen.getByText('Table rule: the first mulligan is free.')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Free mulligans' })).toBeNull();
  });
});

/**
 * E348: the takeover was the ONLY place a hand could be rearranged — at the
 * one moment you are deciding keep-or-mulligan, and on the same cards the
 * bottom-N step wants you to tap. Arranging moved to the hand you play with
 * (`Hand`); this pins the takeover staying out of it, since a
 * dnd-kit wrapper is exactly the kind of thing that creeps back.
 */
describe('OpeningHandSheet — no dragging here (E348)', () => {
  it('never tells the player to drag, in copy or in the accessible name', () => {
    stubViewport();
    const { container } = renderSheet();
    expect(container.textContent).not.toMatch(/drag/i);
    expect(screen.getByLabelText(/^Opening hand:/).getAttribute('aria-label')).not.toMatch(/drag/i);
  });

  it('leaves the cards in the order they were dealt', () => {
    stubViewport();
    renderSheet({ hand: hand(3) });
    const names = Array.from(document.querySelectorAll('.playtest-opening-card')).map((el) =>
      el.getAttribute('aria-label')
    );
    expect(names).toEqual(['Card 0', 'Card 1', 'Card 2']);
  });
});

// The 2026-09-28 task walk: the hint said "Tap" to a mouse on desktop.
describe('the enlarge hint names the device’s gesture', () => {
  function stubPointer(coarse: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)' ? coarse : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));
  }
  const lookup = new Map(
    hand().map((c) => [
      c.id,
      {
        id: `s-${c.id}`,
        name: c.name,
        set: 'tst',
        collector_number: '1',
        type_line: 'Instant',
        cmc: 1,
        color_identity: [],
        image_uris: { normal: 'x.jpg', small: 'x.jpg', art_crop: 'x.jpg' },
      },
    ])
  ) as unknown as React.ComponentProps<typeof OpeningHandSheet>['cardLookup'];

  it('says Tap on a touch screen', () => {
    stubPointer(true);
    renderSheet({ cardLookup: lookup });
    expect(screen.getByText('Tap a card to enlarge.')).toBeTruthy();
  });

  it('says Click with a mouse', () => {
    stubPointer(false);
    renderSheet({ cardLookup: lookup });
    expect(screen.getByText('Click a card to enlarge.')).toBeTruthy();
  });
});
