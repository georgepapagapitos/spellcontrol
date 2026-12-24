import { describe, expect, it } from 'vitest';
import { buildCardJobs, isJobTag } from './card-jobs-lib.mjs';

const otags = {
  generatedAt: '2026-12-24T00:00:00.000Z',
  tags: [{ s: 'removal' }, { s: 'cycle-woe' }, { s: 'only-one' }],
  cards: { 'Doom Blade': [0, 1, 2], Murder: [0, 1], 'Banned Thing': [0] },
};
const legal = { commander: 'legal' };

describe('buildCardJobs', () => {
  it('keeps legal cards with identity, rank and the tags two cards can share', () => {
    const out = buildCardJobs(otags, [
      { name: 'Murder', color_identity: ['B'], edhrec_rank: 100, legalities: legal },
      { name: 'Doom Blade', color_identity: ['B'], legalities: legal },
      { name: 'Banned Thing', legalities: { commander: 'banned' } },
    ]);
    expect(out.tags).toEqual(['removal']);
    expect(out.cards).toEqual({ 'Doom Blade': 'B||0', Murder: 'B|2s|0' });
    expect(out.generatedAt).toBe(otags.generatedAt);
  });

  it('drops tags about printing cycles and names', () => {
    expect(isJobTag('cycle-woe')).toBe(false);
    expect(isJobTag('card-names')).toBe(false);
    expect(isJobTag('sacrifice-outlet-land')).toBe(true);
  });
});
