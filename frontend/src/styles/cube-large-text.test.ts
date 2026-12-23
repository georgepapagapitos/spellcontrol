/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8');
const css = read('../pages/cube/cube.css');
const tokens = read('tokens.css');
const body = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
};

const luminance = (hex: string) => {
  const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const ink = (selector: string) => body(selector).match(/[^-]color:\s*(#[0-9a-f]+)/i)![1];

// E1199: the white "W" on the white pip measured 1.1:1.
describe('draftability pips', () => {
  it.each(['w', 'u', 'b', 'r', 'g'])('the %s pip letter reads at 4.5:1', (c) => {
    const bg = tokens.match(new RegExp(`--mtg-${c}:\\s*(#[0-9a-f]+)`, 'i'))![1];
    const color = ink(c === 'b' ? '.cube-draft-sim-pip--on-dark' : '.cube-draft-sim-pip');
    expect(contrast(color, bg)).toBeGreaterThanOrEqual(4.5);
  });
});

// E1199: at 200% text on a phone the shopping list cut names to "L…" and the
// want-list button ran off the screen.
describe('shopping list at large text', () => {
  it('lets the price and the button move down', () => {
    expect(body('.cube-row-select .cube-row-title')).toContain('flex-wrap: wrap');
    expect(body('.cube-row-select .cube-row-name')).toContain('flex: 1 1 8em');
    expect(body('.cube-shop-actions button')).toContain('white-space: normal');
  });
});
