// @vitest-environment happy-dom
// A bracket describes a legal deck. Commander Spellbook marks a deck with a
// banned card "B" (the Mystic Intellect precon's Dockside Extortionist); the
// Bracket panel leads with the same fact instead of showing a bracket alone.

import 'fake-indexeddb/auto';
import { beforeEach, describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import type { BracketEstimation } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { DeckDisplay, type DeckDisplayCard } from './DeckDisplay';
import { BRACKET_UPDATE_SEEN_KEY } from './BracketUpdateNotice';

let seq = 0;
function mkCard(over: Partial<ScryfallCard> = {}): ScryfallCard {
  seq += 1;
  return {
    id: `sf-${seq}`,
    oracle_id: `o-${seq}`,
    name: `Card ${seq}`,
    mana_cost: '{1}',
    cmc: 1,
    type_line: 'Artifact',
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test Set',
    prices: {},
    legalities: { commander: 'legal' },
    ...over,
  } as ScryfallCard;
}

const ESTIMATION: BracketEstimation = {
  bracket: 2,
  label: 'Core',
  hardFloors: [],
  softScore: 20,
  breakdown: {
    gameChangerCount: 0,
    gameChangerNames: [],
    massLandDenialCount: 0,
    massLandDenialNames: [],
    extraTurnCount: 0,
    extraTurnNames: [],
    twoCardComboCount: 0,
    multiCardComboCount: 0,
    fastManaCount: 0,
    fastManaNames: [],
    tutorCount: 0,
    tutorNames: [],
    staxPieceCount: 0,
    staxPieceNames: [],
    averageCmc: 3,
    interactionCount: 5,
  },
};

function renderPower(cards: ScryfallCard[], sideboard: ScryfallCard[] = []) {
  return render(
    <MemoryRouter>
      <DeckDisplay
        title="Test deck"
        commander={mkCard({ name: 'Sevinne, the Chronoclasm', type_line: 'Legendary Creature' })}
        cards={cards.map((card): DeckDisplayCard => ({ slotId: `slot-${card.id}`, card }))}
        sideboard={sideboard.map((card): DeckDisplayCard => ({ slotId: `side-${card.id}`, card }))}
        deckId="deck-1"
        format="commander"
        activeView="power"
        analysisState="ready"
        bracketEstimation={ESTIMATION}
      />
    </MemoryRouter>
  );
}

describe('Bracket panel legality note', () => {
  // E1153: the one-time bracket update notice is also a note; mark it seen.
  beforeEach(() => localStorage.setItem(BRACKET_UPDATE_SEEN_KEY, '1'));

  it('leads with a banned card', () => {
    renderPower([
      mkCard(),
      mkCard({ name: 'Dockside Extortionist', legalities: { commander: 'banned' } }),
    ]);
    expect(screen.getByRole('note').textContent).toBe(
      "Dockside Extortionist isn't legal in Commander. The deck can't be played at any bracket until it is cut."
    );
  });

  it('says nothing when every card is legal', () => {
    renderPower([mkCard(), mkCard()]);
    expect(screen.queryByText(/legal in Commander/)).toBeNull();
  });

  // A Commander deck is the commander and the 99; its sideboard is a holding
  // pile. A banned card parked there used to print this note too.
  it('says nothing about a banned card in the sideboard', () => {
    renderPower(
      [mkCard(), mkCard()],
      [mkCard({ name: 'Dockside Extortionist', legalities: { commander: 'banned' } })]
    );
    expect(screen.queryByRole('note')).toBeNull();
  });
});

// E468: a 60-card format registers 15 sideboard cards. The banner names an
// overrun; Considering is a maybe pile and never counts toward it.
describe('Sideboard size banner', () => {
  const MODERN = { commander: 'legal', modern: 'legal' };
  function renderModern(sideboard: number, considering: number) {
    const row = (card: ScryfallCard, zone: string): DeckDisplayCard => ({
      slotId: `${zone}-${card.id}`,
      card,
    });
    return render(
      <MemoryRouter>
        <DeckDisplay
          title="Modern deck"
          commander={null}
          cards={[row(mkCard({ legalities: MODERN }), 'main')]}
          sideboard={Array.from({ length: sideboard }, () =>
            row(mkCard({ legalities: MODERN }), 'side')
          )}
          considering={Array.from({ length: considering }, () =>
            row(mkCard({ legalities: MODERN }), 'maybe')
          )}
          deckId="deck-2"
          format="modern"
        />
      </MemoryRouter>
    );
  }

  it('flags a 16-card sideboard', () => {
    renderModern(16, 0);
    expect(screen.getByText('1 card over the Modern sideboard limit (15)')).toBeTruthy();
  });

  it('leaves 15 sideboard cards and a full Considering pile alone', () => {
    renderModern(15, 10);
    expect(screen.queryByText(/sideboard limit/)).toBeNull();
  });
});
