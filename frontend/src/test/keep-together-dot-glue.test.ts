// Guard: a middle dot inside a label never opens or closes a line.
//
// WHY. "Bracket 5 · Unlimited" in a KeepTogether is one label. It moves to
// the next line whole when it fits there, and wraps inside itself only when
// it is wider than the line (STYLE_GUIDE § Voice & copy, rule 21). Written
// with ordinary spaces, the wrap inside it took the space after the dot and
// left "Bracket 5 ·" over "Unlimited" (PowerHero's verdict at 200% text,
// PR #3357 review). A no-break space before the dot alone does not help: the
// line can still break after it. The label form glues both sides,
// `'\u00A0·\u00A0'`, the same as a short fact after a sentence, so the line
// breaks between words and never at the dot.
//
// SCOPE. JSX text and string literals rendered inside a `KeepTogether`, which
// is how a label is marked in JSX. A dot in JSX text outside one joins facts,
// not label words; those are `SeparatedList`'s job, and
// `separated-list-usage.test.ts` holds that baseline (it only shrinks). The
// existing `meta-separator-wraps-with-next.test.ts` refuses the half-glued
// `\u00A0· ` form, so the two guards together leave only the both-sides
// form for a label. A label built by a function (`formatBracketLabel`)
// returns plain text and is not read here.

import { describe, expect, it } from 'vitest';
import { relative, sep } from 'node:path';
import ts from 'typescript';
import { SRC } from './import-graph';
import { parseTsx, sourceFiles } from './jsx-scan';

/** React's JSX whitespace rule: a line break and the indentation around it
 *  disappear; spaces within a line, or at the edge of a one-line text, stay. */
function renderedJsxText(raw: string): string {
  const lines = raw.split(/\r?\n/);
  if (lines.length === 1) return raw;
  return lines
    .map((line, i) => {
      let s = line;
      if (i > 0) s = s.replace(/^[ \t]+/, '');
      if (i < lines.length - 1) s = s.replace(/[ \t]+$/, '');
      return s;
    })
    .filter((s) => s.length > 0)
    .join(' ');
}

/** An ordinary (breaking) space on either side of a middle dot. */
const LOOSE_DOT = / ·|· /;

function insideKeepTogether(node: ts.Node): boolean {
  for (let p = node.parent; p && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isJsxElement(p) && p.openingElement.tagName.getText() === 'KeepTogether') return true;
  }
  return false;
}

/** Text a KeepTogether renders from source: its JSX text, and string
 *  literals in a `{…}` child (ternary arms included). */
function looseLabelDots(sf: ts.SourceFile): number[] {
  const lines: number[] = [];
  const hit = (n: ts.Node) => lines.push(sf.getLineAndCharacterOfPosition(n.getStart()).line + 1);
  const visit = (n: ts.Node, inExpr: boolean) => {
    if (ts.isJsxText(n)) {
      if (LOOSE_DOT.test(renderedJsxText(n.text)) && insideKeepTogether(n)) hit(n);
    } else if (
      inExpr &&
      (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) &&
      LOOSE_DOT.test(n.text) &&
      insideKeepTogether(n)
    ) {
      hit(n);
    }
    const nextInExpr =
      ts.isJsxExpression(n) && ts.isJsxElement(n.parent)
        ? true
        : ts.isJsxElement(n) || ts.isJsxAttribute(n)
          ? false
          : inExpr;
    ts.forEachChild(n, (c) => visit(c, nextInExpr));
  };
  visit(sf, false);
  return lines;
}

const scan = (code: string) =>
  looseLabelDots(
    ts.createSourceFile('probe.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  ).length;

describe('a middle dot inside a label is glued on both sides', () => {
  it('no KeepTogether in source renders a breaking space beside a dot', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      for (const line of looseLabelDots(parseTsx(file)))
        offenders.push(`${relative(SRC, file).split(sep).join('/')}:${line}`);
    }
    expect(offenders).toEqual([]);
  });

  it('reads the forms a label is written in', () => {
    // PowerHero's verdict as it was: a dot after an element, a space child.
    expect(scan(`<KeepTogether>Bracket <strong>{n}</strong> ·{' '}{label}</KeepTogether>`)).toBe(1);
    expect(scan(`<KeepTogether>Bracket 5 · Unlimited</KeepTogether>`)).toBe(1);
    expect(scan(`<KeepTogether>{'Bracket 5 · Unlimited'}</KeepTogether>`)).toBe(1);
    expect(scan(`<KeepTogether as="strong"><span>{a ? 'x · y' : 'z'}</span></KeepTogether>`)).toBe(
      1
    );
    // A dot that ends a line of source and starts the next fact's line: the
    // line break disappears in JSX, so it is still a breaking space.
    expect(scan(`<KeepTogether>\n  Bracket 5 ·\n  Unlimited\n</KeepTogether>`)).toBe(1);
  });

  it('passes the glued form, and dots outside a label', () => {
    expect(
      scan(`<KeepTogether>Bracket <strong>{n}</strong>{'\\u00A0·\\u00A0'}{label}</KeepTogether>`)
    ).toBe(0);
    expect(scan(`<KeepTogether>{'Bracket 5\\u00A0·\\u00A0Unlimited'}</KeepTogether>`)).toBe(0);
    expect(scan(`<KeepTogether>Bracket 5&nbsp;·&nbsp;Unlimited</KeepTogether>`)).toBe(0);
    // A fact list outside a label is SeparatedList's guard, not this one.
    expect(scan(`<p>Hand {h} · Library {l}</p>`)).toBe(0);
    // An attribute is not rendered text.
    expect(scan(`<KeepTogether title="a · b">x</KeepTogether>`)).toBe(0);
  });
});
