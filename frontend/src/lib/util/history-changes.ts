/**
 * Tells a listener that the address bar moved, the moment it moves.
 *
 * The router puts its own location update in a transition, so `useLocation`
 * keeps the old page until the next one has loaded and rendered. The history
 * entry changes at once, on push, replace and Back/Forward alike, so it is
 * where a navigation can be seen while it is still loading.
 */
const listeners = new Set<() => void>();
let installed = false;

function emit(): void {
  // Not inside the history call: a push can come from anywhere, a render
  // phase included.
  queueMicrotask(() => {
    for (const fn of listeners) fn();
  });
}

function install(): void {
  installed = true;
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = window.history[name];
    window.history[name] = function (this: History, ...args: Parameters<History['pushState']>) {
      original.apply(this, args);
      emit();
    };
  }
  window.addEventListener('popstate', emit);
}

/** Calls `fn` after every history change; returns the unsubscribe. */
export function onHistoryChange(fn: () => void): () => void {
  if (!installed) install();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
