// @vitest-environment node
/**
 * On a sideways phone the Edit card dialog's foot strip must stay small: at
 * 40dvh it left the printings list 0px tall at 740x360 (E1224).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./card-edit-dialog.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  ''
);

describe('the edit dialog foot strip on a short screen', () => {
  it('takes at most a fifth of the height', () => {
    const short = css.match(
      /@media \(height <= 480px\) \{\s*\.card-edit-dialog \.card-edit-foot-notes \{\s*max-height: (\d+)dvh;/
    );
    expect(Number(short?.[1])).toBeLessThanOrEqual(20);
  });

  it('lets the set name scroll away, so a whole printing row fits', () => {
    expect(css).toMatch(
      /@media \(height <= 480px\) \{[\s\S]*?\.card-edit-dialog \.card-edit-set-name \{\s*position: static;/
    );
  });
});
