// @vitest-environment node
/**
 * Guard (E1204): at 390px and 200% text the combat bar's Take and the damage
 * sheet's "+" were off the screen, and the solo half's "Damage the horde" sat
 * over the top row of horde permanents. jsdom lays nothing out, so this pins
 * the rules that keep them on screen.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(join(here, path), 'utf8');
const bandCss = read('HordeBand.css');
const halfCss = read('HordeHalf.css');
const sheetCss = read('../../../components/play/horde/horde-sheets.css');

/** The body of the first rule whose selector is exactly `selector`. */
function block(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^\\s*${escaped} \\{([^}]*)`, 'm').exec(css);
  expect(match, `${selector} is defined`).not.toBeNull();
  return match![1];
}

describe('horde controls at large text', () => {
  it.each([
    ['the combat bar', bandCss, '.horde-band__combat'],
    ['the damage stepper', sheetCss, '.horde-damage-stepper'],
    ['the damage sheet footer', sheetCss, '.horde-damage-sheet .card-picker-footer'],
  ])('%s wraps', (_name, css, selector) => {
    expect(block(css, selector)).toContain('flex-wrap: wrap');
  });

  it('the band leaves the zones tab its lane on every phone', () => {
    expect(bandCss).toContain('padding-right: var(--pt-zones-lane, 0)');
  });

  it('the solo half anchors its action to the bottom, off the permanents', () => {
    const actions = block(halfCss, '.horde-half > .horde-table-actions');
    expect(actions).toContain('position: absolute');
    expect(actions).toContain('bottom:');
  });
});

describe('the folded band line on a narrow phone (E1204)', () => {
  it('takes a second line before it cuts off', () => {
    const rule = block(bandCss, '.horde-band__toggle > .horde-band__line');
    expect(rule).toMatch(/-webkit-line-clamp:\s*2/);
    expect(rule).toMatch(/white-space:\s*normal/);
  });
});
