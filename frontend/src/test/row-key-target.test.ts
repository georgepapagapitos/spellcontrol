// @vitest-environment node
/**
 * Guard: a container that turns Enter or Space into its own action must first
 * check the key was pressed on itself. Without that it also takes the keys of
 * every control inside it, and `preventDefault` cancels their click.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { SRC, sourceFiles } from './import-graph';

/** `e.key === 'Enter' || e.key === ' '`, and the early-return spelling. */
const ACTIVATION = /\.key [!=]== 'Enter' (?:\|\||&&) \w+\.key [!=]== ' '/g;
const OWN_KEY = /\.target !== \w+\.currentTarget/;

/** Not a container acting for itself. */
const EXEMPT = new Set([
  // Stops the keys from reaching the row around a trigger.
  'components/shared/CopyPlaces.tsx',
]);

const rel = (f: string) => relative(SRC, f).split(sep).join('/');

describe('containers that activate on Enter or Space', () => {
  const handlers = sourceFiles()
    .filter((f) => !/\.test\.tsx?$/.test(f) && !EXEMPT.has(rel(f)))
    .flatMap((f) => {
      const code = readFileSync(f, 'utf8');
      return [...code.matchAll(ACTIVATION)].map((m) => ({
        file: rel(f),
        before: code.slice(Math.max(0, m.index - 300), m.index),
      }));
    });

  it('finds the handlers', () => {
    expect(handlers.length).toBeGreaterThan(5);
  });

  it('each answers only for keys pressed on itself', () => {
    expect(handlers.filter((h) => !OWN_KEY.test(h.before)).map((h) => h.file)).toEqual([]);
  });
});
