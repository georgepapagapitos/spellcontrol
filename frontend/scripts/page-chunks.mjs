// Writes `page-chunks.json`: for each listed path, the hashed files its page
// needs on top of the boot bundle. The app fetches them ahead of a tap, or ahead
// of a launch's session check (src/lib/util/page-preload.ts).
//
// Only STATIC imports are followed. What a page loads on demand (the scanner,
// the deck-builder corpora, dialogs) stays on demand.

/** Hub path → the page module behind it (App.tsx). */
export const HUB_PAGES = {
  '/home': 'pages/HomePage.tsx',
  '/collection': 'pages/CollectionPage.tsx',
  '/collection/binders': 'pages/BindersIndexPage.tsx',
  '/collection/lists': 'pages/ListsPage.tsx',
  '/collection/combos': 'pages/CollectionCombosPage.tsx',
  '/collection/sets': 'pages/SetsPage.tsx',
  '/decks': 'pages/DecksIndexPage.tsx',
  '/decks/discover': 'pages/DiscoverDecksPage.tsx',
  '/decks/saved': 'pages/SavedDecksPage.tsx',
  '/decks/cube': 'pages/CubeIndexPage.tsx',
  '/play': 'pages/PlayPage.tsx',
  '/you': 'pages/YouPage.tsx',
  '/friends': 'pages/FriendsPage.tsx',
  '/trades': 'pages/TradesPage.tsx',
  '/pods': 'pages/PodsIndexPage.tsx',
  '/search': 'pages/SearchPage.tsx',
  '/rules': 'pages/RulesPage.tsx',
  '/daily': 'pages/DailyPage.tsx',
};

/** The other pages a signed-in launch can land on. Fetched at launch only, not
 *  on a link's hover or at idle. Every static route a pattern here would match
 *  needs its own entry (page-chunks.test.mjs). */
export const BOOT_PAGES = {
  '/collection/binders/:id': 'pages/BinderPage.tsx',
  '/collection/lists/:id': 'pages/ListsPage.tsx',
  '/collection/sets/:code': 'pages/SetsPage.tsx',
  '/decks/:id': 'pages/DeckEditorPage.tsx',
  '/decks/new': 'pages/DeckNewPage.tsx',
  '/decks/compare': 'pages/DeckComparePage.tsx',
  '/decks/goldfish': 'pages/GoldfishListPage.tsx',
};

/** What a page's loader in App.tsx awaits besides the page itself: a dynamic
 *  import, so the walk below would miss it (the test reads App.tsx). */
export const LOADER_AWAITS = {
  withPdhRarity: 'lib/deck/pdh-rarity.json',
};

/** Page module → the loader wrappers App.tsx puts around it. */
export const PAGE_WRAPPERS = {
  'pages/DecksIndexPage.tsx': ['withPdhRarity'],
  'pages/DeckEditorPage.tsx': ['withPdhRarity'],
  'pages/DeckNewPage.tsx': ['withPdhRarity'],
};

/** @param bundle the output bundle from Rollup's `generateBundle`. */
export function pageChunks(bundle, pages = HUB_PAGES) {
  const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
  const byName = new Map(chunks.map((c) => [c.fileName, c]));

  /** The chunk and everything it imports statically, as file names. */
  const closure = (start, into = new Set()) => {
    if (into.has(start.fileName)) return into;
    into.add(start.fileName);
    for (const name of start.imports) {
      const next = byName.get(name);
      if (next) closure(next, into);
    }
    return into;
  };
  const files = (names) => {
    const out = new Set(names);
    for (const name of names) {
      for (const css of byName.get(name).viteMetadata?.importedCss ?? []) out.add(css);
    }
    return out;
  };

  const boot = files(
    chunks.filter((c) => c.isEntry).reduce((set, c) => closure(c, set), new Set())
  );
  const chunkOf = (module, path) => {
    const chunk = chunks.find((c) =>
      c.moduleIds.some((id) => id.replaceAll('\\', '/').endsWith(`/src/${module}`))
    );
    if (!chunk) throw new Error(`page-chunks: no chunk holds src/${module} (${path})`);
    return chunk;
  };
  return Object.fromEntries(
    Object.entries(pages).map(([path, module]) => {
      const names = closure(chunkOf(module, path));
      for (const wrapper of PAGE_WRAPPERS[module] ?? []) {
        closure(chunkOf(LOADER_AWAITS[wrapper], path), names);
      }
      const own = [...files(names)].filter((f) => !boot.has(f));
      return [path, own.map((f) => `/${f}`)];
    })
  );
}

export function pageChunksPlugin(build) {
  return {
    name: 'page-chunks',
    apply: 'build',
    // After Vite has dropped its CSS-only chunks, so no listed file is missing.
    enforce: 'post',
    generateBundle(_options, bundle) {
      this.emitFile({
        type: 'asset',
        fileName: 'page-chunks.json',
        source: JSON.stringify({
          build,
          pages: pageChunks(bundle),
          boot: pageChunks(bundle, BOOT_PAGES),
        }),
      });
    },
  };
}
