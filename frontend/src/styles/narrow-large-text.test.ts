/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules } from '../test/css-rules';

// Guard (E1235, E1230): at 320px with 200% text, on main, the shared suggestion
// row ran about 217px off the side (its body was 0px wide), the Buy list showed
// no rows and pushed "Buy on TCGPlayer" off the edge, and the Upgrade plan gave
// its list no height and ran the spend and Estimate lines off the side. All
// three live in overlays or lists that `@container page` can't reach, so each
// asks its own width in em, which is narrow only under large text.
const deck = join(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'deck');

/** The declarations of `selector` inside the file's queries on `query`. */
function narrow(file: string, query: string, selector: string): string {
  return cssRules(join(deck, file))
    .filter((r) => r.at.some((a) => a.includes(query)) && r.selectors.includes(selector))
    .map((r) => r.body)
    .join(';');
}

const ROW = 'suggest-row (max-width: 12em)';
const BUY = 'buy-list (max-width: 17em)';
const PLAN = 'upgrade-plan (max-width: 17em)';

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
    const base = cssRules(join(deck, row)).find(
      (r) => r.at.length === 0 && r.selectors.includes('.deck-card-row')
    );
    expect(base?.body).toMatch(/flex-wrap:\s*wrap/);
    expect(base?.body).toMatch(/container:\s*suggest-row \/ inline-size/);
    // min-width, not flex-basis: the Coach feed sets a more specific basis.
    expect(narrow(row, ROW, '.deck-card-row > .deck-card-row-body')).toMatch(/min-width:\s*100%/);
    expect(narrow(row, ROW, '.deck-card-row .deck-card-row-badges *')).toMatch(
      /white-space:\s*normal/
    );
    expect(narrow(row, ROW, '.deck-card-row > .deck-card-row-act')).toMatch(
      /white-space:\s*normal/
    );
  });

  it('the Buy list scrolls as a whole and its buttons fit the dialog', () => {
    const buy = 'BuyListDialog.css';
    expect(narrow(buy, BUY, '.buy-list-dialog')).toMatch(/overflow-y:\s*auto/);
    expect(narrow(buy, BUY, '.buy-list-rows')).toMatch(/flex:\s*none/);
    expect(narrow(buy, BUY, '.buy-list-row')).toMatch(/flex-wrap:\s*wrap/);
    expect(narrow(buy, BUY, '.buy-list-actions .btn')).toMatch(/max-width:\s*100%/);
    expect(narrow(buy, BUY, '.buy-list-actions .btn')).toMatch(/white-space:\s*normal/);
  });

  it('the Upgrade plan scrolls as a whole and its summary lines wrap', () => {
    const plan = 'UpgradePlanSheet.css';
    expect(
      narrow(plan, PLAN, '.modal-backdrop.upgrade-plan-backdrop > .upgrade-plan-modal')
    ).toMatch(/overflow-y:\s*auto/);
    expect(narrow(plan, PLAN, '.upgrade-plan-panes')).toMatch(/flex:\s*none/);
    expect(narrow(plan, PLAN, '.upgrade-plan-spend')).toMatch(/flex-wrap:\s*wrap/);
    expect(narrow(plan, PLAN, '.upgrade-plan-line')).toMatch(/flex-wrap:\s*wrap/);
    expect(narrow(plan, PLAN, '.upgrade-plan-line-key')).toMatch(/flex:\s*1 1 100%/);
    expect(narrow(plan, PLAN, '.upgrade-plan-row-main .upgrade-plan-keep')).toMatch(
      /white-space:\s*normal/
    );
  });
});

// E1247: what the deck page still cut at the same size.
describe('large text on a narrow screen, the deck page', () => {
  const src = join(deck, '..', '..');
  const rules = (file: string) => cssRules(join(src, file));
  const inQuery = (file: string, query: string, selector: string) =>
    rules(file)
      .filter((r) => r.at.some((a) => a.includes(query)) && r.selectors.includes(selector))
      .map((r) => r.body)
      .join(';');
  const base = (file: string, selector: string) =>
    rules(file)
      .filter((r) => r.at.length === 0 && r.selectors.includes(selector))
      .map((r) => r.body)
      .join(';');

  it('a deck check label breaks rather than run past the screen', () => {
    const label = base('components/deck/DeckIdentityCard.css', '.deck-identity-card-check-label');
    expect(label).toMatch(/min-width:\s*0/);
    expect(label).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('a suggestion name gets a line of its own and wraps', () => {
    const file = 'styles/deck-builder-analysis-panel.css';
    const query = 'analysis-suggest (max-width: 12em)';
    expect(base(file, '.deck-analysis-suggest-row')).toMatch(/container:\s*analysis-suggest/);
    expect(inQuery(file, query, '.deck-analysis-suggest-body')).toMatch(/grid-column:\s*1 \/ -1/);
    expect(inQuery(file, query, '.deck-analysis-suggest-name')).toMatch(/white-space:\s*normal/);
  });

  it('the card preview gives the name its own line beside a long price', () => {
    const file = 'styles/footer-card-preview.css';
    const query = 'preview-head (max-width: 12em)';
    expect(base(file, '.card-preview-head')).toMatch(/container:\s*preview-head/);
    expect(inQuery(file, query, '.card-preview-name-row')).toMatch(/flex-wrap:\s*wrap/);
    expect(inQuery(file, query, '.card-preview-name')).toMatch(/flex-basis:\s*100%/);
    expect(inQuery(file, query, '.card-preview-name')).toMatch(/white-space:\s*normal/);
  });
});
