import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

// The "You" panel is sticky over the opponent tiles. Fading the panel itself
// once you were out let those tiles show through its text.
describe('a knocked-out "You" panel', () => {
  const css = readFileSync('src/components/play/OnlineGameView.css', 'utf8');

  it('dims its contents and stays opaque itself', () => {
    expect(css).not.toMatch(/\.ogv-you\.is-eliminated\s*(,[^{]*)?\{[^}]*opacity/);
    expect(css).toMatch(/\.ogv-you\.is-eliminated > \*\s*\{[^}]*opacity/);
  });
});
