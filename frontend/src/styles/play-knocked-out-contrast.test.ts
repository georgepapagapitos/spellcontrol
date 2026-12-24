import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * E1193: a knocked-out panel was marked by fading everything written on it
 * (`opacity`, `filter: brightness()`), which put names and labels at 1.7:1 to
 * 3.6:1 in a real browser, and the Undo button that takes the knock-out back
 * sat inside the faded area. Mark it with color drained from the background,
 * an edge, a struck total or the Out tag, never by dimming text.
 */
const files = ['components/play/OnlineGameView.css', 'styles/play-board.css'];

/** Rules whose selector names a knocked-out panel. */
const knockedOut = files.flatMap((file) => {
  const css = readFileSync(resolve(__dirname, '..', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) =>
      /\.is-eliminated(?![\w-])/.test(selector.replace(/:not\([^)]*\)/g, ''))
    )
    .map(([, selector, body]) => ({ file, selector: selector.trim(), body }));
});

describe('a knocked-out panel keeps its text readable', () => {
  it('finds the rules it guards', () => {
    expect(knockedOut.map((r) => r.file)).toEqual(expect.arrayContaining(files));
  });

  it.each(knockedOut)('$selector fades no text', ({ body }) => {
    expect(body).not.toMatch(/(^|[;\s])opacity\s*:/);
    expect(body).not.toMatch(/brightness\(|contrast\(/);
  });
});
