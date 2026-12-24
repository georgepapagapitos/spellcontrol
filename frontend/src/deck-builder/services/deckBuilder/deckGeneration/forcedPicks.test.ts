import { describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { formatReleaseDate } from '@/lib/deck/card-release';
import {
  legality,
  previewNote,
  skippedNote,
  sourcesOf,
  unowned,
  type ForcedPickSource,
} from './forcedPicks';

type Skip = { name: string; reason: string; source: ForcedPickSource };
const skippedForcedNote = (skips: Skip[]) =>
  skippedNote(skips, (name) => skips.find((s) => s.name === name)!.source, []);
const forcedPreviewNote = previewNote;

describe('skippedForcedNote', () => {
  it('reads naturally for one card and for several, per source', () => {
    expect(
      skippedForcedNote([{ name: 'Mana Crypt', reason: 'banned in Commander', source: 'lock' }])
    ).toBe("Couldn't keep 1 locked card. Mana Crypt: banned in Commander.");
    expect(
      skippedForcedNote([
        { name: 'Sol Ring', reason: 'not legal in Brawl', source: 'must' },
        { name: 'Skullclamp', reason: 'not legal in Brawl', source: 'seed' },
        { name: 'Mana Vault', reason: 'not legal in Brawl', source: 'must' },
        { name: 'Thought Vessel', reason: 'not legal in Brawl', source: 'deck' },
      ])
    ).toBe(
      "Couldn't build around 1 card. Skullclamp: not legal in Brawl. " +
        "Couldn't keep 1 card from your deck. Thought Vessel: not legal in Brawl. " +
        "Couldn't include 2 of your must-include cards. Sol Ring: not legal in Brawl. Mana Vault: not legal in Brawl."
    );
    expect(
      skippedForcedNote([
        { name: 'A', reason: 'r', source: 'lock' },
        { name: 'B', reason: 'r', source: 'lock' },
      ])
    ).toBe("Couldn't keep 2 locked cards. A: r. B: r.");
    expect(skippedForcedNote([{ name: 'A', reason: 'r', source: 'must' }])).toBe(
      "Couldn't include 1 of your must-include cards. A: r."
    );
  });

  it('is undefined when nothing was skipped', () => {
    expect(skippedForcedNote([])).toBeUndefined();
  });
});

describe('forcedPreviewNote', () => {
  const now = new Date('2026-12-14T12:00:00');
  const card = (name: string, released_at: string) => ({ name, released_at }) as ScryfallCard;

  it('names each preview with its release date, front face only', () => {
    expect(forcedPreviewNote([card('Abyssal Lotus', '2027-02-05')], now)).toBe(
      `Abyssal Lotus isn't out until ${formatReleaseDate('2027-02-05')}; it's in the deck anyway.`
    );
    expect(forcedPreviewNote([card('Front // Back', '2027-02-05')], now)).toMatch(
      /^Front isn't out/
    );
  });

  it('says nothing of a card already out', () => {
    expect(forcedPreviewNote([card('Sol Ring', '2026-11-13')], now)).toBeUndefined();
  });
});

describe('sourcesOf', () => {
  it('reads a card in several places as the first: lock, seed, deck, must-include', () => {
    const of = sourcesOf(
      { lockedCards: ['Sol Ring'], buildAroundCards: ['Sol Ring', 'Skullclamp'] },
      ['Skullclamp', 'Mind Stone']
    );
    expect(['Sol Ring', 'skullclamp', 'Mind Stone', 'Arcane Signet'].map(of)).toEqual([
      'lock',
      'seed',
      'deck',
      'must',
    ]);
  });
});

describe('legality', () => {
  const now = new Date('2026-12-14T12:00:00');
  const make = (legalities: Record<string, string> | undefined, released_at = '2020-01-01') =>
    ({ name: 'X', legalities, released_at }) as unknown as ScryfallCard;

  it('drops a banned or not-legal card with its reason, for a player or a combo', () => {
    expect(legality(make({ commander: 'banned' }), {}, 'user')).toEqual({
      reason: 'banned in Commander',
    });
    expect(legality(make({ brawl: 'not_legal' }), { mtgFormat: 'brawl' }, 'combo')).toEqual({
      reason: 'not legal in Brawl',
    });
  });

  it("keeps a player's card with no legality on record, never a combo's", () => {
    expect(legality(make(undefined), {}, 'user')).toBe('legal');
    expect(legality(make({}), { mtgFormat: 'paupercommander' }, 'deck')).toBe('legal');
    expect(legality(make(undefined), {}, 'combo')).toEqual({ reason: 'not legal in Commander' });
  });

  it("marks a player's Commander preview as a preview, a combo's as not legal", () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    try {
      const preview = make({ commander: 'not_legal' }, '2027-02-05');
      expect(legality(preview, {}, 'user')).toBe('preview');
      expect(legality(preview, {}, 'combo')).toEqual({ reason: 'not legal in Commander' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('unowned (the intake collection rule)', () => {
  const owned = new Set(['Sol Ring', 'Forest']);

  it('leaves out an unowned card under an owned-only strategy, with the note words', () => {
    expect(unowned('Rhystic Study', 'available', 'user', owned)).toEqual({
      reason: 'no free copy in your collection',
      veto: true,
    });
    expect(unowned('Rhystic Study', 'full', 'user', owned)).toEqual({
      reason: 'not in your collection',
      veto: true,
    });
  });

  it('vetoes later phases only for a named player pick that is not a basic', () => {
    expect(unowned('Rhystic Study', 'available', 'combo', owned)?.veto).toBe(false);
    expect(unowned('Island', 'available', 'user', owned)?.veto).toBe(false);
  });

  it('passes an owned card, a deck card, and every card under a soft strategy', () => {
    expect(unowned('Sol Ring', 'available', 'user', owned)).toBeNull();
    expect(unowned('Rhystic Study', 'available', 'deck', owned)).toBeNull();
    expect(unowned('Rhystic Study', 'prefer', 'user', owned)).toBeNull();
  });
});
