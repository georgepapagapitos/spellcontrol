// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { useHordeGameStore, type HordeSurvivor } from './horde-game';
import { buildHordeLibrary, loadHordeDeck, resolveHordeSettings } from '@/lib/horde';
import { usePlayStore } from '@/store/play';

const SURVIVORS: HordeSurvivor[] = [
  { name: 'Alice', deckId: null, deckName: null },
  { name: 'Bo', deckId: null, deckName: null },
];

beforeEach(() => {
  localStorage.clear();
  useHordeGameStore.setState({
    config: null,
    boardVisible: true,
    status: 'idle',
    loadError: null,
    pendingStart: null,
    seed: 0,
    survivorsLife: 0,
    board: null,
    librarySizeAtStart: 0,
    bossesRemaining: 0,
    bossTicksCrossed: [],
    survivorTurn: 1,
    hordeTurn: 0,
    phase: 'setup',
    pendingReveal: null,
    pendingAttack: null,
    lastDamageResult: null,
    attackingIds: [],
    outcome: null,
    startedAt: null,
    cardsMilledByDamage: 0,
    damageTaken: 0,
    nothingAttacked: false,
    past: [],
    finished: [],
  });
  usePlayStore.setState({ local: null, online: null, history: [], pendingResults: [] });
});

async function start(overrides?: Parameters<typeof resolveHordeSettings>[2]) {
  await useHordeGameStore.getState().startHorde('zombies', 'standard', overrides, SURVIVORS);
}

describe('startHorde', () => {
  it('loads the fixture deck and sets up the board', async () => {
    await start();
    const s = useHordeGameStore.getState();
    const settings = resolveHordeSettings('standard', 2);
    expect(s.status).toBe('idle');
    expect(s.config?.hordeName).toBe('Zombies');
    expect(s.board?.zones.library.length).toBe(settings.librarySize);
    expect(s.survivorsLife).toBe(settings.life);
    expect(s.phase).toBe('setup');
    expect(s.survivorTurn).toBe(1);
    expect(s.hordeTurn).toBe(0);
    expect(s.board?.zones.hand).toEqual([]);
    expect(s.past).toEqual([]);
  });

  it('keeps the library in its dealt order at start, not a fresh shuffle (E432)', async () => {
    const fixedRandom = 0.42;
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(fixedRandom);
    try {
      await start();
    } finally {
      randomSpy.mockRestore();
    }
    const s = useHordeGameStore.getState();
    const settings = resolveHordeSettings('standard', 2);
    const def = await loadHordeDeck('zombies');
    const startSeed = Math.floor(fixedRandom * 0xffffffff) >>> 0;
    const expected = buildHordeLibrary(def, settings, startSeed);
    expect(s.board!.zones.library.map((c) => c.id)).toEqual(expected.library.map((c) => c.id));
  });

  it('reports a load failure and lets a retry recover', async () => {
    await useHordeGameStore
      .getState()
      .startHorde('not-a-real-horde', 'standard', undefined, SURVIVORS);
    expect(useHordeGameStore.getState().status).toBe('error');
    expect(useHordeGameStore.getState().config).toBeNull();
    // Fix the pending request in place (as if the caller retried a real id)
    // and confirm retryLoad replays it.
    useHordeGameStore.setState((s) => ({
      pendingStart: s.pendingStart ? { ...s.pendingStart, hordeId: 'zombies' } : null,
    }));
    useHordeGameStore.getState().retryLoad();
    // retryLoad is fire-and-forget (its own type is `void`) — poll rather
    // than a fixed single-tick wait, which flaked under a loaded test worker
    // where the dynamic deck-JSON import took longer than one macrotask.
    await waitFor(() => expect(useHordeGameStore.getState().status).toBe('idle'));
    expect(useHordeGameStore.getState().config?.hordeId).toBe('zombies');
  });

  it('skips setup entirely when setupTurns is overridden to 0', async () => {
    await start({ setupTurns: 0 });
    expect(useHordeGameStore.getState().phase).toBe('live');
  });
});

describe('setup turns', () => {
  it('gates the horde turn until every setup turn has passed', async () => {
    await start(); // standard: setupTurns = 3
    const store = useHordeGameStore.getState();
    expect(store.phase).toBe('setup');
    store.startHordeTurn(); // no-op: not live yet
    expect(useHordeGameStore.getState().phase).toBe('setup');

    useHordeGameStore.getState().endSurvivorTurn();
    useHordeGameStore.getState().endSurvivorTurn();
    expect(useHordeGameStore.getState().phase).toBe('setup');
    expect(useHordeGameStore.getState().survivorTurn).toBe(3);

    useHordeGameStore.getState().endSurvivorTurn();
    expect(useHordeGameStore.getState().phase).toBe('live');
    expect(useHordeGameStore.getState().survivorTurn).toBe(4);
  });
});

describe('a horde turn', () => {
  async function readyLiveGame() {
    await start({ setupTurns: 0 });
  }

  it('reveals cards into a pending sheet without touching the battlefield yet', async () => {
    await readyLiveGame();
    const before = useHordeGameStore.getState().board!;
    useHordeGameStore.getState().startHordeTurn();
    const s = useHordeGameStore.getState();
    expect(s.phase).toBe('reveal');
    expect(s.pendingReveal).not.toBeNull();
    expect(s.pendingReveal!.revealed.length).toBeGreaterThan(0);
    // Nothing has moved yet — same battlefield/library as before the plan.
    expect(s.board).toBe(before);
    expect(s.hordeTurn).toBe(1);
  });

  // The start seed comes from Math.random, so pin it: across these values the
  // first reveal sometimes leaves the horde no creature, and that turn passes
  // straight back to the survivors (E1035) instead of opening combat.
  it.each(Array.from({ length: 40 }, (_, i) => i / 40))(
    'confirming places permanents, resolves spells, and opens combat (random %s)',
    async (random) => {
      vi.spyOn(Math, 'random').mockReturnValue(random);
      await readyLiveGame();
      vi.restoreAllMocks();
      useHordeGameStore.getState().startHordeTurn();
      const revealedIds = new Set(
        useHordeGameStore.getState().pendingReveal!.revealed.map((c) => c.id)
      );
      useHordeGameStore.getState().confirmReveal();
      const s = useHordeGameStore.getState();
      expect(s.pendingReveal).toBeNull();
      expect(['combat', 'live', 'ended']).toContain(s.phase);
      expect(s.phase === 'live').toBe(s.nothingAttacked);
      // Every revealed card left the library either onto the battlefield or
      // into the graveyard (resolved spells) — none vanish.
      const onBoard = new Set(s.board!.battlefield.map((b) => b.card.id));
      const inGrave = new Set(s.board!.zones.graveyard.map((c) => c.id));
      for (const id of revealedIds) {
        expect(onBoard.has(id) || inGrave.has(id)).toBe(true);
      }
    }
  );

  it('an attack reduces shared life and returns to the survivors', async () => {
    await readyLiveGame();
    useHordeGameStore.getState().startHordeTurn();
    useHordeGameStore.getState().confirmReveal();
    const beforeLife = useHordeGameStore.getState().survivorsLife;
    if (useHordeGameStore.getState().phase !== 'combat') return; // no creatures revealed this run
    const attack = useHordeGameStore.getState().pendingAttack!;
    useHordeGameStore.getState().resolveAttack(attack.power);
    const s = useHordeGameStore.getState();
    expect(s.survivorsLife).toBe(Math.max(0, beforeLife - attack.power));
    expect(s.damageTaken).toBe(attack.power);
    expect(s.pendingAttack).toBeNull();
    expect(s.attackingIds).toEqual([]);
    expect(['live', 'ended']).toContain(s.phase);
  });

  // E1035: a reveal that leaves the horde no creature used to stop on "The
  // horde attacks: 0 creatures, 0 power. How much got through?" + Skip.
  it('a reveal that leaves nothing to attack passes the turn without a combat stop', async () => {
    await readyLiveGame();
    useHordeGameStore.getState().startHordeTurn();
    // Swap the wave for one with nothing in it, on a felt with no creatures.
    useHordeGameStore.setState((s) => ({
      pendingReveal: { revealed: [], toBattlefield: [], toResolve: [], waveEndId: null },
      board: { ...s.board!, battlefield: [] },
    }));
    const before = useHordeGameStore.getState();
    useHordeGameStore.getState().confirmReveal();
    const s = useHordeGameStore.getState();
    expect(s.phase).toBe('live');
    expect(s.pendingAttack).toBeNull();
    expect(s.attackingIds).toEqual([]);
    expect(s.survivorTurn).toBe(before.survivorTurn + 1);
    expect(s.survivorsLife).toBe(before.survivorsLife);
    expect(s.damageTaken).toBe(before.damageTaken);
    expect(s.nothingAttacked).toBe(true);
    // One undo step, back to the open reveal, the same as the turn's other steps.
    expect(s.past.length).toBe(before.past.length + 1);
    useHordeGameStore.getState().undo();
    expect(useHordeGameStore.getState().phase).toBe('reveal');
    // The next horde turn clears the note.
    useHordeGameStore.getState().confirmReveal();
    expect(useHordeGameStore.getState().nothingAttacked).toBe(true);
    useHordeGameStore.getState().startHordeTurn();
    expect(useHordeGameStore.getState().nothingAttacked).toBe(false);
  });

  it('an empty library and no creature to attack with ends the fight, never a 0-power stop', async () => {
    await readyLiveGame();
    useHordeGameStore.setState((s) => ({
      board: { ...s.board!, battlefield: [], zones: { ...s.board!.zones, library: [] } },
    }));
    useHordeGameStore.getState().startHordeTurn();
    const s = useHordeGameStore.getState();
    expect(s.pendingAttack).toBeNull();
    expect(s.phase).toBe('ended');
    expect(s.outcome).toBe('won');
  });
});

describe("a boss dealt by the horde's own reveal (E436)", () => {
  it('deals the boss on confirm when a reveal alone crosses the tick, not just damage', async () => {
    await start({
      setupTurns: 0,
      librarySize: 10,
      bossTicks: [0.5],
      reveal: { kind: 'fixed', count: 6 },
    });
    useHordeGameStore.getState().startHordeTurn();
    expect(useHordeGameStore.getState().pendingReveal!.revealed.length).toBe(6);
    useHordeGameStore.getState().confirmReveal();
    const s = useHordeGameStore.getState();
    expect(s.bossTicksCrossed).toEqual([0]);
    const bossOnBoard = s.board!.battlefield.filter((b) => b.card.id.startsWith('horde-boss-'));
    expect(bossOnBoard).toHaveLength(1);
    // The arriving boss is inside this same turn's attack, not skipped.
    if (s.phase === 'combat') {
      expect(s.attackingIds).toContain(bossOnBoard[0]!.card.id);
    }

    // Damaging further never re-deals the same tick.
    useHordeGameStore.getState().damageHorde(1);
    expect(useHordeGameStore.getState().bossTicksCrossed).toEqual([0]);
  });
});

describe('damaging the horde', () => {
  it('mills the library and tracks the running total', async () => {
    await start();
    const before = useHordeGameStore.getState().board!.zones.library.length;
    useHordeGameStore.getState().damageHorde(5);
    const s = useHordeGameStore.getState();
    expect(s.board!.zones.library.length).toBe(before - 5);
    expect(s.cardsMilledByDamage).toBe(5);
    expect(s.lastDamageResult?.milled.length).toBe(5);
  });

  it('crosses a boss tick and puts the boss onto the battlefield exactly once', async () => {
    await start({ librarySize: 10, bossTicks: [0.5] });
    useHordeGameStore.getState().damageHorde(5); // exactly half
    const s = useHordeGameStore.getState();
    expect(s.bossTicksCrossed).toEqual([0]);
    expect(s.lastDamageResult?.bossesEntered.length).toBe(1);
    // The result carries the crossed FRACTION too, not just the boss name —
    // the damage sheet's banner wording depends on it (a quarter/half/three
    // quarters/library-empty all read differently).
    expect(s.lastDamageResult?.bossesEntered[0]?.tick).toBe(0.5);
    const bossOnBoard = s.board!.battlefield.filter((b) => b.card.id.startsWith('horde-boss-'));
    expect(bossOnBoard.length).toBe(1);

    // Milling further never re-fires the same tick.
    useHordeGameStore.getState().damageHorde(1);
    expect(useHordeGameStore.getState().bossTicksCrossed).toEqual([0]);
  });

  it('records every crossed tick fraction on a multi-tick mill', async () => {
    await start({ librarySize: 20, bossTicks: [0.25, 0.5] });
    // One big mill crosses both ticks at once (the zombies fixture has 2
    // bosses, so both can actually enter).
    useHordeGameStore.getState().damageHorde(10);
    const s = useHordeGameStore.getState();
    expect(s.lastDamageResult?.bossesEntered.map((b) => b.tick)).toEqual([0.25, 0.5]);
  });
});

describe('outcome', () => {
  it('is a loss the moment shared life hits zero', async () => {
    await start({ setupTurns: 0 });
    useHordeGameStore.getState().startHordeTurn();
    if (useHordeGameStore.getState().phase === 'reveal')
      useHordeGameStore.getState().confirmReveal();
    useHordeGameStore.setState({ survivorsLife: 1 });
    if (useHordeGameStore.getState().phase === 'combat') {
      useHordeGameStore.getState().resolveAttack(1);
      expect(useHordeGameStore.getState().outcome).toBe('lost');
      expect(useHordeGameStore.getState().phase).toBe('ended');
      expect(useHordeGameStore.getState().finished[0]?.outcome).toBe('lost');
    }
  });

  it('is a win once the library is empty and no horde creature remains', async () => {
    await start({ librarySize: 4, bossTicks: [] });
    // Drain the library entirely and clear the battlefield by hand — the
    // fixture's own draws would otherwise leave creatures out.
    useHordeGameStore.setState((s) => ({
      board: { ...s.board!, battlefield: [] },
    }));
    useHordeGameStore.getState().damageHorde(4);
    const s = useHordeGameStore.getState();
    expect(s.board!.zones.library.length).toBe(0);
    expect(s.outcome).toBe('won');
    expect(s.phase).toBe('ended');
  });
});

describe('moveHordeCard', () => {
  it('lets a defeated boss leave the battlefield, clearing the way to a win', async () => {
    await start({ librarySize: 4, bossTicks: [0.5] });
    useHordeGameStore.getState().damageHorde(2); // crosses the tick, boss enters
    let s = useHordeGameStore.getState();
    const boss = s.board!.battlefield.find((b) => b.card.id.startsWith('horde-boss-'));
    expect(boss).toBeDefined();
    // Emptying the rest of the library while the boss still stands is not a win.
    useHordeGameStore.getState().damageHorde(2);
    expect(useHordeGameStore.getState().outcome).toBeNull();
    useHordeGameStore.getState().moveHordeCard(boss!.card.id, 'graveyard');
    s = useHordeGameStore.getState();
    expect(s.board!.battlefield.some((b) => b.card.id === boss!.card.id)).toBe(false);
    expect(s.outcome).toBe('won');
  });
});

describe('undo', () => {
  it('reverts the last mutating action in one step', async () => {
    await start();
    const beforeLibrary = useHordeGameStore.getState().board!.zones.library.length;
    useHordeGameStore.getState().damageHorde(3);
    expect(useHordeGameStore.getState().board!.zones.library.length).toBe(beforeLibrary - 3);
    useHordeGameStore.getState().undo();
    expect(useHordeGameStore.getState().board!.zones.library.length).toBe(beforeLibrary);
    expect(useHordeGameStore.getState().cardsMilledByDamage).toBe(0);
  });

  it('is a no-op with nothing to undo', async () => {
    await start();
    const s = useHordeGameStore.getState();
    useHordeGameStore.getState().undo();
    expect(useHordeGameStore.getState()).toEqual(s);
  });
});

describe('leaveGame / concede', () => {
  it('leaveGame clears the whole game back to the initial shape', async () => {
    await start();
    useHordeGameStore.getState().leaveGame();
    const s = useHordeGameStore.getState();
    expect(s.config).toBeNull();
    expect(s.board).toBeNull();
    expect(s.phase).toBe('setup');
    expect(s.past).toEqual([]);
  });

  it('concede records a loss without clearing the board', async () => {
    await start();
    useHordeGameStore.getState().endGame('lost');
    const s = useHordeGameStore.getState();
    expect(s.outcome).toBe('lost');
    expect(s.phase).toBe('ended');
    expect(s.finished[0]?.outcome).toBe('lost');
    expect(s.config).not.toBeNull();
  });
});

describe('posting the result (T118: same durable path as a real local game)', () => {
  it('a finished game lands in Play history as a co-op record, and queues for post', async () => {
    await start();
    useHordeGameStore.getState().endGame('lost');
    const finishedId = useHordeGameStore.getState().finished[0]?.id;
    const play = usePlayStore.getState();
    const record = play.history.find((r) => r.id === finishedId);
    expect(record).toBeDefined();
    expect(record?.format).toBe('horde');
    expect(record?.coopOutcome).toBe('lost');
    expect(record?.hordeId).toBe('zombies');
    expect(record?.winnerSeat).toBeNull();
    expect(record?.players).toHaveLength(2);
    // Guest (the test default): flushPendingResults no-ops, so the game
    // stays queued rather than silently dropped.
    expect(play.pendingResults.some((g) => g.id === finishedId)).toBe(true);
  });

  it('every survivor posts with the shared life total at the end', async () => {
    await start();
    useHordeGameStore.setState({ survivorsLife: 17 });
    useHordeGameStore.getState().endGame('lost');
    const finishedId = useHordeGameStore.getState().finished[0]?.id;
    const game = usePlayStore.getState().pendingResults.find((g) => g.id === finishedId);
    expect(game?.players.every((p) => p.life === 17)).toBe(true);
    expect(game?.players).toHaveLength(2);
    expect(game?.status).toBe('finished');
    expect(game?.mode).toBe('local');
  });

  it("carries each survivor's commander, partner and color identity", async () => {
    await useHordeGameStore.getState().startHorde('zombies', 'standard', undefined, [
      {
        name: 'Alice',
        deckId: 'deck-1',
        deckName: 'Atraxa',
        commander: 'Atraxa, Praetors’ Voice',
        partner: null,
        colorIdentity: ['W', 'U', 'B', 'G'],
      },
      {
        name: 'Bo',
        deckId: 'deck-2',
        deckName: 'Tymna Thrasios',
        commander: 'Tymna the Weaver',
        partner: 'Thrasios, Triton Hero',
        colorIdentity: ['W', 'U', 'B', 'G'],
      },
    ]);
    useHordeGameStore.getState().endGame('lost');
    const finishedId = useHordeGameStore.getState().finished[0]?.id;
    const game = usePlayStore.getState().pendingResults.find((g) => g.id === finishedId);
    expect(game?.players[0]).toMatchObject({
      commander: 'Atraxa, Praetors’ Voice',
      partner: null,
      colorIdentity: ['W', 'U', 'B', 'G'],
    });
    expect(game?.players[1]).toMatchObject({
      commander: 'Tymna the Weaver',
      partner: 'Thrasios, Triton Hero',
      colorIdentity: ['W', 'U', 'B', 'G'],
    });
  });

  it('still posts nulls/[] for a survivor persisted before these fields existed', async () => {
    // SURVIVORS has no commander/partner/colorIdentity keys at all — exactly
    // the shape a game saved to localStorage before this change would resume
    // with, since `HordeSurvivor` only ever gained these as optional fields.
    await start();
    useHordeGameStore.getState().endGame('lost');
    const finishedId = useHordeGameStore.getState().finished[0]?.id;
    const game = usePlayStore.getState().pendingResults.find((g) => g.id === finishedId);
    expect(game?.players.every((p) => p.commander === null)).toBe(true);
    expect(game?.players.every((p) => p.partner === null)).toBe(true);
    expect(game?.players.every((p) => p.colorIdentity.length === 0)).toBe(true);
  });
});

describe('persistence', () => {
  it('round-trips the whole game through localStorage', async () => {
    await start();
    useHordeGameStore.getState().damageHorde(2);
    const raw = localStorage.getItem('spellcontrol-horde-game');
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!);
    expect(parsed.state.config.hordeId).toBe('zombies');
    expect(parsed.state.board.zones.library.length).toBe(
      useHordeGameStore.getState().board!.zones.library.length
    );
  });
});

describe('persistence (a long game once overflowed localStorage)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('saves the game but never its undo stack', async () => {
    await start({ setupTurns: 2 });
    useHordeGameStore.getState().endSurvivorTurn();
    useHordeGameStore.getState().damageHorde(3);
    expect(useHordeGameStore.getState().past.length).toBeGreaterThan(0);
    const saved = JSON.parse(localStorage.getItem('spellcontrol-horde-game') ?? '{}');
    expect(saved.state.board).toBeTruthy();
    expect(saved.state.past).toBeUndefined();
  });

  it('a full localStorage never throws out of a store action', async () => {
    await start({ setupTurns: 0 });
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      const err = new Error('quota');
      err.name = 'QuotaExceededError';
      throw err;
    });
    expect(() => useHordeGameStore.getState().damageHorde(2)).not.toThrow();
    expect(useHordeGameStore.getState().lastDamageResult?.amount).toBe(2);
    expect(() => useHordeGameStore.getState().clearLastDamageResult()).not.toThrow();
    expect(useHordeGameStore.getState().lastDamageResult).toBeNull();
  });
});

describe('rematch from a Play-history record', () => {
  it('restarts the same horde at the same difficulty with the same survivors and decks', async () => {
    await start({ setupTurns: 0 });
    useHordeGameStore.getState().endGame('lost');
    const posted = usePlayStore.getState().history[0];
    const finished = useHordeGameStore.getState().finished[0];
    expect(finished.id).toBe(posted.id);
    // The posted record's own id links it back to this device's finished list.
    useHordeGameStore.setState({ finished: [{ ...finished, level: 'brutal' }] });
    const withDeck = {
      ...posted,
      players: posted.players.map((p, i) =>
        i === 0
          ? { ...p, deckId: 'deck-1', deckName: 'Endless Punishment', commander: 'Valgavoth' }
          : p
      ),
    };
    await useHordeGameStore.getState().rematch(withDeck);
    const s = useHordeGameStore.getState();
    expect(s.config?.hordeId).toBe('zombies');
    expect(s.config?.level).toBe('brutal');
    expect(s.config?.survivors.map((x) => x.name)).toEqual(['Alice', 'Bo']);
    expect(s.config?.survivors[0]).toMatchObject({
      deckName: 'Endless Punishment',
      commander: 'Valgavoth',
    });
    expect(s.outcome).toBeNull();
  });

  it('plays a record this device never saw at Standard', async () => {
    await start({ setupTurns: 0 });
    useHordeGameStore.getState().endGame('lost');
    const posted = usePlayStore.getState().history[0];
    useHordeGameStore.setState({ finished: [] });
    await useHordeGameStore.getState().rematch(posted);
    expect(useHordeGameStore.getState().config?.level).toBe('standard');
  });
});

describe('a horde game rewound and finished again (E1236)', () => {
  const withDeck = <T extends { players: { seat: number }[] }>(g: T): T => ({
    ...g,
    players: g.players.map((p) =>
      p.seat === 0
        ? {
            ...p,
            deckId: 'fixed',
            deckName: 'Fixed deck',
            commander: 'Atraxa',
            colorIdentity: ['W'],
          }
        : p
    ),
  });

  it('keeps a deck corrected in Play history, on the list and in the upload', async () => {
    await start({ setupTurns: 0 });
    useHordeGameStore.getState().endGame('lost');
    const first = usePlayStore.getState();
    // What `editHistory` writes to a game still waiting to post.
    usePlayStore.setState({
      history: first.history.map(withDeck),
      pendingResults: first.pendingResults.map(withDeck),
    });
    useHordeGameStore.getState().endGame('won');
    const after = usePlayStore.getState();
    expect(after.history[0].coopOutcome).toBe('won');
    for (const g of [after.history[0], after.pendingResults[0]]) {
      expect(g.players[0]).toMatchObject({
        deckId: 'fixed',
        deckName: 'Fixed deck',
        commander: 'Atraxa',
        colorIdentity: ['W'],
      });
      expect(g.players[1].deckId).toBeNull();
    }
  });

  it('keeps it once the first result has already posted', async () => {
    await start({ setupTurns: 0 });
    useHordeGameStore.getState().endGame('lost');
    usePlayStore.setState((s) => ({ history: s.history.map(withDeck), pendingResults: [] }));
    useHordeGameStore.getState().endGame('won');
    expect(usePlayStore.getState().pendingResults[0].players[0].deckId).toBe('fixed');
  });
});
