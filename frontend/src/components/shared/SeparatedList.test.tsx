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
    // Each later fact opens with the dot, hung from an anchor that holds
    // nothing else, so the text and the copy carry nothing extra.
    for (const item of [li[1], li[2]]) {
      const anchor = item.firstElementChild!;
      expect(anchor.className).toBe('sep-list-anchor');
      expect(anchor.children).toHaveLength(1);
      expect(anchor.firstElementChild?.className).toBe('sep-list-dot');
    }
    expect(text(p)).toBe('607 cards · 50 decks · 3 binders');
    expect(li[0].querySelector('.sep-list-anchor')).toBeNull();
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
  // Unlimited" in a monospace host at 200%; board E1165): with only the
  // first fact inset, its wrapped lines started in the clipped strip and lost
  // their first letter ("nlimited"). Every fact keeps the inset, and the dot
  // hangs back over it.
  //
  // Where the dot hangs from (PR #3357, rounds 1 to 4), each placement
  // measured in Chrome:
  // - In the flow, as a box before the text (main): a first word too long
  //   for the rest of the dot's line moved down and left the dot alone on
  //   the line above (130 lone dots across the data-variant matrix). A word
  //   joiner after the box does not stop that break.
  // - Absolute against the fact's box (round 1): pinned to the box's top,
  //   which a link with an icon or a 44px button makes taller than its text,
  //   so "Joined October 2026 · Edit profile" showed the dot 11-14px above
  //   the words.
  // - Absolute against an empty inline anchor at the start of the text
  //   (now): the anchor's box is the text's line, so the dot's center is
  //   within 0.2px of main's for a plain, a link-with-icon and a button fact,
  //   and nothing in the flow sits between it and the first word, so a long
  //   first word keeps its dot (0 lone dots in the matrix). happy-dom can't
  //   lay out, so this guard holds that structure.
  it('a fact wider than the line keeps every letter, and the dot rides the text line', () => {
    const item = rule('.sep-list-item');
    expect(item).toMatch(/box-sizing:\s*border-box/);
    // The fact's box is never what the dot is placed against.
    expect(item).not.toMatch(/position:/);
    expect(rule('.sep-list-anchor')).toMatch(/position:\s*relative/);
    const dot = rule('.sep-list-dot');
    expect(dot).toMatch(/position:\s*absolute/);
    // Spans the anchor's line, its right edge at the text's start.
    expect(dot).toMatch(/inset-block:\s*0/);
    expect(dot).toMatch(/inset-inline-end:\s*0/);
    expect(dot).not.toMatch(/inset-block-start|inset-inline-start|top:|left:/);
    expect(dot).toMatch(/align-items:\s*center/);
    // No rule takes the inset off one fact and not the rest.
    expect(rule('.sep-list-item:first-child')).toBe('');
    // The single-line form has no strip: its facts and dots sit in the flow.
    expect(rule('.sep-list.is-truncate > .sep-list-item')).toMatch(/padding-inline-start:\s*0/);
    expect(css).toMatch(
      /\.sep-list\.is-truncate \.sep-list-anchor,\s*\.sep-list\.is-truncate \.sep-list-dot\s*\{\s*position:\s*static;?\s*\}/
    );
  });
});
