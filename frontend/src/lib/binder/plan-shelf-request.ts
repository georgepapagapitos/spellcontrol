/**
 * The editor asking the binders index, already on screen, to open the planner.
 * A navigation there would add a second history entry for the same page.
 */
const EVENT = 'spellcontrol:plan-shelf';

export function requestPlanShelf(): void {
  window.dispatchEvent(new Event(EVENT));
}

/** Returns the unsubscribe. */
export function onPlanShelfRequest(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
