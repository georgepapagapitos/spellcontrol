// A deploy replaces every hashed chunk. A tab opened before it still points
// at the old names, so its next lazy page import 404s and throws. Re-rendering
// can never fix that (the import is the thing that's gone); only a reload,
// which fetches the new index.html, can. Each browser words the error
// differently: Chromium "Failed to fetch dynamically imported module",
// Firefox "error loading dynamically imported module", Safari "Importing a
// module script failed". Vite's own preload helper throws "Unable to preload
// CSS for /assets/<chunk>.css" when the page's stylesheet is the missing file,
// which is the most common of them in production.
const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS for|ChunkLoadError/i;

const KEY = 'sc-chunk-reload-at';
const WINDOW_MS = 60_000;
/** Marks a page stylesheet <link> that failed to load (see retryFailedChunks). */
const FAILED_LINK = 'data-sc-load-failed';

/** Set once this page has asked for a reload; it lasts until the page unloads. */
let reloading = false;

export function isChunkLoadError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return CHUNK_ERROR.test(text);
}

/** True once a reload for the new build is under way: the page is about to go. */
export function isReloadingForNewBuild(): boolean {
  return reloading;
}

/**
 * True when the browser knows it has no network. A chunk that fails to load
 * then is not a deploy: the file is still on the server, the device just
 * can't reach it, and a reload would swap the app for the browser's own
 * offline page.
 */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Reloads the page once to pick up the new build. Returns false, without
 * reloading, when the device is offline (see isOffline), if it already did so
 * in the last minute (the chunk is missing for some other reason, and a loop
 * would be worse than the error screen) or if sessionStorage is unavailable
 * to remember that. Offline never spends the once-a-minute reload.
 */
export function reloadForNewBuild(now: number = Date.now()): boolean {
  if (isOffline()) return false;
  try {
    const last = Number(sessionStorage.getItem(KEY));
    if (last && now - last < WINDOW_MS) return false;
    sessionStorage.setItem(KEY, String(now));
  } catch {
    return false;
  }
  reloading = true;
  window.location.reload();
  return true;
}

/**
 * The one entry point every path uses: true when `error` is a chunk load
 * error that a reload is now fixing (this call started it, or an earlier path
 * for the same failure did). One failed import can surface up to three times
 * (the preload event, then the rejection or the error boundary), and only the
 * first may spend the once-a-minute reload.
 */
export function recoverFromChunkError(error: unknown): boolean {
  return isChunkLoadError(error) && (reloading || reloadForNewBuild());
}

/**
 * Window listeners for the two paths the error boundary never sees. Installed
 * by installErrorReporting() ahead of its own listeners, so a reload is
 * already under way by the time the beacon looks at the error.
 *
 * - `vite:preloadError`: Vite's import helper fires it for every failed lazy
 *   import, including one whose caller catches the rejection itself. The
 *   event is left uncancelled on purpose: cancelling makes the import resolve
 *   to undefined, which the page would then render as a different crash in
 *   the moment before the reload lands.
 * - `unhandledrejection`: a failed import nobody awaited inside React. Once a
 *   reload is under way it is cancelled, so the console stays quiet.
 */
export function installChunkReload(): void {
  // `error` on a <link> does not bubble, so listen in the capture phase.
  document.addEventListener(
    'error',
    (e) => {
      if (e.target instanceof HTMLLinkElement && e.target.rel === 'stylesheet') {
        e.target.setAttribute(FAILED_LINK, '');
      }
    },
    true
  );
  window.addEventListener('vite:preloadError', (e) => {
    recoverFromChunkError((e as Event & { payload?: unknown }).payload);
  });
  window.addEventListener('unhandledrejection', (e) => {
    if (recoverFromChunkError(e.reason)) e.preventDefault();
  });
}

/**
 * Retry for page chunks that failed to load. React.lazy remembers a failed
 * import forever, so a page that failed offline would keep failing after the
 * network came back. `retryableLazy` (lib/util/retryable-lazy.ts) starts a
 * fresh import for a failed page once this counter has moved; the route error
 * boundary bumps it from its Retry button and on the `online` event.
 */
let retryGeneration = 0;
export function retryFailedChunks(): void {
  retryGeneration += 1;
  // Vite's preload helper asks for each stylesheet once per page load, so a
  // page's CSS that failed offline is never requested again and the page
  // would come back unstyled. Put a fresh <link> in place of each failed one
  // (installChunkReload marks them as they fail); offline it fails and is
  // marked again for the next retry.
  for (const failed of document.querySelectorAll<HTMLLinkElement>(`link[${FAILED_LINK}]`)) {
    const fresh = document.createElement('link');
    fresh.rel = 'stylesheet';
    fresh.crossOrigin = failed.crossOrigin;
    fresh.href = failed.href;
    failed.replaceWith(fresh);
  }
}
export function chunkRetryGeneration(): number {
  return retryGeneration;
}

/** Test seam: forget that this page asked for a reload. */
export function _resetForTests(): void {
  reloading = false;
}
