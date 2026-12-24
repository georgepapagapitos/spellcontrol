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

/** Not the app a person uses: the style catalog's sample data and fixtures. */
const SKIP = /(^|\/)(test|test-fixtures|__fixtures__)\/|^pages\/catalog\/|\.test|\.d\.ts$/;

/**
 * Owned by another task when this guard landed; it still prints the dollar
 * figure with the viewer's sign. Delete the entry with the fix, never add one.
 */
const KNOWN = new Set(['components/collection/CardEditDialog.tsx']);

/** Strings for a developer's console, not for a person. */
const LOG_CALL = /^(logger|console)\.\w+$/;

const SIGN = /[$€]\s?\d|[$€]$/;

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

/** True when `node` sits in an argument of a `formatMoney` call. */
function handedToFormatter(node: ts.Node, sf: ts.SourceFile): boolean {
  for (let n: ts.Node = node; n.parent; n = n.parent) {
    if (ts.isCallExpression(n.parent)) {
      return /^formatMoney(Tally)?$/.test(n.parent.expression.getText(sf));
    }
  }
  return false;
}

export function currencyViolations(file: string, source: string): string[] {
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
      ts.isPropertyAssignment(node) &&
      node.name.getText(sf) === 'currency' &&
      // `row.currency ?? 'USD'` reads the row's own currency, so it passes.
      /^'(USD|EUR)'$/.test(node.initializer.getText(sf)) &&
      handedToFormatter(node, sf)
    ) {
      flag(node, 'PINNED');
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
    const found = walk(SRC).flatMap((full) => {
      const file = path.relative(SRC, full).split(path.sep).join('/');
      if (SKIP.test(file) || KNOWN.has(file)) return [];
      return currencyViolations(file, readFileSync(full, 'utf8'));
    });
    expect(found).toEqual([]);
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
    expect(rules("const sym = currency === 'EUR' ? '€' : '$';")).toEqual([]);
    expect(rules("// usd: server figure\nformatMoney(n, { currency: 'USD' });")).toEqual([]);
    expect(rules("name.replace(/a$/, '$1'); logger.debug(`$${n}`);")).toEqual([]);
  });
});
