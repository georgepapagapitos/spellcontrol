import { useCallback, useEffect, useMemo, useState } from 'react';
import { hasCardFacts, loadCardFacts } from '@/deck-builder/services/cardFacts';
import { hasTaggerData, loadTaggerData } from '@/deck-builder/services/tagger/client';

/** A snapshot that hasn't answered by now reads as failed (E1230). */
export const CARD_FACTS_WAIT_MS = 20_000;

/**
 * The card facts snapshot: loaded when first `wanted`, `retry` after a failure.
 * `withTagger` waits on the tagger too, which the Coach's protections and role
 * counts read: without it every role counts 0.
 */
export function useCardFactsReady(wanted = true, withTagger = false) {
  const [ready, setReady] = useState(() => hasCardFacts() && (!withTagger || hasTaggerData()));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (ready || !wanted) return;
    let live = true;
    const tagger = withTagger ? loadTaggerData() : null;
    const timer = setTimeout(() => {
      live = false;
      setFailed(true);
    }, CARD_FACTS_WAIT_MS);
    void Promise.all([loadCardFacts(), tagger]).then(([facts]) => {
      if (!live) return;
      clearTimeout(timer);
      if (facts && (!withTagger || hasTaggerData())) setReady(true);
      else setFailed(true);
    });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ready, wanted, withTagger, attempt]);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);
  // One object per state: the upgrade plan's tools are memoized on it.
  return useMemo(() => ({ ready, failed, retry }), [ready, failed, retry]);
}
