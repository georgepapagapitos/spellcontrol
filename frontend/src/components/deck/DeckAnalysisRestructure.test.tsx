// @vitest-environment happy-dom
// UX-312/313 — deck analysis structure and vocabulary changes:
//   UX-312: Validation + Build-health panels dropped from Stats (hero covers them);
//           deckGrade letter grade dropped from stat-strip.
//   UX-313: Bracket Fit renders on the Coach tab, not Power.

import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import { DeckDisplay, type DeckDisplayCard } from './DeckDisplay';

// Stub the CDN thumb resolver. DeckDisplay's rows call `useCardThumb(name)`, which
// schedules a fire-and-forget `getCardsByNames` fetch (card-thumbs.ts) that, with no
// network in the test, logs `[Scryfall] Collection batch failed` *after* the test ends —
// racing vitest's worker teardown into `EnvironmentTeardownError: Closing rpc while
// "onUserConsoleLog" was pending`. Stubbing the hook removes the async fetch at the source.
vi.mock('@/lib/cards/card-thumbs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cards/card-thumbs')>()),
  useCardThumb: () => undefined,
}));

// ── Fixtures ────────────────────────────────────────────────────────────────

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
    ...over,
  } as ScryfallCard;
}

function mkSlot(card: ScryfallCard): DeckDisplayCard {
  return { slotId: `slot-${card.id}`, card };
}

const COMMANDER = mkCard({ name: 'Atraxa', type_line: 'Legendary Creature' });
const cards: DeckDisplayCard[] = Array.from({ length: 4 }, () => mkSlot(mkCard()));

// ── UX-312: deckGrade stat-strip dropped ────────────────────────────────────

describe('UX-312 — deckGrade letter grade absent from stat-strip', () => {
  it('does not render a "grade" stat in the deck-view stat strip', () => {
    render(
      <MemoryRouter>
        <DeckDisplay
          title="Test deck"
          commander={COMMANDER}
          cards={cards}
          deckId="deck-1"
          format="commander"
          activeView="deck"
        />
      </MemoryRouter>
    );
    // The grade label should not appear in the stat strip
    expect(screen.queryByText('grade')).toBeNull();
    // The letter should not appear as a stat value
    const statStrip = document.querySelector('.deck-stat-strip');
    expect(statStrip?.textContent).not.toContain('grade');
  });
});

// ── UX-312: Validation + Build-health panels absent from Stats ───────────────

describe('UX-312 — Standalone Validation and Build-health panels absent from Stats', () => {
  it('does not render a standalone "Validation" panel heading on the Stats tab', () => {
    render(
      <MemoryRouter>
        <DeckDisplay
          title="Test deck"
          commander={COMMANDER}
          cards={cards}
          deckId="deck-1"
          format="commander"
          activeView="stats"
        />
      </MemoryRouter>
    );
    // StatsHero covers the functional/validation summary — a standalone "Validation"
    // panel heading should not appear below it.
    const panels = screen.queryAllByText('Validation');
    // There should be no "Validation" panel title
    expect(panels.length).toBe(0);
  });

  it('does not render a standalone "Build health" panel heading on the Stats tab', () => {
    render(
      <MemoryRouter>
        <DeckDisplay
          title="Test deck"
          commander={COMMANDER}
          cards={cards}
          deckId="deck-1"
          format="commander"
          activeView="stats"
        />
      </MemoryRouter>
    );
    // StatsHero covers build health — a standalone "Build health" panel should not appear.
    expect(screen.queryByText('Build health')).toBeNull();
  });
});

// ── UX-313: Bracket Fit on Tune, not Power ─────────────────────────────────

describe('UX-313 — Bracket Fit lane renders on Tune tab', () => {
  const bracketFitContent = <div data-testid="bracket-fit-content">Bracket Fit lane content</div>;

  it('renders coachFeedSlot on the Tune tab', () => {
    render(
      <MemoryRouter>
        <DeckDisplay
          title="Test deck"
          commander={COMMANDER}
          cards={cards}
          deckId="deck-1"
          format="commander"
          activeView="tune"
          coachFeedSlot={bracketFitContent}
        />
      </MemoryRouter>
    );
    expect(screen.getByTestId('bracket-fit-content')).toBeTruthy();
  });

  it('does NOT render coachFeedSlot on the Power tab', () => {
    render(
      <MemoryRouter>
        <DeckDisplay
          title="Test deck"
          commander={COMMANDER}
          cards={cards}
          deckId="deck-1"
          format="commander"
          activeView="power"
          coachFeedSlot={bracketFitContent}
        />
      </MemoryRouter>
    );
    // coachFeedSlot should not appear on Power (Coach tab only)
    expect(screen.queryByTestId('bracket-fit-content')).toBeNull();
  });

  it('renders coachFeedSlot content on the Tune tab', () => {
    render(
      <MemoryRouter>
        <DeckDisplay
          title="Test deck"
          commander={COMMANDER}
          cards={cards}
          deckId="deck-1"
          format="commander"
          activeView="tune"
          coachFeedSlot={bracketFitContent}
        />
      </MemoryRouter>
    );
    expect(screen.getByTestId('bracket-fit-content')).toBeTruthy();
  });
});
