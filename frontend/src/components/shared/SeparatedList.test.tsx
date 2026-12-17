// @vitest-environment happy-dom
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KeepTogether, SeparatedList } from './SeparatedList';

const items = (root: Element) => [...root.querySelectorAll(':scope > .sep-list > .sep-list-item')];
// The dot is padded with no-break spaces; read them as plain spaces.
const text = (el: Element) => (el.textContent ?? '').replace(/\u00A0/g, ' ');

describe('SeparatedList', () => {
  it('renders one item per fact, each after the first led by its dot', () => {
    const { container } = render(
      <p>
        <SeparatedList>
          {'607 cards'}
          <a href="/decks">50 decks</a>
          {'3 binders'}
        </SeparatedList>
      </p>
    );
    const p = container.querySelector('p')!;
    const li = items(p);
    expect(li).toHaveLength(3);
    expect(li[0].querySelector('.sep-list-dot')).toBeNull();
    expect(li[1].firstElementChild?.className).toBe('sep-list-dot');
    expect(li[2].firstElementChild?.className).toBe('sep-list-dot');
    expect(text(p)).toBe('607 cards · 50 decks · 3 binders');
  });

  it('is a list of facts to assistive tech, with the dots hidden', () => {
    const { container } = render(
      <p>
        <SeparatedList>
          {'Commander'}
          {'31 cards'}
        </SeparatedList>
      </p>
    );
    const list = container.querySelector('.sep-list')!;
    expect(list.getAttribute('role')).toBe('list');
    expect(items(container.querySelector('p')!).map((li) => li.getAttribute('role'))).toEqual([
      'listitem',
      'listitem',
    ]);
    expect(list.querySelector('.sep-list-dot')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('truncate marks the single-line form; plain drops the list roles', () => {
    const { container } = render(
      <h2>
        <SeparatedList truncate plain>
          {"Who's in"}
          {'Friday night'}
        </SeparatedList>
      </h2>
    );
    const list = container.querySelector('.sep-list')!;
    expect(list.className).toBe('sep-list is-truncate');
    expect(list.getAttribute('role')).toBeNull();
    expect(items(container.querySelector('h2')!).map((li) => li.getAttribute('role'))).toEqual([
      null,
      null,
    ]);
    expect(text(container.querySelector('h2')!)).toBe("Who's in · Friday night");
  });

  it('drops empty facts and flattens fragments, so callers never count dots', () => {
    const cond = false;
    const { container } = render(
      <p>
        <SeparatedList>
          {'Commander'}
          {cond && 'hidden'}
          {null}
          {''}
          <>
            {'31 cards'}
            {'$135.97'}
          </>
        </SeparatedList>
      </p>
    );
    expect(items(container.querySelector('p')!).map(text)).toEqual([
      'Commander',
      ' · 31 cards',
      ' · $135.97',
    ]);
  });

  it('puts the lead in front of the first fact without a dot', () => {
    const { container } = render(
      <p>
        <SeparatedList lead={<span className="pips">WU</span>}>
          {'Commander'}
          {'31 cards'}
        </SeparatedList>
      </p>
    );
    const first = items(container.querySelector('p')!)[0];
    expect(first.firstElementChild?.className).toBe('pips');
    expect(first.textContent).toBe('WUCommander');
  });

  it('still shows the lead with no facts', () => {
    const { container } = render(
      <p>
        <SeparatedList lead={<span className="pips">G</span>}>{null}</SeparatedList>
      </p>
    );
    expect(container.querySelector('.pips')).not.toBeNull();
  });

  it('KeepTogether wraps its label in one span', () => {
    const { container } = render(
      <p>
        Reads as <KeepTogether>Bracket 5 · Unlimited</KeepTogether>.
      </p>
    );
    expect(container.querySelector('.keep-together')?.textContent).toBe('Bracket 5 · Unlimited');
  });
});

// The geometry that keeps a dot off a line's edge (the DOM above can't show it).
describe('SeparatedList.css', () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'SeparatedList.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  // The declarations of the block whose selector is exactly `sel`: a plain
  // string comparison, so no selector is ever turned into a pattern.
  const rule = (sel: string) =>
    [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].find((m) => m[1].trim() === sel)?.[2] ?? '';

  // A fact or label that fits moves whole (an inline-block breaks only
  // around itself); one wider than the line is capped at it and wraps inside,
  // so nothing overflows. `nowrap` would let a 60-character fact run past a
  // 320px line, and flex would put each fact on its own line when copied.
  it('keeps a fact whole when it fits and never lets one run past the line', () => {
    for (const sel of ['.sep-list-item', '.keep-together']) {
      expect(rule(sel)).toMatch(/display:\s*inline-block/);
      expect(rule(sel)).toMatch(/max-width:\s*100%/);
    }
    // A label breaks only when wider than the line. A fact does too, and with
    // `anywhere` its long words don't widen the list's narrowest width
    // (E1165), so a shrinking host stops at its widest Figure.
    expect(rule('.keep-together')).toMatch(/overflow-wrap:\s*break-word/);
    expect(rule('.sep-list-item')).toMatch(/overflow-wrap:\s*anywhere/);
    // Only the single-line form (`truncate`) keeps to one line. The dot also
    // does, but it is the same three characters everywhere, never a fact: a
    // dot free to wrap broke onto lines of its own in a monospace host. A
    // `Figure` (a price, a move, a count) never breaks inside itself (E1165).
    const nowrap = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)]
      .filter((m) => /nowrap/.test(m[2]))
      .map((m) => m[1].trim());
    expect(nowrap).toEqual(['.sep-list-dot', '.sep-list.is-truncate', '.figure']);
    expect(rule('.sep-list')).not.toMatch(/display:\s*(inline-)?flex/);
  });

  // A host that cuts its text with an ellipsis can't cut a block list: the
  // facts were hard-clipped mid-letter on the Play home's live game row.
  it('the single-line form draws its own ellipsis inside the facts', () => {
    const one = rule('.sep-list.is-truncate');
    expect(one).toMatch(/overflow:\s*hidden/);
    expect(one).toMatch(/text-overflow:\s*ellipsis/);
    expect(one).toMatch(/clip-path:\s*none/);
    expect(rule('.sep-list.is-truncate > .sep-list-item')).toMatch(/display:\s*inline;/);
  });

  it("clips the dot that opens a wrapped line, and lines every line's text up", () => {
    const list = rule('.sep-list');
    expect(list).toMatch(/margin-inline-start:\s*calc\(-1 \* var\(--sep-list-dot\)\)/);
    expect(list).toMatch(/clip-path:\s*inset\([^;]*var\(--sep-list-dot\)/);
    expect(rule('.sep-list-item')).toMatch(/padding-inline-start:\s*var\(--sep-list-dot\)/);
    expect(rule('.sep-list-dot')).toMatch(/width:\s*var\(--sep-list-dot\)/);
  });

  // A fact wider than the line (a binder name with no space, "Bracket 5 ·
  // Unlimited" in a monospace host at 200%; board E1165). With the dot in the
  // flow, the fact's wrapped lines started in the clipped strip and lost
  // their first letter ("nlimited"), and a first word too long for the rest
  // of the dot's line moved down and left the dot alone on a blank line.
  // Every fact keeps the inset, and the dot hangs in it out of the flow.
  it('a fact wider than the line keeps every letter and no dot sits on a line alone', () => {
    const item = rule('.sep-list-item');
    expect(item).toMatch(/position:\s*relative/);
    expect(item).toMatch(/box-sizing:\s*border-box/);
    const dot = rule('.sep-list-dot');
    expect(dot).toMatch(/position:\s*absolute/);
    expect(dot).toMatch(/inset-inline-start:\s*0/);
    expect(dot).toMatch(/inset-block-start:\s*0/);
    // No rule takes the inset off one fact and not the rest (the old
    // first-child-only inset is what left wrapped lines in the strip).
    expect(rule('.sep-list-item:first-child')).toBe('');
    // The single-line form has no strip: its facts and dots are in the flow.
    expect(rule('.sep-list.is-truncate > .sep-list-item')).toMatch(/padding-inline-start:\s*0/);
    expect(rule('.sep-list.is-truncate .sep-list-dot')).toMatch(/position:\s*static/);
  });
});
