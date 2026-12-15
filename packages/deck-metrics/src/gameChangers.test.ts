import { describe, expect, it } from 'vitest';
import {
  GAME_CHANGER_UPDATE,
  GAME_CHANGERS_AS_OF,
  HARDCODED_GAME_CHANGERS,
  isPermanentFastManaGameChanger,
  isRemovedGameChanger,
  PERMANENT_FAST_MANA_GAME_CHANGERS,
  reconcileGameChangers,
} from './index';

// Source: Commander Brackets Beta Update, December 14, 2026 (magic.wizards.com).
describe('the December 14, 2026 Game Changer list', () => {
  it('is dated to the announcement', () => {
    expect(GAME_CHANGERS_AS_OF).toBe('2026-12-14');
  });

  it('carries every card the update added', () => {
    for (const n of [
      'Griselbrand',
      'Sylvan Primordial',
      'Entomb',
      'Demonic Consultation',
      'Tainted Pact',
      'Displacer Kitten',
      'Mana Drain',
      'Mox Opal',
      'Mox Amber',
      'Gemstone Caverns',
    ]) {
      expect(HARDCODED_GAME_CHANGERS.has(n), n).toBe(true);
    }
  });

  it('drops every card the update removed', () => {
    for (const n of ['Biorhythm', 'Coalition Victory', 'Consecrated Sphinx', 'Panoptic Mirror']) {
      expect(HARDCODED_GAME_CHANGERS.has(n), n).toBe(false);
    }
  });

  it("states the update's own delta, consistent with the list", () => {
    for (const n of GAME_CHANGER_UPDATE.added) expect(HARDCODED_GAME_CHANGERS.has(n), n).toBe(true);
    for (const n of GAME_CHANGER_UPDATE.removed)
      expect(HARDCODED_GAME_CHANGERS.has(n), n).toBe(false);
  });
});

describe('PERMANENT_FAST_MANA_GAME_CHANGERS', () => {
  it('is the official 12, every one of them a Game Changer', () => {
    expect(PERMANENT_FAST_MANA_GAME_CHANGERS.size).toBe(12);
    for (const n of PERMANENT_FAST_MANA_GAME_CHANGERS) {
      expect(HARDCODED_GAME_CHANGERS.has(n), n).toBe(true);
    }
  });

  it('names the lands and Moxen, and not Sol Ring', () => {
    expect(isPermanentFastManaGameChanger("Gaea's Cradle")).toBe(true);
    expect(isPermanentFastManaGameChanger('Mox Amber')).toBe(true);
    expect(isPermanentFastManaGameChanger('Sol Ring')).toBe(false);
    // A Game Changer that is not fast mana.
    expect(isPermanentFastManaGameChanger('Rhystic Study')).toBe(false);
  });
});

describe('reconcileGameChangers: the committed update wins over a stale upstream flag', () => {
  // Scryfall's is:gamechanger as it read before the update: the old list.
  const staleUpstream = [
    ...[...HARDCODED_GAME_CHANGERS].filter((n) => !GAME_CHANGER_UPDATE.added.includes(n)),
    ...GAME_CHANGER_UPDATE.removed,
  ];

  it('drops a card the update removed and adds one it added', () => {
    const out = reconcileGameChangers(staleUpstream);
    expect(out.has('Consecrated Sphinx')).toBe(false);
    expect(out.has('Panoptic Mirror')).toBe(false);
    expect(out.has('Mana Drain')).toBe(true);
    expect(out.has('Griselbrand')).toBe(true);
    expect(out).toEqual(new Set(HARDCODED_GAME_CHANGERS));
  });

  it('is a no-op once upstream has caught up, and passes later upstream changes through', () => {
    expect(reconcileGameChangers(HARDCODED_GAME_CHANGERS)).toEqual(
      new Set(HARDCODED_GAME_CHANGERS)
    );
    const later = [...HARDCODED_GAME_CHANGERS, 'Dack Fayden'].filter((n) => n !== 'Gamble');
    const out = reconcileGameChangers(later);
    expect(out.has('Dack Fayden')).toBe(true);
    expect(out.has('Gamble')).toBe(false);
  });

  it('reads a removed card by front face', () => {
    expect(isRemovedGameChanger('Consecrated Sphinx')).toBe(true);
    expect(isRemovedGameChanger('Mana Drain')).toBe(false);
  });
});
