import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import { createTestEnv } from '../test-helpers';
import {
  SPELLBOOK_ESTIMATE_URL,
  SPELLBOOK_USER_AGENT,
  deckListKey,
  parseDeckList,
  resetSpellbookState,
} from '../spellbook/bracket';

let app: Server;
let cleanup: () => Promise<void>;

const body = {
  commanders: ["Atraxa, Praetors' Voice"],
  cards: [
    { name: 'Sol Ring', quantity: 1 },
    { name: 'Rhystic Study', quantity: 1 },
  ],
};

const verdictsFrom = (lowest: unknown) =>
  [1, 2, 3, 4, 5].map((b) => ({
    bracket: b,
    verdict: typeof lowest === 'number' && b >= lowest ? 'allowed' : 'not_allowed',
  }));

/** Spellbook 8.1 answers `bracket`, with a verdict per bracket and its reasons. */
function stubSpellbook(
  bracket: unknown,
  opts: { status?: number; headers?: Record<string, string> } = {}
) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ bracket, verdicts: verdictsFrom(bracket), reasons: [] }), {
      status: opts.status ?? 200,
      headers: opts.headers,
    });
  });
  return calls;
}

beforeAll(async () => {
  ({ app, cleanup } = await createTestEnv());
});
afterAll(async () => {
  vi.restoreAllMocks();
  if (cleanup) await cleanup();
});
beforeEach(() => {
  vi.restoreAllMocks();
  resetSpellbookState();
});

describe('POST /api/spellbook/bracket', () => {
  it("passes Spellbook's lowest open bracket through, naming the service in the User-Agent", async () => {
    const calls = stubSpellbook(3);
    const res = await request(app).post('/api/spellbook/bracket').send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ bracket: 3, cached: false });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(SPELLBOOK_ESTIMATE_URL);
    expect((calls[0].init?.headers as Record<string, string>)['user-agent']).toBe(
      SPELLBOOK_USER_AGENT
    );
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('serves the same list from cache whatever its order', async () => {
    const calls = stubSpellbook(2);
    await request(app).post('/api/spellbook/bracket').send(body);
    const res = await request(app)
      .post('/api/spellbook/bracket')
      .send({ ...body, cards: [...body.cards].reverse() });
    expect(res.body).toEqual({ bracket: 2, cached: true });
    expect(calls).toHaveLength(1);
  });

  it('answers 503 with Retry-After on a 429 and does not hammer upstream afterwards', async () => {
    const calls = stubSpellbook(3, { status: 429, headers: { 'retry-after': '42' } });
    const first = await request(app).post('/api/spellbook/bracket').send(body);
    expect(first.status).toBe(503);
    expect(first.headers['retry-after']).toBe('42');
    const second = await request(app)
      .post('/api/spellbook/bracket')
      .send({ cards: [{ name: 'Island', quantity: 1 }] });
    expect(second.status).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it('answers 503 when upstream is down or unreadable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('boom'));
    expect((await request(app).post('/api/spellbook/bracket').send(body)).status).toBe(503);
    resetSpellbookState();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ bracketTag: 'P', cards: [] }))
    );
    expect((await request(app).post('/api/spellbook/bracket').send(body)).status).toBe(503);
  });

  it('passes null through: every bracket rules the list out', async () => {
    stubSpellbook(null);
    const res = await request(app).post('/api/spellbook/bracket').send(body);
    expect(res.body).toEqual({ bracket: null, cached: false });
  });

  it.each([
    ['no verdicts', { bracket: 3 }],
    ['verdicts missing a bracket', { bracket: 3, verdicts: verdictsFrom(3).slice(1) }],
    ['a number the verdicts contradict', { bracket: 2, verdicts: verdictsFrom(4) }],
    ['null with an open bracket', { bracket: null, verdicts: verdictsFrom(5) }],
    ['no number', { verdicts: verdictsFrom(null) }],
  ])('claims nothing for %s', async (_label, payload) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(payload)));
    expect((await request(app).post('/api/spellbook/bracket').send(body)).status).toBe(503);
  });

  it('gives no verdict for a number outside the brackets', async () => {
    stubSpellbook(9);
    expect((await request(app).post('/api/spellbook/bracket').send(body)).status).toBe(503);
  });

  it('rejects malformed lists with 400 before calling upstream', async () => {
    const calls = stubSpellbook(2);
    for (const bad of [
      {},
      { cards: [] },
      { cards: [{ name: 'Sol Ring', quantity: 0 }] },
      { cards: [{ name: '', quantity: 1 }] },
      { commanders: ['a', 'b', 'c'], cards: [{ name: 'Sol Ring', quantity: 1 }] },
    ]) {
      const res = await request(app).post('/api/spellbook/bracket').send(bad);
      expect(res.status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });
});

describe('deckListKey', () => {
  it('merges repeats and ignores order and case', () => {
    const a = parseDeckList({
      cards: [
        { name: 'Island', quantity: 1 },
        { name: 'Island', quantity: 2 },
        { name: 'Sol Ring', quantity: 1 },
      ],
    });
    const b = parseDeckList({
      cards: [
        { name: 'sol ring', quantity: 1 },
        { name: 'Island', quantity: 3 },
      ],
    });
    expect(typeof a).toBe('object');
    expect(deckListKey(a as never)).toBe(deckListKey(b as never));
  });
});
