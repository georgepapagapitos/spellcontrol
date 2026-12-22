import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function components(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return components(path);
    return e.name.endsWith('.tsx') && !e.name.includes('.test.') ? [path] : [];
  });
}

// A phone labels its return key "return" unless the field says what it does.
describe('a field that acts on Enter', () => {
  it("labels the phone's return key", () => {
    const offenders: string[] = [];
    for (const file of components(SRC)) {
      const source = ts.createSourceFile(
        file,
        readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
      );
      const visit = (node: ts.Node) => {
        if (
          (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
          node.tagName.getText() === 'input'
        ) {
          const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
          const named = (name: string) => attrs.find((a) => a.name.getText() === name);
          if (named('onKeyDown')?.getText().includes("'Enter'") && !named('enterKeyHint')) {
            const { line } = source.getLineAndCharacterOfPosition(node.getStart());
            offenders.push(`${relative(SRC, file)}:${line + 1}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(offenders, 'add enterKeyHint: "done", "go", "search" or "send"').toEqual([]);
  });
});
