// @vitest-environment node
//
// Guard: a failed load is the one `LoadError` strip (E1164, P3-18).
//
// The viewport audit of 2026-12-15 failed every /api call and found four
// failed-load designs: a framed strip with a Retry button (Discover, Trades,
// Friends, under two class names with copied rules), a bare row under the
// title (Daily), a centered "Something went wrong" page with Retry and a second
// button (a public profile and every other public page), and a sentence with a
// text-link Retry (the play leaderboard). The strip is the recipe: a plain
// sentence, a Retry button, in place of the empty state, with the host's
// skeleton back while the retry runs. `LoadError` renders it; this fails on
// any of the retired copies or a hand-rolled `.load-error`, and on a surface
// the audit named that stops rendering it.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (f: string) => relative(srcDir, f).replace(/\\/g, '/');

function walk(dir: string, ext: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full, ext);
    return full.endsWith(ext) && !/\.test\.tsx?$/.test(full) ? [full] : [];
  });
}

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');

/** Class tokens in string and template literals. */
function classTokens(src: string): string[] {
  const out: string[] = [];
  for (const lit of stripComments(src).matchAll(
    /(["'])((?:\\.|(?!\1)[^\\\n])*)\1|`((?:\\.|[^\\`])*)`/g
  )) {
    const text = lit[3] !== undefined ? lit[3].replace(/\$\{[^}]*\}/g, ' ') : lit[2];
    out.push(...text.split(/\s+/));
  }
  return out;
}

const OWNER = 'components/shared/LoadError.tsx';
const RETIRED = new Set([
  'discover-decks-error',
  'discover-decks-error-retry',
  'friends-error',
  'friends-error-retry',
  'leaderboard-error',
]);
const OWNED = new Set(['load-error', 'load-error-retry']);

describe('one failed-load strip', () => {
  const tsx = walk(srcDir, '.tsx');

  it('no surface hand-rolls the strip or keeps a retired copy', () => {
    const offenders = tsx
      .filter((f) => rel(f) !== OWNER)
      .flatMap((f) =>
        classTokens(readFileSync(f, 'utf8'))
          .filter((t) => RETIRED.has(t) || OWNED.has(t))
          .map((t) => `${rel(f)}: ${t}`)
      );
    expect(offenders, 'render <LoadError message onRetry />').toEqual([]);
  });

  it('no stylesheet styles a retired copy', () => {
    const offenders = walk(srcDir, '.css').flatMap((f) => {
      const css = stripComments(readFileSync(f, 'utf8'));
      return [...RETIRED]
        .filter((c) => new RegExp(`\\.${c}(?![\\w-])`).test(css))
        .map((c) => `${rel(f)}: .${c}`);
    });
    expect(offenders).toEqual([]);
  });

  // The four designs the audit found, each now the strip.
  it.each([
    'pages/DiscoverDecksPage.tsx',
    'pages/TradesPage.tsx',
    'components/social/FriendsManagement.tsx',
    'pages/DailyPage.tsx',
    'components/play/FriendsLeaderboard.tsx',
    'components/share/SharedShell.tsx',
  ])('%s renders LoadError', (file) => {
    expect(stripComments(readFileSync(join(srcDir, file), 'utf8'))).toMatch(/<LoadError\b/);
  });

  it('the public error page is a heading over the strip, with no second button', () => {
    const src = stripComments(
      readFileSync(join(srcDir, 'components/share/SharedShell.tsx'), 'utf8')
    );
    const view = src.slice(src.indexOf('export function ErrorView'));
    expect(view).toMatch(/<LoadError\b/);
    expect(view).not.toMatch(/<Button\b/);
    expect(view).not.toMatch(/Something went wrong/);
  });
});
