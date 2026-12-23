import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { countCards } from '@/lib/util/format-count';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** Paths compare with `/` on Windows too. */
const slashed = (path: string) => path.replaceAll('\\', '/');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'catalog' ? [] : sources(path);
    return /\.tsx?$/.test(e.name) && !e.name.includes('.test.') ? [path] : [];
  });
}

describe('a card count in copy', () => {
  it('has a singular', () => {
    expect(countCards(1)).toBe('1 card');
    expect(countCards(2)).toBe('2 cards');
  });

  // A list's length is often 1, and "1 cards" reached a deck picker.
  it('never glues a length to "cards"', () => {
    const raw = /\.length(?:\.toLocaleString\(\))?\} cards\b/;
    const offenders = sources(SRC)
      // Generator services write diagnostics, not interface copy.
      .filter((f) => !slashed(relative(SRC, f)).startsWith('deck-builder/services'))
      .flatMap((f) => {
        const lines = readFileSync(f, 'utf8').split('\n');
        return lines.flatMap((line, i) =>
          line.includes('`') && raw.test(line) && !/logger\./.test(`${lines[i - 1]}${line}`)
            ? [`${relative(SRC, f)}:${i + 1}`]
            : []
        );
      });
    expect(offenders, 'use countCards(n) from lib/util/format-count').toEqual([]);
  });
});
