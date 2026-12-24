// @vitest-environment happy-dom
// Guard for E1220 item 1: "Similar cards" searched the card pool by synergy
// axis, so raters judged 17 to 28% of its rows good and most cards got
// nothing. It now shows only what EDHREC lists as similar, one row, after
// every rule, and says which empty it is.
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIMILAR_OPEN_KEY, SimilarCardsStrip } from './SimilarCardsStrip';
import type { ScryfallCard } from '@/deck-builder/types';
import type { Change } from '@/lib/coach/deck-change';

const world = vi.hoisted(() => ({
  lists: {} as Record<string, string[]>,
  cards: new Map<string, unknown>(),
  down: false,
  lookups: 0,
}));
const banned = vi.hoisted(() => new Set(['Banned Since']));

vi.mock('@/lib/deck/use-ban-list', () => ({ useBanList: () => banned }));
vi.mock('@/lib/cards/card-thumbs', () => ({ useCardThumb: () => undefined }));
vi.mock('@/deck-builder/services/deckBuilder/cardSimilar', () => ({
  loadCardSimilar: async () => (world.down ? null : {}),
  getSimilarRank: (name: string) =>
    world.lists[name] ? new Map(world.lists[name].map((n, i) => [n, i])) : null,
}));
vi.mock('@/deck-builder/services/scryfall/client', async (orig) => ({
  ...(await orig<typeof import('@/deck-builder/services/scryfall/client')>()),
  getCardsByNames: async (names: string[]) => {
    world.lookups++;
    return new Map(names.flatMap((n) => (world.cards.has(n) ? [[n, world.cards.get(n)]] : [])));
  },
}));

const card = (name: string, over: Partial<ScryfallCard> = {}): ScryfallCard => {
  const c = {
    id: name,
    oracle_id: name,
    name,
    cmc: 1,
    type_line: 'Instant',
    color_identity: ['W'],
    prices: { usd: '1.00' },
    legalities: { commander: 'legal' },
    ...over,
  } as ScryfallCard;
  world.cards.set(name, c);
  return c;
};

const target = card('Swords to Plowshares');

function strip(props: Partial<Parameters<typeof SimilarCardsStrip>[0]> = {}) {
  return render(
    <SimilarCardsStrip
      target={target}
      deckCardNames={['Swords to Plowshares']}
      ownershipFor={() => 'unowned'}
      freeCountFor={() => 0}
      identity={['W']}
      inclusionMap={{}}
      onSwap={vi.fn()}
      enabled
      {...props}
    />
  );
}
/** The rows' incoming cards, in order, once the lookup has answered. */
async function offered(): Promise<string[]> {
  await screen.findAllByRole('button', { name: /^Swap in / });
  return screen
    .getAllByRole('button', { name: /^Swap in / })
    .map((b) => b.getAttribute('aria-label')!.replace('Swap in ', ''));
}
const status = () => screen.getByRole('status').textContent;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(SIMILAR_OPEN_KEY, '1');
  world.down = false;
  world.lookups = 0;
  world.lists = {
    'Swords to Plowshares': ['Path to Exile', 'Condemn', 'Dispatch', 'Oust'],
  };
  for (const n of ['Path to Exile', 'Condemn', 'Dispatch', 'Oust']) card(n);
});
afterEach(cleanup);

describe('Similar cards: only the listed cards, closest first', () => {
  it('shows the first one only, from one lookup', async () => {
    strip();
    expect(await offered()).toEqual(['Path to Exile']);
    expect(world.lookups).toBe(1);
  });

  it('moves down the list past a card the deck cannot take', async () => {
    card('Path to Exile', { legalities: { commander: 'banned' } });
    card('Condemn', { color_identity: ['B'] });
    strip({ deckCardNames: ['Swords to Plowshares'] });
    expect(await offered()).toEqual(['Dispatch']);
  });

  it('skips one already in the deck or offered by Swap this card', async () => {
    strip({
      deckCardNames: ['Swords to Plowshares', 'Path to Exile'],
      excludeNames: ['Condemn'],
    });
    expect(await offered()).toEqual(['Dispatch']);
  });

  it('skips a card banned since this device read it', async () => {
    world.lists['Swords to Plowshares'] = ['Banned Since', 'Condemn'];
    card('Banned Since');
    strip();
    expect(await offered()).toEqual(['Condemn']);
  });

  it('applies the deck settings before the cut, so a cheaper match is found', async () => {
    card('Path to Exile', { prices: { usd: '40.00' } });
    card('Condemn', { prices: { usd: '40.00' } });
    const fit = (c: Change) => Number(c.card?.prices?.usd) < 5;
    strip({ settingsFit: fit });
    expect(await offered()).toEqual(['Dispatch']);
  });

  it('puts an owned match under From your collection', async () => {
    strip({
      ownershipFor: (n) => (n === 'Path to Exile' ? 'owned' : 'unowned'),
      freeCountFor: () => 1,
    });
    await offered();
    expect(screen.getByText('From your collection')).toBeTruthy();
    expect(screen.getByText('1 free in your collection')).toBeTruthy();
  });

  it('names the source of a match that is not owned', async () => {
    strip();
    await offered();
    expect(screen.getByText('Other cards')).toBeTruthy();
    expect(screen.getByText('On EDHREC’s similar list for Swords to Plowshares')).toBeTruthy();
  });
});

describe('Similar cards: nothing rather than something wrong', () => {
  it('says there is no close match when the list has nothing for this deck', async () => {
    strip({ identity: [] });
    await screen.findByText('No close match for Swords to Plowshares in this deck.');
    expect(screen.queryByRole('button', { name: /^Swap in / })).toBeNull();
  });

  it('says it has no data for a card with no list', async () => {
    world.lists = {};
    strip();
    await screen.findByText('EDHREC data doesn’t cover Swords to Plowshares yet.');
    expect(status()).toContain('doesn’t cover');
    expect(world.lookups).toBe(0);
  });

  it('says it could not load, and Retry tries again', async () => {
    world.down = true;
    strip();
    const failed = await screen.findByText('Couldn’t load similar cards.');
    expect(failed.getAttribute('role')).toBe('status');
    world.down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await offered()).toEqual(['Path to Exile']);
  });

  it('gives a basic land no section', () => {
    const { container } = strip({
      target: card('Island', { type_line: 'Basic Land — Island' }),
    });
    expect(container.querySelector('.similar-cards')).toBeNull();
  });

  it('does no work while closed', () => {
    localStorage.clear();
    strip();
    expect(screen.getByText('From EDHREC')).toBeTruthy();
    expect(world.lookups).toBe(0);
  });
});
