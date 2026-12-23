// @vitest-environment happy-dom
/**
 * E1208: Battle the Horde's printed rule was written in the catalog and read by
 * nothing, so it revealed like any other deck, ticked toward bosses it doesn't
 * have, and a 50-card cut of it had no artifacts to count.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { HordeTable } from '@spellcontrol/game-core';
import { useHordeGameStore } from '@/store/horde-game';
import { HORDE_CATALOG } from './catalog';
import { tableDeckRev } from './deck-rev';
import { buildHordeLibrary, type HordeDeckDef } from './library';
import { loadHordeDeck } from './load-deck';
import { replayHorde } from './replay';
import { hordeSettingsFor, resolveHordeSettings, type HordeLevel } from './settings';

const LEVELS: HordeLevel[] = ['casual', 'standard', 'brutal'];
const BATTLE = 'battle-the-horde';
let def: HordeDeckDef;

beforeAll(async () => {
  def = await loadHordeDeck(BATTLE);
});

describe('hordeSettingsFor', () => {
  it.each(LEVELS)('%s: Battle the Horde plays its own rule, for 1 to 4', (level) => {
    for (const survivors of [1, 2, 3, 4]) {
      const settings = hordeSettingsFor(BATTLE, level, survivors);
      expect(settings.reveal).toEqual({ kind: 'fixed', count: 2, plusPerArtifact: true });
      expect(settings.bossTicks).toEqual([]);
      // The whole printed deck is in there, so the artifacts are.
      const { library } = buildHordeLibrary(def, settings, 7);
      expect(library.filter((c) => c.typeLine === 'Artifact').length).toBeGreaterThanOrEqual(7);
    }
  });

  it('leaves every other horde on the difficulty preset', () => {
    for (const { id } of HORDE_CATALOG.filter((h) => h.id !== BATTLE)) {
      for (const level of LEVELS) {
        expect(hordeSettingsFor(id, level, 2)).toEqual(resolveHordeSettings(level, 2));
      }
    }
  });

  it('keeps a Customize choice, but not bosses the horde does not have', () => {
    const settings = hordeSettingsFor(BATTLE, 'standard', 1, {
      reveal: { kind: 'until-nontoken' },
      librarySize: 30,
      bossTicks: [0.5],
    });
    expect(settings.reveal).toEqual({ kind: 'until-nontoken' });
    expect(settings.librarySize).toBe(30);
    expect(settings.bossTicks).toEqual([]);
  });

  it('is what every new game is built from', () => {
    const src = join(__dirname, '../..');
    const callers = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.(test|fixtures)\./.test(f))
      .filter((f) => !f.endsWith(join('lib', 'horde', 'settings.ts')))
      .filter((f) => /resolveHordeSettings\(/.test(readFileSync(join(src, f), 'utf8')));
    expect(callers).toEqual([]);
  });
});

describe('a stored game', () => {
  const table = (settings: HordeTable['settings']): HordeTable => ({
    hordeId: BATTLE,
    level: 'standard',
    settings,
    seed: 11,
    deckRev: tableDeckRev(def.rev),
    phase: 'reveal',
    survivorTurn: 1,
    hordeTurn: 1,
    done: [],
    steps: [{ k: 'reveal', seat: 0, ts: 0 }],
  });
  const revealed = (settings: HordeTable['settings']) =>
    replayHorde(def, table(settings), 40).view.pendingReveal!.revealed.length;

  it('replays under the rule it started with, never the catalog’s', () => {
    expect(revealed(resolveHordeSettings('standard', 1))).toBe(1);
    expect(revealed(hordeSettingsFor(BATTLE, 'standard', 1))).toBe(2);
  });

  it('the paper table starts with the rule too', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await useHordeGameStore
      .getState()
      .startHorde(BATTLE, 'brutal', undefined, [
        { name: 'A', deckId: null, deckName: null, commander: null },
      ]);
    expect(useHordeGameStore.getState().config!.settings.reveal.kind).toBe('fixed');
    vi.restoreAllMocks();
  });
});
