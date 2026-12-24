// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error: plain .mjs with no types, outside the frontend tree
import { readDeckCardCount } from '../../../../scripts/journey-reads.mjs';
import type { Deck } from '@/store/decks';
import { DeckEditorHero } from './DeckEditorHero';

// The hero's value leaves proxies out (lib/deck/deck-value ownDeckValue) and
// says what it left out right beside it, so a deck that dropped in value when
// a card was marked doesn't read as a bug.

const deck = {
  id: 'd1',
  name: 'Kenrith',
  format: 'commander',
  source: 'manual',
  color: '#7a8a70',
  commander: null,
  partnerCommander: null,
  commanderAllocatedCopyId: null,
  partnerCommanderAllocatedCopyId: null,
  cards: [],
  sideboard: [],
  considering: [],
  generationContext: null,
  createdAt: 0,
  updatedAt: 0,
} as unknown as Deck;

function renderHero(proxied: number) {
  return render(
    <MemoryRouter>
      <DeckEditorHero
        deck={deck}
        art={undefined}
        formatConfig={null}
        heroTotals={{
          count: 100,
          value: 372,
          proxied,
          unpriced: 0,
          sideboard: 0,
          considering: 0,
          extras: 0,
        }}
        bracketValue={undefined}
        heroBracket={undefined}
        commanderColorIdentity={[]}
        renaming={false}
        setRenaming={vi.fn()}
        onCommitRename={vi.fn()}
        updateDeck={vi.fn()}
        isDesktop
        isPhone={false}
        undoEdit={vi.fn()}
        redoEdit={vi.fn()}
        canUndoEdit={false}
        canRedoEdit={false}
        undoEditLabel={null}
        redoEditLabel={null}
        showAddPanel={false}
        onToggleAddPanel={vi.fn()}
        overflowMenu={null}
      />
    </MemoryRouter>
  );
}

describe('DeckEditorHero: value without proxies', () => {
  // The nightly journey reads the count off this line. It read the old
  // `.deck-hero-totals` for five nights after the class was gone.
  it('shows the count where the nightly journey reads it', () => {
    renderHero(0);
    expect(readDeckCardCount()).toBe(100);
  });

  it('says what the proxies would add beside the value', () => {
    const { container } = renderHero(240);
    const text = container.querySelector('.binder-hero-meta')!.textContent!;
    expect(text).toContain('$372.00');
    expect(text).toContain('$240.00 in proxies not counted');
  });

  it('says nothing extra when the deck has no priced proxies', () => {
    const { container } = renderHero(0);
    expect(container.querySelector('.binder-hero-meta')!.textContent).not.toMatch(/proxies/);
    expect(screen.queryByText(/proxies/)).toBeNull();
  });

  // DK-09, then the 2026-12 mobile text audit: a written separator broke
  // before or after its dot wherever the line ran out, so the meta line wrapped
  // to "· $0.33 in proxies not counted". Each fact is now its own no-wrap
  // SeparatedList item and the dots come from the list, never from the facts.
  it('renders each fact as its own list item, with no dot inside a fact', () => {
    const { container } = renderHero(240);
    const items = [...container.querySelectorAll('.binder-hero-meta .sep-list-item')];
    const facts = items.map((li) =>
      [...li.childNodes]
        // The dot hangs from its own anchor span ahead of the fact.
        .filter((n) => !(n instanceof HTMLElement && n.classList.contains('sep-list-anchor')))
        .map((n) => n.textContent)
        .join('')
    );
    expect(facts.slice(0, 3)).toEqual([
      '100\u00A0cards',
      '$372.00',
      '$240.00 in proxies not counted',
    ]);
    for (const f of facts) expect(f).not.toContain('·');
  });
});
