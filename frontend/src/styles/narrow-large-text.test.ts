/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules } from '../test/css-rules';

// Guard (E1235, E1230): at 320px with 200% text, on main, the shared suggestion
// row ran about 217px off the side (its body was 0px wide), the Buy list showed
// no rows and pushed "Buy on TCGPlayer" off the edge, and the Upgrade plan gave
// its list no height and ran the spend and Estimate lines off the side. All
// three live in overlays or lists that `@container page` can't reach, so each
// asks `(width <= 17em)`, which holds only for large text on a narrow screen.
const deck = join(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'deck');

/** The declarations of `selector` inside the file's large-text blocks. */
function largeText(file: string, selector: string): string {
  const css = readFileSync(join(deck, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = css.split('@media (width <= 17em)').slice(1);
  let out = '';
  for (const block of blocks) {
    for (const m of block.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (m[1].split(',').some((s) => s.trim().replace(/\s+/g, ' ') === selector)) out += m[2];
    }
  }
  return out;
}

describe('large text on a narrow screen', () => {
  it('a collection list row wraps its name line and gives meta and cost a line each', () => {
    const rules = cssRules(join(deck, '..', 'shared', 'CardRow.css')).filter((r) =>
      r.at.some((a) => a.includes('card-row (max-width: 10rem)'))
    );
    const body = (end: string) =>
      rules
        .filter((r) => r.selectors.some((x) => x.endsWith(end)))
        .map((r) => r.body)
        .join(';');
    expect(body('.collection-list-name')).toMatch(/flex-wrap:\s*wrap/);
    expect(body('.collection-list-meta')).toMatch(/grid-column:\s*3 \/ 6/);
    expect(body('> .mana-cost-row')).toMatch(/grid-row:\s*3/);
    expect(body('.collection-list-figures')).toMatch(/grid-row:\s*4/);
  });

  it('the suggestion row gives its body a line of its own and lets chips wrap', () => {
    const row = 'DeckCardRow.css';
    expect(largeText(row, '.deck-card-row')).toMatch(/flex-wrap:\s*wrap/);
    // min-width, not flex-basis: the Coach feed sets a more specific basis.
    expect(largeText(row, '.deck-card-row > .deck-card-row-body')).toMatch(/min-width:\s*100%/);
    expect(largeText(row, '.deck-card-row .deck-card-row-badges *')).toMatch(
      /white-space:\s*normal/
    );
    expect(largeText(row, '.deck-card-row > .deck-card-row-act')).toMatch(/white-space:\s*normal/);
  });

  it('the Buy list scrolls as a whole and its buttons fit the dialog', () => {
    const buy = 'BuyListDialog.css';
    expect(largeText(buy, '.buy-list-dialog')).toMatch(/overflow-y:\s*auto/);
    expect(largeText(buy, '.buy-list-rows')).toMatch(/flex:\s*none/);
    expect(largeText(buy, '.buy-list-row')).toMatch(/flex-wrap:\s*wrap/);
    expect(largeText(buy, '.buy-list-actions .btn')).toMatch(/max-width:\s*100%/);
    expect(largeText(buy, '.buy-list-actions .btn')).toMatch(/white-space:\s*normal/);
  });

  it('the Upgrade plan scrolls as a whole and its summary lines wrap', () => {
    const plan = 'UpgradePlanSheet.css';
    expect(largeText(plan, '.modal-backdrop.upgrade-plan-backdrop > .upgrade-plan-modal')).toMatch(
      /overflow-y:\s*auto/
    );
    expect(largeText(plan, '.upgrade-plan-panes')).toMatch(/flex:\s*none/);
    expect(largeText(plan, '.upgrade-plan-spend')).toMatch(/flex-wrap:\s*wrap/);
    expect(largeText(plan, '.upgrade-plan-line')).toMatch(/flex-wrap:\s*wrap/);
    expect(largeText(plan, '.upgrade-plan-line-key')).toMatch(/flex:\s*1 1 100%/);
    expect(largeText(plan, '.upgrade-plan-row-main .upgrade-plan-keep')).toMatch(
      /white-space:\s*normal/
    );
  });
});
