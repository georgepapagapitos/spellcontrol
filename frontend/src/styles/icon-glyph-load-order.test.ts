/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { createRequire } from 'node:module';

// A glyph element (<ManaSymbol>, <ColorPip>, <TypeIcon>, <SetSymbol>) carries
// the vendor classes `.ms` / `.ss` (and `.ms-cost` on a pip). Those rules come
// from the icon-font chunk (styles/icon-fonts-async.ts), which loads AFTER the
// boot CSS but races every lazily loaded chunk. A one-class app rule on the
// same element ties with the vendor rule on specificity (0,1,0), so which one
// wins is decided by load order alone:
//
//   - in a boot sheet (main.tsx's static graph) the vendor rule always wins,
//     so the app declaration is dead but stable;
//   - in a lazy sheet it wins or loses depending on which chunk arrived last.
//
// E1175 moved `.breakdown-icon` (display, font-size, line-height) from a boot
// sheet into the collection stats chunk, and the rarity and type icons in the
// stats breakdown changed size and alignment. color-pip-centering.test.ts pins
// the same trap for the pip.
//
// Fix for a failure here: if main renders the glyph without the declaration,
// delete it (it never applied). If the glyph needs it, write the rule on two
// classes (`.my-icon.ms`) so it outranks the vendor rule on specificity, not
// on load order.

const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const files = walk(src);
/** Paths compare with `/` on Windows too. */
const slashed = (path: string) => path.replaceAll('\\', '/');
const isTest = (f: string) => /\.(test|eval)\.tsx?$/.test(f) || slashed(f).includes('/test/');
const modules = files.filter((f) => /\.tsx?$/.test(f) && !isTest(f));
const sheets = files.filter((f) => f.endsWith('.css'));

function rules(css: string): Array<{ selector: string; props: Set<string> }> {
  const out: Array<{ selector: string; props: Set<string> }> = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const props = new Set(
      m[2]
        .split(';')
        .map((d) => d.slice(0, d.indexOf(':')).trim())
        .filter(Boolean)
    );
    for (const selector of m[1].split(',')) out.push({ selector: selector.trim(), props });
  }
  return out;
}

// ── What the vendor rules set on a glyph element ────────────────────────────
function vendorProps(file: string, selectors: string[]): Set<string> {
  const out = new Set<string>();
  for (const r of rules(readFileSync(require.resolve(file), 'utf8')))
    if (selectors.includes(r.selector)) for (const p of r.props) out.add(p);
  // The `font` shorthand also sets these.
  if (out.has('font'))
    for (const p of ['font-size', 'line-height', 'font-family', 'font-weight', 'font-style'])
      out.add(p);
  return out;
}
const GLYPH_PROPS = new Set([
  ...vendorProps('mana-font/css/mana.min.css', ['.ms']),
  ...vendorProps('keyrune/css/keyrune.min.css', ['.ss']),
]);
const PIP_PROPS = new Set([
  ...GLYPH_PROPS,
  ...vendorProps('mana-font/css/mana.min.css', ['.ms-cost']),
]);
// Vendor-specific, never something an app rule sets by accident.
for (const p of [...GLYPH_PROPS, ...PIP_PROPS])
  if (p.startsWith('--') || p.startsWith('-webkit') || p.startsWith('-moz') || p === 'speak') {
    GLYPH_PROPS.delete(p);
    PIP_PROPS.delete(p);
  }

// ── Classes the app puts on a glyph element ────────────────────────────────
// className="…" / className={`…`} on the four glyph components; `${…}` holes
// are dropped, so only whole class names count.
const glyphClasses = new Map<string, { props: Set<string>; where: string }>();
for (const mod of modules.filter((f) => f.endsWith('.tsx'))) {
  const code = readFileSync(mod, 'utf8');
  for (const m of code.matchAll(/<(ManaSymbol|ColorPip|TypeIcon|SetSymbol)\b([\s\S]*?)\/?>/g)) {
    const cls = m[2].match(/className=\{?\s*(["'`])([^"'`]*)\1/);
    if (!cls) continue;
    const pip = m[1] === 'ColorPip' || /\bcost\b/.test(m[2]);
    for (const token of cls[2].replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)) {
      if (!/^[a-z][\w-]*$/.test(token)) continue;
      const prev = glyphClasses.get(token);
      const props = pip ? PIP_PROPS : GLYPH_PROPS;
      glyphClasses.set(token, {
        props: new Set([...(prev?.props ?? []), ...props]),
        where: prev?.where ?? relative(src, mod),
      });
    }
  }
}

// ── Boot sheets: every stylesheet in main.tsx's static import graph ─────────
function resolveSpec(from: string, spec: string): string | null {
  const base = spec.startsWith('@/')
    ? join(src, spec.slice(2))
    : spec.startsWith('.')
      ? join(dirname(from), spec)
      : null;
  if (!base) return null;
  for (const ext of ['', '.ts', '.tsx', '.css', '/index.ts', '/index.tsx']) {
    const c = base + ext;
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}
const boot = new Set<string>();
{
  const seen = new Set<string>();
  const stack = [join(src, 'main.tsx')];
  while (stack.length) {
    const f = stack.pop()!;
    if (f.endsWith('.css')) {
      boot.add(f);
      continue;
    }
    if (seen.has(f) || !/\.tsx?$/.test(f)) continue;
    seen.add(f);
    const code = readFileSync(f, 'utf8');
    const specs = [
      ...code.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^'";]*?from\s+['"]([^'"]+)['"]/g),
      ...code.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g),
    ].map((m) => m[1]);
    for (const s of specs) {
      const r = resolveSpec(f, s);
      if (r) stack.push(r);
    }
  }
}

describe('glyph rules do not race the icon-font chunk', () => {
  it('finds the glyph classes, the vendor rules and the boot sheets', () => {
    expect(glyphClasses.has('breakdown-icon')).toBe(true);
    expect(GLYPH_PROPS.has('display')).toBe(true);
    expect(GLYPH_PROPS.has('line-height')).toBe(true);
    expect(PIP_PROPS.has('border-radius')).toBe(true);
    const booted = [...boot].map(slashed);
    expect(booted.some((f) => f.endsWith('styles/tokens.css'))).toBe(true);
    expect(booted.some((f) => f.endsWith('styles/collection-stats.css'))).toBe(false);
  });

  it('no one-class rule in a lazily loaded sheet sets a vendor property on a glyph', () => {
    const offenders: string[] = [];
    for (const sheet of sheets) {
      if (boot.has(sheet)) continue;
      for (const r of rules(readFileSync(sheet, 'utf8'))) {
        const one = r.selector.match(/^\.([a-z][\w-]*)$/);
        if (!one) continue;
        const glyph = glyphClasses.get(one[1]);
        if (!glyph) continue;
        const clash = [...r.props].filter((p) => glyph.props.has(p));
        if (clash.length)
          offenders.push(
            `${relative(src, sheet)}: ${r.selector} { ${clash.join(', ')} } (glyph class from ${glyph.where})`
          );
      }
    }
    expect(
      offenders,
      'These tie with mana-font/keyrune on specificity and resolve by chunk load order. ' +
        'Delete the declaration if main never applied it, or write the rule on two classes.'
    ).toEqual([]);
  });
});
