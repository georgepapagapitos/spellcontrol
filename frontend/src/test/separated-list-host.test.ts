// @vitest-environment node
//
// Guard: a `SeparatedList` fits the element it sits in
// (components/shared/SeparatedList, STYLE_GUIDE § Voice & copy, "Separators
// and labels never break apart").
//
// WHY. Two ways the primitive went wrong in its host, both found in review of
// E1164 (#3350):
//   - In a host that cuts its text with an ellipsis (`text-overflow` or
//     `line-clamp`), the list is a block, so the host's ellipsis never reached
//     the facts: the Play home's live game players and a combo's EDHREC line
//     were hard-clipped mid-letter. The list has a single-line form,
//     `truncate`, that draws its own ellipsis.
//   - Inside a heading, a button or a link, the facts make one name, and a
//     list in the middle of a heading or a link name is announced as a list.
//     `plain` drops the roles there.
// A paragraph is not on the second list: a list of facts inside a `<p>` is
// valid HTML (the list is a span, phrasing content) and reads as a list of
// facts, which is what it is.

import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { cssRules } from './css-rules';
import { parseTsx, sourceFiles } from './jsx-scan';

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (f: string) => relative(srcDir, f).split(sep).join('/');

/** Elements whose content is a name: a list inside them needs `plain`. */
const NAME_HOSTS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'button',
  'a',
  'label',
  'summary',
  'Button',
  'Link',
  'NavLink',
]);

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? cssFiles(join(dir, e.name))
      : e.name.endsWith('.css')
        ? [join(dir, e.name)]
        : []
  );
}

/** Classes that cut their text: the last compound of a rule that declares an
 *  ellipsis or a line clamp. */
const truncating = new Set<string>();
for (const f of cssFiles(srcDir)) {
  for (const r of cssRules(f)) {
    if (!/text-overflow:\s*ellipsis|line-clamp/.test(r.body)) continue;
    for (const s of r.selectors) {
      const last = s.split(/[\s>+~]+/).pop() ?? '';
      for (const m of last.matchAll(/\.([\w-]+)/g)) truncating.add(m[1]);
    }
  }
}

/** `.host > …` selectors, by host class: a rule that reaches the host's
 *  direct child. Under a SeparatedList that child is the list, not a fact. */
const childRules = new Map<string, string[]>();
for (const f of cssFiles(srcDir)) {
  for (const r of cssRules(f)) {
    for (const s of r.selectors) {
      for (const m of s.matchAll(/\.([\w-]+)\s*>\s*([^\s>+~,]+)/g)) {
        if (m[2].startsWith('.sep-list')) continue;
        const list = childRules.get(m[1]) ?? [];
        list.push(`${s} (${rel(f)})`);
        childRules.set(m[1], list);
      }
    }
  }
}

interface Site {
  where: string;
  truncate: boolean;
  plain: boolean;
  /** Enclosing JSX elements, nearest first, up to the component boundary. */
  chain: { tag: string; classes: string[] }[];
  own: string[];
}

function attr(el: ts.JsxOpeningLikeElement, name: string, sf: ts.SourceFile) {
  return el.attributes.properties.find(
    (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === name
  );
}

function classes(el: ts.JsxOpeningLikeElement, sf: ts.SourceFile): string[] {
  const init = attr(el, 'className', sf)?.initializer;
  return init ? [...init.getText(sf).matchAll(/[\w-]{3,}/g)].map((m) => m[0]) : [];
}

function insideJsx(node: ts.Node): boolean {
  for (let up = node.parent; up; up = up.parent) {
    if (ts.isJsxExpression(up)) return true;
    if (ts.isFunctionDeclaration(up) || ts.isSourceFile(up)) return false;
  }
  return false;
}

const sites: Site[] = [];
for (const file of sourceFiles(srcDir)) {
  const sf = parseTsx(file);
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
      node.tagName.getText(sf) === 'SeparatedList'
    ) {
      const chain: Site['chain'] = [];
      let up: ts.Node | undefined = (ts.isJsxOpeningElement(node) ? node.parent : node).parent;
      // A callback inside JSX (`items.map((x) => …)`) is not the component's
      // edge; the component's own function is.
      while (up && !(ts.isFunctionLike(up) && !insideJsx(up))) {
        if (ts.isJsxElement(up)) {
          chain.push({
            tag: up.openingElement.tagName.getText(sf),
            classes: classes(up.openingElement, sf),
          });
        }
        up = up.parent;
      }
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      sites.push({
        where: `${rel(file)}:${line + 1}`,
        truncate: !!attr(node, 'truncate', sf),
        plain: !!attr(node, 'plain', sf),
        chain,
        own: classes(node, sf),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

describe('SeparatedList fits its host', () => {
  it('finds the sites', () => {
    expect(sites.length).toBeGreaterThan(30);
    expect(truncating.has('play-home-live-players')).toBe(true);
  });

  it('a list in a host that cuts with an ellipsis uses the single-line form', () => {
    const bad = sites
      .filter((s) => !s.truncate)
      .flatMap((s) =>
        [...s.own, ...s.chain.flatMap((c) => c.classes)]
          .filter((c) => truncating.has(c))
          .map((c) => `${s.where} inside .${c}`)
      );
    expect(bad).toEqual([]);
  });

  // The binder tooltip's price lost its override badge spacing this way:
  // `.tooltip-meta > .price-override-badge` stopped matching once the price
  // moved into a fact.
  it('no rule reaches a fact as a direct child of the list host', () => {
    const bad = sites.flatMap((s) =>
      (s.chain[0]?.classes ?? [])
        .flatMap((c) => childRules.get(c) ?? [])
        .map((r) => `${s.where}: ${r}`)
    );
    expect(bad).toEqual([]);
  });

  it('a list inside a heading, button or link drops its list roles (plain)', () => {
    const bad = sites
      .filter((s) => !s.plain)
      .flatMap((s) =>
        s.chain.filter((c) => NAME_HOSTS.has(c.tag)).map((c) => `${s.where} inside <${c.tag}>`)
      );
    expect(bad).toEqual([]);
  });
});
