// @vitest-environment node
//
// Guard: every not-found surface is the one `NotFoundState` (E1164, P3-6).
//
// The viewport audit of 2026-12-15 found two dead-end designs: an unknown
// route rendered the shared EmptyState (accent heading, top-anchored), while a
// dead share link rendered `.shared-view--missing` (dark heading, centered in
// 60vh, the button nearly touching the text). Past those two, a missing deck
// was a bare `<p>` and a button, a missing cube a PageHeader over a one-line
// EmptyState, a missing binder a silent redirect to the index. Each was fine on
// its own screen; together a dead link looked different on every page.
//
// So: any `.tsx` that writes a "… not found" or "no longer exists" heading
// renders it through NotFoundState (or the public pages' NotFoundView, which
// wraps it), the retired classes are gone, and BinderPage says "Binder not
// found" for a link that never named a binder instead of redirecting.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (f: string) => relative(srcDir, f).replace(/\\/g, '/');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return full.endsWith('.tsx') && !/\.test\.tsx$/.test(full) ? [full] : [];
  });
}

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');

const DEAD_END = /\b(not found|no longer exists)\b/i;

/** The dead-end copy a file renders as a heading or a state: a `tagline=` or
 *  `title=` string, or the text of an element. Toasts, aria-labels and error
 *  messages built in code are not headings and are left alone. */
function deadEndHeadings(src: string): string[] {
  const code = stripComments(src);
  const hits: string[] = [];
  for (const m of code.matchAll(
    /\b(?:tagline|title)=(?:"([^"]*)"|\{\s*["'`]([^"'`]*)["'`]\s*\})/g
  )) {
    const text = m[1] ?? m[2] ?? '';
    if (DEAD_END.test(text)) hits.push(text);
  }
  for (const m of code.matchAll(/>\s*([^<>{}\n]*?)\s*</g)) {
    if (DEAD_END.test(m[1])) hits.push(m[1]);
  }
  return hits;
}

const files = walk(srcDir);
const OWNERS = new Set(['components/shared/NotFoundState.tsx']);

describe('one not-found state', () => {
  it('scans the tree', () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it('every dead-end heading renders through NotFoundState', () => {
    const offenders = files
      .filter((f) => !OWNERS.has(rel(f)))
      .flatMap((f) => {
        const src = readFileSync(f, 'utf8');
        const hits = deadEndHeadings(src);
        if (hits.length === 0) return [];
        const routed = /\b(NotFoundState|NotFoundView)\b/.test(stripComments(src));
        return routed ? [] : hits.map((h) => `${rel(f)}: "${h}"`);
      });
    expect(offenders, 'render the dead end with NotFoundState (title, hint, one action)').toEqual(
      []
    );
  });

  it('the public dead end and the unknown route are NotFoundState', () => {
    for (const f of ['components/share/SharedShell.tsx', 'pages/NotFoundPage.tsx']) {
      const src = stripComments(readFileSync(join(srcDir, f), 'utf8'));
      expect(src, f).toMatch(/<NotFoundState\b/);
    }
  });

  it('retires the hand-built dead-end classes', () => {
    const retired = ['shared-view--missing', 'shared-view--error', 'deck-editor-missing'];
    const css = (dir: string): string[] =>
      readdirSync(dir).flatMap((entry) => {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) return css(full);
        return full.endsWith('.css') ? [full] : [];
      });
    const offenders = [...files, ...css(srcDir)].flatMap((f) => {
      const src = stripComments(readFileSync(f, 'utf8'));
      return retired.filter((c) => src.includes(c)).map((c) => `${rel(f)}: ${c}`);
    });
    expect(offenders).toEqual([]);
  });

  it('a binder link that names no binder says so instead of redirecting', () => {
    const src = stripComments(readFileSync(join(srcDir, 'pages/BinderPage.tsx'), 'utf8'));
    expect(src).toMatch(/<NotFoundState[\s\S]*?title="Binder not found"/);
  });
});
