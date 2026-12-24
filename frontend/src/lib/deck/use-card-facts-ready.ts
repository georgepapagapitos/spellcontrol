import { useCallback, useEffect, useMemo, useState } from 'react';
import { hasCardFacts, loadCardFacts } from '@/deck-builder/services/cardFacts';

/** The card facts snapshot: loaded when first `wanted`, `retry` after a failure. */
export function useCardFactsReady(wanted = true) {
  const [ready, setReady] = useState(hasCardFacts);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (ready || !wanted) return;
    let live = true;
    void loadCardFacts().then((ok) => {
      if (!live) return;
      if (ok) setReady(true);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [ready, wanted, attempt]);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);
  // One object per state: the upgrade plan's tools are memoized on it.
  return useMemo(() => ({ ready, failed, retry }), [ready, failed, retry]);
}
