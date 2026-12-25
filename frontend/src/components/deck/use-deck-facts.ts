import { useEffect, useMemo, useState } from 'react';
import type { ScryfallCard } from '@/deck-builder/types';
import { castabilityKey, sharedCastability } from '@/lib/deck-analysis/castability';
import {
  readDeckFacts,
  sharedCommanderOdds,
  type CommanderOdds,
  type DeckFacts,
} from '@/lib/deck-analysis/deck-facts';

export interface DeckFactsState {
  /** Null while being read, and for a list with nothing that can be known. */
  facts: DeckFacts | null;
  /** Null while the commander games are still being played. */
  odds: CommanderOdds[] | null;
  /** True until the first read of this list lands. */
  pending: boolean;
}

/**
 * The deck's facts, worked out after paint: nothing here runs on the render
 * that opens a deck. A result belongs to one card list, so an edited deck shows
 * nothing until its own numbers are in. Pass memoized arrays.
 */
export function useDeckFacts(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[],
  hasCommander: boolean,
  deckSize: number,
  twoPlayer: boolean
): DeckFactsState {
  const key = useMemo(
    () => `${hasCommander}#${deckSize}#${twoPlayer}#${castabilityKey(commanders, library)}`,
    [commanders, library, hasCommander, deckSize, twoPlayer]
  );
  const [read, setRead] = useState<{ key: string; facts: DeckFacts | null } | null>(null);
  const [played, setPlayed] = useState<{ key: string; odds: CommanderOdds[] } | null>(null);

  useEffect(() => {
    if (library.length === 0) return;
    let cancelled = false;
    const run = async () => {
      // The panel's own simulation goes first: it is the one already on screen.
      await sharedCastability(commanders, library);
      if (cancelled) return;
      const facts = readDeckFacts({ commanders, library, hasCommander, deckSize, twoPlayer });
      setRead({ key, facts });
      if (!facts?.castable.length) return;
      const odds = await sharedCommanderOdds(key, facts);
      if (!cancelled) setPlayed({ key, odds });
    };
    const start = () => void run();
    const idle = typeof window.requestIdleCallback === 'function';
    const id = idle
      ? window.requestIdleCallback(start, { timeout: 1500 })
      : window.setTimeout(start, 0);
    return () => {
      cancelled = true;
      if (idle) window.cancelIdleCallback(id);
      else window.clearTimeout(id);
    };
  }, [key, commanders, library, hasCommander, deckSize, twoPlayer]);

  const current = library.length > 0 && read?.key === key;
  return {
    facts: current ? read.facts : null,
    odds: current && played?.key === key ? played.odds : null,
    pending: library.length > 0 && !current,
  };
}
