/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => readFileSync(join(src, f), 'utf8');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Controls that live inside a line of text (a sentence, a table cell, a
 * heading) can't take a `min-height` without pushing that line apart, so they
 * meet the coarse-pointer floor with a centered `::after` ghost instead
 * (STYLE_GUIDE § Responsive). This shipped with no floor at all (T152 W8d):
 * the rename button that is the pod's name in the pod hub's heading had
 * `padding: 0`.
 */
const CASES: Array<[file: string, selector: string]> = [
  ['pages/PodHubPage.css', '.pod-hub-name-btn'],
  // `variant="link"`: every link button, which by definition sits in text.
  ['styles/forms-banners.css', '.btn-link'],
  // A plain link in a sentence, which keeps the prose look.
  ['styles/forms-banners.css', '.text-link'],
  // A keyword in a card's rules text, which opens what the rule says.
  ['components/card/RulesText.css', '.keyword-term'],
  // A rename control inside a heading.
  ['components/shared/InlineRename.css', '.inline-rename-btn'],
  // The card / deck / binder counts under Home's value line.
  ['components/home/HomeHero.css', '.home-hero-scale-link'],
];

describe('inline controls meet the coarse touch floor', () => {
  for (const [file, selector] of CASES) {
    it(`${selector} carries a 44px ghost under a coarse pointer`, () => {
      const css = read(file);
      const sel = escape(selector);
      // The ghost is one selector list in the shared sheet (forms-banners.css),
      // so the host is found inside the list, not in its own file.
      const ghost = new RegExp(
        `@media \\(pointer: coarse\\)\\s*\\{[^@]*?(?:^|[\\s,{])${sel}::after\\s*(?:,[^{}]*)?\\{([^}]*)\\}`
      ).exec(read('styles/forms-banners.css'))?.[1];
      expect(ghost, `no coarse ${selector}::after ghost in styles/forms-banners.css`).toBeTruthy();
      expect(ghost).toContain('position: absolute');
      expect(ghost).toContain('height: 44px');
      expect(ghost).toMatch(/min-width:\s*44px/);
      expect(ghost).toContain('translate(-50%, -50%)');
      // The ghost centers on its own control only if that control is a
      // positioning context.
      expect(css).toMatch(new RegExp(`\\n${sel}\\s*\\{[^}]*position:\\s*relative`));
    });
  }
});

// A link button that is NOT in a line of text: the ghost alone overlaps the
// next row's own ghost there, so it takes the height for real.
describe('a standalone link button takes a real row', () => {
  it('the bracket notice "Got it" is 44px tall under a coarse pointer', () => {
    expect(read('components/deck/BracketBreakdown.css')).toMatch(
      /@media \(pointer: coarse\)\s*\{[^@]*\.bracket-update-notice-actions \.btn-link\s*\{[^}]*min-height:\s*44px/
    );
  });
});
