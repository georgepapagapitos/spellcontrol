/**
 * E1039 guard: the saved deck's objective must not wait for the live Game Changer
 * fetch. On a cold page that fetch queues on the shared Scryfall limiter behind the
 * analysis's own requests (and a 429 cooldown), and the objective's time comes out of
 * the 4 s pairing budget; it measured 14-40 s, leaving cuts with no replacement.
 *
 * The card facts and tagger files are waited for, but not for ever: one that never
 * answered left the Cuts lane on "Analyzing your deck…" for good.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { pending } from '@/test/pending';
import type { Deck } from '@/store/decks';
import type { CoachObjectiveEnv } from './coach-objective';

const seen: { gameChangerNames?: ReadonlySet<string>; builds: number } = { builds: 0 };
const live = { release: (_: Set<string>) => {} };
const files = vi.hoisted(() => ({ hang: '' }));

vi.mock('@/deck-builder/services/scryfall/client', () => ({
  // The live fetch is still in flight for the whole test.
  getGameChangerNames: () =>
    new Promise<Set<string>>((resolve) => {
      live.release = resolve;
    }),
  getGameChangerNamesNow: () => new Set(['Snapshot Game Changer']),
}));
vi.mock('@/deck-builder/services/tagger/client', () => ({
  loadTaggerData: () => (files.hang === 'tagger' ? pending(null) : Promise.resolve(null)),
}));
vi.mock('@/deck-builder/services/cardFacts', () => ({
  loadCardFacts: () => (files.hang === 'facts' ? pending(false) : Promise.resolve(true)),
}));
vi.mock('./coach-objective', () => ({
  coachCombos: () => [],
  protectionSourcesFrom: () => [],
  loadCoachObjective: async (_deck: unknown, env: CoachObjectiveEnv) => {
    seen.builds++;
    seen.gameChangerNames = env.gameChangerNames;
    return { ok: false, reason: 'no-page' };
  },
}));

const deck = { cards: [], commander: null } as unknown as Deck;
const sources = { deck, combos: null, owned: [] };

afterEach(() => {
  vi.useRealTimers();
  files.hang = '';
  seen.builds = 0;
});

describe('loadSourcesObjective', () => {
  it('builds the objective from the Game Changer list at hand while the live fetch is pending', async () => {
    const { loadSourcesObjective } = await import('./objective-for-deck');

    const result = await loadSourcesObjective(sources);

    expect(result.ok).toBe(false);
    expect(seen.gameChangerNames?.has('Snapshot Game Changer')).toBe(true);
    live.release(new Set());
  });

  it.each(['facts', 'tagger'])('reads without the %s file after the wait given', async (file) => {
    const { loadSourcesObjective } = await import('./objective-for-deck');
    vi.useFakeTimers();
    files.hang = file;
    void loadSourcesObjective(sources, 500);
    await vi.advanceTimersByTimeAsync(499);
    expect(seen.builds).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.builds).toBe(1);
  });
});
