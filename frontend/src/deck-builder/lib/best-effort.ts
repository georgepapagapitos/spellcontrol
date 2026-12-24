/**
 * One shared deadline for the best-effort steps inside a single operation.
 *
 * `analyzeCommanderDeck` awaits several Scryfall enrichments that are nice to
 * have (prices for the cost plan, card data for synergy candidates, oracle
 * searches for off-meta picks). When Scryfall answers 429 the shared limiter
 * parks its whole queue for the Retry-After window, one of those awaits blocks
 * past the caller's 20s stall timer, and the stall throws away the bracket,
 * roles and gaps that were already computed. With a budget, the optional steps
 * degrade to their fallback and the essentials still land.
 *
 * The budget is shared, not per step: three steps cannot each spend the full
 * allowance and blow the outer timer together.
 *
 * A step that fell back (out of time, or it threw) is remembered: the result it
 * fed is partial, and must not be saved as a finished one. `miss()` records a
 * step that finished with lookups unanswered. `settled()` resolves once the
 * work left running has ended, so a re-run can read the cache it warmed.
 */
export function bestEffortBudget(ms: number) {
  const deadline = Date.now() + ms;
  let missed = false;
  const late: Promise<unknown>[] = [];
  function cut<T>(work: Promise<T>, fallback: T): T {
    missed = true;
    late.push(work.catch(() => {}));
    return fallback;
  }
  async function within<T>(work: Promise<T>, fallback: T): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return cut(work, fallback);
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle = (): void => {};
    const timeout = new Promise<T>((resolve) => {
      settle = () => resolve(fallback);
      timer = setTimeout(() => {
        timedOut = true;
        settle();
      }, remaining);
    });
    try {
      const value = await Promise.race([work, timeout]);
      return timedOut ? cut(work, value) : value;
    } catch {
      return cut(work, fallback);
    } finally {
      // Settle the loser too: a cleared timer would otherwise leave `timeout`
      // (and the race's subscription to it) pending forever.
      clearTimeout(timer);
      settle();
    }
  }
  return Object.assign(within, {
    miss: (): void => {
      missed = true;
    },
    missed: (): boolean => missed,
    settled: (): Promise<unknown> => Promise.allSettled(late),
  });
}

/**
 * A best-effort step that edits rows where they are (stamps a price, drops a
 * row). It works on copies, and the lists change only when it finishes inside
 * the budget: work that timed out keeps running, and must never reach a result
 * already returned, which the deck store holds and freezes.
 */
export async function onCopies<L extends (object[] | undefined)[], R>(
  within: ReturnType<typeof bestEffortBudget>,
  lists: [...L],
  step: (copies: L) => Promise<R>
): Promise<R | undefined> {
  const original = new Map<object, object>();
  const copies = lists.map((list) =>
    list?.map((row) => {
      const copy = { ...row };
      original.set(copy, row);
      return copy;
    })
  ) as L;
  const done = await within<{ value: R } | null>(
    step(copies).then((value) => ({ value })),
    null
  );
  if (!done) return undefined;
  // Written back onto the same row objects, which other lists may share.
  lists.forEach((list, i) =>
    list?.splice(0, list.length, ...copies[i]!.map((c) => Object.assign(original.get(c)!, c)))
  );
  return done.value;
}
