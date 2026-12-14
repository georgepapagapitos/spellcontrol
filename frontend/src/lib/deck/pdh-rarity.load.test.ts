// @vitest-environment node
//
// E1150: how the PDH rarity snapshot loads when its chunk can't be fetched.
// A failed load must not re-import on every check (a deck list judges every
// deck on each render); the next route entry tries again. And a check that runs
// before the snapshot loaded says so in development, so a caller outside the
// wrapped routes is caught before it ships a stale verdict.
import { describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/util/logger';

const chunk = vi.hoisted(() => ({ attempts: 0 }));

vi.mock('./pdh-rarity.json', () => {
  chunk.attempts++;
  throw new Error('chunk failed to load');
});

import { hasPdhUncommonPrinting, withPdhRarity } from './pdh-rarity';

describe('PDH rarity snapshot that fails to load', () => {
  it('backs off until the next route entry, and warns once in development', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const rishkar = { name: 'Rishkar, Peema Renegade', rarity: 'rare' };

    // Before any load: the stored printing decides, and development hears about it.
    expect(hasPdhUncommonPrinting(rishkar)).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      'PDH commander judged before the rarity snapshot loaded; await loadPdhRarity()'
    );
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'PDH rarity snapshot unavailable; the stored printing decides',
        expect.any(Error)
      )
    );
    expect(chunk.attempts).toBe(1);

    for (let i = 0; i < 5; i++) hasPdhUncommonPrinting(rishkar);
    await Promise.resolve();
    expect(chunk.attempts).toBe(1);
    expect(
      warn.mock.calls.filter((c) => String(c[0]).startsWith('PDH commander judged'))
    ).toHaveLength(1);

    // A route entry tries again.
    await expect(withPdhRarity(Promise.resolve('page'))).resolves.toBe('page');
    expect(chunk.attempts).toBe(2);
    warn.mockRestore();
  });
});
