/**
 * An analysis whose card lookups didn't all finish is saved marked, so it runs
 * again instead of being reused for good. The mark is a suffix on the deck's
 * `gradeBracketSignature`, as `#edhrec-missing` is.
 *
 * Re-runs are bounded per device: the hook runs one more time in the same visit,
 * and a deck whose lookups keep failing is then left alone for longer and longer
 * across visits.
 */
export const PARTIAL_SUFFIX = '#partial';

const STORAGE_KEY = 'spellcontrol:analysis-partial';

/** Runs that ended partial before the next one has to wait. */
const FREE_RUNS = 2;
const SHORT_WAIT_MS = 5 * 60_000;
const LONG_WAIT_MS = 60 * 60_000;
/** From this many partial runs on, the wait is the long one. */
const LONG_WAIT_FROM = 5;

interface PartialRecord {
  signature: string;
  runs: number;
  at: number;
}

export function isPartialAnalysis(signature: string | null | undefined): boolean {
  return !!signature?.endsWith(PARTIAL_SUFFIX);
}

function readAll(): Record<string, PartialRecord> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, PartialRecord>;
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, PartialRecord>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: the in-visit limit still holds.
  }
}

/** Drop the records of decks that no longer exist. */
export function prunePartialRuns(liveDeckIds: ReadonlySet<string>): void {
  const all = readAll();
  const live = Object.entries(all).filter(([id]) => liveDeckIds.has(id));
  if (live.length < Object.keys(all).length) writeAll(Object.fromEntries(live));
}

/** How many runs of this exact analysis have ended partial on this device. */
function partialRuns(deckId: string, signature: string): number {
  const record = readAll()[deckId];
  return record?.signature === signature ? record.runs : 0;
}

export function notePartialRun(deckId: string, signature: string): number {
  const runs = partialRuns(deckId, signature) + 1;
  writeAll({ ...readAll(), [deckId]: { signature, runs, at: Date.now() } });
  return runs;
}

export function forgetPartialRuns(deckId: string): void {
  const all = readAll();
  if (!(deckId in all)) return;
  delete all[deckId];
  writeAll(all);
}

/** Whether a partial analysis may be run again now. */
export function partialRetryDue(deckId: string, signature: string): boolean {
  const record = readAll()[deckId];
  if (record?.signature !== signature || record.runs <= FREE_RUNS) return true;
  if (Date.now() < record.at) return true; // the clock was set back
  const wait = record.runs < LONG_WAIT_FROM ? SHORT_WAIT_MS : LONG_WAIT_MS;
  return Date.now() - record.at >= wait;
}
