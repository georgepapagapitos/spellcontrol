// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetForTests, installLinkPreload, preloadPage, preloadWhenIdle } from './page-preload';

const PAGES = {
  '/decks': ['/assets/decks-a1.js', '/assets/decks-a1.css'],
  '/play': ['/assets/p.js'],
};
let broken: Set<string>;
let asked: string[];

beforeEach(() => {
  _resetForTests();
  broken = new Set();
  asked = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url);
      if (broken.has(url)) throw new TypeError('Failed to fetch');
      if (url === '/page-chunks.json') {
        return Response.json({ build: __BUILD_ID__, pages: PAGES });
      }
      return new Response('x');
    })
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const connection = (value: object) =>
  vi.stubGlobal('navigator', { onLine: true, connection: value });

describe('preloadPage', () => {
  it('fetches a listed page once', async () => {
    await preloadPage('/decks');
    await preloadPage('/decks');
    expect(asked).toEqual(['/page-chunks.json', ...PAGES['/decks']]);
  });

  it('fetches nothing for a page the build does not list', async () => {
    await preloadPage('/decks/abc');
    expect(asked).toEqual(['/page-chunks.json']);
  });

  it('does nothing offline, on Save-Data or on a slow connection', async () => {
    for (const nav of [
      () => vi.stubGlobal('navigator', { onLine: false }),
      () => connection({ saveData: true, effectiveType: '4g' }),
      () => connection({ effectiveType: '3g' }),
    ]) {
      nav();
      await preloadPage('/decks');
    }
    expect(asked).toEqual([]);
  });

  it('ignores a list from another build', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ build: 'other', pages: PAGES }));
    await preloadPage('/decks');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  // The guard that matters: a background failure must reach neither the
  // chunk-load recovery (which reloads the app) nor the caller.
  it('swallows a failed fetch and tries it again next time', async () => {
    const seen = vi.fn();
    window.addEventListener('vite:preloadError', seen);
    broken.add('/assets/p.js');
    await expect(preloadPage('/play')).resolves.toBeUndefined();
    broken.clear();
    await preloadPage('/play');
    expect(asked.filter((u) => u === '/assets/p.js')).toHaveLength(2);
    expect(seen).not.toHaveBeenCalled();
    window.removeEventListener('vite:preloadError', seen);
  });
});

describe('when it loads', () => {
  it('warms a link on press and on focus', async () => {
    const remove = installLinkPreload();
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/play';
    link.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await vi.waitFor(() => expect(asked).toContain('/assets/p.js'));
    link.href = '/decks';
    link.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await vi.waitFor(() => expect(asked).toContain('/assets/decks-a1.js'));
    remove();
    link.remove();
  });

  it('waits well past boot before warming hubs, and can be cancelled', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    preloadWhenIdle(['/play'])();
    preloadWhenIdle(['/decks']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toContain('/assets/decks-a1.js');
    expect(asked).not.toContain('/assets/p.js');
  });
});
