/** The next row's `targetSelector` (else the previous row's), if there is one. */
export function neighborTarget(
  row: HTMLElement | null,
  rowSelector: string,
  targetSelector: string
): HTMLElement | null {
  if (!row) return null;
  const host = row.closest('li') ?? row;
  const list = host.closest('ul, ol') ?? host.parentElement;
  if (!list) return null;
  const rows = [...list.querySelectorAll<HTMLElement>(rowSelector)].filter(
    (r) => !host.contains(r)
  );
  const after = rows.find(
    (r) => host.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING
  );
  const neighbor = after ?? rows[rows.length - 1];
  if (!neighbor) return null;
  // The row itself may be what was asked for.
  return neighbor.matches(targetSelector)
    ? neighbor
    : neighbor.querySelector<HTMLElement>(targetSelector);
}

/**
 * Keeps keyboard focus in the list when a row is removed from under it (a
 * suggestion hidden with "Not for this deck"): the row's menu returns focus to a
 * trigger that is about to unmount, which would drop focus to the page. After the
 * removal commits, focus goes to the next row's `targetSelector` (else the
 * previous row's), unless focus has already landed somewhere real.
 */
export function focusNeighborAfterRemoval(
  row: HTMLElement | null,
  rowSelector: string,
  targetSelector: string
): void {
  if (typeof document === 'undefined') return;
  const target = neighborTarget(row, rowSelector, targetSelector);
  if (!target) return;
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && document.contains(active)) return;
    target.focus({ preventScroll: true });
  });
}
