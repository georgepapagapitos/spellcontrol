/**
 * Every lazy component loads through `retryableLazy` (lib/util/retryable-lazy.ts),
 * never a bare `React.lazy`.
 *
 * React.lazy caches a rejected import for the life of the page. A chunk that
 * failed while offline then throws forever: its page stays on the offline
 * state after the network is back, and the route boundary's Retry can't
 * recover it (review of #3351, 2026-12-16). `retryableLazy` imports again once
 * a retry is asked for.
 *
 * The fix is to swap `lazy(` for `retryableLazy(` and import it from
 * '@/lib/util/retryable-lazy'. The baseline lists files that still call
 * `lazy(` and only shrinks.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..');
const HOME = 'lib/util/retryable-lazy.ts';

// Files another branch is editing; convert them once it lands.
const BASELINE: Record<string, number> = {
  'components/deck/DeckIdentityCard.tsx': 1,
  'components/home/PriceMoversCard.tsx': 1,
  'pages/BinderPage.tsx': 1,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === 'test') continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** How many times a source calls React's lazy: `React.lazy(`, or `lazy(` imported from 'react'. */
function countBareLazy(source: string): number {
  const named = /import\s*\{[^}]*\blazy\b[^}]*\}\s*from\s*['"]react['"]/.test(source);
  const reactDot = source.match(/\bReact\.lazy\s*\(/g)?.length ?? 0;
  const bare = named ? (source.match(/(?<![\w.$])lazy\s*\(/g)?.length ?? 0) : 0;
  return reactDot + bare;
}

const counts = new Map(
  walk(SRC)
    .map((f) => [path.relative(SRC, f).split(path.sep).join('/'), readFileSync(f, 'utf8')] as const)
    .filter(([rel]) => rel !== HOME)
    .map(([rel, src]) => [rel, countBareLazy(src)] as const)
    .filter(([, n]) => n > 0)
);

describe('lazy components can load again after a failure', () => {
  it('nothing calls React.lazy outside retryableLazy', () => {
    const over = [...counts]
      .filter(([rel, n]) => n > (BASELINE[rel] ?? 0))
      .map(([rel, n]) => `${rel}: ${n} (allowed ${BASELINE[rel] ?? 0})`);
    expect(over, "Use retryableLazy from '@/lib/util/retryable-lazy'").toEqual([]);
  });

  it('the baseline only shrinks', () => {
    const stale = Object.entries(BASELINE)
      .filter(([rel, n]) => (counts.get(rel) ?? 0) < n)
      .map(([rel, n]) => `${rel}: ${counts.get(rel) ?? 0} now, listed ${n}`);
    expect(stale, 'Lower (or drop) these entries').toEqual([]);
  });

  it('the scan sees what it guards', () => {
    expect(countBareLazy("import { lazy } from 'react';\nconst A = lazy(() => x);")).toBe(1);
    expect(countBareLazy("import { Suspense, lazy } from 'react';\nconst A = lazy(f);")).toBe(1);
    expect(countBareLazy('const A = React.lazy(() => x);')).toBe(1);
    expect(countBareLazy("import { retryableLazy } from 'x';\nconst A = retryableLazy(f);")).toBe(
      0
    );
    expect(countBareLazy('<img loading="lazy" />')).toBe(0);
  });
});
