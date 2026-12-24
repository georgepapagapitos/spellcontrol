import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { bootPageKey } from '../src/lib/util/page-preload';
import { BOOT_PAGES, HUB_PAGES, LOADER_AWAITS, PAGE_WRAPPERS, pageChunks } from './page-chunks.mjs';

const ALL_PAGES = { ...HUB_PAGES, ...BOOT_PAGES };

/** Every route in App.tsx: its full path, and the elements it can render. */
function appRoutes() {
  const app = readFileSync('src/App.tsx', 'utf8');
  const source = ts.createSourceFile(
    'App.tsx',
    app,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const lazy = Object.fromEntries(
    [...app.matchAll(/const (\w+) = lazyPage\([\s\S]*?import\('\.\/([^']+)'\)/g)].map((m) => [
      m[1],
      `${m[2]}.tsx`,
    ])
  );
  const tags = (node, into = []) => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      into.push(node.tagName.getText());
    }
    node.forEachChild((child) => void tags(child, into));
    return into;
  };
  const routes = [];
  const visit = (node, base) => {
    let inside = base;
    const open = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : null;
    if (open?.tagName.getText() === 'Route') {
      const attr = (name) =>
        open.attributes.properties.find((a) => a.name?.getText() === name)?.initializer;
      const path = attr('path')?.text;
      if (path) inside = path.startsWith('/') || path === '*' ? path : `${base}/${path}`;
      const element = attr('element');
      // A route with children is a layout: its index route names the page.
      if (element && ts.isJsxSelfClosingElement(node)) {
        routes.push({ path: inside, modules: tags(element).map((t) => lazy[t]) });
      }
    }
    node.forEachChild((child) => visit(child, inside));
  };
  visit(source, '');
  return routes;
}

/** Page module → the functions App.tsx wraps around its `import()`. */
function loaderWrappers() {
  const app = readFileSync('src/App.tsx', 'utf8');
  return Object.fromEntries(
    Object.values(ALL_PAGES).map((module) => {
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
    for (const module of Object.values(ALL_PAGES)) {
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

  // `/decks/:id` also matches `/decks/new`: a launch there must not fetch the
  // deck editor for nothing.
  it('a launch on a route of the app fetches that page or none', () => {
    const routes = appRoutes();
    const paths = Object.keys(ALL_PAGES);
    expect(routes.map((r) => r.path)).toEqual(
      expect.arrayContaining([
        '/decks/:id',
        '/decks/new',
        '/decks/discover/brewers',
        '/collection/binders/:id',
        '/collection/cube',
      ])
    );
    for (const { path, modules } of routes) {
      if (path === '*' || path === '/') continue;
      const key = bootPageKey(paths, path.replace(/:\w+\??/g, 'x1'));
      if (key) expect(modules, `${path} fetches ${ALL_PAGES[key]}`).toContain(ALL_PAGES[key]);
    }
  });

  it('fails the build when a page moves', () => {
    expect(() => pageChunks({})).toThrow(/no chunk holds/);
  });
});
