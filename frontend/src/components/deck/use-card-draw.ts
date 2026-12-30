import { useEffect, useMemo, useState } from 'react';
import { getCachedCard, getCardsByNames } from '@/deck-builder/services/scryfall/client';
import { drawsCards } from '@/lib/coach/card-draw';
import type { Change } from '@/lib/coach/deck-change';

/**
 * For each row that would be called card draw, whether its text does draw.
 * `undefined` while the card isn't loaded: the row says nothing until then.
 */
export function useCardDraw(changes: readonly Change[]): (name: string) => boolean | undefined {
  const names = useMemo(
    () => [...new Set(changes.filter((c) => c.role === 'cardDraw').map((c) => c.name))],
    [changes]
  );
  const [fetched, setFetched] = useState<ReadonlyMap<string, boolean>>(new Map());
  useEffect(() => {
    const missing = names.filter((n) => !getCachedCard(n));
    if (missing.length === 0) return;
    let off = false;
    getCardsByNames(missing).then(
      (cards) => {
        if (off) return;
        setFetched(new Map([...cards].map(([n, c]) => [n, drawsCards(c)])));
      },
      // Unread cards stay unsaid.
      () => {}
    );
    return () => {
      off = true;
    };
  }, [names]);
  return (name) => {
    const card = getCachedCard(name);
    return card ? drawsCards(card) : fetched.get(name);
  };
}
