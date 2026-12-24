/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Guard for E1226: at 390px with 200% text the replace-when-full prompt's header
// (title, question, incoming card) and its stacked footer buttons filled the
// whole sheet. The one scroll region between them measured 48px, its own
// padding, so the suggestions and "Pick another card…" were unreachable. When
// the height is short in `em` (which follows the text size), the sheet itself
// must scroll and the body must take its natural height.
const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(src, 'components/deck/DeckSizePrompt.css'), 'utf8');

const short = /@media \(max-height: \d+em\) \{([\s\S]*?\})\s*\}/.exec(css)?.[1] ?? '';
/** The declarations of the rule opening with `selector {` on its own line. */
function block(within: string, selector: string): string {
  const at = within.indexOf(`${selector} {`);
  return at < 0 ? '' : within.slice(at, within.indexOf('}', at));
}

describe('replace prompt on a screen short for its text size', () => {
  it('scrolls the whole sheet', () => {
    expect(block(short, '.card-picker-sheet.deck-size-prompt')).toMatch(/overflow-y:\s*auto/);
  });

  it('gives the suggestions their full height', () => {
    const rule = block(short, '.deck-size-prompt .deck-size-prompt-body');
    expect(rule).toMatch(/flex:\s*0 0 auto/);
    expect(rule).toMatch(/overflow-y:\s*visible/);
  });
});

describe('replace prompt rows at large text', () => {
  it('lets the button drop to its own line', () => {
    expect(block(css, '\n.deck-size-prompt-row')).toMatch(/flex-wrap:\s*wrap/);
    expect(block(css, '\n.deck-size-prompt-row > .text-stack')).toMatch(/flex:\s*1 1 6rem/);
  });
});
