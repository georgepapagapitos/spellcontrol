import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

// The banner is the only thing that says a tap was lost. The taps happen at the
// foot of the page (the sticky "You" panel), so it has to follow the scroll.
describe('the online game error banner', () => {
  const css = readFileSync('src/components/play/OnlineGameView.css', 'utf8');

  it('hangs below your life buttons, out of flow, so nothing moves', () => {
    expect(css).toMatch(
      /\.ogv-you \.ogv-error\s*\{[^}]*position:\s*absolute;[^}]*top:\s*calc\(100%/
    );
  });

  it('lies over the tools column on a wide screen, inside the panel', () => {
    const wide = css.slice(css.indexOf('@media (min-width: 1024px)'));
    expect(wide).toMatch(/\.ogv-you-life\s*\{\s*display:\s*contents/);
    expect(wide).toMatch(
      /\.ogv-you \.ogv-error\s*\{[^}]*grid-column:\s*2;\s*grid-row:\s*2;[^}]*bottom:\s*0/
    );
  });

  it('gives a tile with buttons room for them', () => {
    expect(css).toMatch(
      /\.ogv-opponents:has\(\.ogv-life--compact\)\s*\{[^}]*minmax\(min\(10rem, 100%\), 1fr\)/
    );
  });

  it('otherwise sticks below the Play tab strip, not over it', () => {
    expect(css).toMatch(
      /\.ogv-error\s*\{[^}]*position:\s*sticky;[^}]*top:\s*var\(--hub-tabs-pin\)/
    );
  });
});
