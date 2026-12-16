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
//
// The review of #3354 found about sixty more hand-built "Couldn't … Retry"
// lines that no class name gave away, so the guard also reads structure: a
// button labeled Retry, or a bare "Couldn't load / reach / check" line of
// JSX text, outside LoadError. A failed LOAD of a page or section renders
// LoadError. A failed ACTION (a save, a send, a generate, an import) keeps
// its own Retry by the toast and inline-form rules, and is listed below with
// its reason. A new entry needs the same: say why it is an action, a partial
// result, or a crash, not a load.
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

  // Files that keep a Retry button of their own, and why. The count is the
  // number of Retry labels in the file, so a second one cannot slip in beside
  // an allowed one.
  const OWN_RETRY: Record<string, { count: number; why: string }> = {
    'components/shared/LoadError.tsx': { count: 1, why: 'the primitive itself' },
    'components/app-shell/ErrorBoundary.tsx': {
      count: 3,
      why: 'a render crash or offline boot, not a load: the route and app fallbacks',
    },
    'components/collection/AddToDeckSheet.tsx': { count: 1, why: 'action: adding to a deck' },
    'components/deck/BulkEditDeckDialog.tsx': { count: 1, why: 'action: resolving a pasted list' },
    'components/deck/ImportDeckDialog.tsx': { count: 1, why: 'action: an import draft' },
    'components/import/UploadPanel.tsx': { count: 1, why: 'action: an import' },
    'components/import/ProductSearchPanel.tsx': {
      count: 1,
      why: 'partial result: the product list loaded with some cards missing',
    },
    'components/deck/CoachFeedStrips.tsx': {
      count: 1,
      why: 'partial result: cuts shown without paired replacements',
    },
    'components/deck/CardSearchPanel.tsx': {
      count: 1,
      why: 'partial result: otag filters ignored, the results still show',
    },
    'components/deck/DeckAnalysisSkeleton.tsx': {
      count: 1,
      why: 'partial result: EDHREC missing, bracket and win conditions current',
    },
    'components/deck/DeckIdentityCard.tsx': {
      count: 1,
      why: 'partial result: EDHREC missing for build health only',
    },
    'pages/CollectionCombosPage.tsx': { count: 1, why: 'partial result: some combos loaded' },
    'components/deck/DeckAiReview.tsx': {
      count: 1,
      why: 'action: an AI reading the user asked for',
    },
    'components/deck/DeckAiRefine.tsx': {
      count: 1,
      why: 'action: an AI refine the user asked for',
    },
    'components/deck/FillDeckSheet.tsx': { count: 1, why: 'action: a sheet run, footer button' },
    'components/deck/RecheckLandsSheet.tsx': {
      count: 1,
      why: 'action: a sheet run, footer button',
    },
    'components/trade/TradeReview.tsx': { count: 1, why: 'action: sending a trade' },
    'pages/BracketCheckerPage.tsx': { count: 1, why: 'action: a form submit' },
    'components/scanner/CardScanner.tsx': { count: 1, why: 'device: starting the camera' },
    'pages/ProxySheetPage.tsx': { count: 1, why: 'one image tile, inside the tile' },
    'components/search/CardSearchResults.tsx': {
      count: 1,
      why: 'load more: one button keeps focus across Show more, Loading and Retry',
    },
    'pages/BrowseListPage.tsx': {
      count: 1,
      why: 'load more: one button keeps focus across Load more, Loading and Retry',
    },
    'playtest/components/PlaytestSession.tsx': {
      count: 1,
      why: 'the table failed to deal from a local snapshot, not a fetch',
    },
    'playtest/components/horde/HordeBand.tsx': {
      count: 1,
      why: 'a one-line bar of fixed height in the phone table chrome; HordeHalf shows LoadError',
    },
  };

  const stripped = (f: string) => stripComments(readFileSync(f, 'utf8'));
  const retryLabels = (src: string) =>
    (src.match(/>\s*Retry\s*</g) ?? []).length + (src.match(/(['"])Retry\1/g) ?? []).length;

  it('no surface hand-builds a Retry beside error copy', () => {
    const offenders = tsx.flatMap((f) => {
      const n = retryLabels(stripped(f));
      if (n === 0) return [];
      const allowed = OWN_RETRY[rel(f)];
      return allowed && allowed.count === n ? [] : [`${rel(f)}: ${n} Retry`];
    });
    expect(offenders, 'a failed load renders <LoadError message onRetry />').toEqual([]);
  });

  it('every allowlisted file still has its Retry (prune the entry when it goes)', () => {
    const stale = Object.keys(OWN_RETRY).filter(
      (f) => retryLabels(stripped(join(srcDir, f))) === 0
    );
    expect(stale).toEqual([]);
  });

  // A bare "Couldn't load …" line of JSX text, with or without a button: the
  // shape /search, CubeBuildPage and the rules sheet had. Copy passed to
  // LoadError as `message` is an attribute, so it never matches.
  const BARE_OK: Record<string, string> = {
    'components/deck/CardSearchPanel.tsx': 'partial result: otag filters ignored',
    'components/deck/DeckAnalysisSkeleton.tsx': 'partial result: EDHREC missing',
    'components/deck/DeckIdentityCard.tsx': 'partial result: EDHREC missing',
    'playtest/components/horde/HordeBand.tsx': 'the one-line phone bar (see OWN_RETRY)',
  };

  it('no failed load is bare text', () => {
    const offenders = tsx
      .filter((f) => !(rel(f) in BARE_OK))
      .filter((f) => /(^|>)\s*Couldn(?:'|&apos;)t (?:load|reach|check)\b/m.test(stripped(f)))
      .map(rel);
    expect(offenders, 'render <LoadError message onRetry />').toEqual([]);
  });
});
