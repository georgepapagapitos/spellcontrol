import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Deck } from '@/store/decks';
import { openRegenerate } from './regenerate-prefill';

/**
 * {@link openRegenerate} for a component: bound to the router, and with a
 * wait that opens the generator only while the player is still where they
 * clicked. A route change, or this component unmounting, makes a lookup that
 * ends later open nothing.
 */
export function useOpenRegenerate() {
  const navigate = useNavigate();
  const { key } = useLocation();
  // The location key while mounted; undefined once unmounted.
  const here = useRef<string | undefined>(key);
  useEffect(() => {
    here.current = key;
    return () => {
      here.current = undefined;
    };
  }, [key]);
  return useCallback(
    (deck: Deck, options: { anotherTake?: boolean } = {}) => {
      const at = here.current;
      return openRegenerate(deck, navigate, {
        ...options,
        stillHere: () => at !== undefined && here.current === at,
      });
    },
    [navigate]
  );
}
