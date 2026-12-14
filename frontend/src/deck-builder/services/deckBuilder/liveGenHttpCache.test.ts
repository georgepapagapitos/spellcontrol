import { describe, expect, it } from 'vitest';
import { ReplayMisses, cacheable, httpCacheMode } from './liveGenHttpCache';

describe('LIVE_GEN_HTTP_CACHE_MODE', () => {
  it('records by default and replays only when asked', () => {
    expect(httpCacheMode(undefined)).toBe('record');
    expect(httpCacheMode('')).toBe('record');
    expect(httpCacheMode('record')).toBe('record');
    expect(httpCacheMode('replay')).toBe('replay');
  });

  it('refuses a mode it does not know, rather than silently recording', () => {
    expect(() => httpCacheMode('replay-only')).toThrow('use record or replay');
  });
});

describe('ReplayMisses', () => {
  it('fails the fetch, and turns the row misses into HARD violations once', () => {
    const misses = new ReplayMisses();
    expect(() => misses.miss('https://api.scryfall.com/cards/named?exact=Sol+Ring')).toThrow(
      'replay cache miss: https://api.scryfall.com/cards/named?exact=Sol+Ring'
    );
    expect(() => misses.miss('https://api.scryfall.com/cards/named?exact=Sol+Ring')).toThrow(
      TypeError
    );
    expect(misses.take()).toEqual([
      {
        level: 'HARD',
        check: 'errors',
        detail: 'replay cache miss: https://api.scryfall.com/cards/named?exact=Sol+Ring',
      },
    ]);
    expect(misses.take()).toEqual([]);
  });
});

describe('cacheable', () => {
  it('keeps JSON data and definitive misses, never HTML or weather', () => {
    expect(cacheable('ok', 'application/json; charset=utf-8')).toBe(true);
    expect(cacheable('ok', 'text/html')).toBe(false);
    expect(cacheable('ok', null)).toBe(false);
    expect(cacheable('definitive', 'application/xml')).toBe(true);
    expect(cacheable('failure', 'application/json')).toBe(false);
  });
});
