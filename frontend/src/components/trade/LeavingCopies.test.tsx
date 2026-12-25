// @vitest-environment happy-dom
/** E1238: the list is the settlement's own plan, and calls out another kind. */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { BinderDef, EnrichedCard } from '@/types/index';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore, type Deck } from '@/store/decks';
import { LeavingCopies } from './LeavingCopies';

const card = (copyId: string, over: Partial<EnrichedCard> = {}) =>
  ({
    copyId,
    name: 'Sol Ring',
    oracleId: 'o-sol',
    scryfallId: 'sf',
    setCode: 'CMR',
    collectorNumber: '7',
    finish: 'nonfoil',
    purchasePrice: 1,
    ...over,
  }) as EnrichedCard;

const give = (quantity: number, language?: string) => [
  {
    oracleId: 'o-sol',
    name: 'Sol Ring',
    quantity,
    copies: Array.from({ length: quantity }, () => ({
      scryfallId: 'sf',
      finish: 'nonfoil',
      language,
    })),
  },
];

beforeEach(() => {
  useDecksStore.setState({ decks: [], hydrated: true });
  useCollectionStore.setState({ cards: [card('a'), card('b')], binders: [] });
});

describe('LeavingCopies', () => {
  it('counts copies alike in every way', () => {
    render(<LeavingCopies give={give(2)} title="Leaves:" />);
    expect(screen.getByRole('listitem').textContent).toBe(
      '2 × Sol Ring: CMR #7 · Non-foil · NM · English'
    );
  });

  it('says when the agreed language is not there', () => {
    render(<LeavingCopies give={give(1, 'ja')} title="Leaves:" />);
    expect(screen.getByText('Sol Ring: agreed Japanese; this one is English.')).toBeTruthy();
  });

  // Two copies alike but for what was paid, so the line shows which one leaves.
  const paid = () => card('paid', { acquiredPrice: 3, acquiredCurrency: 'USD' });
  const listed = () => screen.getByRole('listitem').textContent;

  it('takes the free copy over the one a deck holds', () => {
    useCollectionStore.setState({ cards: [card('held'), paid()] });
    useDecksStore.setState({
      decks: [
        {
          id: 'd',
          name: 'Elves',
          cards: [{ slotId: 's', card: { id: 'sf', name: 'Sol Ring' }, allocatedCopyId: 'held' }],
          sideboard: [],
          considering: [],
        } as unknown as Deck,
      ],
    });
    render(<LeavingCopies give={give(1)} title="Leaves:" />);
    expect(listed()).toContain('paid $3.00');
  });

  it('leaves a pinned copy in its binder', () => {
    useCollectionStore.setState({
      cards: [card('pinned'), paid()],
      binders: [{ id: 'b', pinnedCopyIds: ['pinned'] } as unknown as BinderDef],
    });
    render(<LeavingCopies give={give(1)} title="Leaves:" />);
    expect(listed()).toContain('paid $3.00');
  });

  it('finds a copy by its printing when the row has no card id', () => {
    useCollectionStore.setState({ cards: [card('a', { oracleId: undefined })] });
    render(<LeavingCopies give={give(1)} title="Leaves:" />);
    expect(listed()).toContain('CMR #7');
  });

  it('finds another printing of the card when the agreed one is gone', () => {
    useCollectionStore.setState({
      cards: [card('a', { scryfallId: 'other', setCode: 'LEA' })],
    });
    render(<LeavingCopies give={give(1)} title="Leaves:" />);
    expect(listed()).toContain('LEA #7');
  });

  it('mounts the live region empty, then fills it', () => {
    const container = document.body.appendChild(document.createElement('div'));
    const observer = new MutationObserver(() => {});
    observer.observe(container, { childList: true, subtree: true });
    render(<LeavingCopies give={give(1, 'ja')} title="Leaves:" />, { container });
    const status = container.querySelector('[role="status"]');
    // Text put in after the region is in the page is a change to the region.
    const filled = observer.takeRecords().some((r) => r.target === status && r.addedNodes.length);
    expect(filled).toBe(true);
  });

  it('shows nothing when no copy leaves', () => {
    const { container } = render(<LeavingCopies give={[]} title="Leaves:" />);
    expect(container.textContent).toBe('');
  });
});
