/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import postcss, { type AtRule, type Rule } from 'postcss';

// E1162 guard: iOS Safari zooms the page when a focused text control renders
// under 16px, and never zooms back out. responsive-nav.css pins every input,
// select and textarea to --text-input (1rem) on phones and on any coarse
// pointer (iPads are 1024px and up). It used to stop at 1023px and wrap
// textareas in a zero-weight `:where()`, so every `.paste-textarea` rule beat
// it and the three paste dialogs zoomed as they opened.
//
// FIXING A FAILURE. Don't weaken the guard rule. A component that needs a
// smaller field on a desktop sets it in an ordinary class rule, which the
// guard outweighs on a phone or tablet. Never with `!important` below 16px:
// that beats the guard on every device.

/** Font-size tokens at or above 16px; any other `!important` font-size can undercut the guard. */
const SIXTEEN_UP = /^var\(--text-(input|base|md|lg|xl|2xl|3xl)\)$/;

const stylesDir = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(stylesDir, '..');

function cssFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) cssFiles(full, out);
    else if (entry.name.endsWith('.css')) out.push(full);
  }
  return out;
}

const TEXT_CONTROL = /(^|[\s>+~(,])(input|select|textarea)(?![-\w])/;

/** [ids, classes/attributes/pseudo-classes, elements] for one complex selector. */
function specificity(sel: string): [number, number, number] {
  // :where() weighs nothing; :is()/:not() weigh their argument (one level is
  // all this stylesheet uses), so drop the wrapper and count what's inside.
  const s = sel.replace(/:where\([^)]*\)/g, '').replace(/:(?:is|not)\(/g, '(');
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+/g) ?? []).length;
  const elements = (s.replace(/\[[^\]]*\]/g, '').match(/(^|[\s>+~(,])[a-z][\w-]*/g) ?? []).length;
  return [ids, classes, elements];
}

/** `:is(a, b, c)` weighs as its heaviest argument, for every element it matches. */
function isWeight(sel: string): [number, number, number] {
  const m = /^:is\((.*)\)$/s.exec(sel.trim());
  if (!m) return specificity(sel);
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < m[1].length; i++) {
    const c = m[1][i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      args.push(m[1].slice(start, i));
      start = i + 1;
    }
  }
  args.push(m[1].slice(start));
  return args.map(specificity).reduce((a, b) => (beats(b, a) ? b : a));
}

const beats = (a: [number, number, number], b: [number, number, number]) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};

const navCss = readFileSync(join(stylesDir, 'responsive-nav.css'), 'utf8');
const tokens = readFileSync(join(stylesDir, 'tokens.css'), 'utf8');

function guardRule(): Rule {
  let found: Rule | undefined;
  postcss.parse(navCss).walkAtRules('media', (at: AtRule) => {
    if (!/\(pointer:\s*coarse\)/.test(at.params)) return;
    at.walkRules((rule) => {
      if (/textarea/.test(rule.selector) && /select/.test(rule.selector)) found = rule;
    });
  });
  expect(found, 'responsive-nav.css needs the coarse-pointer text-control rule').toBeTruthy();
  return found as Rule;
}

describe('iOS zoom guard (E1162)', () => {
  it('covers input, select and textarea on narrow screens AND every coarse pointer', () => {
    const rule = guardRule();
    const media = rule.parent as AtRule;
    expect(media.params).toMatch(/max-width:\s*1023px/);
    expect(media.params).toMatch(/\(pointer:\s*coarse\)/);
    for (const el of ['input', 'select', 'textarea']) expect(rule.selector).toMatch(el);
    expect(rule.selector, 'a :where() wrapper weighs nothing').not.toMatch(/:where\(/);
  });

  it('sets 16px or more', () => {
    const rule = guardRule();
    const decl = rule.nodes.find((n) => n.type === 'decl' && n.prop === 'font-size');
    expect(decl && decl.type === 'decl' && decl.value).toBe('var(--text-input)');
    const rem = /--text-input:\s*([\d.]+)rem/.exec(tokens);
    expect(rem && parseFloat(rem[1])).toBeGreaterThanOrEqual(1);
  });

  it('no font-size rule on a text control outweighs it', () => {
    const guard = guardRule();
    const guardWeight = isWeight(guard.selector.replace(/\s+/g, ' '));
    expect(guardWeight).toEqual([0, 5, 1]);
    const offenders: string[] = [];
    for (const file of cssFiles(srcRoot)) {
      postcss.parse(readFileSync(file, 'utf8')).walkDecls('font-size', (decl) => {
        const rule = decl.parent as Rule;
        if (rule.type !== 'rule') return;
        if (file.endsWith('responsive-nav.css') && rule.selector === guard.selector) return;
        for (const sel of rule.selectors) {
          if (TEXT_CONTROL.test(sel) && !beats(guardWeight, specificity(sel))) {
            offenders.push(`${relative(srcRoot, file)}: ${sel} { font-size: ${decl.value} }`);
          }
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('no !important font-size below 16px anywhere (it would beat the guard on any field)', () => {
    const offenders: string[] = [];
    for (const file of cssFiles(srcRoot)) {
      postcss.parse(readFileSync(file, 'utf8')).walkDecls('font-size', (decl) => {
        if (decl.important && !SIXTEEN_UP.test(decl.value)) {
          offenders.push(`${relative(srcRoot, file)}: ${(decl.parent as Rule).selector}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('the specificity count reads the cases this guard relies on', () => {
    expect(specificity('.play-setup-seat-deck select')).toEqual([0, 1, 1]);
    expect(specificity(':where(select, textarea)')).toEqual([0, 0, 0]);
    expect(beats([0, 5, 1], specificity('.a .b .c input'))).toBe(true);
    expect(beats([0, 5, 1], specificity('#x input'))).toBe(false);
  });
});

// E1162: `<Sheet>` docks at `bottom: var(--keyboard-inset)`, but the Modal
// sheet variants anchored to the bottom of a full-viewport backdrop, so on
// iOS (where the keyboard floats over the layout viewport) their footer
// actions and the Add cards list bar stayed behind the keyboard.
describe('sheet-style Modal backdrops dock above the keyboard (E1162)', () => {
  const cases: [string, string][] = [
    ['modals-dialogs.css', '.modal-backdrop.modal-backdrop--sheet'],
    ['../components/import/AddCardsSheet.css', '.modal-backdrop.add-cards-backdrop'],
  ];
  for (const [file, selector] of cases) {
    it(`${selector} pads its bottom by --keyboard-inset`, () => {
      const css = readFileSync(join(stylesDir, file), 'utf8');
      let padding: string | undefined;
      postcss.parse(css).walkRules((rule) => {
        if (rule.selector !== selector) return;
        rule.walkDecls(/^padding(-bottom)?$/, (d) => {
          padding = d.value;
        });
      });
      expect(padding, `${file}: ${selector} sets no padding`).toBeTruthy();
      expect(padding).toMatch(/var\(--keyboard-inset\)\s*$/);
    });
  }
});
