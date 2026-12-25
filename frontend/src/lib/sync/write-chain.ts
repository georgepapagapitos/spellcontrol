/**
 * The order outbound requests go in: write-throughs and the queue's drain, one
 * at a time. Split out of the driver (`index.ts`) to keep it under its size
 * ceiling.
 */
import * as queue from './mutation-queue';

/**
 * Serialize web write-throughs. Without the native durable queue's single-drain
 * lock, two rapid edits to the same deck would POST concurrently, both reading
 * the same pre-ack `syncedRev` → the second self-conflicts. Chaining them lets
 * each push's ack stamp the new `syncedRev` before the next reads it (see
 * buildOutbound). Errors are swallowed off the chain so one failure doesn't
 * wedge later writes; callers still await their own run for its own result.
 */
let chain: Promise<void> = Promise.resolve();
/** A queued batch is being sent: a write-through made now waits behind it. */
let drainSending = false;

/** Run after the write-throughs already started, and before any started later. */
export function inWriteChain<T>(run: () => Promise<T>): Promise<T> {
  const result = chain.then(run);
  chain = result.then(
    () => {},
    () => {}
  );
  return result;
}

/** Settles once the write-throughs already started have finished, ok or not.
 *  Sends nothing and re-sends nothing; a write started later is not awaited. */
export function writeThroughSettled(): Promise<void> {
  return chain;
}

/** One batch of the queue's drain, in line with the write-throughs. */
export function inDrainTurn<T>(send: () => Promise<T>): Promise<T> {
  return inWriteChain(async () => {
    drainSending = true;
    try {
      return await send();
    } finally {
      drainSending = false;
    }
  });
}

/**
 * `inWriteChain` for a write-through of `muts`. A removal leaves no row on the
 * device to be sent again from, so one that has to wait behind a queued batch
 * is stored in the queue: a tab closed meanwhile still sends it.
 */
export function inWriteTurn(muts: queue.Mutation[], run: () => Promise<void>): Promise<void> {
  const removals = drainSending ? muts.filter((m) => m.op === 'delete') : [];
  const stored = removals.length > 0 ? queue.enqueueBatch(removals) : undefined;
  return inWriteChain(async () => {
    await stored;
    await run();
  });
}
