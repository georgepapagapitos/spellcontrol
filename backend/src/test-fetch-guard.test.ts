import { describe, expect, it } from 'vitest';
import { takeBlockedFetches } from './test-fetch-guard';

describe('the test fetch guard', () => {
  it('rejects an outside request and records it, even when the caller swallows it', async () => {
    await fetch('https://api.scryfall.com/sets').catch(() => undefined);
    expect(takeBlockedFetches()).toEqual(['https://api.scryfall.com/sets']);
  });
});
