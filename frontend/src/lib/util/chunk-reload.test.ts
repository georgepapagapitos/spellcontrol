// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetForTests,
  installChunkReload,
  isChunkLoadError,
  isOffline,
  isReloadingForNewBuild,
  recoverFromChunkError,
  reloadForNewBuild,
  retryFailedChunks,
} from './chunk-reload';

// The exact wording each browser (and Vite's preload helper) throws for a
// chunk a deploy replaced. The CSS one is the most common in production.
const WORDINGS = [
  ['Chromium', 'Failed to fetch dynamically imported module: https://x/assets/HomePage-abc.js'],
  ['Firefox', 'error loading dynamically imported module: https://x/assets/a.js'],
  ['Safari', 'Importing a module script failed.'],
  ['Vite CSS preload', 'Unable to preload CSS for /assets/DeckEditorPage-Cq1x2a.css'],
] as const;

describe('isChunkLoadError', () => {
  it.each(WORDINGS)('recognizes the %s wording', (_, message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true);
  });

  it('recognizes a ChunkLoadError by name, and a thrown string', () => {
    const e = new Error('Loading chunk 7 failed');
    e.name = 'ChunkLoadError';
    expect(isChunkLoadError(e)).toBe(true);
    expect(isChunkLoadError('Failed to fetch dynamically imported module: x')).toBe(true);
  });

  it('leaves every other error to the normal screen', () => {
    expect(isChunkLoadError(new Error('boom'))).toBe(false);
    expect(isChunkLoadError(new Error('Unable to load deck'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe('reloading for the new build', () => {
  const originalLocation = window.location;
  let reload: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    sessionStorage.clear();
    _resetForTests();
    reload = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  describe('reloadForNewBuild', () => {
    it('reloads once, then not again within the minute', () => {
      expect(reloadForNewBuild(1_000_000)).toBe(true);
      expect(isReloadingForNewBuild()).toBe(true);
      expect(reloadForNewBuild(1_030_000)).toBe(false);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads again once the minute has passed', () => {
      reloadForNewBuild(1_000_000);
      expect(reloadForNewBuild(1_061_000)).toBe(true);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it('does not reload when it cannot remember doing so (a loop would be worse)', () => {
      vi.stubGlobal('sessionStorage', {
        getItem: () => {
          throw new Error('storage disabled');
        },
        setItem: () => {},
      });
      expect(reloadForNewBuild()).toBe(false);
      expect(isReloadingForNewBuild()).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    });
  });

  describe('recoverFromChunkError', () => {
    const stale = new TypeError(WORDINGS[0][1]);

    it('spends one reload on a failure that surfaces on several paths', () => {
      expect(recoverFromChunkError(stale)).toBe(true);
      expect(recoverFromChunkError(stale)).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('never reloads for an error that is not a chunk load', () => {
      expect(recoverFromChunkError(new Error('boom'))).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    });

    // P1-1 (audit 2026-12-15): offline, a page chunk that has not loaded yet
    // fails to fetch. Reloading then swaps the app for the browser's own
    // offline page, so offline never reloads, and never spends the
    // once-a-minute reload a real deploy may still need.
    it('never reloads while the device is offline', () => {
      const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      expect(isOffline()).toBe(true);
      expect(recoverFromChunkError(stale)).toBe(false);
      expect(isReloadingForNewBuild()).toBe(false);
      expect(reload).not.toHaveBeenCalled();
      expect(sessionStorage.getItem('sc-chunk-reload-at')).toBeNull();
      onLine.mockRestore();
      expect(recoverFromChunkError(stale)).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reports no recovery when the reload a minute ago did not help', () => {
      sessionStorage.setItem('sc-chunk-reload-at', String(Date.now()));
      expect(recoverFromChunkError(stale)).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    });
  });

  describe('window listeners', () => {
    beforeAll(() => installChunkReload());

    function preloadError(payload: unknown): Event {
      const e = Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload });
      window.dispatchEvent(e);
      return e;
    }
    function rejection(reason: unknown): Event {
      const e = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason });
      window.dispatchEvent(e);
      return e;
    }

    it.each(WORDINGS)('a vite:preloadError with the %s wording reloads once', (_, message) => {
      const e = preloadError(new Error(message));
      expect(reload).toHaveBeenCalledTimes(1);
      // Left uncancelled: cancelling would hand the page an undefined module.
      expect(e.defaultPrevented).toBe(false);
    });

    it.each(WORDINGS)(
      'an unhandled rejection with the %s wording reloads once and is handled',
      (_, message) => {
        const e = rejection(new TypeError(message));
        expect(reload).toHaveBeenCalledTimes(1);
        expect(e.defaultPrevented).toBe(true);
      }
    );

    it('the same failure arriving as a preload event then a rejection reloads once', () => {
      const err = new Error(WORDINGS[3][1]);
      preloadError(err);
      const e = rejection(err);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(e.defaultPrevented).toBe(true);
    });

    it('keeps the loop guard: a failure right after the reload is left to surface', () => {
      sessionStorage.setItem('sc-chunk-reload-at', String(Date.now()));
      preloadError(new Error(WORDINGS[3][1]));
      const e = rejection(new TypeError(WORDINGS[0][1]));
      expect(reload).not.toHaveBeenCalled();
      expect(e.defaultPrevented).toBe(false);
    });

    it('ignores rejections and preload errors that are not chunk loads', () => {
      preloadError(new Error('boom'));
      const e = rejection(new Error('network down'));
      expect(reload).not.toHaveBeenCalled();
      expect(e.defaultPrevented).toBe(false);
    });
  });
});

// A page's stylesheet that failed offline: Vite's preload helper asks for a
// stylesheet once per page load, so without this the page came back from
// offline unstyled (seen on /daily in a production build, 2026-12-15).
describe('retryFailedChunks', () => {
  beforeAll(() => installChunkReload());

  it('asks again for page stylesheets that failed to load, and leaves the rest', () => {
    const failed = document.createElement('link');
    failed.rel = 'stylesheet';
    failed.href = '/assets/DailyPage-x1.css';
    const loaded = document.createElement('link');
    loaded.rel = 'stylesheet';
    loaded.href = '/assets/index-x1.css';
    document.head.append(failed, loaded);
    failed.dispatchEvent(new Event('error'));

    retryFailedChunks();
    expect(failed.isConnected).toBe(false);
    expect(loaded.isConnected).toBe(true);
    const again = [...document.head.querySelectorAll('link')].filter((l) =>
      l.href.endsWith('/assets/DailyPage-x1.css')
    );
    expect(again).toHaveLength(1);
    expect(again[0].hasAttribute('data-sc-load-failed')).toBe(false);
    again[0].remove();
    loaded.remove();
  });
});
