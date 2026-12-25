import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(
  new URL('../playtest/components/TableFinishedBanner.css', import.meta.url),
  'utf8'
);
const rule = (selector: string) => css.split(`${selector} {`)[1]?.split('}')[0] ?? '';

describe('the finished-table banner with large text (E1204)', () => {
  // "Survivors beat the Zombies horde" at 320px and 200% text: the headline
  // and the button shared one line and the button printed over the words.
  it('lets Leave table take its own line', () => {
    expect(rule('.playtest-finished-banner__panel')).toContain('flex-wrap: wrap');
    expect(rule('.playtest-finished-banner__headline')).toContain('flex: 1 1 8rem');
  });
});
