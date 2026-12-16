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
/** The longest a retry waits for a re-requested stylesheet before going on. */
const STYLESHEET_WAIT_MS = 5000;

/**
 * Where recovery from a failed chunk stands:
 * - `idle`: nothing under way.
 * - `checking`: asking the server whether it answers, to tell a deploy (it
 *   answers, so reload for the new build) from a dead network (it doesn't).
 * - `reloading`: a reload for the new build is under way; the page is going.
 * - `unreachable`: the server can't be reached. No reload: it would land on
 *   the browser's own error page. Cleared by retryFailedChunks().
 */
export type ChunkRecovery = 'idle' | 'checking' | 'reloading' | 'unreachable';
let status: ChunkRecovery = 'idle';
const listeners = new Set<() => void>();

function setStatus(next: ChunkRecovery): void {
  if (status === next) return;
  status = next;
  for (const fn of listeners) fn();
}

export function chunkRecoveryStatus(): ChunkRecovery {
  return status;
}

/** Calls `fn` whenever the recovery status changes; returns the unsubscribe. */
export function onChunkRecoveryChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function isChunkLoadError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return CHUNK_ERROR.test(text);
}

/**
 * True once a reload for the new build is under way or being decided (the
 * reachability check is in flight). The beacon counts a chunk error then as
 * a reload, not a defect.
 */
export function isReloadingForNewBuild(): boolean {
  return status === 'reloading' || status === 'checking';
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
 * True when the server can't be reached: the browser says it is offline, or
 * the last reachability check got no answer. `navigator.onLine` alone says
 * true behind a captive portal or on Wi-Fi with no upstream.
 */
export function isServerUnreachable(): boolean {
  return isOffline() || status === 'unreachable';
}

/**
 * Whether the server answers at all. Any response, whatever its status, means
 * it is reachable; a network error or no answer within `timeoutMs` means it
 * isn't. Same origin only, never cached.
 */
export async function serverReachable(timeoutMs = 5000): Promise<boolean> {
  if (isOffline()) return false;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    await fetch('/', { method: 'HEAD', cache: 'no-store', signal: abort.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** False when a reload happened in the last minute, or storage can't say. */
export function reloadBudgetLeft(now: number = Date.now()): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY));
    return !(last && now - last < WINDOW_MS);
  } catch {
    return false;
  }
}

/**
 * Reloads the page once to pick up the new build. Returns false, without
 * reloading, when the device is offline (see isOffline), if it already did so
 * in the last minute (the chunk is missing for some other reason, and a loop
 * would be worse than the error screen) or if sessionStorage is unavailable
 * to remember that. Offline never spends the once-a-minute reload.
 */
export function reloadForNewBuild(now: number = Date.now()): boolean {
  if (isOffline() || !reloadBudgetLeft(now)) return false;
  try {
    sessionStorage.setItem(KEY, String(now));
  } catch {
    return false;
  }
  setStatus('reloading');
  window.location.reload();
  return true;
}

/**
 * The one entry point every path uses: true when `error` is a chunk load
 * error that a reload is fixing or about to decide on (this call started it,
 * or an earlier path for the same failure did). One failed import can surface
 * up to three times (the preload event, then the rejection or the error
 * boundary), and only the first starts the check.
 *
 * Before reloading it asks the server whether it answers: a dead network
 * fails a chunk the same way a deploy does, and a reload then lands on the
 * browser's error page. Unreachable means no reload and no spent budget; the
 * route boundary shows the offline state.
 */
export function recoverFromChunkError(error: unknown): boolean {
  if (!isChunkLoadError(error)) return false;
  if (status === 'reloading' || status === 'checking') return true;
  if (status === 'unreachable') return false;
  if (isOffline()) {
    setStatus('unreachable');
    return false;
  }
  if (!reloadBudgetLeft()) return false;
  setStatus('checking');
  void serverReachable().then((ok) => {
    if (!ok) setStatus('unreachable');
    else if (!reloadForNewBuild()) setStatus('idle');
  });
  return true;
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
export function retryFailedChunks(): Promise<void> {
  // Vite's preload helper asks for each stylesheet once per page load, so a
  // page's CSS that failed offline is never requested again and the page
  // would come back unstyled. Put a fresh <link> in place of each failed one
  // (installChunkReload marks them as they fail) and wait for it to settle,
  // so the page doesn't paint before its styles; offline it fails and is
  // marked again for the next retry.
  const settled = [...document.querySelectorAll<HTMLLinkElement>(`link[${FAILED_LINK}]`)].map(
    (failed) => {
      const fresh = document.createElement('link');
      fresh.rel = 'stylesheet';
      fresh.crossOrigin = failed.crossOrigin;
      fresh.href = failed.href;
      const done = new Promise<void>((resolve) => {
        fresh.addEventListener('load', () => resolve(), { once: true });
        fresh.addEventListener('error', () => resolve(), { once: true });
        setTimeout(resolve, STYLESHEET_WAIT_MS);
      });
      failed.replaceWith(fresh);
      return done;
    }
  );
  return Promise.all(settled).then(() => {
    if (status === 'unreachable') setStatus('idle');
    retryGeneration += 1;
  });
}
export function chunkRetryGeneration(): number {
  return retryGeneration;
}

/** Test seam: forget any reload or reachability result. */
export function _resetForTests(): void {
  status = 'idle';
}
