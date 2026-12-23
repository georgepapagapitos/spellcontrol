// @vitest-environment node
/**
 * Guard (E1198): the phone binder editor's preview strip is a child of a
 * scrolling flex column, so without `flex: none` a long form shrank it to half
 * its height and the thumbnail and text spilled over its border. happy-dom
 * performs no layout, so the rule itself is the thing to pin.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'components',
    'binder',
    'BinderEditorPreviewStrip.css'
  ),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

describe("the binder editor's preview strip", () => {
  it('is never shrunk by the form around it', () => {
    const idx = css.indexOf('.binder-editor-preview-strip {');
    expect(idx, 'no .binder-editor-preview-strip rule').toBeGreaterThan(-1);
    expect(css.slice(idx, css.indexOf('}', idx))).toMatch(/flex:\s*none;/);
  });
});
