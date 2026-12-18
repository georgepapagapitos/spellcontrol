// Boot payload budget — what a cold visit downloads before the app can paint.
//
// Reads dist/index.html, sums the gzipped size of every `modulepreload`ed
// script (the entry's whole static import graph: the browser fetches all of
// it before the entry runs) and of the render-blocking stylesheet(s), and
// fails when either exceeds its budget. Runs in CI after `npm run build`.
//
// Budgets are set a hair above the measured baseline so growth is a decision,
// not a drift: JS from the 2026-09-09 prod reading (396 KB); CSS from the
// 2026-09-09 page-level split (E265 — the play table, editor-only, new-deck,
// combos-list, import-dialog and scanner/admin sheets moved into their page
// chunks: 99 KB → 76 KB gzipped at gzip -6 of dist). Raising one is fine —
// say why in the commit that raises it. Lowering one when a split lands keeps
// the ratchet honest — which is why CSS came down to 68 on 2026-09-22, when the
// mana-font + keyrune glyph sheets (13.7 KB gzipped between them, the two
// largest items in the payload and neither one ours) moved off the critical
// path into a dynamic import. 80 → 65 measured; 68 leaves the same slim margin
// over the measurement that every other number here does. CSS went 68 → 69 on
// 2026-09-26 for the foil engine rebuild (holographic.css: three layers, ten
// finishes, the seam guard's geometry): main measured 67.41, the rebuild 68.03,
// i.e. +0.6 KB into a 0.59 KB margin. It cannot leave the critical path: the
// foil layers render in the CardPreview chunk, which the entry modulepreloads.
// Its grain textures already moved out to public/foil/*.svg to keep it at that.
// CSS came back down 69 → 67 on 2026-09-28 (T168): the commander finder
// replaced the three-tab picker and its dead boot rules (owned toggle,
// suggestion chips, playstyle grid, the old readiness chip) left
// deck-builder-commander.css and deck-builder-guided.css; its own styles ship
// in the finder's chunk. Measured 65.80.
// CSS went 67 → 64 on 2026-09-28 (T163 E495): the binder rules editor loads on
// its first open (Layout lazy-loads BinderEditor), so BinderEditor.css, the
// chooser, preview column and Pages pictures included, left the boot path.
// Measured 63 with the new chooser styles in.
// CSS went 64 → 62 on 2026-09-28: two more boot-only sheets left main.tsx.
// binder-grid-slots.css (the binder card grid: sections, pages, slots, foil
// ring) now loads with BinderView/BinderListView (BinderPage) and
// SharedBinderView (the /s/:token share view) — the only chunks that render
// it. settings-sync.css split in two: the /settings + /admin page body
// (sections, rows, theme + typeface grid, danger zone) moved to a new
// settings-page.css loaded by YouPage and AdminPage; the header gear link,
// avatar trigger, sync-status pill and mobile-tab-bar dot — app-shell chrome
// that renders on every route — stayed put, along with a few rules that would
// otherwise have shifted per-file counts the layout/tracking ratchet guards
// freeze (.settings-share-kind, .settings-tier-header, .settings-row and its
// ≤520px overrides). .slot-menu (binder-grid-slots.css) moved to
// components/overlays/OverflowMenu.css instead of the binder chunk: CardRowMenu's
// PLACEMENT map names it alongside the row/tile variants, so any chunk that
// can mount CardRowMenu needs it, and OverflowMenu.tsx is already in that
// closure. Measured 61.37.
// CSS went 62 → 61 on 2026-09-29: deck-builder-card-search.css now ships with
// the deck editor (CardSearchPanel, DeckEditorPage) and
// deck-builder-binders-index.css with the binders index, lists and combos
// pages. Their three shared availability-label rules moved to
// deck-builder-card-list.css, which stays global. Measured 59.52; before/after
// shots of every page they style were pixel-identical.
// 2026-10-05: growth since then reached 61.00 and main went red (#2631 was the
// last straw), which also stopped every Fly deploy. The deck and collection
// export dialogs' rules left deck-builder-export.css for
// components/shared/ExportDialog.css, imported by the two dialogs. Measured
// 60.73; the ceiling stays 61.
// CSS went 61 → 60 on 2026-10-09 (E591): five more sheets left main.tsx for the
// modules that render them (deck-builder-deck-extras, -guided and -export,
// deck-builder-binder-slot, social-shared). Measured 59.4 (was 60.8). The rest
// stay global on purpose: each has a class rendered from the entry graph
// (Tabs via AuthPage, Button, OverflowMenu, TrendingRail, CardImageFrame) or is
// overridden by deck-builder-responsive.css by ORDER (deck-builder-page,
// -settings); binder-card-management is rendered by ~60 modules across hubs.
// CSS went 60 → 52 on 2026-10-09 (E592): the sheets E591 left behind were global
// only because a few entry-graph components use one or two of their classes.
// Those classes moved into small boot sheets (deck-bento, commander-result,
// popover-menu, deck-row-role, load-failure-strip) or the component that owns
// them (components/overlays/Tabs.css); the remainder of deck-builder-tabs,
// -analysis, -card-list, -commander and shared.css moved to the modules that
// render it. Each override that lived in deck-builder-responsive.css moved with
// the rule it overrides, so it still follows it. Measured 51.06 (was 59.4).
// CSS went 52 → 48.5 on 2026-12-17 (E1175): main had grown to 51.97, about 30
// bytes under the ceiling. Three blocks no first screen shows left the boot
// sheets for the modules that render them: the rule editor (sort chain, rule
// rows, color picker, filter groups, chip builder) from binder-rules-editor.css
// to rule-editor.css; the Scryfall search results, printing picker and "Add
// from Scryfall" triggers from binder-card-management.css to
// inline-card-search.css; the collection stats panel from stats-breakdown.css
// to collection-stats.css. The two responsive-nav.css phone overrides of those
// rules moved with them. Measured 47.67 (was 51.97). The ceiling is half a KB
// above it on purpose (~850 bytes): room for an ordinary boot-path fix without
// a raise, while anything the size of a new sheet still has to be a decision.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUDGET_KB = { js: 410, css: 48.5 };

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
// Vite emits multi-line <link> tags; a line-based scan misses them.
const html = readFileSync(resolve(dist, 'index.html'), 'utf8').replace(/\s+/g, ' ');

const hrefs = (re) => [...html.matchAll(re)].map((m) => m[1]);
const scripts = new Set([
  ...hrefs(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g),
  ...hrefs(/<script[^>]*type="module"[^>]*src="([^"]+)"/g),
]);
const styles = hrefs(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g);

const gz = (href) => gzipSync(readFileSync(resolve(dist, '.' + href))).length;
const table = (list) =>
  [...list].map((h) => ({ href: h, kb: gz(h) / 1024 })).sort((a, b) => b.kb - a.kb);

const js = table(scripts);
const css = table(styles);
const total = (rows) => rows.reduce((n, r) => n + r.kb, 0);

const report = (label, rows, budget) => {
  const sum = total(rows);
  const ok = sum <= budget;
  console.log(
    `${ok ? 'OK  ' : 'FAIL'} ${label}: ${sum.toFixed(0)} KB gzipped across ${rows.length} files (budget ${budget} KB)`
  );
  for (const r of rows.slice(0, 8))
    console.log(`      ${r.kb.toFixed(1).padStart(6)} KB  ${r.href}`);
  return ok;
};

const jsOk = report('boot JS (module preloads)', js, BUDGET_KB.js);
const cssOk = report('render-blocking CSS', css, BUDGET_KB.css);
if (!jsOk || !cssOk) {
  console.error(
    '\nBoot payload over budget. Either move the growth behind a lazy import / route chunk, ' +
      'or raise BUDGET_KB in frontend/scripts/check-boot-budget.mjs and say why in the commit.'
  );
  process.exit(1);
}
