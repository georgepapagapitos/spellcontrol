// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore } from '../../store/decks';
import { useCubeStore } from '../../store/cube';
import type { EnrichedCard } from '../../types';
import type { Friend } from '@/lib/social/friends-client';
import type { FriendCollectionResponse, FriendCard } from '../../lib/cube/pool';
import type { CubeCard, GeneratedCube } from '../../lib/cube/generate';
import type { OracleFacts } from '../../lib/cube/oracle';
import { CubeBuildPage } from './CubeBuildPage';

/** A closed Disclosure's summary, read whole: a dot-joined summary renders as
 *  a SeparatedList, one element per setting. */
const hasSummary = (text: string) =>
  [...document.querySelectorAll('.disclosure-summary')].some(
    (el) => el.textContent?.replace(/\u00A0/g, ' ') === text
  );

const {
  listFriendsMock,
  fetchFriendCollectionMock,
  fetchCubeOracleMock,
  generateCubeAsyncMock,
  getCardsByNamesMock,
} = vi.hoisted(() => ({
  listFriendsMock: vi.fn<() => Promise<Friend[]>>(),
  fetchFriendCollectionMock: vi.fn<(id: string) => Promise<FriendCollectionResponse>>(),
  fetchCubeOracleMock: vi.fn<(names: string[]) => Promise<Map<string, OracleFacts>>>(),
  generateCubeAsyncMock: vi.fn<(pool: CubeCard[], size: number) => Promise<GeneratedCube>>(),
  getCardsByNamesMock: vi.fn(),
}));

vi.mock('@/lib/social/friends-client', () => ({
  listFriends: listFriendsMock,
}));

// Keep the real pure pool functions (mergePools, filterFriendCards,
// namesToCubePool) — only the network call is a test double.
vi.mock('../../lib/cube/pool', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/cube/pool')>();
  return { ...real, fetchFriendCollection: fetchFriendCollectionMock };
});

// The rest of the generate pipeline (oracle lookup, the generator itself,
// preview-art enrichment) is a real network/CPU workload elsewhere — stub it
// here so a build completes deterministically and fast. The default builds a
// GeneratedCube straight from whatever pool it was handed, so every card
// filterPool/mergePools admitted ends up in `cube.picks` and supplierMap stays
// meaningful.
vi.mock('../../lib/cube/oracle', () => ({ fetchCubeOracle: fetchCubeOracleMock }));
vi.mock('../../lib/cube/generate-async', () => ({ generateCubeAsync: generateCubeAsyncMock }));
vi.mock('../../deck-builder/services/scryfall/client', () => ({
  getCardsByNames: getCardsByNamesMock,
}));

const ZERO_BUCKETS = {
  W: 0,
  U: 0,
  B: 0,
  R: 0,
  G: 0,
  multicolor: 0,
  colorless: 0,
  land: 0,
} as GeneratedCube['byBucket'];

function fakeCube(pool: CubeCard[], size: number): GeneratedCube {
  return {
    size: size as GeneratedCube['size'],
    format: 'limited',
    picks: pool.map((c) => ({ card: c, bucket: 'colorless' as const, reason: 'test' })),
    byBucket: ZERO_BUCKETS,
    targetByBucket: ZERO_BUCKETS,
    gaps: [],
    shortfall: 0,
    poolSize: pool.length,
  };
}

function friend(id: string, username: string, cardCount = 10): Friend {
  return { id, username, displayName: null, friendedAt: 0, cardCount };
}

let seq = 0;
function card(name: string, over: Partial<EnrichedCard> = {}): EnrichedCard {
  seq += 1;
  return {
    copyId: `copy-${seq}`,
    name,
    setCode: 'CMM',
    setName: 'Commander Masters',
    collectorNumber: String(seq),
    rarity: 'uncommon',
    scryfallId: `sf-${seq}`,
    purchasePrice: 1.5,
    sourceCategory: '',
    sourceFormat: 'plain',
    finish: 'nonfoil',
    foil: false,
    typeLine: 'Artifact',
    cmc: 1,
    colorIdentity: [],
    colors: [],
    legalities: { commander: 'legal' },
    ...over,
  } as EnrichedCard;
}

beforeEach(() => {
  seq = 0;
  useCubeStore.setState({ size: 540, result: null, loadedId: null, saved: [] });
  useCollectionStore.setState({
    cards: [card('Sol Ring'), card('Arcane Signet'), card('Swords to Plowshares')],
  });
  useDecksStore.setState({ decks: [] });
  localStorage.clear();
  listFriendsMock.mockReset().mockResolvedValue([]);
  fetchFriendCollectionMock.mockReset();
  fetchCubeOracleMock.mockReset().mockResolvedValue(new Map());
  getCardsByNamesMock.mockReset().mockResolvedValue(new Map());
  generateCubeAsyncMock
    .mockReset()
    .mockImplementation((pool, size) => Promise.resolve(fakeCube(pool, size)));
});

function renderPage() {
  return render(
    <MemoryRouter>
      <CubeBuildPage />
    </MemoryRouter>
  );
}

describe('CubeBuildPage — card priority', () => {
  it('Power / Balanced / Themed map to synergyLevel 0 / 0.5 / 1 and each shows its own note', () => {
    renderPage();
    const power = screen.getByRole('radio', { name: 'Power' });
    const balanced = screen.getByRole('radio', { name: 'Balanced' });
    const themed = screen.getByRole('radio', { name: 'Themed' });
    expect((power as HTMLInputElement).value).toBe('0');
    expect((balanced as HTMLInputElement).value).toBe('0.5');
    expect((themed as HTMLInputElement).value).toBe('1');
    expect(power.hasAttribute('checked') || (power as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/no archetype shaping/)).toBeTruthy();

    fireEvent.click(themed);
    expect(screen.getByText(/collection can actually support/)).toBeTruthy();
  });
});

describe('CubeBuildPage — size', () => {
  it('shows how many cards short the filtered pool is of each size', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Cube size/ }));
    // 3 cards owned, a 540 cube needs 540 — the option states the shortfall.
    expect(screen.getAllByText(/540.*short/).length).toBeGreaterThan(0);
  });
});

describe('CubeBuildPage — format (board #12, PR2)', () => {
  it('defaults to Draft, and switching to Commander updates the size note and pool line', () => {
    renderPage();
    const draft = screen.getByRole('radio', { name: 'Draft' });
    const commander = screen.getByRole('radio', { name: 'Commander' });
    expect((draft as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/two players a game/)).toBeTruthy();

    fireEvent.click(commander);
    expect((commander as HTMLInputElement).checked).toBe(true);
    // Size note switches from the draft-pod note to its own spells +
    // commanders math — one fact, one place: the deck-size fact ("60-card
    // deck with a commander") lives only in the format note above, not here.
    expect(document.querySelector('.cube-size-note')?.textContent).toMatch(
      /540 spells \+ \d+ commanders\s·\san 8-player pod/
    );
    expect(screen.getByText(/60-card decks with a commander, multiplayer/)).toBeTruthy();
    // The legend count shows once, in the short-of-target banner, not again in the footer.
    expect(screen.getByText(/Only 0 legendary creatures are eligible/)).toBeTruthy();
    expect(screen.queryByText(/ · 0 legendary creatures eligible/)).toBeNull();
  });

  it('warns when the owned collection is short on eligible legends, without disabling Build', () => {
    // None of the 3 default cards is a legendary creature — every size is short.
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: 'Commander' }));
    expect(screen.getByText(/Only 0 legendary creatures are eligible/)).toBeTruthy();
    expect(screen.getByText(/Expect fewer commander choices/)).toBeTruthy();
    const buildButton = screen.getByRole('button', { name: /Build cube/ }) as HTMLButtonElement;
    expect(buildButton.disabled).toBe(false);
  });

  it('no warning once the owned collection covers the size’s legend target', () => {
    // A big bench of distinct legendary creatures easily covers 180's target (60).
    useCollectionStore.setState({
      cards: Array.from({ length: 70 }, (_, i) =>
        card(`Legend ${i}`, { typeLine: 'Legendary Creature — Test', colors: ['G'] })
      ),
    });
    useCubeStore.setState({ size: 180, result: null, loadedId: null, saved: [] });
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: 'Commander' }));
    expect(screen.queryByText(/legendary creatures are eligible/)).toBeNull();
  });
});

describe('CubeBuildPage — Draw from', () => {
  it('the closed Disclosure states the current pool setting', () => {
    renderPage();
    expect(hasSummary('Available cards · any price · any rarity')).toBe(true);
  });

  it('the info tip sits in the filter row it explains, not on a line of its own', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: false }));
    const tip = screen.getByRole('button', { name: 'How Cards, Price and Rarity work' });
    const row = tip.closest('.cube-pool-filters');
    expect(row).not.toBeNull();
    expect(row!.contains(screen.getByRole('button', { name: /^Rarity/ }))).toBe(true);
  });
});

describe('CubeBuildPage — friends as a pool source', () => {
  it('picking a friend changes the Draw-from summary', async () => {
    listFriendsMock.mockResolvedValue([friend('f1', 'Alex')]);
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: false }));
    const checkbox = await screen.findByRole('checkbox', { name: 'Build with Alex' });
    fireEvent.click(checkbox);
    // Close the disclosure — its summary only renders while closed.
    fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: true }));

    expect(hasSummary('Available cards · any price · any rarity · with Alex')).toBe(true);
  });

  it('no friends yet explains itself instead of hiding the picker', async () => {
    listFriendsMock.mockResolvedValue([]);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: false }));
    expect(await screen.findByText(/don't have any friends yet/)).toBeTruthy();
  });

  it('a private friend shows its state after a build attempt', async () => {
    listFriendsMock.mockResolvedValue([friend('f1', 'Jordan')]);
    fetchFriendCollectionMock.mockResolvedValue({
      ownerUsername: 'jordan',
      collectionPrivate: true,
      cards: [],
    });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: false }));
    const checkbox = await screen.findByRole('checkbox', { name: 'Build with Jordan' });
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: /Build cube/ }));

    expect(
      await screen.findByText("Jordan's collection is private. Their cards were excluded.")
    ).toBeTruthy();
  });

  it('saving a build keeps who supplies what', async () => {
    listFriendsMock.mockResolvedValue([friend('f1', 'Alex')]);
    const bolt: FriendCard = {
      name: 'Lightning Bolt',
      oracleId: 'lb-oracle',
      colors: ['R'],
      cmc: 1,
      typeLine: 'Instant',
      rarity: 'common',
    };
    fetchFriendCollectionMock.mockResolvedValue({ ownerUsername: 'alex', cards: [bolt] });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: false }));
    const checkbox = await screen.findByRole('checkbox', { name: 'Build with Alex' });
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: true }));
    fireEvent.click(screen.getByRole('button', { name: /Build cube/ }));

    await screen.findByRole('button', { name: 'Save cube' });
    fireEvent.click(screen.getByRole('button', { name: 'Save cube' }));
    fireEvent.change(screen.getByLabelText('Cube name'), { target: { value: 'Our cube' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(useCubeStore.getState().saved).toHaveLength(1));
    const saved = useCubeStore.getState().saved[0];
    expect(saved.name).toBe('Our cube');
    expect(saved.suppliers?.['lb-oracle']).toEqual(['Alex']);
  });
});

describe('CubeBuildPage — saving as a physical cube (E503)', () => {
  async function buildAndOpenSave(source?: string) {
    renderPage();
    if (source) {
      fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: false }));
      fireEvent.click(screen.getByRole('button', { name: /^Cards/ }));
      fireEvent.click(screen.getByRole('option', { name: source }));
    }
    fireEvent.click(screen.getByRole('button', { name: /Build cube/ }));
    await screen.findByRole('button', { name: 'Save cube' });
    fireEvent.click(screen.getByRole('button', { name: 'Save cube' }));
    fireEvent.change(screen.getByLabelText('Cube name'), { target: { value: 'Shelf cube' } });
  }

  // A cube drawn from free copies used to save as a draft, which lists names
  // only: every printing of a card read as in the cube, and none was reserved.
  it('a cube drawn from Available saves physical, reserving a free copy of each card', async () => {
    await buildAndOpenSave();
    // A deck takes the only Sol Ring after the build ran, while the dialog is
    // open: the save must read live state and leave that copy alone.
    const solRing = useCollectionStore.getState().cards.find((c) => c.name === 'Sol Ring')!;
    useDecksStore.setState({
      decks: [
        {
          id: 'd1',
          name: 'Deck',
          cards: [{ card: solRing, quantity: 1, allocatedCopyId: solRing.copyId }],
        } as unknown as ReturnType<typeof useDecksStore.getState>['decks'][number],
      ],
    });
    const toggle = screen.getByRole('switch', { name: 'Physical cube' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(useCubeStore.getState().saved).toHaveLength(1));
    const saved = useCubeStore.getState().saved[0];
    expect(saved.isPhysical).toBe(true);
    const bound = new Map(saved.picks.map((p) => [p.card.name, p.allocatedCopyId]));
    expect(bound.get('Sol Ring')).toBeNull();
    expect(bound.get('Arcane Signet')).toBeTruthy();
    expect(bound.get('Swords to Plowshares')).toBeTruthy();
  });

  it('a cube drawn from Spares only saves physical too', async () => {
    await buildAndOpenSave('Spares only');
    const toggle = screen.getByRole('switch', { name: 'Physical cube' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('a cube drawn from Everything I own saves a draft: nothing reserved', async () => {
    await buildAndOpenSave('Everything I own');
    const toggle = screen.getByRole('switch', { name: 'Physical cube' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(useCubeStore.getState().saved).toHaveLength(1));
    const saved = useCubeStore.getState().saved[0];
    expect(saved.isPhysical).toBe(false);
    expect(saved.picks).toEqual([]);
  });

  it('the switch can still save an Available cube as a draft', async () => {
    await buildAndOpenSave();
    fireEvent.click(screen.getByRole('switch', { name: 'Physical cube' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(useCubeStore.getState().saved).toHaveLength(1));
    expect(useCubeStore.getState().saved[0].isPhysical).toBe(false);
  });
});

// E1199: Save recorded whatever the form said at save time, not what built the
// cube, so changing "Draw from" afterwards rewrote its settings and could turn
// reserving copies out of decks on.
describe('CubeBuildPage — saves what built the cube', () => {
  function drawFrom(option: string) {
    fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: false }));
    fireEvent.click(screen.getByRole('button', { name: /^Cards/ }));
    fireEvent.click(screen.getByRole('option', { name: option }));
    fireEvent.click(screen.getByRole('button', { name: /Draw from/, expanded: true }));
  }

  it.each([
    { built: 'Everything I own', after: 'Available', source: 'all', physical: 'false' },
    { built: 'Available', after: 'Everything I own', source: 'available', physical: 'true' },
  ])('built from $built, form changed to $after', async ({ built, after, source, physical }) => {
    renderPage();
    drawFrom(built);
    fireEvent.click(screen.getByRole('button', { name: /Build cube/ }));
    await screen.findByRole('button', { name: 'Save cube' });
    drawFrom(after);
    fireEvent.click(screen.getByRole('button', { name: 'Save cube' }));
    expect(screen.getByRole('switch', { name: 'Physical cube' }).getAttribute('aria-checked')).toBe(
      physical
    );
    fireEvent.change(screen.getByLabelText('Cube name'), { target: { value: 'Shelf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(useCubeStore.getState().saved).toHaveLength(1));
    expect(useCubeStore.getState().saved[0].settings?.filters.source).toBe(source);
  });
});
