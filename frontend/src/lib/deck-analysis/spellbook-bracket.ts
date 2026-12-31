import { fetchWithAbortTimeout } from '@/lib/api/fetch-utils';

export const SPELLBOOK_SITE_URL = 'https://commanderspellbook.com/';

export interface SpellbookRequest {
  commanders: string[];
  cards: { name: string; quantity: number }[];
}

/** The decklist the proxy takes: commanders apart, the mainboard by name and count. */
export function buildSpellbookRequest(
  commanders: readonly (string | undefined)[],
  mainboardNames: readonly string[]
): SpellbookRequest {
  const counts = new Map<string, number>();
  for (const n of mainboardNames) counts.set(n, (counts.get(n) ?? 0) + 1);
  return {
    commanders: commanders.filter((n): n is string => !!n),
    cards: [...counts].map(([name, quantity]) => ({ name, quantity })),
  };
}

/** Why there is no verdict: Spellbook (or our budget for it) said no, or the call itself failed. */
export class SpellbookError extends Error {
  constructor(readonly kind: 'unavailable' | 'failed') {
    super(kind);
    this.name = 'SpellbookError';
  }
}

/**
 * Spellbook's own read of the list: the lowest bracket that allows it or leaves
 * it to a judgment call, null when every bracket rules it out.
 */
export async function fetchSpellbookBracket(req: SpellbookRequest): Promise<number | null> {
  let answer: { status: number; ok: boolean; body: { bracket?: unknown } | null };
  try {
    answer = await fetchWithAbortTimeout(
      '/api/spellbook/bracket',
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
      },
      12_000,
      'Spellbook timed out',
      async (res) => ({
        status: res.status,
        ok: res.ok,
        body: res.ok
          ? ((await res.json().catch(() => null)) as { bracket?: unknown } | null)
          : null,
      })
    );
  } catch {
    throw new SpellbookError('failed');
  }
  if (answer.status === 503) throw new SpellbookError('unavailable');
  if (!answer.ok) throw new SpellbookError('failed');
  const bracket = answer.body?.bracket;
  if (bracket === null) return null;
  if (typeof bracket !== 'number' || !Number.isInteger(bracket) || bracket < 1 || bracket > 5) {
    throw new SpellbookError('failed');
  }
  return bracket;
}
