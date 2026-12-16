// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, render } from '@testing-library/react';
import { ManaColorPicker } from './ManaColorPicker';
import { ManaSymbolPad } from './ManaSymbolPad';
import { colorModeOptions } from './color-modes';
import { EMPTY_MANA_COST } from './mana-cost';

/**
 * Guard (E1164): the filter kit's two mode controls are siblings in one sheet
 * (Color: Any / Exactly / Within, Mana cost: At least / Exactly colored), so
 * they take one shape. Phone: both span the row. Wider: both keep their own
 * width (STYLE_GUIDE § Filter kit). On main the color one filled at every
 * width and the cost one never did, so the two read as different controls.
 * The switch is CSS (a phone-only media rule on one class), not a JS media
 * hook in every segmented control.
 */
function modeTracks() {
  render(
    <>
      <ManaColorPicker
        colors={['U']}
        onColorsChange={() => {}}
        mode="any"
        modes={colorModeOptions(['any', 'all', 'within'])}
        onModeChange={() => {}}
      />
      <ManaSymbolPad value={EMPTY_MANA_COST} onChange={() => {}} />
    </>
  );
  return [...document.querySelectorAll('fieldset.segmented')];
}

afterEach(() => {
  cleanup();
});

const formCss = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'shared', 'form.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

describe('filter kit mode controls', () => {
  it('both take the phone-only fill, and neither fills at every width', () => {
    const tracks = modeTracks();
    expect(tracks).toHaveLength(2);
    for (const t of tracks) {
      expect(t.classList.contains('segmented--fill-phone')).toBe(true);
      expect(t.classList.contains('segmented--fill')).toBe(false);
    }
  });

  it('the phone-only fill applies under 600px and nowhere else', () => {
    const at = formCss.indexOf('@media (max-width: 599px) {');
    expect(at).toBeGreaterThan(-1);
    // Everything from the media rule to its closing brace.
    let depth = 0;
    let end = formCss.indexOf('{', at);
    do {
      if (formCss[end] === '{') depth++;
      else if (formCss[end] === '}') depth--;
      end++;
    } while (depth > 0);
    const block = formCss.slice(at, end);
    expect(block).toMatch(/\.segmented--fill-phone\s*\{[^}]*width:\s*100%/);
    expect(block).toMatch(/\.segmented--fill-phone \.segmented-option\s*\{[^}]*flex:\s*1 1 0/);
    // Outside the phone rule the class styles nothing.
    expect(formCss.slice(0, at) + formCss.slice(end)).not.toContain('segmented--fill-phone');
  });
});
