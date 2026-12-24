// An unreleased card reads "not legal" until it releases. A collection row has
// no `released_at`: its date is `releasedAt` when stamped, else in the device's
// release-date cache. The suggestion checks read neither, so owned previews
// vanished from Stand-ins, "Your decks" and owned land upgrades.
import { beforeEach, describe, expect, it } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { _resetForTests, setReleaseDates } from '@/lib/cards/card-release-dates';
import { scryfallToEnrichedCard } from '@/lib/cards/scryfall-to-enriched';
import { formatBreak } from '@/lib/deck/suggestion-rules';
import { collectionLandsAsCards } from './land-candidates';

// The conversion keeps no legalities; the collection's enrichment adds them.
const row = () => ({
  ...scryfallToEnrichedCard({
    id: 'preview-print',
    oracle_id: 'o',
    name: 'Next Set Land',
    type_line: 'Land',
    cmc: 0,
    color_identity: [],
    keywords: [],
    rarity: 'rare',
    set: 'nxt',
    set_name: 'Next',
    collector_number: '1',
    prices: {},
  } as unknown as ScryfallCard),
  legalities: { commander: 'not_legal' },
});

const verdicts = (card: ReturnType<typeof row>) => [
  formatBreak(card, 'commander'),
  formatBreak(collectionLandsAsCards([card])[0], 'commander'),
];

// The cache is kept on disk too, so each test starts with both empty.
beforeEach(() => {
  globalThis.localStorage?.clear();
  _resetForTests();
});

describe('a collection row for an unreleased card', () => {
  it('is not dropped when the device knows the date', () => {
    setReleaseDates({ 'preview-print': '2999-01-01' });
    expect(verdicts(row())).toEqual([null, null]);
  });

  it('is not dropped when the row carries the date', () => {
    expect(verdicts({ ...row(), releasedAt: '2999-01-01' })).toEqual([null, null]);
  });

  it('is still illegal once the date has passed, or with no date at all', () => {
    expect(verdicts(row())).toEqual(['not-legal', 'not-legal']);
    setReleaseDates({ 'preview-print': '2000-01-01' });
    expect(verdicts(row())).toEqual(['not-legal', 'not-legal']);
  });
});
