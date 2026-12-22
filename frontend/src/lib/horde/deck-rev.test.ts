import { describe, it, expect } from 'vitest';
import { hordeBuildFor, knowsDeckRev, tableDeckRev } from './deck-rev';

describe('deck rev', () => {
  it('knows the current deal and the one before it, and nothing else', () => {
    expect(hordeBuildFor('abc', tableDeckRev('abc'))?.sharedCopies).toBe(false);
    expect(hordeBuildFor('abc', 'abc')?.sharedCopies).toBe(true);
    // A newer deal, an older-looking suffix, other deck data.
    for (const rev of ['abc.3', 'abc.1', 'abc.', 'abd', 'abd.2', 'ab', ''])
      expect(knowsDeckRev('abc', rev), rev).toBe(false);
  });

  it('stamps new tables with a rev an app that only knows the bare hash refuses', () => {
    expect(tableDeckRev('abc')).not.toBe('abc');
  });
});
