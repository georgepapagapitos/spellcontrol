/**
 * E1174: an analysis without EDHREC says WHY, read off the real fetch failure,
 * because only one reason can be fixed by asking again. A commander EDHREC has
 * no page for (the backend passes EDHREC's 404 through, tagged `absent`) used
 * to read "Couldn't reach EDHREC" with a Retry that could never succeed, and
 * offline used to analyze an empty page into "already runs the staples".
 *
 * The real EDHREC client runs here; only `fetch` is stubbed, with the answers
 * the backend route and the browser actually produce.
 *
 * vi.mock calls must be top-level so Vitest's transform can hoist them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallCard } from '@/deck-builder/types';
import { resetEdhrecProxyState } from '@/deck-builder/services/edhrec/request';

vi.mock('@/deck-builder/services/tagger/client', () => ({
  loadTaggerData: vi.fn(async () => {}),
  getCardRole: vi.fn(() => null),
  getRampSubtype: vi.fn(() => null),
  getRemovalSubtype: vi.fn(() => null),
  getBoardwipeSubtype: vi.fn(() => null),
  getCardDrawSubtype: vi.fn(() => null),
  isMassLandDenial: vi.fn(() => false),
  isExtraTurn: vi.fn(() => false),
  hasTag: vi.fn(() => false),
  hasTaggerData: vi.fn(() => true),
  validateCardRole: vi.fn(() => null),
  isProtectionPiece: vi.fn(() => false),
}));

vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getGameChangerNames: vi.fn(async () => new Set<string>()),
  getCardsByNames: vi.fn(async () => new Map()),
  getFrontFaceTypeLine: vi.fn((c: { type_line?: string }) => c.type_line ?? ''),
  searchCards: vi.fn(async () => ({ data: [] })),
  commanderSearchIdentity: vi.fn(() => ''),
}));

function legend(name: string): ScryfallCard {
  return {
    name,
    id: `${name}-id`,
    oracle_id: `${name}-oracle`,
    type_line: 'Legendary Creature — Human',
    color_identity: ['G'],
    cmc: 3,
    mana_cost: '{2}{G}',
    oracle_text: 'Partner',
  } as unknown as ScryfallCard;
}

const forest = {
  name: 'Forest',
  id: 'forest-id',
  oracle_id: 'forest-oracle',
  type_line: 'Basic Land — Forest',
  color_identity: [],
  cmc: 0,
  oracle_text: '',
} as unknown as ScryfallCard;

/** What the backend route answers (`X-Edhrec-Cache` set), or the browser's
 *  own network failure. */
function answer(status: number, body: unknown = {}, cache: string | null = 'miss') {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: { get: (h: string) => (h.toLowerCase() === 'x-edhrec-cache' ? cache : null) },
    body: null,
    json: async () => body,
  };
}

async function analyze(name: string, partner?: string) {
  const { analyzeCommanderDeck } = await import('./commanderDeckAnalysis');
  return analyzeCommanderDeck({
    commander: legend(name),
    partnerCommander: partner ? legend(partner) : null,
    cards: [forest],
    deckSize: 99,
    colorIdentity: ['G'],
  });
}

beforeEach(() => resetEdhrecProxyState());
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('analyzeCommanderDeck: why EDHREC is missing (E1174)', () => {
  it('reads the backend 404 for an unindexed commander as no page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer(404, {}, 'absent'))
    );
    const result = await analyze('Brand New Legend');
    expect(result?.edhrecMissing).toBe('no-page');
    // The local bracket is still real.
    expect(result?.bracketEstimation).toBeDefined();
  });

  it('reads a 403 S3 answer from EDHREC itself (backend down) as no page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('/api/edhrec/page/')) throw new TypeError('Failed to fetch');
        return answer(403, {}, null);
      })
    );
    expect((await analyze('Direct Absent Legend'))?.edhrecMissing).toBe('no-page');
  });

  it('reads an unfollowed redirect body as no page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer(200, { redirect: '/commanders/someone-else' }))
    );
    expect((await analyze('Redirected Legend'))?.edhrecMissing).toBe('no-page');
  });

  it('reads a 5xx from the route as unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer(500))
    );
    expect((await analyze('Server Error Legend'))?.edhrecMissing).toBe('unreachable');
  });

  it('reads a network failure on both the backend and EDHREC as unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );
    expect((await analyze('Network Down Legend'))?.edhrecMissing).toBe('unreachable');
  });

  it('reads a partner pair with no page for either half as no page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer(404, {}, 'absent'))
    );
    expect((await analyze('Odd Partner One', 'Odd Partner Two'))?.edhrecMissing).toBe('no-page');
  });

  it('reads a partner pair whose halves failed for another reason as unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('/pages/commanders/flaky-partner-two.json')
          ? answer(500)
          : answer(404, {}, 'absent')
      )
    );
    expect((await analyze('Flaky Partner One', 'Flaky Partner Two'))?.edhrecMissing).toBe(
      'unreachable'
    );
  });

  it('reads offline with nothing cached as offline, never as an empty page', async () => {
    const fetchMock = vi.fn(async (_url: string) => answer(500));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('navigator', { onLine: false });
    const result = await analyze('Offline Legend');
    expect(result?.edhrecMissing).toBe('offline');
    // No "nothing to suggest" result was built from the empty page.
    expect(result?.gapAnalysis).toBeUndefined();
    // EDHREC was never asked.
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('edhrec'))).toEqual([]);
  });
});
