/**
 * Where an undone delete goes back. A captured position number goes stale as
 * soon as another delete renumbers the survivors, so two deletes undone oldest
 * first came back swapped, and binder routing is first-match (E1198).
 *
 * This remembers the whole sequence, deleted ids included, and puts an id back
 * where it breaks the fewest of those before/after pairs. Items that have been
 * moved or created since keep their place.
 */
export function createOrderMemory() {
  let remembered: readonly string[] = [];

  /** `order` with `id` inserted where it agrees best with `remembered`. */
  const insert = (order: readonly string[], id: string): string[] => {
    const rank = new Map(remembered.map((other, i) => [other, i]));
    const mine = rank.get(id);
    let best = mine === undefined ? order.length : 0;
    let score = 0;
    let bestScore = 0;
    order.forEach((other, i) => {
      const theirs = rank.get(other);
      if (mine === undefined || theirs === undefined) return;
      score += theirs < mine ? 1 : -1;
      if (score > bestScore) {
        bestScore = score;
        best = i + 1;
      }
    });
    return [...order.slice(0, best), id, ...order.slice(best)];
  };

  return {
    /** Call with the current order just before deleting from it. */
    remember(current: readonly string[]): void {
      let merged = [...current];
      for (const id of remembered) if (!merged.includes(id)) merged = insert(merged, id);
      remembered = merged;
    },
    /** The current order with the deleted `ids` back in it. */
    restore(current: readonly string[], ids: readonly string[]): string[] {
      const wanted = new Set(ids);
      // Remembered order first, so each one can be placed against the last.
      const back = [
        ...remembered.filter((id) => wanted.has(id)),
        ...ids.filter((id) => !remembered.includes(id)),
      ];
      let order = [...current];
      for (const id of back) if (!order.includes(id)) order = insert(order, id);
      return order;
    },
  };
}
