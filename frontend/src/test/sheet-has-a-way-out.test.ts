// @vitest-environment node
//
// Every <Sheet> has a control that dismisses it (STYLE_GUIDE overlays:
// `closeButton` is the X for a sheet with no footer to dismiss from).
//
// On a short landscape viewport (844 x 390) a sheet's height cap,
// --sheet-room, is the screen less 8px, so a tall sheet leaves no backdrop to
// tap, and iOS has no Back. A sheet whose only exits were the backdrop and
// Escape (the token creator, whose footer only creates) had no way out by
// touch (PR #3352 review).
//
// FIXING A FAILURE. Pass `closeButton`, or give the footer (or the header's
// `actions`) the control that answers the sheet, as a render function that
// calls `close`.

import { describe, it, expect } from 'vitest';
import { relative, sep } from 'node:path';
import ts from 'typescript';
import { SRC } from './import-graph';
import { parseTsx, sourceFiles } from './jsx-scan';

const rel = (f: string) => relative(SRC, f).split(sep).join('/');

/** Footers built from data whose every entry answers the prompt. */
const ANSWERED_BY_FOOTER = new Set(['components/deck/DeckSizePrompt.tsx']);

function attr(el: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return el.attributes.properties.find(
    (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name
  );
}

/** The slot is `(close) => …` and its body uses that parameter. */
function slotCloses(el: ts.JsxOpeningLikeElement, slot: 'footer' | 'actions'): boolean {
  const init = attr(el, slot)?.initializer;
  if (!init || !ts.isJsxExpression(init) || !init.expression) return false;
  const fn = init.expression;
  if (!ts.isArrowFunction(fn) || fn.parameters.length === 0) return false;
  const name = fn.parameters[0].name.getText();
  let used = false;
  const walk = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && n.text === name && n.parent !== fn.parameters[0]) used = true;
    ts.forEachChild(n, walk);
  };
  walk(fn.body);
  return used;
}

function sheets(): { file: string; line: number; el: ts.JsxOpeningLikeElement }[] {
  const out: { file: string; line: number; el: ts.JsxOpeningLikeElement }[] = [];
  for (const file of sourceFiles(SRC)) {
    if (!file.endsWith('.tsx') || file.includes('.test.')) continue;
    const sf = parseTsx(file);
    const visit = (n: ts.Node): void => {
      if (
        (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) &&
        n.tagName.getText() === 'Sheet'
      ) {
        out.push({
          file: rel(file),
          line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
          el: n,
        });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}

describe('every <Sheet> has a way out by touch', () => {
  const all = sheets();

  it('finds the sheets', () => {
    expect(all.length).toBeGreaterThan(20);
  });

  it('carries the X, or a footer that closes it', () => {
    const offenders = all
      .filter(({ file, el }) => {
        const dismissable = attr(el, 'dismissable')?.initializer;
        if (
          dismissable &&
          ts.isJsxExpression(dismissable) &&
          dismissable.expression?.kind === ts.SyntaxKind.FalseKeyword
        )
          return false;
        if (attr(el, 'closeButton')) return false;
        if (slotCloses(el, 'footer') || slotCloses(el, 'actions')) return false;
        return !ANSWERED_BY_FOOTER.has(file);
      })
      .map(({ file, line }) => `${file}:${line}`);
    expect(offenders).toEqual([]);
  });
});
