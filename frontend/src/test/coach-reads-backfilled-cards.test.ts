/**
 * The deck checks read cards with `produced_mana` backfilled; the Coach's move
 * read the stored rows, so the two said opposite things about one color.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

describe('the Coach and the deck checks read the same card data', () => {
  it.each(['components/deck/use-deck-analysis.ts', 'pages/deck-editor/use-deck-analysis-data.ts'])(
    '%s backfills before it asks what the mana makes',
    (path) => {
      expect(source(path)).toContain('useProducedMana(');
    }
  );
});
