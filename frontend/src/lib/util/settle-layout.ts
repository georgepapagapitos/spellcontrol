/**
 * For work that changes a page's height only after it has painted. Whatever
 * does that registers here, and scroll restore asks it to finish first: a saved
 * offset means nothing until the page is its final height.
 */
const settlers = new Set<() => void>();

export function onSettleLayout(settle: () => void): void {
  settlers.add(settle);
}

export function settleLayout(): void {
  settlers.forEach((settle) => settle());
}
