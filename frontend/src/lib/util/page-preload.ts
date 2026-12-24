/**
 * Loads a hub page's files before it is asked for, so its tab opens without
 * waiting on the network.
 *
 * It only fills the HTTP cache, with plain fetches of the hashed files the
 * build lists in `page-chunks.json` (scripts/page-chunks.mjs). It never calls
 * `import()`: a failed one fires `vite:preloadError`, which reloads the app
 * (lib/util/chunk-reload), and the browser and Vite both remember the failure,
 * so the real tap would then fail too. A fetch that fails here changes
 * nothing, and the page loads as it would have.
 */
type Pages = Record<string, string[]>;

const IDLE_DELAY_MS = 2500;

let manifest: Promise<Pages | null> | null = null;
const fetched = new Map<string, Promise<void>>();

/** Not offline, not on Save-Data, not on a connection slower than 4g. */
function allowed(): boolean {
  if (!navigator.onLine) return false;
  const link = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  return !link?.saveData && (!link?.effectiveType || link.effectiveType === '4g');
}

function pages(): Promise<Pages | null> {
  manifest ??= fetch('/page-chunks.json', { priority: 'low' })
    .then((res) => (res.ok ? res.json() : null))
    // Another build's list names files this page will never ask for.
    .then((body: { build: string; pages: Pages } | null) =>
      body?.build === __BUILD_ID__ ? body.pages : null
    )
    .catch(() => {
      manifest = null;
      return null;
    });
  return manifest;
}

function warm(url: string): Promise<void> {
  let done = fetched.get(url);
  if (!done) {
    done = fetch(url, { priority: 'low' })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        // The body has to be read for the response to be cached.
        await res.arrayBuffer();
      })
      .catch(() => {
        fetched.delete(url);
      });
    fetched.set(url, done);
  }
  return done;
}

/** Warms the page at `pathname`, if it is one the build lists. Never rejects. */
export async function preloadPage(pathname: string): Promise<void> {
  if (!allowed()) return;
  const files = (await pages())?.[pathname];
  if (files) await Promise.all(files.map(warm));
}

/** Runs `fn` once the page has loaded; returns the cancel. */
function afterLoad(fn: () => void): () => void {
  if (document.readyState === 'complete') {
    fn();
    return () => {};
  }
  window.addEventListener('load', fn, { once: true });
  return () => window.removeEventListener('load', fn);
}

/**
 * Warms a link's page when it is pressed. With `eager`, on hover and focus
 * too: a pointer passing over or a Tab through the nav is not yet a choice, so
 * a first-time visitor is loaded nothing for it.
 */
export function installLinkPreload(eager: boolean): () => void {
  const onIntent = (e: Event) => {
    const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
    if (link instanceof HTMLAnchorElement && link.origin === window.location.origin) {
      void preloadPage(link.pathname);
    }
  };
  const events = eager ? ['pointerdown', 'pointerover', 'focusin'] : ['pointerdown'];
  const cancel = afterLoad(() => {
    for (const name of events) document.addEventListener(name, onIntent, { passive: true });
  });
  return () => {
    cancel();
    for (const name of events) document.removeEventListener(name, onIntent);
  };
}

/**
 * Warms `paths` one at a time, well after boot and only when the browser is
 * idle. Not where the browser can't say what the connection is (Safari,
 * Firefox): with no Save-Data or slow-network signal, nothing is fetched that
 * no one has reached for.
 */
export function preloadWhenIdle(paths: string[]): () => void {
  if (!('connection' in navigator)) return () => {};
  let cancelled = false;
  let timer: number | undefined;
  const run = async () => {
    for (const path of paths) {
      if (cancelled) return;
      await preloadPage(path);
    }
  };
  const cancel = afterLoad(() => {
    timer = window.setTimeout(() => {
      if (window.requestIdleCallback) window.requestIdleCallback(() => void run());
      else void run();
    }, IDLE_DELAY_MS);
  });
  return () => {
    cancelled = true;
    cancel();
    window.clearTimeout(timer);
  };
}

/** Test seam: forget what was fetched. */
export function _resetForTests(): void {
  manifest = null;
  fetched.clear();
}
