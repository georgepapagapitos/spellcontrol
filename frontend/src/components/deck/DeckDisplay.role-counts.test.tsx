// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ScryfallCard } from '@/deck-builder/types';
import { DeckDisplay, type DeckDisplayCard, type DeckDisplayProps } from './DeckDisplay';

// One deck, one number per role. The role chips above the list, the Power
// tab's counts and the deck checks used to read three different counts
// (overlapping chips over mainboard + sideboard + lands, an overlapping
// density line with the commander, and a generation-time snapshot for the
// bars and checks), so a generated Sram deck showed Removal as 11, 10 and 6
// on one page. These cases are the ones that split them.

vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));
vi.mock('@/lib/cards/use-tagger-ready', () => ({ useTaggerReady: () => true }));
vi.mock('@/lib/deck/use-card-facts-ready', () => ({
  useCardFactsReady: () => ({ ready: true, failed: false, retry: () => undefined }),
}));

// Every role each card is tagged with; the first is its main role.
const TAGS: Record<string, string[]> = {
  Cultivate: ['ramp'],
  // Multi-role: main role draw, also tagged removal.
  'Mulldrifter Stand-in': ['cardDraw', 'removal'],
  'Swords to Plowshares': ['removal'],
  // A fetchland carries the tutor tag, which reads as draw.
  'Evolving Wilds': ['cardDraw'],
  // Sideboard only.
  'Path to Exile': ['removal'],
};
vi.mock('@/deck-builder/services/tagger/client', () => ({
  validateCardRole: (card: { name: string }) => TAGS[card.name]?.[0] ?? null,
  getCardRole: (name: string) => TAGS[name]?.[0] ?? null,
  stampedRole: () => null,
  cardMatchesRole: (name: string, role: string) => TAGS[name]?.includes(role) ?? false,
  hasMultipleRoles: (name: string) => (TAGS[name]?.length ?? 0) > 1,
  getAllCardRoles: (name: string) => TAGS[name] ?? [],
  getRampSubtype: (name: string) => (name === 'Cultivate' ? 'ramp' : null) as string | null,
  getRemovalSubtype: () => null,
  getBoardwipeSubtype: () => null,
  getCardDrawSubtype: () => null,
}));

function card(name: string, type_line: string): ScryfallCard {
  return {
    id: `id-${name}`,
    oracle_id: `oracle-${name}`,
    name,
    cmc: 2,
    type_line,
    color_identity: [],
    keywords: [],
    rarity: 'common',
    set: 'tst',
    set_name: 'Test',
    prices: {},
    legalities: { commander: 'legal' },
  } as ScryfallCard;
}

const slots = (cards: ScryfallCard[]): DeckDisplayCard[] =>
  cards.map((c, i) => ({ slotId: `slot-${c.name}-${i}`, card: c }));

const mainboard = slots([
  card('Cultivate', 'Sorcery'),
  card('Mulldrifter Stand-in', 'Creature — Elemental'),
  card('Swords to Plowshares', 'Instant'),
  card('Evolving Wilds', 'Land'),
]);
const sideboard = slots([card('Path to Exile', 'Instant')]);

function renderDeck(props: Partial<DeckDisplayProps> = {}) {
  return render(
    <MemoryRouter>
      <DeckDisplay
        title="Roles"
        commander={null}
        format="commander"
        cards={mainboard}
        sideboard={sideboard}
        // A stale generation-time snapshot. The page must not show it once
        // the live count is available.
        roleCounts={{ ramp: 9, removal: 9, cardDraw: 9, boardwipe: 9 }}
        {...props}
      />
    </MemoryRouter>
  );
}

function chipCounts(container: HTMLElement): Record<string, string> {
  const out: Record<string, string> = {};
  for (const chip of container.querySelectorAll('.deck-role-bar-chip')) {
    const count = chip.querySelector('.deck-role-bar-count')?.textContent ?? '';
    out[(chip.textContent ?? '').replace(count, '').trim()] = count;
  }
  return out;
}

describe('DeckDisplay role counts: one number per role', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mtg-decks-view-mode', 'list');
  });

  it('chips count the mainboard once per card: no lands, no sideboard, no second role', () => {
    const { container } = renderDeck();
    expect(chipCounts(container)).toEqual({ Ramp: '1', Removal: '1', 'Card advantage': '1' });
  });

  it('the deck checks grade no role count', () => {
    const { container } = renderDeck();
    const checks = Array.from(container.querySelectorAll('.deck-identity-card-check')).map((li) =>
      Array.from(li.children)
        .map((c) => (c.textContent ?? '').trim())
        .filter(Boolean)
        .join(' ')
    );
    expect(checks.join(' | ')).not.toMatch(/Ramp|Removal|draw|wipe/i);
  });

  it("the Power tab's counts show the chips' numbers", () => {
    const { getByRole, container } = renderDeck({ activeView: 'power' });
    for (const name of ['Ramp, 1 card', 'Removal, 1 card', 'Card draw, 1 card']) {
      expect(getByRole('button', { name })).toBeTruthy();
    }
    // The count alone: no target, warning color or arrow beside it.
    const text = [...container.querySelectorAll('.power-count')]
      .map((n) => n.textContent)
      .join(' ');
    expect(text).not.toMatch(/\d\/\d|▾/);
    // A role with no card is left out, not listed at zero.
    expect(text).not.toContain('Board wipes');
  });

  it('a chip lights exactly the rows it counts', () => {
    const { container } = renderDeck();
    const removalChip = Array.from(container.querySelectorAll('.deck-role-bar-chip')).find((c) =>
      c.textContent?.startsWith('Removal')
    );
    fireEvent.click(removalChip as HTMLElement);
    const deckRows = Array.from(container.querySelectorAll('.deck-display-main .deck-row')).filter(
      (r) => !r.closest('.deck-outzone')
    );
    const lit = deckRows
      .filter((r) => !r.classList.contains('is-role-dimmed'))
      .map((r) => r.getAttribute('data-peek-name'));
    // The multi-role card is counted under draw, so it stays dimmed here.
    expect(lit).toEqual(['Swords to Plowshares']);
    // The chip counts the deck, so the lens leaves "Not in the deck" alone:
    // the sideboard's Path to Exile is neither counted nor dimmed.
    const outzone = container.querySelectorAll('.deck-outzone .deck-row.is-role-dimmed');
    expect(outzone).toHaveLength(0);
  });

  it('quotes turn-2 odds from 2-mana ramp only', () => {
    const odds = (cards?: DeckDisplayCard[]) => {
      const view = renderDeck({ activeView: 'power', ...(cards ? { cards } : {}) });
      const fold = [...view.container.querySelectorAll('details')].find((d) =>
        d.textContent?.startsWith('Odds by turn')
      );
      // No 2-mana ramp and nothing else to quote: there is no row at all.
      if (fold) {
        fold.open = true;
        fireEvent(fold, new Event('toggle'));
      }
      const text = fold?.textContent ?? '';
      view.unmount();
      return text;
    };
    expect(odds()).toContain('by turn 2');
    expect(odds(slots([{ ...card('Cultivate', 'Sorcery'), cmc: 3 }]))).not.toContain('turn 2');
  });
});
