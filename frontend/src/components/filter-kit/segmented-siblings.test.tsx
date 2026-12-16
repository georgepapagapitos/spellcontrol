// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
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
 */
function stubViewport(phone: boolean) {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query === '(max-width: 599px)' ? phone : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList
  );
}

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
  vi.unstubAllGlobals();
});

describe('filter kit mode controls', () => {
  it('both span the row on a phone', () => {
    stubViewport(true);
    const tracks = modeTracks();
    expect(tracks).toHaveLength(2);
    for (const t of tracks) expect(t.classList.contains('segmented--fill')).toBe(true);
  });

  it('both keep their own width above a phone', () => {
    stubViewport(false);
    const tracks = modeTracks();
    expect(tracks).toHaveLength(2);
    for (const t of tracks) expect(t.classList.contains('segmented--fill')).toBe(false);
  });
});
