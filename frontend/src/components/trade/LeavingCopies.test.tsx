// @vitest-environment happy-dom
/** E1238: the list is the settlement's own plan, and calls out another kind. */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { EnrichedCard } from '@/types/index';
import { useCollectionStore } from '@/store/collection';
import { useDecksStore } from '@/store/decks';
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

  it('shows nothing when no copy leaves', () => {
    const { container } = render(<LeavingCopies give={[]} title="Leaves:" />);
    expect(container.textContent).toBe('');
  });
});
