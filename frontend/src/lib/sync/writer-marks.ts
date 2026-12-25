/**
 * Who has written a row store, recorded in the store itself and in the same
 * transaction as the rows (E1209). A tab may trust its stores over a pull that
 * only brings rows back while no OTHER tab has written since it last read
 * them. No message and no timing is involved, so a tab killed between its
 * write and telling anyone still shows.
 *
 * One record per object store, rewritten on every write: nothing piles up. It
 * is a tombstone-shaped row, so every live-row read, count and unsent scan
 * already skips it (as they do the device-session stamp).
 *
 * A tab on a build from before these records writes none. own-echo.ts finds
 * its writes by the rows themselves.
 */
export const WRITER_ID = '\u0000writer';

export interface WriterMark {
  id: typeof WRITER_ID;
  data: null;
  rev: 0;
  deletedAt: 1;
  /** Made with the record, so a record made again is not the one read before. */
  gen: string;
  /** Writes so far, by anyone. */
  n: number;
  /** Who wrote last. */
  by: string;
  /** `n` at the last write by any tab other than `by`. */
  other: number;
}

const random = () => Math.random().toString(36).slice(2);
/** This tab. */
const me = random();

/** The record that follows `prev` when this tab writes. */
export function nextMark(prev: WriterMark | undefined): WriterMark {
  return {
    id: WRITER_ID,
    data: null,
    rev: 0,
    deletedAt: 1,
    gen: prev?.gen ?? random(),
    n: (prev?.n ?? 0) + 1,
    by: me,
    other: prev?.by === me ? prev.other : (prev?.n ?? 0),
  };
}

/** Whether a tab other than this one wrote between reading `then` and `now`. */
export function othersWrote(then: WriterMark | undefined, now: WriterMark | undefined): boolean {
  // Gone: something cleared the store without recording it.
  if (!now) return then !== undefined;
  if (then && then.gen !== now.gen) return true;
  return (now.by === me ? now.other : now.n) > (then?.n ?? 0);
}
