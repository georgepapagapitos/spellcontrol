// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createPlaytestState, type PlaytestCard } from '@/lib/playtest';
import { resolveHordeSettings, type HordeSettings } from '@/lib/horde';
import { useHordeGameStore, type HordeConfig } from '@/store/horde-game';
import { HordeTable } from './HordeTable';

const CREATURE: PlaytestCard = {
  id: 'c1',
  name: 'Zombie',
  typeLine: 'Token Creature — Zombie',
  power: '2',
  toughness: '2',
  isToken: true,
};
const SPELL: PlaytestCard = { id: 's1', name: 'Plague Wind', typeLine: 'Sorcery' };
const FILLER: PlaytestCard[] = Array.from({ length: 6 }, (_, i) => ({
  id: `f${i}`,
  name: `Filler ${i}`,
  typeLine: 'Token Creature — Zombie',
  isToken: true,
}));

function seed(settingsOverride?: Partial<HordeSettings>) {
  const library = [CREATURE, SPELL, ...FILLER];
  const board = createPlaytestState({ library, command: [], seed: 1, openingHandSize: 0 });
  const settings = resolveHordeSettings('standard', 2, { setupTurns: 0, ...settingsOverride });
  const config: HordeConfig = {
    hordeId: 'zombies',
    hordeName: 'Zombies',
    level: 'standard',
    settings,
    survivors: [
      { name: 'Alice', deckId: null, deckName: null },
      { name: 'Bo', deckId: null, deckName: null },
    ],
  };
  useHordeGameStore.setState({
    config,
    boardVisible: true,
    status: 'idle',
    loadError: null,
    pendingStart: null,
    seed: 1,
    survivorsLife: settings.life,
    board,
    librarySizeAtStart: library.length,
    bossesRemaining: 0,
    bossTicksCrossed: [],
    survivorTurn: 1,
    hordeTurn: 0,
    phase: 'live',
    pendingReveal: null,
    pendingAttack: null,
    lastDamageResult: null,
    attackingIds: [],
    outcome: null,
    startedAt: Date.now(),
    cardsMilledByDamage: 0,
    damageTaken: 0,
    nothingAttacked: false,
    past: [],
    finished: [],
  });
}

beforeEach(() => {
  localStorage.clear();
  // Reduced motion true so `useSheetExit` closes every sheet synchronously
  // (no `animationend` fires under happy-dom); every other query reads
  // false, so the portrait-tablet gate never blocks the table.
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList
  );
});

describe('HordeTable', () => {
  it('renders the survivors life, the horde name/status, and the two actions', () => {
    seed();
    render(<HordeTable />);
    expect(screen.getByText('Zombies')).toBeTruthy();
    expect(screen.getByText(/Survivors · 2/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /You: \d+ life/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Damage the horde' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Horde turn' })).toBeTruthy();
  });

  it('puts the combat total in the bottom strip beside the actions, never over the felt', () => {
    seed();
    useHordeGameStore.setState({
      phase: 'combat',
      pendingAttack: { attackers: 4, power: 7, groups: [] },
    });
    render(<HordeTable />);
    const take = screen.getByRole('button', { name: 'Take 7' });
    const strip = take.closest('.horde-table-bottom');
    expect(strip, 'the total renders inside .horde-table-bottom').toBeTruthy();
    expect(strip!.querySelector('.horde-table-actions')).toBeTruthy();
  });

  it('keeps life, status and corner in one top grid, so they cannot drift onto each other', () => {
    seed({ setupTurns: 3 });
    useHordeGameStore.setState({ phase: 'setup' });
    render(<HordeTable />);
    const top = document.querySelector('.horde-table-top');
    expect(top).toBeTruthy();
    for (const cls of ['.horde-table-life', '.horde-table-status', '.horde-table-corner'])
      expect(top!.querySelector(`:scope > ${cls}`), cls).toBeTruthy();
    expect(within(top as HTMLElement).getByRole('button', { name: 'Next turn' })).toBeTruthy();
  });

  it('shows the library meter with a boss tick per bossTicks entry and the next-boss countdown', () => {
    seed(); // standard preset: bossTicks [0.5, 1], an 8-card fixture library
    render(<HordeTable />);
    expect(screen.getByText(/Horde library · 8 \/ 8/)).toBeTruthy();
    expect(document.querySelectorAll('.horde-table-meter-tick').length).toBe(2);
    // Half of 8 is 4 remaining — the next tick (0.5) fires 4 cards from now.
    expect(screen.getByText('Next boss in 4')).toBeTruthy();
  });

  it('disables Horde turn during setup and names the turn it arrives', () => {
    seed({ setupTurns: 3 });
    useHordeGameStore.setState({ phase: 'setup' });
    render(<HordeTable />);
    const btn = screen.getByRole('button', {
      name: /Horde arrives after turn 3/,
    }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('opens the reveal sheet on Horde turn, and confirming closes it', () => {
    seed();
    render(<HordeTable />);
    fireEvent.click(screen.getByRole('button', { name: 'Horde turn' }));
    expect(screen.getByRole('dialog', { name: 'The horde reveals' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(screen.queryByRole('dialog', { name: 'The horde reveals' })).toBeNull();
  });

  it('a wave with no creature passes the turn on Confirm, never a 0-power combat stop (E1035)', () => {
    seed();
    const spells: PlaytestCard[] = Array.from({ length: 4 }, (_, i) => ({
      ...SPELL,
      id: `s${i}`,
    }));
    useHordeGameStore.setState({
      board: createPlaytestState({ library: spells, command: [], seed: 1, openingHandSize: 0 }),
      librarySizeAtStart: spells.length,
    });
    render(<HordeTable />);
    fireEvent.click(screen.getByRole('button', { name: 'Horde turn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(screen.queryByText(/How much got through/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    expect(screen.getByText(/nothing attacked · horde turn 2 next/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Horde turn' }) as HTMLButtonElement).disabled).toBe(
      false
    );
    expect(useHordeGameStore.getState().survivorTurn).toBe(2);
  });

  it('opens the damage sheet and mills the library on confirm', () => {
    seed();
    render(<HordeTable />);
    fireEvent.click(screen.getByRole('button', { name: 'Damage the horde' }));
    expect(screen.getByRole('dialog', { name: 'Damage the horde' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(useHordeGameStore.getState().cardsMilledByDamage).toBeGreaterThan(0);
  });

  it('Done closes the damage sheet even when localStorage is full', () => {
    seed();
    render(<HordeTable />);
    fireEvent.click(screen.getByRole('button', { name: 'Damage the horde' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    // A long game's saved state once overflowed the quota; every write then
    // threw out of the store action and "Done" never closed the sheet.
    const full = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      const err = new Error('quota');
      err.name = 'QuotaExceededError';
      throw err;
    });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(screen.queryByRole('dialog', { name: 'Damage the horde' })).toBeNull();
    } finally {
      full.mockRestore();
    }
  });

  it('a loss during the setup turns names the survivors turn, never turn 0', () => {
    seed({ setupTurns: 3 });
    useHordeGameStore.setState({ phase: 'setup', survivorTurn: 2, hordeTurn: 0, outcome: 'lost' });
    render(<HordeTable />);
    expect(screen.getByText('Overrun on turn 2')).toBeTruthy();
    expect(screen.queryByText('Overrun on turn 0')).toBeNull();
  });

  // The paper table passes `doneCloses`: on a phone Done slides the end
  // sheet out before it leaves the game, like every other sheet.
  it('Done on the end sheet slides out on a phone, then leaves the game', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: false,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList
    );
    seed();
    useHordeGameStore.setState({ outcome: 'lost', phase: 'ended' });
    render(<HordeTable />);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    const sheet = document.querySelector('.horde-end-sheet')!;
    expect(sheet.classList.contains('is-closing')).toBe(true);
    expect(useHordeGameStore.getState().config).not.toBeNull();
    fireEvent.animationEnd(sheet, { animationName: 'binder-sheet-slide-out' });
    expect(useHordeGameStore.getState().config).toBeNull();
  });

  function seedBattlefieldCard() {
    seed();
    // A card already on the battlefield gets its own id, distinct from any
    // library card — `locate()` checks zones before the battlefield, so a
    // shared id would resolve to the wrong copy.
    const onBoard: PlaytestCard = { ...CREATURE, id: 'onboard-1' };
    useHordeGameStore.setState((s) => ({
      board: {
        ...s.board!,
        battlefield: [
          {
            card: onBoard,
            tapped: false,
            counters: {},
            stickers: [],
            x: 0.5,
            y: 0.5,
            faceDown: false,
          },
        ],
      },
    }));
  }

  /** What a real browser actually dispatches for a mouse click or a touch
   *  tap: a `pointerdown` first, THEN the `click` the browser synthesizes on
   *  release. A bare `fireEvent.click` skips the pointerdown entirely, which
   *  is exactly why the first version of these tests passed while the real
   *  app didn't: dnd-kit's `PointerSensor` (mounted with no
   *  `activationConstraint` on the horde table's `<DndContext>`) "activates"
   *  the instant a pointerdown fires — with no distance threshold to clear
   *  first — and installs a capturing `document` listener that calls
   *  `stopPropagation()` on the very next `click`, so the click never
   *  reaches the card's own `onClick`. Only reproduces with the real
   *  sequence; see `Battlefield.cardsDraggable` / `PlaytestCardView.draggable`. */
  function realPointerActivate(el: Element, pointerType: 'mouse' | 'touch') {
    fireEvent.pointerDown(el, { pointerId: 1, isPrimary: true, button: 0, pointerType });
    fireEvent.pointerUp(el, { pointerId: 1, isPrimary: true, button: 0, pointerType });
    fireEvent.click(el);
  }

  it("opens a card's menu from a real mouse pointerdown+click on the battlefield and records it destroyed", () => {
    seedBattlefieldCard();
    render(<HordeTable />);
    const cardEl = document.querySelector('[data-card-id="onboard-1"]') as HTMLElement;
    realPointerActivate(cardEl, 'mouse');
    expect(screen.getByRole('dialog', { name: 'Zombie' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Destroyed' }));
    expect(useHordeGameStore.getState().board?.battlefield).toEqual([]);
  });

  it("opens a card's menu from the keyboard (Enter)", () => {
    seedBattlefieldCard();
    render(<HordeTable />);
    const cardEl = document.querySelector('[data-card-id="onboard-1"]') as HTMLElement;
    cardEl.focus();
    fireEvent.keyDown(cardEl, { key: 'Enter' });
    expect(screen.getByRole('dialog', { name: 'Zombie' })).toBeTruthy();
  });

  it("opens a card's menu from the Context Menu key", () => {
    seedBattlefieldCard();
    render(<HordeTable />);
    const cardEl = document.querySelector('[data-card-id="onboard-1"]') as HTMLElement;
    cardEl.focus();
    fireEvent.keyDown(cardEl, { key: 'ContextMenu' });
    expect(screen.getByRole('dialog', { name: 'Zombie' })).toBeTruthy();
  });

  it("opens a card's menu from a real touch pointerdown+click (a tap that never reached the long-press delay)", () => {
    seedBattlefieldCard();
    render(<HordeTable />);
    const cardEl = document.querySelector('[data-card-id="onboard-1"]') as HTMLElement;
    realPointerActivate(cardEl, 'touch');
    expect(screen.getByRole('dialog', { name: 'Zombie' })).toBeTruthy();
  });
});

describe('ending a paper Horde game by hand', () => {
  it.each([
    ['Survivors won', 'won', 'Survivors won'],
    ['Horde won', 'lost', 'Overrun on turn 1'],
  ])('asks who won and records it: %s', (choice, outcome, headline) => {
    seed();
    render(<HordeTable />);
    fireEvent.click(screen.getByRole('button', { name: 'Horde game menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'End game' }));
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.queryByRole('radio', { name: 'No result' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: choice }));
    fireEvent.click(save);
    expect(useHordeGameStore.getState().finished[0]?.outcome).toBe(outcome);
    expect(screen.getByRole('heading', { name: headline })).toBeTruthy();
  });
});
