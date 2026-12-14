import { describe, expect, it } from 'vitest';
import { NetworkLedger, classifyAnswer } from './liveGenNetwork';

const S3_403 =
  '<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>';

/** One request's answer, classified the way the harness does. */
function answer(net: NetworkLedger, url: string, status: number | 'network', request = url) {
  net.miss(url);
  net.answer(url, status, classifyAnswer(url, status), request);
}

describe('NetworkLedger', () => {
  it('forgets a failure a retry of the same request answered, and keeps one that was the last word', () => {
    const net = new NetworkLedger();
    answer(net, 'https://json.edhrec.com/a', 503);
    answer(net, 'https://json.edhrec.com/a', 200);
    answer(net, 'https://api.scryfall.com/b', 429);
    answer(net, 'https://api.scryfall.com/c', 'network');
    answer(net, 'https://api.scryfall.com/d', 404);
    net.hit();
    expect(net.take()).toEqual({
      cacheHits: 1,
      cacheMisses: 5,
      failures: ['429 https://api.scryfall.com/b', 'network https://api.scryfall.com/c'],
    });
  });

  it('keeps a failed collection batch when a later batch to the same URL succeeds', () => {
    const net = new NetworkLedger();
    const url = 'https://api.scryfall.com/cards/collection';
    answer(net, url, 500, `POST ${url} batch-1`);
    answer(net, url, 200, `POST ${url} batch-2`);
    expect(net.take().failures).toEqual([`500 ${url}`]);
  });

  it('counts a Cloudflare 403, a 408 and a 410 as failures', () => {
    const net = new NetworkLedger();
    answer(net, 'https://json.edhrec.com/pages/x.json', 403);
    answer(net, 'https://api.scryfall.com/y', 408);
    answer(net, 'https://api.scryfall.com/z', 410);
    expect(net.take().failures).toHaveLength(3);
  });

  it('ignores the app backend proxy the clients try first and fall back from', () => {
    const net = new NetworkLedger();
    answer(net, '/api/cards/named?exact=Sol%20Ring', 'network');
    answer(net, '/api/edhrec/page/pages/commanders/krenko-mob-boss.json', 'network');
    expect(net.take()).toEqual({ cacheHits: 0, cacheMisses: 0, failures: [] });
  });

  it('starts every row clean', () => {
    const net = new NetworkLedger();
    answer(net, 'https://json.edhrec.com/u', 500);
    net.hit();
    net.take();
    expect(net.take()).toEqual({ cacheHits: 0, cacheMisses: 0, failures: [] });
  });
});

describe('classifyAnswer', () => {
  it('reads a 403 from EDHREC S3 as a missing page, and any other 403 as a failure', () => {
    const page = 'https://json.edhrec.com/pages/commanders/krenko-mob-boss/nope.json';
    expect(classifyAnswer(page, 403, S3_403)).toBe('definitive');
    expect(classifyAnswer(page, 403, '<html>Just a moment...</html>')).toBe('failure');
    expect(classifyAnswer('https://api.scryfall.com/cards/x', 403, S3_403)).toBe('failure');
  });

  it('reads a Scryfall search-syntax 400 as a product finding, and other 400s as failures', () => {
    const search = 'https://api.scryfall.com/cards/search?q=bad(';
    const bad = JSON.stringify({ object: 'error', code: 'bad_request', status: 400 });
    expect(classifyAnswer(search, 400, bad)).toBe('definitive');
    expect(classifyAnswer(search, 400, 'not json')).toBe('failure');
    expect(classifyAnswer('https://json.edhrec.com/p.json', 400, bad)).toBe('failure');
  });

  it('treats 2xx as ok and 404 as definitive', () => {
    expect(classifyAnswer('https://api.scryfall.com/a', 200)).toBe('ok');
    expect(classifyAnswer('https://api.scryfall.com/a', 404)).toBe('definitive');
    expect(classifyAnswer('https://api.scryfall.com/a', 'network')).toBe('failure');
  });
});
