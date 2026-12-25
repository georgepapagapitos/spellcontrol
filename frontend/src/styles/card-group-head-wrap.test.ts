import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** At 320px with 200% text the grid/list toggle covered the sheet's title. */
const css = readFileSync(resolve(__dirname, '../components/deck/CardGroupSheet.css'), 'utf8');
const rule = (selector: string): string =>
  css.match(new RegExp(`\\n${selector.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';

describe('card group sheet header', () => {
  it('wraps its controls under a title that has no room beside them', () => {
    expect(rule('.card-group-head')).toMatch(/flex-wrap:\s*wrap/);
    // A basis in rem: it grows with the text size, a zero basis never wraps.
    expect(rule('.card-group-head-meta')).toMatch(/flex:\s*1 1 \d+rem/);
  });
});
