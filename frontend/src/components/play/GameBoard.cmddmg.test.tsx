// @vitest-environment happy-dom
/**
 * Commander-damage focus mode.
 *
 * Covers entry (⚔ chip / swipe up on your own panel), the board-level meaning
 * flip (every OTHER panel becomes "damage this player dealt to me", the
 * focused player keeps their life), the dispatch attribution, and the ways
 * out. The dangerous failure here is a number that still reads as life, so
 * the labeling is asserted as hard as the wiring.
 *
 * Mock harness mirrors GameBoard.test.tsx — GameBoard unconditionally touches
 * usePlayStore / haptics / wake-lock / undo-stack / dnd-kit regardless of
 * scenario, so those have to be stubbed before importing it.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GamePlayer, GameState } from '@spellcontrol/game-core';
import { createGameState, makePlayer } from '@spellcontrol/game-core';

function makeTestPlayer(overrides: Partial<GamePlayer> = {}): GamePlayer {
  return {
    ...makePlayer({ id: 'p0', userId: null, seat: 0, name: 'Alice', startingLife: 40 }),
    ...overrides,
  };
}

function makeTestState(players: GamePlayer[]): GameState {
  const state = createGameState({
    id: 'game-test',
    code: '',
    mode: 'local',
    hostUserId: null,
    format: 'commander',
    startingLife: 40,
    commanderDamageEnabled: true,
    poisonEnabled: true,
    players,
  });
  return { ...state, status: 'active' };
}

vi.mock('../../store/play', () => {
  const getState = vi.fn(() => ({ stopPolling: vi.fn(), startPolling: vi.fn() }));
  const usePlayStore = (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      hapticsEnabled: false,
      setHaptics: vi.fn(),
      preferredLayouts: {},
      setPreferredLayout: vi.fn(),
    });
  usePlayStore.getState = getState;
  return { usePlayStore };
});

vi.mock('@/lib/util/haptics', () => ({
  haptics: { tap: vi.fn(), lethal: vi.fn(), warning: vi.fn(), success: vi.fn(), bump: vi.fn() },
}));

vi.mock('@/lib/util/use-wake-lock', () => ({ useWakeLock: vi.fn() }));

vi.mock('@/lib/play/undo-stack', () => ({
  capture: vi.fn(),
  clearUndo: vi.fn(),
  peekLabel: vi.fn(() => null),
  popUndo: vi.fn(() => ({ actions: [], restore: vi.fn() })),
  runSuppressed: vi.fn((fn: () => void) => fn()),
}));

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => children,
  PointerSensor: class {},
  closestCenter: vi.fn(),
  useDraggable: () => ({ setNodeRef: vi.fn(), attributes: {}, listeners: {}, isDragging: false }),
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
  useSensor: vi.fn(() => ({})),
  useSensors: vi.fn((...args: unknown[]) => args),
}));

vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));

import { GameBoard } from './GameBoard';
import { cmdDamageFillRatio, cmdDamageToLethal } from '@/lib/play/cmd-damage';

/** Alice (seat 0) plus two opponents, one with a color identity, one without. */
function renderPod(dispatch = vi.fn(), alice: Partial<GamePlayer> = {}) {
  const game = makeTestState([
    makeTestPlayer(alice),
    makeTestPlayer({ id: 'p1', seat: 1, name: 'Bob', commander: 'Atraxa', colorIdentity: ['G'] }),
    makeTestPlayer({ id: 'p2', seat: 2, name: 'Carol', commander: null, colorIdentity: [] }),
  ]);
  render(<GameBoard game={game} dispatch={dispatch} canControlAll />);
  return { dispatch };
}

/**
 * Tap zones in seat order. In the default 3p layout ("wide top + 2 sideways")
 * seat 0 is rotated 180° and seats 1–2 face each other at 270° / 90° (seat
 * order is clockwise from above: top, right, left), which is exactly why the
 * gesture is interpreted in panel-local space rather than screen space.
 */
function tapZone(seat: number, label = '+1 life') {
  // The +1 step button carries the same label as the tap zone, so filter to
  // the zones themselves before indexing by seat.
  const zones = screen
    .getAllByLabelText(label)
    .filter((el) => el.classList.contains('player-panel-tapzone'));
  return zones[seat];
}

/** Drag `dy` (and `dx`) px in SCREEN space (negative dy = toward the top). */
function drag(el: Element, dy: number, dx = 0) {
  fireEvent.pointerDown(el, { clientX: 100, clientY: 200, pointerId: 1 });
  fireEvent.pointerMove(el, { clientX: 100 + dx, clientY: 200 + dy, pointerId: 1 });
}

function tap(el: Element, pointerId = 9) {
  fireEvent.pointerDown(el, { clientX: 10, clientY: 10, pointerId });
  fireEvent.pointerUp(el, { clientX: 10, clientY: 10, pointerId });
}

/** Alice (seat 0) is rotated 180°, so "up" for her is screen-DOWN. */
const ALICE_UP = 60;
const ALICE_DOWN = -60;

/** Present only while the board is in commander-damage focus mode. */
function focusBar() {
  return document.querySelector('.pp-cmd-focus-bar');
}

describe('entering commander-damage focus mode', () => {
  it('swiping up on your own panel flips the other panels to damage dealt to you', () => {
    renderPod();
    expect(focusBar()).toBeNull();

    drag(tapZone(0), ALICE_UP);

    expect(focusBar()).toBeTruthy();
    // Bob and Carol's panels now log damage TO Alice, labeled by commander
    // with a name fallback.
    expect(screen.getByLabelText('Atraxa: 0 commander damage dealt to Alice')).toBeTruthy();
    expect(screen.getByLabelText('Carol: 0 commander damage dealt to Alice')).toBeTruthy();
    // Alice's own panel keeps her life — it's the anchor, and it drops live.
    expect(screen.getByLabelText('Alice: 40 life')).toBeTruthy();
  });

  it('reads the gesture in panel space, so a sideways seat swipes across the screen', () => {
    renderPod();

    // Bob (seat 1) sits on the right long edge (270°, clockwise from Alice's
    // top seat): away from him is screen LEFT. A screen-vertical drag is
    // sideways for him and must not fire.
    drag(tapZone(1), -60);
    expect(focusBar()).toBeNull();

    drag(tapZone(1), 0, -60);

    // Bob is now the anchor (his life), and the OTHER seats became sources.
    expect(screen.getByLabelText('Bob: 40 life')).toBeTruthy();
    expect(screen.getByLabelText('Alice: 0 commander damage dealt to Bob')).toBeTruthy();
    expect(screen.getByLabelText('Carol: 0 commander damage dealt to Bob')).toBeTruthy();
  });

  it("the seat drawer's button opens the same mode, for anyone who can't swipe", () => {
    renderPod();

    fireEvent.click(screen.getByRole('button', { name: 'Alice: seat menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Commander damage' }));

    expect(focusBar()).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Seat menu for Alice' })).toBeNull();
  });

  it('does NOT re-orient the board — every seat keeps its own rotation', () => {
    renderPod();
    const rotations = () =>
      Array.from(document.querySelectorAll('.player-panel[data-seat]')).map((el) =>
        (el as HTMLElement).style.getPropertyValue('--pp-rot')
      );
    // Default 3p layout: seat 0 rotated 180°, seats 1–2 sideways (clockwise
    // order: top, right (270°), left (90°)).
    const before = rotations();
    expect(before).toEqual(['180deg', '270deg', '90deg']);

    drag(tapZone(0), ALICE_UP);

    // Turning the panels toward whoever opened the mode reads as the seats
    // themselves moving, which looks broken. A mode changes what a panel
    // says, never where it sits or which way it faces.
    expect(rotations()).toEqual(before);
  });

  it('ignores a drag that is short or predominantly horizontal', () => {
    renderPod();
    const zone = tapZone(0);

    // Under the 40px threshold.
    drag(zone, 20);
    expect(focusBar()).toBeNull();

    // Far enough vertically, but the horizontal component dominates.
    fireEvent.pointerDown(zone, { clientX: 100, clientY: 200, pointerId: 1 });
    fireEvent.pointerMove(zone, { clientX: 300, clientY: 250, pointerId: 1 });
    expect(focusBar()).toBeNull();
  });
});

describe('logging damage in focus mode', () => {
  it('tapping an opponent panel dispatches cmd-dmg attributed to that seat', () => {
    const { dispatch } = renderPod();
    drag(tapZone(0), ALICE_UP);

    tap(tapZone(0, '+1 commander damage from Atraxa'));

    expect(dispatch).toHaveBeenCalledWith({
      type: 'cmd-dmg',
      seat: 0,
      fromSeat: 1,
      fromPartner: false,
      delta: 1,
      actorSeat: 0,
    });
  });

  it('decrements from the opposite half of the same panel', () => {
    const { dispatch } = renderPod();
    drag(tapZone(0), ALICE_UP);

    tap(tapZone(0, '-1 commander damage from Atraxa'));

    expect(dispatch).toHaveBeenCalledWith({
      type: 'cmd-dmg',
      seat: 0,
      fromSeat: 1,
      fromPartner: false,
      delta: -1,
      actorSeat: 0,
    });
  });

  it('leaves the focused player’s own panel adjusting life, not damage', () => {
    const { dispatch } = renderPod();
    drag(tapZone(0), ALICE_UP);

    tap(tapZone(0, '+1 life'));

    expect(dispatch).toHaveBeenCalledWith({
      type: 'life',
      seat: 0,
      delta: 1,
      actorSeat: 0,
    });
  });

  it("names the focused player in the bar's title, since their seat's name corner is hidden", () => {
    renderPod();
    drag(tapZone(0), ALICE_UP);

    const title = focusBar()!.querySelector('.pp-cmd-focus-title') as HTMLElement;
    expect(title.textContent).toBe('Alice: Commander damage received');
    // The name is for a screen reader; the visible copy is unchanged.
    expect(title.querySelector('.visually-hidden')?.textContent).toBe('Alice: ');
    // The panel itself still carries the name and the live total.
    expect(screen.getByLabelText('Alice: 40 life')).toBeTruthy();
  });

  it('shows each source’s damage, their own life as a readout, and the lethal race', () => {
    renderPod(vi.fn(), { commanderDamage: { 1: 9 } });
    drag(tapZone(0), ALICE_UP);

    const bobPanel = screen
      .getByLabelText('Atraxa: 9 commander damage dealt to Alice')
      .closest('.player-panel') as HTMLElement;
    expect(bobPanel.style.getPropertyValue('--fill')).toBe(String(9 / 21));
    // Bob's own life is demoted, not discarded — the board stays readable.
    expect(bobPanel.querySelector('.pp-life-chip')?.textContent).toBe('40 life');
    const hint = screen.getByText('12 to lethal');
    expect(hint.getAttribute('aria-hidden')).toBe('true');
    // No visible "⚔ dealt to Alice" caption — it used to print over the
    // panel's name on a short seat (300-900px², measured). The panel's own
    // aria-label carries the same meaning instead (asserted via
    // getByLabelText above), so nothing sighted lost the information.
    expect(bobPanel.querySelector('.pp-cmd-caption')).toBeNull();
  });

  it('marks a source lethal at 21 from that one commander', () => {
    renderPod(vi.fn(), { commanderDamage: { 1: 21 } });
    drag(tapZone(0), ALICE_UP);

    const bobPanel = screen
      .getByLabelText('Atraxa: 21 commander damage dealt to Alice')
      .closest('.player-panel') as HTMLElement;
    expect(bobPanel.classList.contains('is-cmd-lethal')).toBe(true);
  });
});

describe('partner seats split into two commanders', () => {
  /** Bob plays a Partner pair; Alice is the one logging what hit her. */
  function renderPartnerPod(dispatch = vi.fn(), alice: Partial<GamePlayer> = {}) {
    const game = makeTestState([
      makeTestPlayer(alice),
      makeTestPlayer({
        id: 'p1',
        seat: 1,
        name: 'Bob',
        commander: 'Tymna',
        partner: 'Thrasios',
        colorIdentity: ['W', 'U', 'B', 'G'],
      }),
      makeTestPlayer({ id: 'p2', seat: 2, name: 'Carol', commander: null, colorIdentity: [] }),
    ]);
    render(<GameBoard game={game} dispatch={dispatch} canControlAll />);
    return { dispatch };
  }

  it('shows a counter per commander, and leaves single-commander seats alone', () => {
    renderPartnerPod();
    drag(tapZone(0), ALICE_UP);

    const bobPanel = document.querySelector('.player-panel.is-cmd-split') as HTMLElement;
    expect(bobPanel).toBeTruthy();
    const names = Array.from(bobPanel.querySelectorAll('.pp-cmd-half-name')).map(
      (el) => el.textContent
    );
    expect(names).toEqual(['Tymna', 'Thrasios']);

    // Carol has one commander, so her panel keeps the undivided counter.
    expect(document.querySelectorAll('.player-panel.is-cmd-split')).toHaveLength(1);
  });

  it('attributes a tap to the right commander', () => {
    const { dispatch } = renderPartnerPod();
    drag(tapZone(0), ALICE_UP);

    // The half's zone and its + button share the label, as on the
    // single-commander panel. The button is a plain click target; the zone is
    // the tap-and-hold one.
    fireEvent.click(screen.getByRole('button', { name: '+1 commander damage from Thrasios' }));

    expect(dispatch).toHaveBeenCalledWith({
      type: 'cmd-dmg',
      seat: 0,
      fromSeat: 1,
      fromPartner: true,
      delta: 1,
      actorSeat: 0,
    });
  });

  it('reads each commander from its own key', () => {
    // 11 from Tymna, 10 from Thrasios — 21 total, lethal from neither.
    renderPartnerPod(vi.fn(), { commanderDamage: { '1': 11, '1#p': 10 } });
    drag(tapZone(0), ALICE_UP);

    const values = Array.from(document.querySelectorAll('.pp-cmd-half-value')).map(
      (el) => el.textContent
    );
    expect(values).toEqual(['11', '10']);
    // Neither half is lethal, and neither is the panel — 21 across a pair
    // kills nobody.
    expect(document.querySelectorAll('.pp-cmd-half.is-lethal')).toHaveLength(0);
    expect(document.querySelector('.player-panel.is-cmd-lethal')).toBeNull();
  });

  it('marks lethal when ONE partner alone reaches 21', () => {
    renderPartnerPod(vi.fn(), { commanderDamage: { '1#p': 21 } });
    drag(tapZone(0), ALICE_UP);

    expect(document.querySelectorAll('.pp-cmd-half.is-lethal')).toHaveLength(1);
    expect(document.querySelector('.player-panel.is-cmd-lethal')).toBeTruthy();
  });

  it('reads a pre-partner bare-seat key as the primary commander', () => {
    // What a game persisted before partners existed looks like.
    renderPartnerPod(vi.fn(), { commanderDamage: { '1': 6 } });
    drag(tapZone(0), ALICE_UP);

    const values = Array.from(document.querySelectorAll('.pp-cmd-half-value')).map(
      (el) => el.textContent
    );
    expect(values).toEqual(['6', '0']);
  });
});

describe('leaving focus mode', () => {
  it('the return button restores the normal board', () => {
    renderPod();
    drag(tapZone(0), ALICE_UP);

    // The button carries both the full ("Return to game") and short
    // ("Return") copy as separate spans — CSS (untested in jsdom) picks
    // one per panel size, so query by class rather than accessible name.
    const done = within(focusBar() as HTMLElement).getByRole('button');
    expect(done.className).toContain('pp-cmd-focus-done');
    expect(done.textContent).toContain('Return to game');
    fireEvent.click(done);

    expect(focusBar()).toBeNull();
    expect(screen.getByLabelText('Bob: 40 life')).toBeTruthy();
  });

  it('the hub turns into the way back out, from the middle of the table', () => {
    renderPod();
    drag(tapZone(0), ALICE_UP);

    const hub = document.querySelector('.game-board-menu-btn') as HTMLElement;
    expect(hub.classList.contains('is-cmd')).toBe(true);
    expect(hub.getAttribute('aria-label')).toBe('Return to game');
    fireEvent.click(hub);

    expect(focusBar()).toBeNull();
    // Back to the menu hub, not a menu opened by the same tap.
    expect(hub.getAttribute('aria-label')).toMatch(/^Game menu/);
    expect(screen.queryByRole('dialog', { name: 'Local game' })).toBeNull();
  });

  it('swiping back down leaves the mode', () => {
    renderPod();
    drag(tapZone(0), ALICE_UP);

    drag(tapZone(0, '+1 life'), ALICE_DOWN);

    expect(focusBar()).toBeNull();
  });

  it('Escape leaves the mode', () => {
    renderPod();
    drag(tapZone(0), ALICE_UP);

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(focusBar()).toBeNull();
  });
});

describe('keyboard focus across focus mode', () => {
  // The mode hides the focused seat's name corner, and the drawer hands focus
  // back to that name as it closes: focus used to fall to <body>, leaving a
  // keyboard user nowhere on the board.
  const name = () => screen.getByRole('button', { name: 'Alice: seat menu' });
  const done = () => document.querySelector<HTMLElement>('.pp-cmd-focus-done');

  function enterFromDrawer() {
    name().focus();
    fireEvent.click(name());
    const action = screen.getByRole('button', { name: 'Commander damage' });
    action.focus();
    fireEvent.click(action);
  }

  it('entering from the drawer lands on Return, and Return hands focus back to the name', () => {
    renderPod();
    enterFromDrawer();

    expect(focusBar()).toBeTruthy();
    expect(document.activeElement).toBe(done());

    fireEvent.click(done()!);

    expect(focusBar()).toBeNull();
    expect(document.activeElement).toBe(name());
  });

  it('Escape from Return also hands focus back to the name', () => {
    renderPod();
    drag(tapZone(0), ALICE_UP);
    done()!.focus();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(focusBar()).toBeNull();
    expect(document.activeElement).toBe(name());
  });

  it('leaves focus alone when it sits on a live control, like the hub', () => {
    renderPod();
    enterFromDrawer();
    const hub = document.querySelector<HTMLElement>('.game-board-menu-btn')!;
    hub.focus();

    fireEvent.click(hub);

    expect(focusBar()).toBeNull();
    expect(document.activeElement).toBe(hub);
  });
});

describe('cmdDamageFillRatio / cmdDamageToLethal', () => {
  it('clamps fill to [0, 1] across the value range', () => {
    expect(cmdDamageFillRatio(0)).toBe(0);
    expect(cmdDamageFillRatio(9)).toBeCloseTo(9 / 21);
    expect(cmdDamageFillRatio(21)).toBe(1);
    expect(cmdDamageFillRatio(30)).toBe(1); // clamped past lethal
  });

  it('only surfaces the hint mid-race — hidden at 0 and once already lethal', () => {
    expect(cmdDamageToLethal(0)).toBeNull();
    expect(cmdDamageToLethal(9)).toBe(12);
    expect(cmdDamageToLethal(21)).toBeNull();
    expect(cmdDamageToLethal(30)).toBeNull();
  });
});
