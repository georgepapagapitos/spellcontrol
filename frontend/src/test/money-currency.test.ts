/**
 * E1225: the amount and its sign must come from the same currency. Collection
 * rows showed euro figures with a dollar sign, and the printing picker showed
 * the dollar figure with a euro sign.
 *
 * `formatMoney` with no `currency` prints the viewer's sign, so the amount given
 * to it must be in the viewer's currency. This fails on the ways that goes
 * wrong in source:
 *
 *   PINNED  — a formatter handed `currency: 'USD'` or `'EUR'`
 *   SIGN    — a `$` or `€` typed into a string or JSX next to an amount
 *   DOLLARS — reading Scryfall's `usd` fields in a file that formats money
 *
 * An amount that really is in one currency says so: `// usd: <why>` (or `eur:`)
 * on the line or the line above.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..');
const PACKAGES = path.resolve(SRC, '../../packages');
/** The app, and the shared packages whose strings it shows. */
const ROOTS: [string, string][] = [
  ['', SRC],
  ...readdirSync(PACKAGES).map((name): [string, string] => [
    `packages/${name}/`,
    path.join(PACKAGES, name, 'src'),
  ]),
];

/** Not the app a person uses: the style catalog's sample data and fixtures. */
const SKIP = /(^|\/)(test|test-fixtures|__fixtures__)\/|^pages\/catalog\/|\.test|\.d\.ts$/;

/** Strings for a developer's console, not for a person. */
const LOG_CALL = /^(logger|console)\.\w+$/;

const SIGN = /[$€]\s*\d|[$€]\s*$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** `currency === 'EUR' ? '€' : '$'`: the sign follows the currency. */
function picksSignByCurrency(node: ts.Node, sf: ts.SourceFile): boolean {
  return ts.isConditionalExpression(node.parent) && /'EUR'/.test(node.parent.condition.getText(sf));
}

/** True when `node` sits in an argument of a money formatter. */
function handedToFormatter(node: ts.Node, sf: ts.SourceFile): boolean {
  for (let n: ts.Node = node; n.parent; n = n.parent) {
    const call = n.parent;
    if (ts.isCallExpression(call) || ts.isNewExpression(call)) {
      return /^(formatMoney(Tally)?|Intl\.NumberFormat)$/.test(call.expression.getText(sf));
    }
  }
  return false;
}

/** Names of constants that are only ever one currency: `const EUR = 'EUR'`. */
export function currencyConstants(sources: string[]): Set<string> {
  const found = new Set<string>();
  const DECLARED = /\bconst (\w+)(?::[^=\n]+)? = '(?:USD|EUR)'(?: as const)?;/g;
  for (const source of sources) for (const m of source.matchAll(DECLARED)) found.add(m[1]);
  return found;
}

export function currencyViolations(
  file: string,
  source: string,
  constants: Set<string> = currencyConstants([source])
): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const lines = source.split('\n');
  const formats = /\bformatMoney(Tally)?\(/.test(source);
  const found: string[] = [];

  const flag = (node: ts.Node, rule: string) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
    if (/\b(usd|eur):/.test(`${lines[line - 1] ?? ''}\n${lines[line]}`)) return;
    found.push(`${file}:${line + 1} ${rule}: ${lines[line].trim()}`);
  };

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      if (LOG_CALL.test(node.expression.getText(sf))) return;
      // A replacement string uses `$` for its own purposes.
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'replace'
      ) {
        visit(node.expression);
        return;
      }
    }
    // A regular expression, not an amount.
    if (ts.isNewExpression(node) && node.expression.getText(sf) === 'RegExp') return;
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      node.name.getText(sf) === 'currency'
    ) {
      // `row.currency ?? 'USD'` reads the row's own currency, so it passes.
      const value = ts.isPropertyAssignment(node) ? node.initializer : node.name;
      const pinned = /^'(USD|EUR)'$/.test(value.getText(sf)) || constants.has(value.getText(sf));
      if (pinned && handedToFormatter(node, sf)) flag(node, 'PINNED');
    }
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      SIGN.test(node.text) &&
      !picksSignByCurrency(node, sf)
    ) {
      flag(node, 'SIGN');
    }
    if (ts.isJsxText(node) && SIGN.test(node.text.trim())) flag(node, 'SIGN');
    if (
      file.endsWith('.tsx') &&
      formats &&
      ts.isPropertyAccessExpression(node) &&
      /^usd(_foil|_etched)?$/.test(node.name.text) &&
      /prices|\bp\b/.test(node.expression.getText(sf))
    ) {
      flag(node, 'DOLLARS');
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe('money keeps its currency', () => {
  it('has no pinned or typed currency without a reason', () => {
    const files = ROOTS.flatMap(([prefix, root]) =>
      walk(root).map((full) => ({
        file: prefix + path.relative(root, full).split(path.sep).join('/'),
        source: readFileSync(full, 'utf8'),
      }))
    ).filter(({ file }) => !SKIP.test(file));
    const constants = currencyConstants(files.map((f) => f.source));
    expect(files.some((f) => f.file.startsWith('packages/binder-routing/'))).toBe(true);
    expect(files.flatMap((f) => currencyViolations(f.file, f.source, constants))).toEqual([]);
  });

  it('catches each way the two came apart', () => {
    const rules = (source: string) =>
      currencyViolations('x.tsx', source).map((v) => v.split(' ')[1].replace(':', ''));
    expect(rules("formatMoney(card.purchasePrice, { currency: 'USD' });")).toEqual(['PINNED']);
    expect(rules('const a = `$${row.price}`;')).toEqual(['SIGN']);
    expect(rules("const p = { label: 'Under $1' };")).toEqual(['SIGN']);
    expect(rules('const a = <Field prefix="€" />;')).toEqual(['SIGN']);
    expect(rules('formatMoney(Number(card.prices.usd));')).toEqual(['DOLLARS']);
    expect(rules("formatMoney(n, { currency: row.currency ?? 'USD' });")).toEqual([]);
    expect(rules('const a = `€ ${n}`;')).toEqual(['SIGN']);
    expect(
      rules("new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });")
    ).toEqual(['PINNED']);
    expect(rules("const HOUSE = 'USD';\nformatMoney(n, { currency: HOUSE });")).toEqual(['PINNED']);
    expect(rules("const currency = 'EUR' as const;\nformatMoney(n, { currency });")).toEqual([
      'PINNED',
    ]);
    expect(rules("const sym = currency === 'EUR' ? '€' : '$';")).toEqual([]);
    expect(rules("// usd: server figure\nformatMoney(n, { currency: 'USD' });")).toEqual([]);
    expect(rules("name.replace(/a$/, '$1'); logger.debug(`$${n}`);")).toEqual([]);
  });
});
