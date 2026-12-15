// What the pairwise generation matrix (deckGenerator.pairwise.test-matrix.ts)
// finds on main today, pinned so CI stays green while each one waits for its
// fix. A pin is a finding key (check plus its detail, numbers blanked:
// __fixtures__/finding-key.ts). A pinned key must STILL fire, so a fix that
// clears one fails the matrix until its entry is deleted, and a pin naming no
// row fails too. Refresh with DECKGEN_MATRIX_RECORD (see the matrix's header).
import type { KnownFailures } from '../deckGenerator.matrixSupport.test-matrix';

/** Why each finding class fires on this universe: the first pattern a key matches. */
const WHY: Array<[RegExp, string]> = [];

const PINNED: Array<[string, string[]]> = [];

const MR: Array<[string, string]> = [];

const whyOf = (key: string) => WHY.find(([re]) => re.test(key))?.[1] ?? 'unclassified';
const why = (keys: string[]) => [...new Set(keys.map(whyOf))].join('; ');

export const KNOWN_PAIRWISE: KnownFailures = Object.fromEntries(
  PINNED.map(([row, keys]) => [row, { keys, why: why(keys) }])
);

/** Metamorphic relations that fail today, by test name: the first difference, and why. */
export const KNOWN_MR: Record<string, { diff: string; why: string }> = Object.fromEntries(
  MR.map(([name, diff]) => [name, { diff, why: whyOf(name) }])
);
