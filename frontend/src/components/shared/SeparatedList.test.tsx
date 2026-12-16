// @vitest-environment happy-dom
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KeepTogether, SeparatedList } from './SeparatedList';

const items = (root: Element) => [...root.querySelectorAll(':scope > .sep-list > .sep-list-item')];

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
    expect(p.textContent).toBe('607 cards · 50 decks · 3 binders');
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
    expect(items(container.querySelector('p')!).map((li) => li.textContent)).toEqual([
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

  it('KeepTogether wraps its label in one no-wrap span', () => {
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
  const rule = (sel: string) =>
    css.match(new RegExp(`(?:^|\\n)${sel.replace(/[.:]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

  it('breaks only between facts', () => {
    expect(rule('.sep-list')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.sep-list-item')).toMatch(/white-space:\s*nowrap/);
    expect(rule('.keep-together')).toMatch(/white-space:\s*nowrap/);
  });

  it("clips the dot that opens a wrapped line, and lines every line's text up", () => {
    const list = rule('.sep-list');
    expect(list).toMatch(/margin-inline-start:\s*calc\(-1 \* var\(--sep-list-dot\)\)/);
    expect(list).toMatch(/clip-path:\s*inset\([^;]*var\(--sep-list-dot\)/);
    expect(rule('.sep-list-item:first-child')).toMatch(
      /padding-inline-start:\s*var\(--sep-list-dot\)/
    );
    expect(rule('.sep-list-dot')).toMatch(/width:\s*var\(--sep-list-dot\)/);
  });
});
