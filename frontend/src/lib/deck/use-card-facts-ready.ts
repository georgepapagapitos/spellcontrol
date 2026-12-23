import { useEffect, useState } from 'react';
import { hasCardFacts, loadCardFacts } from '@/deck-builder/services/cardFacts';

/** True once the card facts snapshot is in; loads it when first `wanted`. */
export function useCardFactsReady(wanted = true): boolean {
  const [ready, setReady] = useState(hasCardFacts);
  useEffect(() => {
    if (ready || !wanted) return;
    let live = true;
    void loadCardFacts().then((ok) => {
      if (live && ok) setReady(true);
    });
    return () => {
      live = false;
    };
  }, [ready, wanted]);
  return ready;
}
