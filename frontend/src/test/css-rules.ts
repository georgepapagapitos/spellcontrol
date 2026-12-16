/// <reference types="node" />
import { readFileSync } from 'node:fs';

/** One style rule, with the at-rule preludes it sits inside (outermost first). */
export interface CssRule {
  at: string[];
  selectors: string[];
  body: string;
}

/**
 * The style rules of a stylesheet, flattened, each with the `@media` /
 * `@container` preludes around it. Comments are stripped first, so a rule's
 * selector never reads as its doc comment. Enough for a guard that asks
 * "does selector X declare Y, and under which query"; not a full CSS parser.
 */
export function cssRules(path: string): CssRule[] {
  const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out: CssRule[] = [];
  const walk = (text: string, at: string[]) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) return;
      const head = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === '{') depth++;
        else if (text[j] === '}') depth--;
        j++;
      }
      const inner = text.slice(open + 1, j - 1);
      if (head.startsWith('@')) walk(inner, [...at, head]);
      else
        out.push({
          at,
          selectors: head.split(',').map((s) => s.replace(/\s+/g, ' ').trim()),
          body: inner,
        });
      i = j;
    }
  };
  walk(css, []);
  return out;
}

/** The declared value of `prop` in a rule body, or undefined. */
export function decl(body: string, prop: string): string | undefined {
  const m = new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`).exec(body);
  return m?.[1].trim().replace(/\s+/g, ' ');
}

/** Rules whose selector list holds `selector` exactly, filtered by query. */
export function rulesFor(
  rules: CssRule[],
  selector: string,
  inQuery: (at: string[]) => boolean = () => true
): CssRule[] {
  return rules.filter((r) => r.selectors.includes(selector) && inQuery(r.at));
}
