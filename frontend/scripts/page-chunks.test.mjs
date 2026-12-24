import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HUB_PAGES, LOADER_AWAITS, PAGE_WRAPPERS, pageChunks } from './page-chunks.mjs';

/** Page module → the functions App.tsx wraps around its `import()`. */
function loaderWrappers() {
  const app = readFileSync('src/App.tsx', 'utf8');
  return Object.fromEntries(
    Object.values(HUB_PAGES).map((module) => {
      const at = app.indexOf(`import('./${module.replace('.tsx', '')}')`);
      expect(at, `${module} has no loader in App.tsx`).toBeGreaterThan(-1);
      const before = app.slice(app.lastIndexOf('lazyPage(', at) + 'lazyPage('.length, at);
      return [module, [...before.matchAll(/(\w+)\(/g)].map((m) => m[1])];
    })
  );
}

const chunk = (
  fileName,
  { imports = [], dynamicImports = [], modules = [], css = [], entry } = {}
) => ({
  type: 'chunk',
  fileName,
  imports,
  dynamicImports,
  isEntry: !!entry,
  moduleIds: modules,
  viteMetadata: { importedCss: new Set(css) },
});

describe('page-chunks', () => {
  it('names only page modules that exist', () => {
    for (const module of Object.values(HUB_PAGES)) {
      expect(existsSync(`src/${module}`), module).toBe(true);
    }
  });

  it('lists every chunk a page loader awaits', () => {
    for (const [module, wrappers] of Object.entries(loaderWrappers())) {
      expect(wrappers, module).toEqual(PAGE_WRAPPERS[module] ?? []);
      for (const wrapper of wrappers) expect(LOADER_AWAITS[wrapper], wrapper).toBeDefined();
    }
    // Each wrapper's file still imports what is listed for it, and only that.
    const source = readFileSync('src/lib/deck/pdh-rarity.ts', 'utf8');
    expect([...source.matchAll(/import\('([^']+)'\)/g)].map((m) => m[1])).toEqual([
      './pdh-rarity.json',
    ]);
  });

  it('lists what a page adds to the boot bundle, and nothing it loads on demand', () => {
    const chunks = [
      chunk('index.js', { entry: true, imports: ['react.js'], css: ['index.css'] }),
      chunk('react.js'),
      chunk('shared.js', { css: ['shared.css'] }),
      chunk('scanner.js'),
      chunk('pdh.js', { modules: ['/app/src/lib/deck/pdh-rarity.json'] }),
      // Every hub path resolves to this one chunk.
      chunk('page.js', {
        imports: ['react.js', 'shared.js'],
        dynamicImports: ['scanner.js'],
        modules: Object.values(HUB_PAGES).map((m) => `C:\\app\\src\\${m.replaceAll('/', '\\')}`),
        css: ['page.css'],
      }),
    ];
    const pages = pageChunks(Object.fromEntries(chunks.map((c) => [c.fileName, c])));
    expect(Object.keys(pages)).toEqual(Object.keys(HUB_PAGES));
    const page = ['/page.css', '/page.js', '/shared.css', '/shared.js'];
    expect(pages['/play'].sort()).toEqual(page);
    expect(pages['/decks'].sort()).toEqual([...page, '/pdh.js'].sort());
  });

  it('fails the build when a page moves', () => {
    expect(() => pageChunks({})).toThrow(/no chunk holds/);
  });
});
