// @vitest-environment node
//
// Guards for the phone keyboard (E1162, STYLE_GUIDE § Interactive semantics,
// "Focus on open").
//
// 1. A text field takes focus on open only through `useFocusOnOpen('type' |
//    'browse')`. A bare `autoFocus` on an input, textarea or SearchPill raised
//    the phone keyboard over whatever the surface opened to show (the token
//    creator's grid, the avatar picker's collection), and the three hand-written
//    `(hover: hover) and (pointer: fine)` gates each answered the question their
//    own way. Allowed values: an expression that uses a variable assigned from
//    `useFocusOnOpen(...)` in the same file, or a component forwarding its own
//    prop (a parameter named in its signature), whose callers this guard then
//    checks. Buttons and other non-text controls are not checked: focusing them
//    raises no keyboard.
//
// 2. An `<input type="number">` says which keypad it wants. `type="number"`
//    alone opens iOS's full keyboard on its symbols page, not the keypad.
//    `inputMode="numeric"` for counts, `"decimal"` for prices.
//
// FIXING A FAILURE. (1) `const focusX = useFocusOnOpen('type')` for a surface
// opened in order to type, `'browse'` for one opened to read or tap, then
// `autoFocus={focusX}`. (2) Add the inputMode.

import { describe, it, expect } from 'vitest';
import { relative, sep } from 'node:path';
import ts from 'typescript';
import { SRC } from './import-graph';
import { parseTsx, sourceFiles } from './jsx-scan';

const rel = (f: string) => relative(SRC, f).split(sep).join('/');

const TEXT_COMPONENTS = new Set(['input', 'textarea', 'SearchPill', 'AddCardSearchPanel']);
const NON_TEXT_TYPES = new Set([
  'button',
  'submit',
  'reset',
  'image',
  'checkbox',
  'radio',
  'file',
  'range',
  'color',
  'hidden',
]);

/** P/T modifiers go negative, and iOS's numeric keypad has no minus key. */
const NUMBER_WITHOUT_INPUTMODE = new Set(['playtest/components/CardContextMenu.tsx']);

function attr(el: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return el.attributes.properties.find(
    (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name
  );
}

function literalAttr(el: ts.JsxOpeningLikeElement, name: string): string | undefined {
  const init = attr(el, name)?.initializer;
  return init && ts.isStringLiteral(init) ? init.text : undefined;
}

function isTextControl(el: ts.JsxOpeningLikeElement): boolean {
  const tag = el.tagName.getText();
  if (!TEXT_COMPONENTS.has(tag)) return false;
  if (tag !== 'input') return true;
  const type = literalAttr(el, 'type');
  return type === undefined || !NON_TEXT_TYPES.has(type);
}

function identifiers(node: ts.Node, out = new Set<string>()): Set<string> {
  if (ts.isIdentifier(node)) out.add(node.text);
  ts.forEachChild(node, (c) => void identifiers(c, out));
  return out;
}

function bindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) out.add(name.text);
  else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bindingNames(el.name, out);
}

interface Scan {
  /** Variables assigned from useFocusOnOpen(...). */
  focusVars: Set<string>;
  /** Every name bound by a function parameter (a forwarded prop). */
  params: Set<string>;
  autoFocus: { line: number; value: ts.Expression | undefined; text: string }[];
  numbers: { line: number; text: string }[];
}

function scan(file: string): Scan {
  const sf = parseTsx(file);
  const out: Scan = { focusVars: new Set(), params: new Set(), autoFocus: [], numbers: [] };
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isIdentifier(node.name) &&
      /\buseFocusOnOpen\(/.test(node.initializer.getText())
    ) {
      out.focusVars.add(node.name.text);
    }
    if (ts.isParameter(node)) bindingNames(node.name, out.params);
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (isTextControl(node)) {
        const a = attr(node, 'autoFocus');
        if (a) {
          const init = a.initializer;
          const value = init && ts.isJsxExpression(init) ? init.expression : undefined;
          out.autoFocus.push({ line: line(a), value, text: a.getText() });
        }
        // inputProps={{ autoFocus: … }} reaches the same <input>.
        const ip = attr(node, 'inputProps')?.initializer;
        if (ip && ts.isJsxExpression(ip) && ip.expression) {
          const obj = ip.expression;
          if (ts.isObjectLiteralExpression(obj)) {
            for (const p of obj.properties) {
              if (p.name?.getText() !== 'autoFocus') continue;
              const value = ts.isPropertyAssignment(p) ? p.initializer : undefined;
              out.autoFocus.push({ line: line(p), value, text: p.getText() });
            }
          }
        }
      }
      if (node.tagName.getText() === 'input' && literalAttr(node, 'type') === 'number') {
        if (!attr(node, 'inputMode'))
          out.numbers.push({ line: line(node), text: '<input type="number">' });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const scans = sourceFiles(SRC).map((file) => ({ file: rel(file), ...scan(file) }));

describe('focus on open goes through useFocusOnOpen (E1162)', () => {
  it('no text field autofocuses outside the helper', () => {
    const offenders: string[] = [];
    for (const s of scans) {
      for (const af of s.autoFocus) {
        const ids = af.value ? identifiers(af.value) : new Set<string>();
        const viaHelper =
          [...ids].some((id) => s.focusVars.has(id)) ||
          (af.value !== undefined && /\buseFocusOnOpen\(/.test(af.value.getText()));
        // A component passing its own props through (`autoFocus ?? inputProps?.autoFocus`).
        const forwarded = ids.size > 0 && [...ids].every((id) => s.params.has(id));
        if (!viaHelper && !forwarded) offenders.push(`${s.file}:${af.line}  ${af.text}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the scan sees the sites it is meant to (not vacuous)', () => {
    const all = scans.flatMap((s) => s.autoFocus.map(() => s.file));
    expect(all).toContain('playtest/components/TokenCreator.tsx');
    expect(all).toContain('components/scanner/ScannerQueueSheet.tsx');
    expect(all).toContain('components/overlays/NameInputDialog.tsx');
  });
});

describe('number inputs name their keypad (E1162)', () => {
  it('every <input type="number"> sets inputMode', () => {
    const offenders = scans.flatMap((s) =>
      NUMBER_WITHOUT_INPUTMODE.has(s.file) ? [] : s.numbers.map((n) => `${s.file}:${n.line}`)
    );
    expect(offenders).toEqual([]);
  });

  it('the allowlist still names a real number field', () => {
    for (const file of NUMBER_WITHOUT_INPUTMODE) {
      expect(scans.find((s) => s.file === file)?.numbers.length ?? 0).toBeGreaterThan(0);
    }
  });
});
