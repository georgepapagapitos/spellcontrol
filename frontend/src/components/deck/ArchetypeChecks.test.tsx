// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { render, renderHook, screen } from '@testing-library/react';
import type { ScryfallCard } from '@/deck-builder/types';
import { Archetype } from '@/deck-builder/types';
import { REAL } from '@/deck-builder/services/deckBuilder/archetypeChecks.fixtures';
import { useArchetypeChecks } from '@/lib/deck-analysis/use-archetype-checks';
import { ArchetypeCheckList } from './ArchetypeChecks';

vi.mock('@/lib/cards/card-tags', async () => {
  const { REAL: real } =
    await import('@/deck-builder/services/deckBuilder/archetypeChecks.fixtures');
  return {
    useCardTagsReady: () => true,
    getCardTags: (name: string) => real[name]?.tags ?? [],
  };
});

const deck = (size: number) =>
  [
    REAL['Viscera Seer'],
    ...Array.from({ length: 3 }, () => REAL['Blood Artist']),
    ...Array.from({ length: size - 4 }, () => REAL['Grizzly Bears']),
  ] as unknown as ScryfallCard[];
const commanders: ScryfallCard[] = [];

const checksFor = (cards: ScryfallCard[]) =>
  renderHook(() => useArchetypeChecks(cards, commanders, Archetype.ARISTOCRATS)).result.current;

describe('archetype checks', () => {
  it('states the check with its sample and no warning color', () => {
    const { container } = render(<ArchetypeCheckList checks={checksFor(deck(99))} />);
    expect(screen.getByText('Sacrifice outlets')).toBeTruthy();
    expect(
      screen.getByText(
        'Most Aristocrats decks run 4 or more repeatable sacrifice outlets. This one has 1.'
      )
    ).toBeTruthy();
    expect(
      screen.getByText(
        '11 of 12 EDHREC average aristocrats decks and 8 of 8 Archidekt lists run 4 or more.'
      )
    ).toBeTruthy();
    expect(container.querySelector('[class*="short"], [class*="warn"]')).toBeNull();
  });

  it('has nothing to say about an unfinished list', () => {
    expect(checksFor(deck(40))).toEqual([]);
  });
});
