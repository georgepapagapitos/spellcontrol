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
const body = (selector: string) =>
  new RegExp(`${selector.replace(/\./g, '\\.')} \\{([^}]*)\\}`).exec(short)?.[1] ?? '';

describe('replace prompt on a screen short for its text size', () => {
  it('scrolls the whole sheet', () => {
    expect(body('.card-picker-sheet.deck-size-prompt')).toMatch(/overflow-y:\s*auto/);
  });

  it('gives the suggestions their full height', () => {
    const rule = body('.deck-size-prompt .deck-size-prompt-body');
    expect(rule).toMatch(/flex:\s*0 0 auto/);
    expect(rule).toMatch(/overflow-y:\s*visible/);
  });
});

describe('replace prompt rows at large text', () => {
  const rule = (selector: string) =>
    new RegExp(`\\n${selector.replace(/\./g, '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';

  it('lets the button drop to its own line', () => {
    expect(rule('.deck-size-prompt-row')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.deck-size-prompt-row > .text-stack')).toMatch(/flex:\s*1 1 6rem/);
  });
});
