// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetForTests,
  bootPageKey,
  installLinkPreload,
  preloadBootPage,
  preloadPage,
  preloadWhenIdle,
} from './page-preload';

const PAGES = {
  '/decks': ['/assets/decks-a1.js', '/assets/decks-a1.css'],
  '/play': ['/assets/p.js'],
};
const BOOT = { '/decks/:id': ['/assets/editor.js'], '/decks/new': ['/assets/new.js'] };
let broken: Set<string>;
let asked: string[];

const connection = (value: object) =>
  vi.stubGlobal('navigator', { onLine: true, connection: value });

beforeEach(() => {
  _resetForTests();
  broken = new Set();
  asked = [];
  connection({ effectiveType: '4g' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url);
      if (broken.has(url)) throw new TypeError('Failed to fetch');
      if (url === '/page-chunks.json') {
        return Response.json({ build: __BUILD_ID__, pages: PAGES, boot: BOOT });
      }
      return new Response('x');
    })
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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

describe('preloadBootPage', () => {
  const fetched = () => asked.filter((u) => u !== '/page-chunks.json');

  it('fetches the page of the route a launch lands on, and no other', async () => {
    await preloadBootPage('/decks/abc');
    expect(fetched()).toEqual(['/assets/editor.js']);
    asked = [];
    await preloadBootPage('/decks/new');
    expect(fetched()).toEqual(['/assets/new.js']);
    asked = [];
    await preloadBootPage('/decks/new/generate');
    await preloadBootPage('/rules/walkthroughs');
    expect(fetched()).toEqual([]);
  });

  it('takes a signed-in / for Home, and is not held back by a slow connection', async () => {
    expect(bootPageKey(['/home'], '/')).toBe('/home');
    connection({ saveData: true, effectiveType: '3g' });
    await preloadBootPage('/play');
    expect(fetched()).toEqual(['/assets/p.js']);
  });

  it('a failed fetch reloads nothing, and the next try asks again', async () => {
    const seen = vi.fn();
    window.addEventListener('vite:preloadError', seen);
    broken.add('/assets/editor.js');
    await expect(preloadBootPage('/decks/abc')).resolves.toBeUndefined();
    broken.clear();
    await preloadBootPage('/decks/abc');
    expect(fetched()).toEqual(['/assets/editor.js', '/assets/editor.js']);
    expect(seen).not.toHaveBeenCalled();
    window.removeEventListener('vite:preloadError', seen);
  });

  it('leaves the pages only a launch loads out of link and idle preloads', async () => {
    await preloadPage('/decks/new');
    expect(fetched()).toEqual([]);
  });
});

describe('when it loads', () => {
  const link = (href: string) => {
    const a = document.body.appendChild(document.createElement('a'));
    a.href = href;
    return a;
  };

  it('warms a link on press and on focus', async () => {
    const remove = installLinkPreload(true);
    const a = link('/play');
    a.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await vi.waitFor(() => expect(asked).toContain('/assets/p.js'));
    a.href = '/decks';
    a.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await vi.waitFor(() => expect(asked).toContain('/assets/decks-a1.js'));
    remove();
    a.remove();
  });

  it('for a first-time visitor, warms on a press and not on hover or focus', async () => {
    const remove = installLinkPreload(false);
    const a = link('/play');
    a.dispatchEvent(new Event('pointerover', { bubbles: true }));
    a.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await Promise.resolve();
    expect(asked).toEqual([]);
    a.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await vi.waitFor(() => expect(asked).toContain('/assets/p.js'));
    remove();
    a.remove();
  });

  it('warms nothing at idle where the connection is unknown', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { onLine: true });
    preloadWhenIdle(['/play']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked).toEqual([]);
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
