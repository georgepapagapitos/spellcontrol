// @vitest-environment happy-dom
// A command zone the partner rules don't allow is an illegal deck at any size.
// Swapping the commander keeps the old partner (Thrasios + Tymna, then Talrand
// as commander, leaves Talrand + Tymna), and nothing said so: the banner was
// silent and "Deck complete" could fire. The legality checks now flag the pair.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ScryfallCard } from '@/deck-builder/types';
import partnerPairs from '@/lib/deck/__fixtures__/partner-pairs.json';

vi.mock('@/deck-builder/services/scryfall/client', () => ({
  getBanList: vi.fn(async () => []),
}));
const show = vi.hoisted(() => vi.fn());
vi.mock('@/store/toasts', () => ({ toast: { show } }));

import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { useDeckLegality } from './use-deck-legality';
import { useDeckCompleteMoment } from './use-deck-complete-moment';
import type { DeckDisplayCard } from './deck-display-types';

const real = (name: string): ScryfallCard => {
  const found = (partnerPairs as Partial<ScryfallCard>[]).find((c) => c.name === name);
  if (!found) throw new Error(`${name} is missing from partner-pairs.json`);
  return { id: `sf-${name}`, oracle_id: `oid-${name}`, cmc: 2, ...found } as ScryfallCard;
};

const filler = (n: number): DeckDisplayCard[] =>
  Array.from({ length: n }, (_, i) => ({
    slotId: `s${i}`,
    card: {
      id: `c${i}`,
      name: `Card ${i}`,
      type_line: 'Instant',
      color_identity: [],
      legalities: { commander: 'legal' },
    } as unknown as ScryfallCard,
  }));

const config = DECK_FORMAT_CONFIGS.commander;

/** The editor's pairing: legality feeds the complete moment. */
function useEditor(props: {
  cards: DeckDisplayCard[];
  commander: ScryfallCard;
  partnerCommander: ScryfallCard;
}) {
  const legality = useDeckLegality({ ...props, sideboard: [], formatConfig: config });
  useDeckCompleteMoment({
    cards: props.cards,
    flaggedCardCount: legality.flaggedCardCount,
    sideboardSizeWarning: legality.sideboardSizeWarning,
    formatConfig: config,
    deckId: `deck-${props.commander.name}`,
    commander: props.commander,
    partnerCommander: props.partnerCommander,
  });
  return legality;
}

beforeEach(() => show.mockClear());

describe('useDeckLegality: the command zone pairing', () => {
  it('flags a pairing the rules do not allow, and never celebrates it at any count', async () => {
    const zone = {
      commander: real('Talrand, Sky Summoner'),
      partnerCommander: real('Tymna the Weaver'),
    };
    const { result, rerender } = renderHook(
      (p: { n: number }) => useEditor({ ...zone, cards: filler(p.n) }),
      { initialProps: { n: 97 } }
    );
    for (const n of [98, 99]) {
      await act(async () => rerender({ n }));
      expect(result.current.flaggedCardCount).toBe(1);
      expect(result.current.legalityBannerParts).toContain('1 card flagged in Commander');
      expect(result.current.legalityBySlot.get('partner-commander')?.detail).toBe(
        "Can't be a second commander with Talrand, Sky Summoner"
      );
      // The Power tab's caveat and the checklist read the pair from here.
      expect(result.current.illegalPair).toEqual({
        partner: 'Tymna the Weaver',
        commander: 'Talrand, Sky Summoner',
      });
    }
    expect(show).not.toHaveBeenCalled();
  });

  it('celebrates a legal pair at 98 and calls 99 one over', async () => {
    const zone = {
      commander: real('Thrasios, Triton Hero'),
      partnerCommander: real('Tymna the Weaver'),
    };
    const { result, rerender } = renderHook(
      (p: { n: number }) => useEditor({ ...zone, cards: filler(p.n) }),
      { initialProps: { n: 97 } }
    );
    await act(async () => rerender({ n: 98 }));
    expect(result.current.flaggedCardCount).toBe(0);
    expect(result.current.illegalPair).toBeNull();
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Deck complete, legal for Commander' })
    );
    await act(async () => rerender({ n: 99 }));
    expect(result.current.legalityBannerParts).toContain('1 card over the Commander limit (98)');
  });
});
