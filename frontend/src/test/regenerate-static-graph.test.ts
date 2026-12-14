// The decks index offers Regenerate on every generated deck, so it loads
// lib/deck/regenerate-prefill and, through it, lib/deck/format-owned-settings.
// Neither may reach the deck-builder store or the generator: the store imports
// cardSwap, which imports the 5,000-line deckGenerator, and E1143's first cut
// put all of it on the /decks index through one `defaultCustomization` import.
// Fix: take a number from deck-builder/lib/constants/customization-defaults,
// a lookup from a lazy `import()`, never a static import of either.

import { describe, expect, it } from 'vitest';
import { join, relative, sep } from 'node:path';
import { SRC, valueImports } from './import-graph';

function staticGraph(entry: string): string[] {
  const seen = new Set<string>([entry]);
  const queue = [entry];
  while (queue.length) {
    for (const next of valueImports(queue.pop()!)) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return [...seen].map((f) => relative(SRC, f).split(sep).join('/'));
}

describe.each(['lib/deck/regenerate-prefill.ts', 'lib/deck/format-owned-settings.ts'])(
  '%s static import graph',
  (entry) => {
    const graph = staticGraph(join(SRC, entry));

    it('reaches the modules it is asserting against', () => {
      expect(graph).toContain('deck-builder/lib/constants/archetypes.ts');
    });

    it('does not reach the deck-builder store or its services', () => {
      expect(graph.filter((f) => /^deck-builder\/(store|services)\//.test(f))).toEqual([]);
    });
  }
);
