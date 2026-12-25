import { useMemo, type JSX } from 'react';
import type { ScryfallCard } from '@/deck-builder/types';
import type { WinConditionAnalysis } from '@/deck-builder/services/winConditions/types';
import { getCardImageUrl } from '@/deck-builder/services/scryfall/client';
import { otherWaysSentence, winSentence, type Voice } from '@/lib/deck-analysis/power-words';
import { gluePhrases } from '@/lib/util/glue-phrases';
import { CardThumb } from '@/components/card/CardThumb';
import { useCardCarousel } from './useCardCarousel';

/** Whether there is anything certain to say about how the deck plays. */
function hasHowItPlays(win: WinConditionAnalysis | undefined): boolean {
  return !!win && (!!win.primary || win.secondary.length > 0);
}

/**
 * How the deck plays: its name when one is certain, one plain sentence on how it
 * wins, and the cards that do it. Renders nothing when the detector states no
 * path (never a filler line).
 */
export function PowerPlays({
  win,
  name,
  cardsByName,
  voice,
}: {
  win: WinConditionAnalysis | undefined;
  /** A name only where the cards support one ("Elves"), else null. */
  name: string | null;
  cardsByName: ReadonlyMap<string, ScryfallCard>;
  voice: Voice;
}): JSX.Element | null {
  const carousel = useCardCarousel('How it plays');
  const primary = win?.primary ?? null;
  const evidence = useMemo(() => {
    if (!win) return [];
    const names = win.primary ? win.primary.evidence : win.secondary.flatMap((w) => w.evidence);
    return [...new Set(names)].filter((n) => cardsByName.has(n)).slice(0, 8);
  }, [win, cardsByName]);
  if (!win || !hasHowItPlays(win)) return null;
  const sentence = primary ? winSentence(primary, voice) : otherWaysSentence(win.secondary);
  const entries = evidence.map((n) => ({
    name: n,
    label: 'How it wins',
    card: cardsByName.get(n),
  }));

  return (
    <section id="deck-power-wincon" className="power-plays" aria-labelledby="power-plays-title">
      <h3 id="power-plays-title" className="power-h">
        {name ?? 'How it wins'}
      </h3>
      <p className="power-plays-line">{gluePhrases(sentence)}</p>
      {entries.length > 0 && (
        <ul className="power-strip" aria-label="Cards that do it">
          {entries.map((e) => (
            <li key={e.name}>
              <button
                type="button"
                className="power-strip-card"
                onClick={() => carousel.open(entries, e.name)}
                aria-label={`Preview ${e.name}`}
              >
                <span className="power-strip-frame">
                  <CardThumb
                    className="power-strip-img"
                    src={getCardImageUrl(e.card!, 'normal')}
                    alt={e.name}
                    decorative
                    fallback={
                      <span className="card-thumb-fallback" aria-hidden="true">
                        {e.name}
                      </span>
                    }
                  />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {carousel.preview}
    </section>
  );
}
