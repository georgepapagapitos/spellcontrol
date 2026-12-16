import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ErrorBoundary } from '@/components/app-shell/ErrorBoundary';
import { installCubeClaimHeal } from '@/lib/cube/remap-cube-allocations';
// Split from the former styles/global.css — imported in original cascade order
// so the split is a pure file-organization change (no behavior change).
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base-layout.css';
import './styles/import-upload.css';
import './styles/forms-banners.css';
import './styles/binder-hero.css';
import './styles/search-controls.css';
import './styles/stats-breakdown.css';
import './styles/tabs.css';
// binder-grid-slots.css moved out: only BinderView/BinderListView (BinderPage)
// and SharedBinderView (the /s/:token share view) render its classes, so it
// now loads with those chunks instead of every boot (boot CSS split).
import './styles/tooltip-legend.css';
import './styles/feedback-spinner.css';
import './styles/binder-nav.css';
import './styles/modals-dialogs.css';
import './styles/binder-rules-editor.css';
import './styles/footer-card-preview.css';
import './styles/responsive-nav.css';
import './styles/collection.css';
import './styles/auth.css';
import './styles/settings-sync.css';
import './styles/binder-card-management.css';
import './styles/holographic.css';
import './styles/themes.css';
import './styles/typesets.css';
// Split from the former styles/deck-builder.css — imported in original cascade order (byte-identical).
// Page-only families live with the page that renders them (E265): the play
// table's eight sheets in PlayPage, the editor-only / new-deck-only /
// combos-list / import-dialog sheets in those pages, the scanner + admin
// sheet in CardScanner / AdminPage / YouPage. A sheet stays here only while
// a class of it is rendered from the entry chunk or from several hubs —
// `src/styles/css-chunk-ownership.test.ts` is the guard. The entry-graph
// slices of the deck-builder families are their own small sheets below
// (commander-result, popover-menu, deck-row-role, deck-bento,
// load-failure-strip), placed where the parent sheet used to sit so the
// cascade order is unchanged; the rest of each parent loads with the modules
// that render it (E592).
import './styles/deck-builder-page.css';
import './styles/commander-result.css';
// Stays global: deck-builder-responsive.css (below) overrides its
// .deck-builder-options / .deck-builder-field at ≤1024px by ORDER, and a page
// chunk's sheet would load after it and win.
import './styles/deck-builder-settings.css';
import './styles/deck-builder-display.css';
import './styles/popover-menu.css';
import './styles/deck-row-role.css';
import './styles/deck-bento.css';
import './styles/deck-builder-decks-index.css';
import './styles/deck-builder-combos.css';
import './styles/deck-builder-toast.css';
import './styles/deck-builder-responsive.css';
import './styles/deck-builder-skeleton.css';
import './styles/load-failure-strip.css';
// Last on purpose: print rules must win over everything else in print media
// regardless of specificity elsewhere in the cascade (see the file header).
import './styles/print.css';
import { bootstrapTheme } from './store/theme';
import { bootstrapTypeSet } from './store/typeset';
import { loadTaggerData } from './deck-builder/services/tagger/client';
import { loadCardSimilar } from './deck-builder/services/deckBuilder/cardSimilar';
import { registerPwa } from '@/lib/util/register-pwa';
import { initKeyboardLayer } from '@/lib/util/keyboard';
import { installErrorReporting, startVitals } from '@/lib/util/analytics';
import { hasEverVisited } from '@/lib/home/first-run';
import { installOwnerGuard } from '@/lib/sync/owner-header';
import { installPageContainer } from '@/lib/util/page-container';
import { installStripFocusScroll } from '@/lib/util/strip-focus';

// First, so an exception anywhere in the boot below is counted too.
installErrorReporting();
startVitals();
// Before any request: every /api call names the account this tab acts for (E1126).
installOwnerGuard();
bootstrapTheme();
bootstrapTypeSet();
// Before the first render, so a large-text layout never flashes in late.
installPageContainer();
initKeyboardLayer();
// A keyboard-focused item a scroll strip only half shows scrolls into view,
// ring and all, in every strip (E1164).
installStripFocusScroll();
// Warm the two deck-builder corpora — the tagger role index and the EDHREC
// substitute index — so the first deck build / Coach pass has them in hand.
// Together they are ~500 KB gzipped, so they are NOT part of the boot: a
// first-time visitor reading the landing page never pays for them (every
// consumer loads on demand anyway — useTaggerReady, dataAcquisition), and a
// returning user fetches them only after the app's own assets have loaded.
// Both loaders cache and dedupe, so calling them again later is free.
if (hasEverVisited()) {
  const warm = () => {
    void loadTaggerData();
    void loadCardSimilar();
  };
  if (document.readyState === 'complete') warm();
  else window.addEventListener('load', warm, { once: true });
}
// Register the service worker for installable / offline-capable behavior.
// No-op in dev (devOptions.enabled = false in vite.config.ts).
void registerPwa();

// Mana + keyrune glyph CSS, off the critical path. Between them they were
// 13.7 KB gzipped of the render-blocking payload — the two largest stylesheets
// in it, larger than any of the app's own — and they define a class for every
// mana symbol and every set symbol ever printed. The first paint shows the
// shell, the nav and the hero; not one card symbol. They travel together with
// our @font-face overrides (see styles/icon-fonts-async.ts) because those only
// win by coming later in the cascade.
//
// `icons-pending` reserves each glyph's square until the sheet lands, so the
// symbols do not all pop from zero width at once and shove the text beside
// them (styles/base-layout.css).
const docEl = document.documentElement;
docEl.classList.add('icons-pending');
void import('./styles/icon-fonts-async').finally(() => docEl.classList.remove('icons-pending'));

// One copy is claimed once across decks and physical cubes: release a cube
// claim a sync or an undo brought in on a copy a deck holds (E542).
installCubeClaimHeal();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </React.StrictMode>
);
