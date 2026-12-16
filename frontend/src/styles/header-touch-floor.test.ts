/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cssRules, decl, rulesFor } from '@/test/css-rules';

/**
 * The desktop header takes over from the tab bar at 1024px, and a touch
 * screen that wide (an iPad in landscape) is a coarse pointer. The header was
 * built for a mouse: nav links 38px, Search and Rules 37, the avatar 40, the
 * brand 26, and the editor's undo/redo 32px wide, while the tab bar one pixel
 * narrower had 44px targets (layout audit L1, 2026-12-15). STYLE_GUIDE
 * § Other responsive rules: 44px on coarse pointers for anything tappable.
 */
const here = dirname(fileURLToPath(import.meta.url));
const coarse = (at: string[]) => at.some((a) => /\(pointer:\s*coarse\)/.test(a));

describe('desktop header touch floor', () => {
  const rules = cssRules(join(here, 'settings-sync.css'));

  it.each(['.site-brand', '.site-nav-settings', '.site-header .site-nav-link'])(
    '%s takes the touch-target min-height on a coarse pointer',
    (selector) => {
      const found = rulesFor(rules, selector, coarse).map((r) => decl(r.body, 'min-height'));
      expect(found).toContain('var(--touch-target)');
    }
  );

  it('the avatar trigger pads its 28px circle out to 44px', () => {
    const [rule] = rulesFor(rules, '.site-avatar-menu-trigger', coarse);
    // 28px avatar + 2 x --space-2 (8px) = 44.
    expect(decl(rule.body, 'padding')).toBe('var(--space-2)');
  });

  it("the deck editor's icon-only undo/redo are 44px wide on a coarse pointer", () => {
    const editor = cssRules(join(here, 'deck-builder-editor.css'));
    const widths = rulesFor(editor, '.deck-editor-icon-btn', coarse).map((r) =>
      decl(r.body, 'min-width')
    );
    expect(widths).toContain('var(--touch-target)');
  });
});
