/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

// Guard (E1164 review): every `@container` query names the container it asks
// (STYLE_GUIDE § Responsive, "A container query names its container").
//
// WHY. An unnamed size query answers to the NEAREST ancestor container of a
// matching type, whatever it is. Until E1164 a component with no container of
// its own had none above it, so its query never matched. Then `.app-main`
// became the `page` container for large text, and every such query would have
// started answering to the page instead. The sweep found none that did (each
// rendered site had its own container), but nothing stopped the next one.
// A named query asks only its own container and stays off when that is
// missing, so a new container higher up can never capture it.
//
// The files below predate the rule. Their queries are all height, aspect or
// width-and-height queries inside a play seat (`.player-panel-cell`, a size
// container on every seat) or rules on the daily page, which sits inside the
// named `daily-page` container. Counts may only fall: a new query is written
// with a name, and a file whose count drops lowers its entry (the stale
// check), so the list only shrinks.
const BASELINE: Record<string, number> = {
  'components/play/BoardHighRoll.css': 4,
  'pages/DailyPage.css': 3,
  'styles/play-board.css': 5,
  'styles/play-counters-panel.css': 9,
  'styles/play-panel-menus.css': 4,
};

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..');

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? cssFiles(join(dir, e.name))
      : e.name.endsWith('.css')
        ? [join(dir, e.name)]
        : []
  );
}

/** `@container (…)` with no name before the condition, comments stripped. */
function unnamedContainerQueries(css: string): number {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...bare.matchAll(/@container\s+(\S)/g)].filter((m) => m[1] === '(').length;
}

const counts = new Map<string, number>();
for (const f of cssFiles(src)) {
  const n = unnamedContainerQueries(readFileSync(f, 'utf8'));
  if (n > 0) counts.set(relative(src, f).split(sep).join('/'), n);
}

describe('container queries name their container', () => {
  it('counts an unnamed query and skips a named one', () => {
    expect(unnamedContainerQueries('@container (max-width: 20rem) { a { b: c } }')).toBe(1);
    expect(unnamedContainerQueries('@container card (max-width: 20rem) { a { b: c } }')).toBe(0);
    expect(unnamedContainerQueries('/* @container (x) */ a { b: c }')).toBe(0);
  });

  it('no file adds an unnamed @container query', () => {
    const over = [...counts].filter(([f, n]) => n > (BASELINE[f] ?? 0));
    expect(over).toEqual([]);
  });

  it('the baseline only shrinks (lower an entry when its count drops)', () => {
    const stale = Object.entries(BASELINE).filter(([f, n]) => (counts.get(f) ?? 0) < n);
    expect(stale).toEqual([]);
  });
});
