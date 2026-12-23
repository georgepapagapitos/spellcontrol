// Guard: `npm run typecheck` sets its own heap. The program with its tests
// needs about 2.4 GB (2026-12-23: 4,256 files, `tsc --extendedDiagnostics`),
// and Node's default on an 8 GB machine is 2 GB, so a bare `tsc` crashed with
// exit 134 in the pre-commit hook. Passed to `node` rather than through
// NODE_OPTIONS, so the script needs no shell syntax.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SRC } from './import-graph';

describe('the typecheck script', () => {
  it('raises the heap itself, so the hook, the local gate and CI all get it', () => {
    const { scripts } = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8'));
    expect(scripts.typecheck).toMatch(/^node --max-old-space-size=\d{4,} .*tsc /);
  });
});
