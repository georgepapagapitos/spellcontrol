// Guard for E1220 item 1: "Similar cards" found unowned cards only through
// synergy-axis searches, so raters judged 17 to 28% of its rows good, 52 of 81
// cards got nothing (Swords to Plowshares, Rhystic Study) and Witch's Oven and
// Life Chisel stood in for Zuran Orb, whose job is sacrificing LANDS. The tags
// below are each card's real ones from card-jobs.json.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { indexCardJobs, loadCardJobs, resetCardJobs, type CardJobsPayload } from './card-jobs';
import { rankByJob, servesOnlyOtherColors, type JobRankInput } from './similar-cards';

type Row = [identity: string, rank: number, tags: string[]];

const removal = ['removal', 'spot-removal', 'removal-creature'];
const draw = ['draw-engine', 'tax', 'cast-trigger', 'cast-tax', 'repeatable-draw'];
const lord = ['anthem', 'typal-creature', 'power-boost-to-all'];
const CARDS: Record<string, Row> = {
  'Zuran Orb': ['', 908, ['repeatable-lifegain', 'free-sacrifice-outlet', 'sacrifice-outlet-land']],
  "Witch's Oven": ['', 3136, ['repeatable-lifegain', 'sacrifice-outlet-creature']],
  'Life Chisel': [
    '',
    23984,
    ['repeatable-lifegain', 'free-sacrifice-outlet', 'sacrifice-outlet-creature'],
  ],
  'Claws of Gix': ['', 6990, ['repeatable-lifegain', 'sacrifice-outlet-land']],
  'Sylvan Safekeeper': ['G', 777, ['free-sacrifice-outlet', 'sacrifice-outlet-land', 'protection']],
  'Swords to Plowshares': ['W', 11, [...removal, 'removal-exile', 'opponent-lifegain']],
  'Path to Exile': ['W', 15, [...removal, 'removal-exile', 'ramp']],
  Condemn: ['W', 4670, [...removal, 'opponent-lifegain']],
  Murder: ['B', 500, removal],
  'Rhystic Study': ['U', 46, draw],
  'Mystic Remora': ['U', 100, [...draw, 'upkeep-cost']],
  'Obscure Study': ['U', 30000, draw],
  'Goblin Chieftain': ['R', 2576, [...lord, 'typal-goblin']],
  'Muscle Sliver': ['G', 6284, [...lord, 'typal-sliver']],
  'Sliver Hivelord': ['', 3000, ['typal-sliver']],
  'Coat of Arms': ['', 900, lord],
  // Filler, so the tags above are not on most of the index.
  ...Object.fromEntries(
    Array.from({ length: 60 }, (_, i): [string, Row] => [`Filler ${i}`, ['', 100, [`f${i % 7}`]]])
  ),
};

function payload(): CardJobsPayload {
  const tags: string[] = [];
  const id = (t: string) => {
    let i = tags.indexOf(t);
    if (i < 0) i = tags.push(t) - 1;
    return i.toString(36);
  };
  return {
    generatedAt: '2026-12-24T00:00:00.000Z',
    tags,
    cards: Object.fromEntries(
      Object.entries(CARDS).map(([name, [ci, rank, t]]) => [
        name,
        `${ci}|${rank.toString(36)}|${t.map(id).join(' ')}`,
      ])
    ),
  };
}

const index = indexCardJobs(payload());

const rank = (name: string, extra: Partial<JobRankInput> = {}) =>
  rankByJob({
    target: { name, type_line: 'Artifact', cmc: 1 },
    index,
    deckNames: [],
    identity: null,
    inclusionMap: {},
    ownedNames: new Set(),
    perList: 6,
    ...extra,
  });
const names = (rows: { name: string }[]) => rows.map((r) => r.name);

describe('rankByJob', () => {
  it('replaces a land outlet with land outlets, never a creature outlet', () => {
    const out = names(rank('Zuran Orb').discovery);
    expect(out).toContain('Claws of Gix');
    expect(out).toContain('Sylvan Safekeeper');
    expect(out).not.toContain("Witch's Oven");
    expect(out).not.toContain('Life Chisel');
  });

  it('finds removal for removal and draw for draw', () => {
    expect(names(rank('Swords to Plowshares').discovery).slice(0, 2)).toEqual([
      'Path to Exile',
      'Condemn',
    ]);
    expect(names(rank('Rhystic Study').discovery)).toEqual(['Mystic Remora']);
  });

  it('stays inside the color identity, and a colorless commander means colorless', () => {
    expect(names(rank('Swords to Plowshares', { identity: ['W'] }).discovery)).not.toContain(
      'Murder'
    );
    expect(names(rank('Zuran Orb', { identity: [] }).discovery)).toEqual(['Claws of Gix']);
  });

  it('never offers a card already in the deck', () => {
    const out = rank('Rhystic Study', { deckNames: ['Mystic Remora'] });
    expect(out.discovery).toEqual([]);
  });

  it('keeps a creature-type payoff out of a deck without that type', () => {
    expect(names(rank('Goblin Chieftain').discovery)).toEqual(['Coat of Arms']);
    const slivers = rank('Goblin Chieftain', { deckNames: ['Sliver Hivelord', 'Filler 1'] });
    expect(names(slivers.discovery)).not.toContain('Muscle Sliver');
    expect(CARDS['Sliver Hivelord']).toBeTruthy();
  });

  it('splits owned from the rest, and keeps the commander page on top', () => {
    const out = rank('Swords to Plowshares', {
      ownedNames: new Set(['condemn']),
      inclusionMap: { Murder: 90 },
    });
    expect(names(out.owned)).toEqual(['Condemn']);
    expect(names(out.discovery)).not.toContain('Condemn');
    expect(names(out.discovery)[0]).toBe('Murder');
  });

  it('answers nothing for a card it knows nothing about', () => {
    expect(rank('Not A Card')).toEqual({ owned: [], discovery: [] });
    expect(rank('Filler 0').discovery.every((r) => r.name.startsWith('Filler'))).toBe(true);
  });
});

describe('loadCardJobs', () => {
  afterEach(() => {
    resetCardJobs();
    vi.unstubAllGlobals();
  });

  it('fetches once, and tries again after a failure', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValue({ ok: true, json: async () => payload() });
    vi.stubGlobal('fetch', fetch);
    expect(await loadCardJobs()).toBeNull();
    const loaded = await loadCardJobs();
    expect(loaded?.get('Zuran Orb')?.rank).toBe(908);
    expect(await loadCardJobs()).toBe(loaded);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reads a double-faced card by its front face', () => {
    const dfc = indexCardJobs({
      generatedAt: '',
      tags: [],
      cards: { 'Front // Back': 'W||' },
    });
    expect(dfc.get('Front')?.name).toBe('Front // Back');
    expect(dfc.get('Front')?.rank).toBeNull();
  });
});

describe('servesOnlyOtherColors', () => {
  it('drops a card that only rewards colors the deck cannot have', () => {
    const ruby = 'Red spells you cast cost {1} less to cast.';
    expect(servesOnlyOtherColors(ruby, ['B'])).toBe(true);
    expect(servesOnlyOtherColors(ruby, ['R', 'B'])).toBe(false);
    expect(servesOnlyOtherColors('Search your library for a snow Forest card.', ['W'])).toBe(true);
    expect(servesOnlyOtherColors('Destroy target creature.', ['B'])).toBe(false);
    expect(servesOnlyOtherColors(ruby, null)).toBe(false);
  });
});
