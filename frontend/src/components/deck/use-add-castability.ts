import { useEffect, useMemo, useState } from 'react';
import type { ScryfallCard } from '@/deck-builder/types';
import { getCardsByNames } from '@/deck-builder/services/scryfall/client';
import {
  candidateShortfalls,
  castabilityKey,
  type CastabilityRow,
} from '@/lib/deck-analysis/castability';
import { chanceProblem, type ChanceProblem } from '@/lib/deck-analysis/chance-cards';
import { useDecksStore } from '@/store/decks';
import { useProducedMana } from './use-produced-mana';

const NO_CAST: ReadonlyMap<string, CastabilityRow> = new Map();

/** What is wrong with each candidate card in this deck, by name. Absent means nothing is. */
export interface AddProblems {
  cast: ReadonlyMap<string, CastabilityRow>;
  chance: ReadonlyMap<string, ChanceProblem>;
}

/**
 * For the Add cards suggestions: which candidates would clearly miss their
 * castability bar in this deck, and which are chance cards likely to roll a
 * weak result, by name.
 *
 * The chance odds are exact and cheap, so they are computed with the render.
 * The castability half is measured, so it waits for idle (below).
 *
 * One goldfish run of the current deck answers every candidate (see
 * `candidateShortfalls`), about 150 ms for a 100-card list, run in slices so taps stay responsive. It runs when the
 * browser is idle, so the rows paint first and the segments join them a moment
 * later. Rows with no problem never change. After an edit the last answer stays
 * up until the next one lands (a segment that blinks out on every add is worse
 * than one that is a beat late), but an answer is tagged with its deck and
 * never shown on another.
 */
export function useAddCastability(deckId: string, names: readonly string[]): AddProblems {
  const deck = useDecksStore((s) => s.decks.find((d) => d.id === deckId));
  const commander = deck?.commander ?? null;
  const partner = deck?.partnerCommander ?? null;
  const mainboard = deck?.cards;

  const stored = useMemo(
    () => [
      ...[commander, partner].filter((c): c is ScryfallCard => !!c),
      ...(mainboard ?? []).map((c) => c.card),
    ],
    [commander, partner, mainboard]
  );
  const commandZone = (commander ? 1 : 0) + (partner ? 1 : 0);
  const mana = useProducedMana(stored);
  const [commanders, library] = useMemo(
    () => [mana.slice(0, commandZone), mana.slice(commandZone)],
    [mana, commandZone]
  );

  const [resolved, setResolved] = useState<{
    key: string;
    cards: ScryfallCard[];
  }>({ key: '', cards: [] });
  const namesKey = names.join('|');
  useEffect(() => {
    if (names.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const found = await getCardsByNames([...names]);
        if (!cancelled) setResolved({ key: namesKey, cards: [...found.values()] });
      } catch {
        // Offline: the rows keep to their usual line.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [namesKey]);

  const deckKey = useMemo(() => castabilityKey(commanders, library), [commanders, library]);
  const key = `${deckKey}#${resolved.key}`;
  const [answer, setAnswer] = useState<{
    deckId: string;
    rows: ReadonlyMap<string, CastabilityRow>;
  } | null>(null);

  useEffect(() => {
    if (commanders.length === 0 || library.length === 0 || resolved.cards.length === 0) return;
    let cancelled = false;
    const run = () => {
      void candidateShortfalls(commanders, library, resolved.cards, () => cancelled).then(
        (rows) => {
          if (rows) setAnswer({ deckId, rows });
        }
      );
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run, { timeout: 2000 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(id);
      };
    }
    const id = window.setTimeout(run, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [deckId, key, commanders, library, resolved.cards]);

  const chance = useMemo(() => {
    const out = new Map<string, ChanceProblem>();
    for (const card of resolved.cards) {
      const problem = chanceProblem(card, library);
      if (problem) out.set(card.name, problem);
    }
    return out;
  }, [resolved.cards, library]);

  return { cast: answer?.deckId === deckId ? answer.rows : NO_CAST, chance };
}
