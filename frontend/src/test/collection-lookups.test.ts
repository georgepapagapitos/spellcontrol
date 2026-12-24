/**
 * Screens share the collection lookups in `lib/collection/derived.ts` (E1209):
 * an index built per component is another pass over the whole collection on
 * every change. New code in pages, components and hooks asks derived.ts; the
 * list below only shrinks.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const COLLECTION = '(?:collection|collectionCards|allCards|ownedCards)';
const PATTERNS = [
  /\bbuildAllocationMap\(/g,
  new RegExp(`new (?:Map|Set)\\(\\s*${COLLECTION}\\s*\\.(?:map|flatMap|filter)\\(`, 'g'),
  new RegExp(`for \\(const \\w+ of ${COLLECTION}\\)`, 'g'),
];

/** Call sites that predate the rule, as file: count. */
const ALLOWED: Record<string, number> = {
  'components/binder/BinderCardEditor.tsx': 1,
  'components/binder/BinderListView.tsx': 1,
  'components/card/PlayedInSection.tsx': 1,
  'components/collection/AddToDeckSheet.tsx': 1,
  'components/collection/card-list-table-actions.ts': 1,
  'components/collection/card-list-table-hooks.ts': 1,
  'components/deck/CardSearchPanel.tsx': 3,
  'components/deck/CommanderSearch.tsx': 1,
  'components/deck/DeckAnalysisPanel.tsx': 3,
  'components/deck/DeckAnalysisView.tsx': 1,
  'components/deck/ImportDeckDialog.tsx': 1,
  'components/deck/PartnerCommanderSelector.tsx': 1,
  'components/deck/customizer-collection.tsx': 1,
  'components/deck/deck-display-derive.ts': 1,
  'components/deck/owned-printings.ts': 1,
  'components/deck/use-deck-analysis.ts': 1,
  'components/deck/useSimilarCards.ts': 1,
  'components/home/PriceMoversCard.tsx': 1,
  'components/home/RecentlyAddedCard.tsx': 1,
  'components/profile/AvatarPickerSheet.tsx': 1,
  'components/search/CardSearchResults.tsx': 1,
  'components/share/DeckFeedbackView.tsx': 1,
  'components/share/SharedDeckSurface.tsx': 1,
  'lib/cube/use-owned-pool.ts': 1,
  'lib/deck/use-deck-generation.ts': 3,
  'lib/trade/use-trade-settlement.ts': 1,
  'pages/AdminPage.tsx': 1,
  'pages/CollectionCombosPage.tsx': 1,
  'pages/DeckGeneratePage.tsx': 1,
  'pages/DiscoverDecksPage.tsx': 1,
  'pages/cube/CubeDetailPage.tsx': 1,
  'pages/cube/CubeShoppingList.tsx': 2,
  'pages/cube/shared.tsx': 3,
  'pages/deck-editor/DeckEditorOverlays.tsx': 1,
  'pages/deck-editor/use-box-extras.ts': 1,
  'pages/deck-editor/use-deck-add-flow.ts': 2,
  'pages/deck-editor/use-deck-coach-apply.ts': 2,
  'pages/deck-editor/use-deck-commander-edits.ts': 2,
  'pages/deck-editor/use-deck-ownership.ts': 1,
  'pages/deck-editor/use-deck-printing-edits.ts': 3,
  'pages/deck-editor/use-deck-reallocation.ts': 2,
  'pages/deck-editor/use-deck-refine-data.ts': 1,
  'pages/deck-editor/use-deck-zone-edits.ts': 1,
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.tsx?$/.test(e.name) && !e.name.includes('.test.') ? [path] : [];
  });
}

/** Paths compare with `/` on Windows too. */
const nameOf = (path: string) => relative(SRC, path).replaceAll('\\', '/');

describe('collection lookups', () => {
  it('come from lib/collection/derived.ts in pages, components and hooks', () => {
    const found: Record<string, number> = {};
    for (const path of sources(SRC)) {
      const name = nameOf(path);
      if (!/^(pages|components)\//.test(name) && !/(^|\/)use-?[\w-]*\.tsx?$/i.test(name)) continue;
      const text = readFileSync(path, 'utf8');
      const n = PATTERNS.reduce((sum, p) => sum + (text.match(p)?.length ?? 0), 0);
      if (n) found[name] = n;
    }
    expect(found).toEqual(ALLOWED);
  });
});
