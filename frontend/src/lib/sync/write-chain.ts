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
/** Turns in the chain not yet finished: a write made now waits behind them. */
let turns = 0;
/** A queued batch is being sent, and may go unanswered for a long time. */
let drainSending = false;
export const isDrainSending = (): boolean => drainSending;

/**
 * One tab sends at a time: another's drain of the shared queue would otherwise
 * send a removal in the middle of the save that is making it.
 */
function alone<T>(run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? locks.request('spellcontrol-sync-send', run) : run();
}

/** Run after the write-throughs already started, and before any started later. */
export function inWriteChain<T>(run: () => Promise<T>): Promise<T> {
  turns++;
  const result = chain.then(() => alone(run));
  const done = () => {
    turns--;
  };
  chain = result.then(done, done);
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
 * device to be sent again from, so one that has to wait is stored in the queue:
 * a tab closed meanwhile still sends it. `run` is told when that happened, as a
 * drain may then have sent it first.
 */
export function inWriteTurn(
  muts: queue.Mutation[],
  run: (stored: boolean) => Promise<void>
): Promise<void> {
  const removals = turns > 0 ? muts.filter((m) => m.op === 'delete') : [];
  const stored = removals.length > 0 ? queue.enqueueBatch(removals) : undefined;
  return inWriteChain(async () => {
    await stored;
    await run(stored !== undefined);
  });
}
