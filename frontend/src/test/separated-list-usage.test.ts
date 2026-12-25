// @vitest-environment node
//
// Guard: facts joined by a middle dot go through `SeparatedList`, and a
// bracket label goes through `KeepTogether` (components/shared/SeparatedList,
// STYLE_GUIDE § Voice & copy, "Separators and labels never break apart").
//
// WHY. The 2026-12 phone text audit found the same two breaks on nine
// surfaces. A dot written between JSX children (`{i > 0 && ' · '}`,
// `{' ·\u00A0'}`, `</a> · {n} min`) lets the browser break before or after
// it, so a line ended on "50 decks ·" or the next one opened with
// "· $0.33 in proxies not counted". And "Bracket 5 · Unlimited" interpolated
// into running text tore at its spaces ("Bracket 5 ·" over "Unlimited"), in
// the one sentence written to teach the new tier names.
//
// What this counts, per file:
//   - a separator between JSX children: JSX text that starts or ends with a
//     middle dot, or a string or template child that does (a bare `' · '`,
//     `cond && ' · '`, `` ` ·\u00A0${x}` ``);
//   - a separator built into one rendered string: a template child with a dot
//     between two values (`` `${a} · ${b}` ``), or `parts.join(' · ')`;
//   - a `formatBracketLabel(…)` or `bracketLabel(…)` rendered as a JSX child
//     outside a `<KeepTogether>`.
// A dot inside one fixed string ("Bracket 4 · High-Power") is a label, not a
// separator between facts, and is not counted.
//
// The files below predate the primitive. Their counts may only fall: a new
// separator is written with SeparatedList, never by raising a number here,
// and a file whose count drops must lower its entry (the stale check), so
// the list only shrinks.

import { describe, expect, it } from 'vitest';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { parseTsx, sourceFiles } from './jsx-scan';

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (f: string) => relative(srcDir, f).split(sep).join('/');

/** Whitespace, no-break spaces included. */
const EDGE_DOT = /^[\s\u00A0]*·|·[\s\u00A0]*$/;
/** A dot with a no-break space on each side ('\u00A0·\u00A0') can't sit at a
 *  line's edge: the line has no place to break on either side of it, so the
 *  dot travels with both neighbors (a duration after a game result). */
const FULLY_GLUED = /^\u00A0·\u00A0$/;

function literalText(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    // Only the outer ends matter: a dot that opens or closes the child.
    const tail = node.templateSpans[node.templateSpans.length - 1].literal.text;
    return `${node.head.text}x${tail}`;
  }
  if (ts.isParenthesizedExpression(node)) return literalText(node.expression);
  return null;
}

/** A dot between two values inside one template: `${a} · ${b}`. */
function hasMidTemplateDot(node: ts.Expression): boolean {
  return (
    ts.isTemplateExpression(node) &&
    node.templateSpans.slice(0, -1).some((span) => span.literal.text.includes('·'))
  );
}

/** `parts.join(' · ')`: one string, a dot between every pair. */
function isDotJoin(node: ts.Expression, sf: ts.SourceFile): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  if (node.expression.name.getText(sf) !== 'join') return false;
  const arg = node.arguments[0];
  return !!arg && (literalText(arg) ?? '').includes('·');
}

/** The expressions a child can render: itself, or a branch of `&&` / `?:`. */
function renderedExpressions(node: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(node)) return renderedExpressions(node.expression);
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  )
    return renderedExpressions(node.right);
  if (ts.isConditionalExpression(node))
    return [...renderedExpressions(node.whenTrue), ...renderedExpressions(node.whenFalse)];
  return [node];
}

/** The string a child expression can render: `a && ' · '`, `c ? ' · ' : ''`. */
function renderedLiterals(node: ts.Expression): string[] {
  const own = literalText(node);
  if (own != null) return [own];
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  )
    return renderedLiterals(node.right);
  if (ts.isConditionalExpression(node))
    return [...renderedLiterals(node.whenTrue), ...renderedLiterals(node.whenFalse)];
  if (ts.isParenthesizedExpression(node)) return renderedLiterals(node.expression);
  return [];
}

/**
 * Names in this file that hold a dot-joined string: a const set to one
 * (`const sub = parts.join(' · ')`) and a function that returns one
 * (`function socialLine() { … return parts.join(' · ') }`), followed through
 * other consts and calls until nothing new turns up. Rendering such a name
 * as a JSX child is the same raw separator as writing the join inline: a
 * Discover tile's "123k views · 9.9k copies · 4.3k likes" ended a line on
 * its dot (board E1169), and the inline-only scan never saw it. Within one
 * file only: a helper imported from another module is not followed.
 */
interface DotNames {
  vars: Set<string>;
  fns: Set<string>;
}

/** The return expressions of a function body, not of functions inside it. */
function returnedExpressions(body: ts.Node): ts.Expression[] {
  if (!ts.isBlock(body)) return [body as ts.Expression];
  const out: ts.Expression[] = [];
  const walk = (n: ts.Node) => {
    if (ts.isFunctionLike(n)) return;
    if (ts.isReturnStatement(n) && n.expression) out.push(n.expression);
    ts.forEachChild(n, walk);
  };
  ts.forEachChild(body, walk);
  return out;
}

/** The values an expression can take: both arms of `?:`, `&&`, `||`, `??`. */
function valueArms(node: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(node)) return valueArms(node.expression);
  if (ts.isConditionalExpression(node))
    return [...valueArms(node.whenTrue), ...valueArms(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return valueArms(node.right);
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken)
      return [...valueArms(node.left), ...valueArms(node.right)];
  }
  return [node];
}

function namesDot(e: ts.Expression, names: DotNames): boolean {
  return (
    (ts.isIdentifier(e) && names.vars.has(e.text)) ||
    (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && names.fns.has(e.expression.text))
  );
}

function dotNames(sf: ts.SourceFile): DotNames {
  const names: DotNames = { vars: new Set(), fns: new Set() };
  const holdsDot = (e: ts.Expression) =>
    valueArms(e).some((x) => hasMidTemplateDot(x) || isDotJoin(x, sf) || namesDot(x, names));
  const returnsDot = (body: ts.Node) => returnedExpressions(body).some(holdsDot);
  for (let grew = true; grew;) {
    grew = false;
    const add = (set: Set<string>, name: string) => {
      if (!set.has(name)) {
        set.add(name);
        grew = true;
      }
    };
    const visit = (n: ts.Node) => {
      if (ts.isFunctionDeclaration(n) && n.name && n.body && returnsDot(n.body))
        add(names.fns, n.name.text);
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        const init = n.initializer;
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
          if (returnsDot(init.body)) add(names.fns, n.name.text);
        } else if (holdsDot(init)) add(names.vars, n.name.text);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return names;
}

const isJsxChildContainer = (node: ts.Node): node is ts.JsxExpression =>
  ts.isJsxExpression(node) && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent));

function insideKeepTogether(node: ts.Node, sf: ts.SourceFile): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === 'KeepTogether') return true;
  }
  return false;
}

/** A dot between JSX children. One inside a KeepTogether is held whole on
 *  purpose ("Bracket <strong>4</strong> · High-Power") and is not counted. */
function isSeparator(node: ts.Node, sf: ts.SourceFile, names: DotNames): boolean {
  if (insideKeepTogether(node, sf)) return false;
  if (ts.isJsxText(node)) return !node.containsOnlyTriviaWhiteSpaces && EDGE_DOT.test(node.text);
  if (isJsxChildContainer(node) && node.expression) {
    if (
      renderedLiterals(node.expression).some(
        (t) => t.includes('·') && EDGE_DOT.test(t) && !FULLY_GLUED.test(t)
      )
    )
      return true;
    return renderedExpressions(node.expression).some(
      (e) => hasMidTemplateDot(e) || isDotJoin(e, sf) || namesDot(e, names)
    );
  }
  return false;
}

const BRACKET_LABEL_CALLS = new Set(['formatBracketLabel', 'bracketLabel']);

/** A bracket label rendered as running text outside a KeepTogether. */
function isLooseBracketLabel(node: ts.Node, sf: ts.SourceFile): boolean {
  if (!ts.isCallExpression(node) || !BRACKET_LABEL_CALLS.has(node.expression.getText(sf)))
    return false;
  if (insideKeepTogether(node, sf)) return false;
  // In a JSX child, directly or inside a template there; not in an attribute
  // (an option label, an aria-label) or in plain code.
  for (let n: ts.Node = node.parent; !ts.isSourceFile(n); n = n.parent) {
    if (ts.isJsxAttribute(n)) return false;
    if (isJsxChildContainer(n)) return true;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isBlock(n)) return false;
  }
  return false;
}

function scan(sf: ts.SourceFile) {
  let separators = 0;
  let bracketLabels = 0;
  const names = dotNames(sf);
  const visit = (node: ts.Node) => {
    if (isSeparator(node, sf, names)) separators++;
    if (isLooseBracketLabel(node, sf)) bracketLabels++;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { separators, bracketLabels };
}

/** Raw separators between JSX children that predate SeparatedList. Only falls. */
const SEPARATOR_BASELINE: Record<string, number> = {
  'components/account/ConflictPanel.tsx': 2,
  'components/admin/AdminPanel.tsx': 3,
  'components/app-shell/CommandPalette.tsx': 2,
  'components/app-shell/Footer.tsx': 4,
  'components/binder/BinderDriftBanner.tsx': 1,
  'components/binder/BinderEditor.tsx': 3,
  'components/binder/BinderEditorPreview.tsx': 1,
  'components/binder/BinderEditorPreviewStrip.tsx': 1,
  'components/binder/BinderListView.tsx': 1,
  'components/binder/BinderPagePreview.tsx': 2,
  'components/binder/BinderView.tsx': 1,
  'components/binder/PlanShelfModal.tsx': 4,
  'components/binder/UncategorizedSheet.tsx': 1,
  'components/browse/EdhrecSource.tsx': 1,
  'components/card/CardPreview.tsx': 2,
  'components/card/PrintingPicker.tsx': 2,
  'components/card/RulesText.tsx': 1,
  'components/collection/CollectionExportDialog.tsx': 1,
  'components/collection/ValueTrend.tsx': 3,
  'components/daily/DailyResultPanel.tsx': 1,
  'components/deck/AskYourOwn.tsx': 1,
  'components/deck/BuildReportPanel.tsx': 1,
  'components/deck/BuyListDialog.tsx': 1,
  'components/deck/CardGroupSheet.tsx': 1,
  'components/deck/ComboCollectionAside.tsx': 2,
  'components/deck/CommanderPopularityStat.tsx': 1,
  'components/deck/CommanderSearch.tsx': 2,
  'components/deck/CutsBuys.tsx': 1,
  'components/deck/DeckAnalysisPanel.tsx': 1,
  'components/deck/DeckAnalysisView.tsx': 1,
  'components/deck/DeckCardInspector.tsx': 1,
  'components/deck/DeckCardPreviewMeta.tsx': 1,
  'components/deck/DeckCastability.tsx': 1,
  'components/deck/DeckCurvePhases.tsx': 1,
  'components/deck/DeckCustomizer.tsx': 1,
  'components/deck/DeckPrintingSubRows.tsx': 1,
  'components/deck/DeckTestHandPanel.tsx': 1,
  'components/deck/DeckTokensSheet.tsx': 1,
  'components/deck/SharedCopiesSheet.tsx': 1,
  'components/deck/TableRecordPanel.tsx': 5,
  'components/deck/UpgradePlanSheet.tsx': 1,
  'components/deck/card-search-syntax-tip.tsx': 4,
  'components/import/AddCardInspector.tsx': 1,
  'components/import/ImportHistorySheet.tsx': 3,
  'components/import/ImportRoutingSummary.tsx': 1,
  'components/import/ProductSearchPanel.tsx': 4,
  'components/import/UploadPanel.tsx': 6,
  'components/play/GameBoard.tsx': 1,
  'components/play/GameHistory.tsx': 1,
  'components/play/GameResultEditDialog.tsx': 1,
  'components/play/H2HSummary.tsx': 3,
  'components/play/OnlineGameView.tsx': 2,
  'components/play/RoomBrowser.tsx': 1,
  'components/play/TableProfiles.tsx': 1,
  'components/play/TonightTrades.tsx': 1,
  'components/play/YearRecap.tsx': 2,
  'components/play/horde/HordeAttackBanner.tsx': 1,
  'components/play/horde/HordeResumeBanner.tsx': 2,
  'components/play/horde/HordeRevealSheet.tsx': 1,
  'components/play/horde/HordeTable.tsx': 3,
  'components/rules/WalkthroughStage.tsx': 1,
  'components/scanner/CardScanner.tsx': 1,
  'components/scanner/ScannerEditSheet.tsx': 1,
  'components/scanner/ScannerQueueSheet.tsx': 2,
  'components/search/FilterFieldEditor.tsx': 1,
  'components/search/SetFilterPicker.tsx': 1,
  'components/share/CollectionBrowser.tsx': 2,
  'components/share/DeckFeedbackView.tsx': 2,
  'components/share/ShareDialog.tsx': 2,
  'components/share/SharedBinderView.tsx': 1,
  'components/share/SharedCubeView.tsx': 1,
  'components/share/SharedGameSummaryView.tsx': 1,
  'components/share/SharedListView.tsx': 1,
  'components/social/PodRule0Notes.tsx': 1,
  'components/trade/FriendOwnersPanel.tsx': 1,
  'components/trade/PrintingChoices.tsx': 1,
  'components/trade/RadarCardTile.tsx': 1,
  'components/trade/TradeIncomingReview.tsx': 2,
  'components/trade/TradeReview.tsx': 1,
  'components/trade/TradeTray.tsx': 2,
  'deck-builder/components/brew/BrewRunningDeck.tsx': 1,
  'deck-builder/components/brew/BrewSlotPanel.tsx': 1,
  'pages/AdminPage.tsx': 5,
  'pages/CollectionCombosPage.tsx': 2,
  'pages/DeckGeneratePage.tsx': 2,
  'pages/DecksIndexPage.tsx': 1,
  'pages/ListsPage.tsx': 2,
  'pages/PlayPage.tsx': 2,
  'pages/PodsIndexPage.tsx': 1,
  'pages/ProxySheetPage.tsx': 2,
  'pages/cube/CubeBuildPage.tsx': 3,
  'pages/cube/CubeHealthPanel.tsx': 1,
  'pages/cube/CubePullList.tsx': 2,
  'pages/cube/CubeResult.tsx': 4,
  'pages/cube/CubeShoppingList.tsx': 3,
  'pages/cube/ImportCube.tsx': 1,
  'pages/cube/shared.tsx': 1,
  'playtest/components/CardInfoDialog.tsx': 1,
  'playtest/components/OpeningHandSheet.tsx': 2,
  'playtest/components/OpponentBoardModal.tsx': 2,
  'playtest/components/OpponentRail.tsx': 2,
  'playtest/components/ZoneViewerModal.tsx': 1,
  'playtest/components/horde/HordeBand.tsx': 1,
  'playtest/components/horde/HordeHalf.tsx': 2,
};

const files = sourceFiles(srcDir).filter(
  (f) => !rel(f).startsWith('test/') && rel(f) !== 'components/shared/SeparatedList.tsx'
);
const results = files.map((f) => ({ file: rel(f), ...scan(parseTsx(f)) }));

describe('separators and bracket labels never break apart', () => {
  it('no new separator is written between JSX children', () => {
    const over = results
      .filter((r) => r.separators > (SEPARATOR_BASELINE[r.file] ?? 0))
      .map((r) => `${r.file}: ${r.separators} (allowed ${SEPARATOR_BASELINE[r.file] ?? 0})`);
    expect(over, 'Join the facts with <SeparatedList> instead').toEqual([]);
  });

  it('the baseline only shrinks', () => {
    const counts = new Map(results.map((r) => [r.file, r.separators]));
    const stale = Object.entries(SEPARATOR_BASELINE)
      .filter(([file, n]) => (counts.get(file) ?? 0) < n)
      .map(([file, n]) => `${file}: ${counts.get(file) ?? 0} now, listed ${n}`);
    expect(stale, 'Lower (or drop) these entries').toEqual([]);
  });

  it('a bracket label in running text is a KeepTogether', () => {
    const offenders = results.filter((r) => r.bracketLabels > 0).map((r) => r.file);
    expect(offenders, 'Wrap {formatBracketLabel(n)} / {bracketLabel(n)} in <KeepTogether>').toEqual(
      []
    );
  });

  it('the scan sees what it guards', () => {
    // A guard that matches nothing passes forever. These shapes are the ones
    // the audit found; each must count.
    const probe = (code: string) => {
      const sf = ts.createSourceFile(
        'p.tsx',
        code,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
      );
      const { separators, bracketLabels } = scan(sf);
      return separators + bracketLabels;
    };
    expect(probe(`<p>{items.map((s, i) => <span>{i > 0 && ' · '}{s}</span>)}</p>`)).toBe(1);
    expect(probe(`<p>{a}{' ·\\u00A0'}{b}</p>`)).toBe(1);
    expect(probe('<p>{a}{` ·\\u00A0${b}`}</p>')).toBe(1);
    expect(probe(`<p><b>{n}</b> · {money} to buy</p>`)).toBe(1);
    expect(probe(`<p>{cond ? ' ·\\u00A0' : ''}</p>`)).toBe(1);
    expect(probe(`<p>{'Bracket 4 · High-Power'}</p>`)).toBe(0);
    expect(probe('<p>{`${a} · ${b}`}</p>')).toBe(1);
    expect(probe('<p>{open && `${a} · ${b} cards`}</p>')).toBe(1);
    expect(probe(`<p>{parts.join(' · ')}</p>`)).toBe(1);
    expect(probe(`<p>{a}<span aria-hidden="true">{'\\u00A0·\\u00A0'}</span>{b}</p>`)).toBe(0);
    expect(probe(`<p>{parts.join(', ')}</p>`)).toBe(0);
    expect(probe('<p title={`${a} · ${b}`}>x</p>')).toBe(0);
    expect(probe(`<p>Now {bracketLabel(4)} tier.</p>`)).toBe(1);
    expect(probe(`<p>Reads as {formatBracketLabel(5)}.</p>`)).toBe(1);
    expect(probe(`<p>{\`Stays \${formatBracketLabel(3)}\`}</p>`)).toBe(1);
    expect(probe(`<p><KeepTogether>{formatBracketLabel(5)}</KeepTogether></p>`)).toBe(0);
    expect(probe(`<Select options={[{ label: formatBracketLabel(5) }]} />`)).toBe(0);
    expect(probe(`<KeepTogether>Bracket <b>{n}</b> · {label}</KeepTogether>`)).toBe(0);
    // A dot-joined string built away from the JSX and rendered by name
    // (board E1169): through a const, a function, and a const set from it.
    expect(probe(`const sub = parts.join(' · '); <p>{sub}</p>`)).toBe(1);
    expect(
      probe(
        `function line(d) { const p = []; return p.length > 0 ? p.join(' · ') : null; }
         const social = line(deck);
         <p>{social && <span>{social}</span>}</p>`
      )
    ).toBe(1);
    expect(probe('const line = (a, b) => `${a} · ${b}`; <p>{line(x, y)}</p>')).toBe(1);
    expect(probe(`const sub = parts.join(' · '); <p title={sub}>x</p>`)).toBe(0);
    expect(probe(`const sub = parts.join(', '); <p>{sub}</p>`)).toBe(0);
  });
});
