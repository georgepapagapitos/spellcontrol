// Guard for the build's one exception list (scripts/ineffective-dynamic-import.mjs,
// E1140). The build fails on a module that is imported both statically and with
// import(), except the few that are lazy to keep the import graph free of
// cycles. This pins that list, and fails when an entry stops earning its place.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { SRC, sourceFiles, valueImports, resolveSpec } from './test/import-graph';
import {
  ALLOWED_INEFFECTIVE_IMPORTS,
  isAllowedIneffectiveImport,
} from '../scripts/ineffective-dynamic-import.mjs';

const rel = (file: string) => relative(SRC, file).split(sep).join('/');
const graph = new Map(sourceFiles(SRC).map((f) => [rel(f), valueImports(f).map(rel)]));

/** Whether `from` reaches `to` through static value imports. */
function reaches(from: string, to: string, seen = new Set<string>()): boolean {
  return (graph.get(from) ?? []).some((next) => {
    if (next === to) return true;
    if (seen.has(next)) return false;
    seen.add(next);
    return reaches(next, to, seen);
  });
}

function dynamicImports(file: string): string[] {
  const source = readFileSync(join(SRC, file), 'utf8');
  return [...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].flatMap((m) => {
    const target = resolveSpec(join(SRC, file), m[1]);
    return target ? [rel(target)] : [];
  });
}

describe('allowed ineffective dynamic imports', () => {
  it('names exactly these modules', () => {
    expect(Object.keys(ALLOWED_INEFFECTIVE_IMPORTS).sort()).toEqual([
      'lib/sync/index.ts',
      'store/collection.ts',
      'store/play.ts',
    ]);
  });

  const edges = Object.entries(ALLOWED_INEFFECTIVE_IMPORTS).flatMap(([target, importers]) =>
    importers.map((importer) => ({ target, importer }))
  );

  it.each(edges)('$importer still needs to load $target lazily', ({ target, importer }) => {
    // Still an import() there, and not also a static import.
    expect(dynamicImports(importer)).toContain(target);
    expect(graph.get(importer)).not.toContain(target);
    // A static import would close a cycle.
    expect(reaches(target, importer)).toBe(true);
  });

  it.each(Object.keys(ALLOWED_INEFFECTIVE_IMPORTS))(
    '%s is also imported statically, so the build still reports it',
    (target) => {
      expect([...graph.values()].some((imports) => imports.includes(target))).toBe(true);
    }
  );

  it('lets the build pass only those modules', () => {
    const message = (file: string) => `${file} is dynamically imported by src/App.tsx but also`;
    expect(isAllowedIneffectiveImport(message('src/lib/sync/index.ts'))).toBe(true);
    expect(isAllowedIneffectiveImport(message('src\\store\\play.ts'))).toBe(true);
    expect(isAllowedIneffectiveImport(message('src/store/decks.ts'))).toBe(false);
    // Named as an importer, not as the module reported.
    expect(
      isAllowedIneffectiveImport(
        'src/store/cube.ts is dynamically imported by src/lib/sync/index.ts but also'
      )
    ).toBe(false);
  });
});
