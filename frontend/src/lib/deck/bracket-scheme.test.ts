/**
 * E1153: a deck's saved bracket numbers read in today's bracket scheme. Each
 * accessor runs with BRACKET_SCHEME at the legacy scheme (the map is dormant,
 * nothing moves) and flipped to December 2026 (a legacy 4 reads as 5, a
 * stamped value as written). The flip is a getter over the real package, so
 * the code under test reads it at call time, as production does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Deck } from '@/store/decks';
import type { BuildReport } from '@/deck-builder/types';

const scheme = vi.hoisted(() => ({ current: '2025-10' as '2025-10' | '2026-12' }));
vi.mock('@spellcontrol/deck-metrics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@spellcontrol/deck-metrics')>();
  return {
    ...actual,
    get BRACKET_SCHEME() {
      return scheme.current;
    },
  };
});

import {
  bracketOverridePatch,
  builtForBracket,
  contextTargetBracket,
  estimateInCurrentScheme,
  estimatedBracket,
  persistedEstimate,
  reportBrackets,
  statedBracket,
} from './bracket-scheme';
import { effectiveBracket } from '@/store/decks';
import { coachTargetBracket } from '@/lib/coach/deck-settings-fit';
import { deckEdhrecSource } from '@/deck-builder/services/deckBuilder/deckEdhrecSource';
import { publicDeckToDeck } from '@/lib/social/public-deck-to-deck';
import { regenerateState } from './regenerate-prefill';
import type { PublicDeck } from '@/lib/social/shared-types';

const OLD = '2025-10' as const;
const NEW = '2026-12' as const;

afterEach(() => {
  scheme.current = OLD;
});

type Gc = NonNullable<Deck['generationContext']>;
const gc = (targetBracket: number | 'all', extra: Partial<Gc> = {}): Gc =>
  ({
    selectedThemes: [],
    targetBracket,
    landCount: 37,
    collectionMode: false,
    ...extra,
  }) as Gc;

const estimate4 = { bracket: 4 } as Deck['bracketEstimation'];

describe('statedBracket and effectiveBracket', () => {
  it('read every stated value as written while the scheme is legacy', () => {
    for (const b of [1, 2, 3, 4, 5] as const) {
      expect(statedBracket({ bracketOverride: b })).toBe(b);
      expect(effectiveBracket({ bracketOverride: b })).toBe(b);
    }
    expect(statedBracket({ bracketOverride: null })).toBeNull();
  });

  it('read a legacy stated 4 as 5 once the scheme flips, and a stamped 4 as 4', () => {
    scheme.current = NEW;
    expect(statedBracket({ bracketOverride: 4 })).toBe(5);
    expect(statedBracket({ bracketOverride: 4, bracketScheme: OLD })).toBe(5);
    expect(statedBracket({ bracketOverride: 4, bracketScheme: NEW })).toBe(4);
    expect(statedBracket({ bracketOverride: 3 })).toBe(3);
    expect(effectiveBracket({ bracketOverride: 4 })).toBe(5);
    expect(effectiveBracket({ bracketOverride: 4, bracketScheme: NEW })).toBe(4);
  });

  it('read an estimate by its own stamp: an unstamped 4 is 5 only once the scheme flips', () => {
    const fresh = { bracket: 4, scheme: NEW } as Deck['bracketEstimation'];
    expect(effectiveBracket({ bracketOverride: null, bracketEstimation: estimate4 })).toBe(4);
    expect(estimatedBracket({ bracketEstimation: estimate4 })).toBe(4);
    scheme.current = NEW;
    expect(effectiveBracket({ bracketOverride: null, bracketEstimation: estimate4 })).toBe(5);
    expect(estimatedBracket({ bracketEstimation: estimate4 })).toBe(5);
    expect(effectiveBracket({ bracketOverride: null, bracketEstimation: fresh })).toBe(4);
    expect(estimatedBracket({ bracketEstimation: undefined })).toBeUndefined();
  });

  it('stamp an estimate with the scheme it was computed under when it is persisted', () => {
    expect(persistedEstimate(estimate4)).toMatchObject({ bracket: 4, scheme: OLD });
    scheme.current = NEW;
    expect(persistedEstimate(estimate4)).toMatchObject({ bracket: 4, scheme: NEW });
    expect(persistedEstimate(undefined)).toBeUndefined();
  });

  it('hand a view a legacy estimate in today’s scheme, the same object when nothing moves', () => {
    expect(estimateInCurrentScheme(estimate4)).toBe(estimate4);
    scheme.current = NEW;
    expect(estimateInCurrentScheme(estimate4)).toMatchObject({ bracket: 5, scheme: NEW });
    const fresh = { bracket: 4, scheme: NEW } as Deck['bracketEstimation'];
    expect(estimateInCurrentScheme(fresh)).toBe(fresh);
  });
});

describe('bracketOverridePatch', () => {
  it('stamps the scheme the owner stated the bracket under', () => {
    expect(bracketOverridePatch(4)).toEqual({ bracketOverride: 4, bracketScheme: OLD });
    scheme.current = NEW;
    expect(bracketOverridePatch(4)).toEqual({ bracketOverride: 4, bracketScheme: NEW });
    expect(bracketOverridePatch(null)).toEqual({ bracketOverride: null, bracketScheme: NEW });
  });
});

describe('a build target', () => {
  const legacyBuild = gc(4, { customization: { targetBracket: 4 } });

  it('reads as built while the scheme is legacy', () => {
    expect(builtForBracket(legacyBuild)).toBe(4);
    expect(contextTargetBracket(4, legacyBuild)).toBe(4);
    expect(coachTargetBracket({ generationContext: legacyBuild })).toBe(4);
    expect(deckEdhrecSource({ generationContext: legacyBuild })?.targetBracket).toBe(4);
  });

  it('reads a legacy 4 as 5 once the scheme flips, everywhere it is read', () => {
    scheme.current = NEW;
    expect(builtForBracket(legacyBuild)).toBe(5);
    expect(contextTargetBracket(4, legacyBuild)).toBe(5);
    expect(coachTargetBracket({ generationContext: legacyBuild })).toBe(5);
    expect(deckEdhrecSource({ generationContext: legacyBuild })?.targetBracket).toBe(5);
    // The stated bracket wins, read in its own scheme.
    expect(
      coachTargetBracket({ generationContext: legacyBuild, bracketOverride: 4, bracketScheme: NEW })
    ).toBe(4);
  });

  it('keeps a build stamped with the new scheme, and passes "all" through', () => {
    scheme.current = NEW;
    expect(builtForBracket(gc(4, { bracketScheme: NEW }))).toBe(4);
    expect(builtForBracket(gc('all'))).toBe('all');
    expect(builtForBracket(null)).toBeUndefined();
  });
});

describe('reportBrackets', () => {
  const report = { targetBracket: 4, estimatedBracket: 4 } as BuildReport;

  it('returns the report itself while the scheme is legacy', () => {
    expect(reportBrackets(report)).toBe(report);
  });

  it('reads a legacy report as 5 and 5 once the scheme flips', () => {
    scheme.current = NEW;
    expect(reportBrackets(report)).toMatchObject({ targetBracket: 5, estimatedBracket: 5 });
    const stamped = { ...report, bracketScheme: NEW } as BuildReport;
    expect(reportBrackets(stamped)).toBe(stamped);
  });
});

describe('publicDeckToDeck', () => {
  it('carries the stamp, so a visitor reads the override in its own scheme', () => {
    scheme.current = NEW;
    const data = {
      name: 'Edric',
      format: 'commander',
      commander: null,
      partnerCommander: null,
      cards: [],
      sideboard: [],
      color: '#888',
      bracketOverride: 4,
    } as unknown as PublicDeck;
    expect(effectiveBracket(publicDeckToDeck(data, 'k'))).toBe(5);
    expect(effectiveBracket(publicDeckToDeck({ ...data, bracketScheme: NEW }, 'k'))).toBe(4);
  });

  it('reads a legacy estimate in today’s scheme, since a visitor never recomputes it', () => {
    const data = {
      name: 'Edric',
      format: 'commander',
      commander: null,
      partnerCommander: null,
      cards: [],
      sideboard: [],
      color: '#888',
      bracketEstimation: { bracket: 4 },
    } as unknown as PublicDeck;
    expect(publicDeckToDeck(data, 'k').bracketEstimation?.bracket).toBe(4);
    scheme.current = NEW;
    expect(publicDeckToDeck(data, 'k').bracketEstimation?.bracket).toBe(5);
  });
});

describe('regenerateState', () => {
  const deck = {
    id: 'd',
    format: 'commander',
    source: 'generated',
    commander: { name: 'Edric' },
    partnerCommander: null,
    cards: [],
    generationContext: gc(4, { customization: { targetBracket: 4, brewLevel: 0.25 } }),
  } as unknown as Deck;

  it('replays the saved target as built while the scheme is legacy', () => {
    const { prefill } = regenerateState(deck);
    expect(prefill.targetBracket).toBe(4);
    expect(prefill.customization?.targetBracket).toBe(4);
  });

  it('rebuilds a legacy 4 for Bracket 5 once the scheme flips', () => {
    scheme.current = NEW;
    const { prefill } = regenerateState(deck);
    expect(prefill.targetBracket).toBe(5);
    expect(prefill.customization).toEqual({ targetBracket: 5, brewLevel: 0.25 });
  });
});
