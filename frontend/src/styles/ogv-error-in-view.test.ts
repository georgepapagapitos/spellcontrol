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

  it('otherwise sticks below the Play tab strip, not over it', () => {
    expect(css).toMatch(
      /\.ogv-error\s*\{[^}]*position:\s*sticky;[^}]*top:\s*var\(--hub-tabs-pin\)/
    );
  });
});
