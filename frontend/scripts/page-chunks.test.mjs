import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HUB_PAGES, pageChunks } from './page-chunks.mjs';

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

  it('lists what a page adds to the boot bundle, and nothing it loads on demand', () => {
    const chunks = [
      chunk('index.js', { entry: true, imports: ['react.js'], css: ['index.css'] }),
      chunk('react.js'),
      chunk('shared.js', { css: ['shared.css'] }),
      chunk('scanner.js'),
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
    expect(pages['/decks'].sort()).toEqual(['/page.css', '/page.js', '/shared.css', '/shared.js']);
  });

  it('fails the build when a page moves', () => {
    expect(() => pageChunks({})).toThrow(/no chunk holds/);
  });
});
