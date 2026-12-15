// @vitest-environment node
//
// A deck saved while the tutor tag still counted Partner with reminder text
// keeps the generator's frozen stamp: deckRole 'cardDraw', cardDrawSubtype
// 'tutor'. The badge must follow the tagger now, not the stamp. Runs the real
// tagger client over a small inline tag set (role-badges.test.ts mocks it).

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadTaggerData, stampedRole } from '@/deck-builder/services/tagger/client';
import { getRoleBadge } from './role-badges';

beforeAll(async () => {
  const data = {
    generatedAt: '2026-12-14T00:00:00.000Z',
    tags: {
      tutor: ['Demonic Tutor'],
      draw: ['Alphinaud Leveilleur'],
      'card-advantage': ['Alphinaud Leveilleur'],
      lifegain: ['Ukkima, Stalking Shadow'],
    },
  };
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => data }));
  if (!(await loadTaggerData())) throw new Error('tagger data failed to load');
});

afterAll(() => vi.unstubAllGlobals());

describe('a stale tutor stamp on a saved deck card', () => {
  it('re-derives the subtype from the tagger', () => {
    const alphinaud = {
      name: 'Alphinaud Leveilleur',
      deckRole: 'cardDraw',
      cardDrawSubtype: 'tutor' as const,
    };
    expect(getRoleBadge(alphinaud)?.label).toBe('DR');
  });

  it('drops the card-draw role when no other draw tag holds it', () => {
    const ukkima = {
      name: 'Ukkima, Stalking Shadow',
      deckRole: 'cardDraw',
      cardDrawSubtype: 'tutor' as const,
    };
    expect(stampedRole(ukkima)).toBeUndefined();
    expect(getRoleBadge(ukkima)).toBeNull();
  });

  it('trusts a tutor stamp the tagger agrees with, and every other stamp', () => {
    expect(
      getRoleBadge({ name: 'Demonic Tutor', deckRole: 'cardDraw', cardDrawSubtype: 'tutor' })?.label
    ).toBe('TU');
    expect(
      getRoleBadge({
        name: 'Alphinaud Leveilleur',
        deckRole: 'cardDraw',
        cardDrawSubtype: 'cantrip',
      })?.label
    ).toBe('CN');
  });
});
