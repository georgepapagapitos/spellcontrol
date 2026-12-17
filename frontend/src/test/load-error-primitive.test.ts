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
//
// Known gaps, so nobody reads a green run as more than it is. The structural
// checks see a literal "Retry" label and literal "Couldn't load" text. A
// message held in a variable and rendered as `{error}` with no button at all
// is invisible to them (four such loads survived round 2), so a third check
// reads the fallback instead: a `userMessage(err, "Couldn't load …")` or
// `setError("Couldn't load …")` in a file that never renders LoadError. A
// fallback built elsewhere and passed in, or a hand-built "Reload" or "Try
// again" button, still gets past all three.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutTryAgain } from '@/components/shared/load-error-copy';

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
    'components/scanner/ScannerError.tsx': { count: 1, why: 'device: starting the camera' },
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

  // A failed-load fallback in a file with no LoadError: the message is a
  // variable, so the bare-text check above cannot see it rendered.
  const FALLBACK_OK: Record<string, string> = {
    'components/play/OnlineGameView.tsx':
      'the horde failure goes to HordeHalf, which renders LoadError; "reach the table" is a hold request, an action',
    'components/import/ProductSearchPanel.tsx': 'partial result (see OWN_RETRY)',
    'components/deck/IdeaSearchBox.tsx': 'action: picking a suggestion',
    'pages/BindersIndexPage.tsx': 'action: loading the samples the user asked for',
  };
  const LOAD_FALLBACK =
    /(?:userMessage|readError)\([^,()]+,\s*[`'"]Couldn['’]t (?:load|reach|check)|set\w*Error\(\s*[`'"]Couldn['’]t (?:load|reach|check)/;
  const RENDERS_STRIP = /<(?:LoadError|AccountLoadError|CubeErrorBlock|ErrorView)\b/;

  it('a failed-load fallback reaches LoadError', () => {
    const offenders = tsx
      .filter((f) => !(rel(f) in FALLBACK_OK))
      .filter((f) => {
        const src = stripped(f);
        return LOAD_FALLBACK.test(src) && !RENDERS_STRIP.test(src);
      })
      .map(rel);
    expect(offenders, 'render <LoadError message onRetry />').toEqual([]);
  });

  it('every FALLBACK_OK file still has its fallback', () => {
    const stale = Object.keys(FALLBACK_OK).filter(
      (f) => !LOAD_FALLBACK.test(stripped(join(srcDir, f)))
    );
    expect(stale).toEqual([]);
  });

  // The strip has a Retry button, so its message never says to try again.
  const LOAD_TRY_AGAIN =
    /[`'"][^`'"\n]*Couldn['’]t (?:load|reach|check)[^`'"\n]*[Tt]ry again[^`'"\n]*[`'"]/;
  const TRY_AGAIN_OK: Record<string, string> = {
    'components/deck/CardSearchPanel.tsx': 'a toast for a failed add, an action with no Retry',
    'components/deck/CommanderSearch.tsx': 'picking a commander, an action in its own alert',
    'pages/BindersIndexPage.tsx': 'loading the samples, an action in its own banner',
  };

  it('no LoadError host tells the user to try again', () => {
    const offenders = tsx
      .filter((f) => !(rel(f) in TRY_AGAIN_OK))
      .filter((f) => {
        const src = stripped(f);
        return RENDERS_STRIP.test(src) && LOAD_TRY_AGAIN.test(src);
      })
      .map((f) => `${rel(f)}: ${LOAD_TRY_AGAIN.exec(stripped(f))?.[0]}`);
    expect(offenders, 'drop the "try again": the strip has Retry').toEqual([]);
  });

  // The clients whose load messages reach a LoadError host (the strip or a
  // public page's ErrorView). publications-client keeps two checks shown in
  // the share dialog, where no Retry sits beside them.
  const STRIP_CLIENTS = [
    'lib/discover/discover-client.ts',
    'lib/trade/trades-client.ts',
    'lib/social/pods-client.ts',
    'lib/social/friends-client.ts',
    'lib/social/brewers-client.ts',
    'lib/social/activity-client.ts',
    'lib/social/share-client.ts',
    'lib/social/feedback-client.ts',
    'lib/social/profile-client.ts',
    'lib/daily/daily-client.ts',
    'lib/daily/names.ts',
    'lib/play/game-results-client.ts',
    'lib/play/game-nights-api.ts',
    'lib/api/combos.ts',
  ];

  it.each(STRIP_CLIENTS)('%s: load messages do not say to try again', (file) => {
    const src = stripComments(readFileSync(join(srcDir, file), 'utf8'));
    const hits = src.split('\n').filter((l) => LOAD_TRY_AGAIN.test(l));
    expect(hits).toEqual([]);
  });

  // E1166. The shared failure strings (`describeHttpFailure`, the Scryfall and
  // import clients) keep "try again" for the forms and toasts that read them,
  // and LoadError trims it where a Retry sits beside it. Any lib message that
  // ends by saying to try again must be one the trim understands, or it says
  // "Try again" next to the Retry button on whichever LoadError host it
  // reaches. A message the trim leaves alone is listed with its reason.
  const KEEPS_TRY_AGAIN: Record<string, string> = {
    "Couldn't load land picks for this commander. Try again when you're online.":
      'a condition, not a retry: RecheckLandsSheet, its own footer button',
    "This device's saved data couldn't be loaded. Reload to try again.":
      'the local-wipe toast, whose action is Reload',
    "Your browser blocked Google's sign-in window. Allow pop-ups for this site, then try again.":
      'an instruction before retrying, in the import form',
  };

  it('every lib message that ends by saying to try again is one LoadError can trim', () => {
    const literals = walk(join(srcDir, 'lib'), '.ts').flatMap((f) =>
      [...stripComments(readFileSync(f, 'utf8')).matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g)]
        .map((m) => m[2].replace(/\\'/g, "'"))
        .filter((t) => /\btry again\b[^.!?]*\.$/i.test(t))
        .map((t) => ({ file: rel(f), t }))
    );
    expect(literals.length).toBeGreaterThan(20);
    const untrimmed = literals
      .filter(({ t }) => !(t in KEEPS_TRY_AGAIN))
      .filter(({ t }) => /try again/i.test(withoutTryAgain(t)))
      .map(({ file, t }) => `${file}: ${t}`);
    expect(untrimmed, 'phrase it so withoutTryAgain trims it, or list it').toEqual([]);
  });

  // A partial result is a polite status in the same strip (STYLE_GUIDE).
  it.each(['pages/ProxySheetPage.tsx', 'components/collection/CardEditDialog.tsx'])(
    '%s marks its partial failure tone="partial"',
    (file) => {
      expect(stripped(join(srcDir, file))).toMatch(/<LoadError\s[^>]*tone="partial"/);
    }
  );
});
