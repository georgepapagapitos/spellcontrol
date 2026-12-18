// @vitest-environment happy-dom
// Guard (E1167): an analysis that ran without EDHREC is a failed suggestions
// load in Add cards, not an empty one. Since analysis v14 an unreachable
// EDHREC no longer fails the analysis: it persists with `edhrecMissing`, so
// the deck reads 'ready' with no staples, and the Suggestions tab said "Your
// deck already runs the staples for this commander" instead of the shared
// LoadError with Retry. E1174 told the reasons apart: a commander EDHREC has
// no page for gets no Retry, and a page being fetched again is pending.
// suggestions-results-parts.test.tsx covers what the panel renders for
// `suggestionsMissing`; this pins what the deck editor passes it.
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

function panelFor(
  analysisState: 'pending' | 'ready' | 'error',
  edhrecMissing: 'no-page' | 'unreachable' | 'offline' | 'loading' | null
) {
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
  it('an analysis persisted with EDHREC unreachable is a failed load with Retry', () => {
    const { props, retry } = panelFor('ready', 'unreachable');
    expect(props.suggestionsMissing).toBe('unreachable');
    expect(props.onRetrySuggestions).toBe(retry);
  });

  it('a failed first analysis is still a failed load', () => {
    const { props, retry } = panelFor('error', null);
    expect(props.suggestionsMissing).toBe('unreachable');
    expect(props.onRetrySuggestions).toBe(retry);
  });

  it('a commander EDHREC has no page for gets no Retry', () => {
    const { props } = panelFor('ready', 'no-page');
    expect(props.suggestionsMissing).toBe('no-page');
    expect(props.onRetrySuggestions).toBeUndefined();
  });

  it('offline keeps Retry', () => {
    const { props, retry } = panelFor('ready', 'offline');
    expect(props.suggestionsMissing).toBe('offline');
    expect(props.onRetrySuggestions).toBe(retry);
  });

  it('a page being fetched again is pending, not its stale reason', () => {
    const { props } = panelFor('ready', 'loading');
    expect(props.suggestionsPending).toBe(true);
    expect(props.suggestionsMissing).toBeNull();
    expect(props.onRetrySuggestions).toBeUndefined();
  });

  it('an analysis that had EDHREC is not a failure', () => {
    const { props } = panelFor('ready', null);
    expect(props.suggestionsMissing).toBeNull();
    expect(props.suggestionsPending).toBe(false);
    expect(props.onRetrySuggestions).toBeUndefined();
  });
});
