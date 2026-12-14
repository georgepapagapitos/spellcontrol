import { describe, expect, it } from 'vitest';
import { NetworkLedger } from './liveGenNetwork';

describe('NetworkLedger', () => {
  it('forgets a failure a retry answered, and keeps one that was the last word', () => {
    const net = new NetworkLedger();
    net.miss('https://json.edhrec.com/a');
    net.answer('https://json.edhrec.com/a', 503);
    net.miss('https://json.edhrec.com/a');
    net.answer('https://json.edhrec.com/a', 200);
    net.miss('https://api.scryfall.com/b');
    net.answer('https://api.scryfall.com/b', 429);
    net.miss('https://api.scryfall.com/c');
    net.answer('https://api.scryfall.com/c', 'network');
    net.miss('https://api.scryfall.com/d');
    net.answer('https://api.scryfall.com/d', 404);
    net.hit();
    expect(net.take()).toEqual({
      cacheHits: 1,
      cacheMisses: 5,
      failures: ['429 https://api.scryfall.com/b', 'network https://api.scryfall.com/c'],
    });
  });

  it('ignores the app backend proxy the clients try first and fall back from', () => {
    const net = new NetworkLedger();
    net.miss('/api/cards/named?exact=Sol%20Ring');
    net.answer('/api/cards/named?exact=Sol%20Ring', 'network');
    net.answer('/api/edhrec/page/pages/commanders/krenko-mob-boss.json', 'network');
    expect(net.take()).toEqual({ cacheHits: 0, cacheMisses: 0, failures: [] });
  });

  it('starts every row clean', () => {
    const net = new NetworkLedger();
    net.answer('https://json.edhrec.com/u', 500);
    net.hit();
    net.take();
    expect(net.take()).toEqual({ cacheHits: 0, cacheMisses: 0, failures: [] });
  });
});
