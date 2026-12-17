// @vitest-environment happy-dom
// Guard (E1167): an analysis that ran without EDHREC is a failed suggestions
// load in Add cards, not an empty one. Since analysis v14 an unreachable
// EDHREC no longer fails the analysis: it persists with `edhrecMissing`, so
// the deck reads 'ready' with no staples, and the Suggestions tab said "Your
// deck already runs the staples for this commander" instead of the shared
// LoadError with Retry. CardSearchPanel's own tests cover what it renders for
// `suggestionsFailed`; this pins what the deck editor passes it.
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import type { Deck } from '@/store/decks';
import { useDeckCardRenderers } from './use-deck-card-renderers';

const panelProps = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('@/components/deck/CardSearchPanel', () => ({
  CardSearchPanel: (props: Record<string, unknown>) => {
    panelProps.current = props;
    return null;
  },
}));
vi.mock('@/components/deck/BuildTimeCoachStrip', () => ({ BuildTimeCoachStrip: () => null }));
vi.mock('@/components/deck/DeckAiRefine', () => ({ DeckAiRefine: () => null }));
vi.mock('./AddZoneToggle', () => ({ AddZoneToggle: () => null }));

const deck = {
  id: 'd1',
  name: 'Korvold',
  format: 'commander',
  commander: { name: 'Korvold, Fae-Cursed King' },
  cards: [],
} as unknown as Deck;

function panelFor(analysisState: 'pending' | 'ready' | 'error', edhrecMissing: boolean) {
  const retry = vi.fn();
  const args = {
    addZone: 'main',
    setAddZone: () => {},
    formatConfig: DECK_FORMAT_CONFIGS.commander,
    buildTimeNudge: { nudge: null, notifyMainboardAdd: () => {}, dismiss: () => {} },
    deck,
    commanderColorIdentity: [],
    commanderNames: [],
    existingCardCounts: new Map(),
    atCopyLimit: () => false,
    binderByCardName: new Map(),
    mainboardComboData: null,
    analysisState,
    bracketAnalysis: { status: 'ready', retry, missesCombos: false, edhrecMissing },
    refinePool: [],
    refineAlternatives: new Map(),
    collectionCards: [],
  } as unknown as Parameters<typeof useDeckCardRenderers>[0];
  function Harness() {
    const { renderAddPanelContent } = useDeckCardRenderers(args);
    return <>{renderAddPanelContent(() => {})}</>;
  }
  render(<Harness />);
  return { props: panelProps.current, retry };
}

describe('Add cards suggestions when EDHREC did not answer', () => {
  it('an analysis persisted without EDHREC is a failed load with Retry', () => {
    const { props, retry } = panelFor('ready', true);
    expect(props.suggestionsFailed).toBe(true);
    expect(props.onRetrySuggestions).toBe(retry);
  });

  it('a failed first analysis is still a failed load', () => {
    const { props, retry } = panelFor('error', false);
    expect(props.suggestionsFailed).toBe(true);
    expect(props.onRetrySuggestions).toBe(retry);
  });

  it('an analysis that had EDHREC is not a failure', () => {
    const { props } = panelFor('ready', false);
    expect(props.suggestionsFailed).toBe(false);
    expect(props.onRetrySuggestions).toBeUndefined();
  });
});
