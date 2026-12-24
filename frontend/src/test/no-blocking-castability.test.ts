/**
 * E1218: `analyzeCastability` is 4,000 games in one task, over half a second on
 * a phone, and every tap waits for it. Screens and the deck analysis use
 * `analyzeCastabilitySliced`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');

describe('castability simulation', () => {
  it('is never run as one task outside tests', () => {
    const offenders = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .map((f) => f.replaceAll('\\', '/'))
      .filter((f) => f !== 'lib/deck-analysis/castability.ts')
      .filter((f) => /\banalyzeCastability\b(?!Sliced)/.test(readFileSync(join(SRC, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
