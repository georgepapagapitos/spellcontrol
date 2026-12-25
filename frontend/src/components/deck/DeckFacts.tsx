import { type JSX, useId, useMemo, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import type { DeckFormat, ScryfallCard } from '@/deck-builder/types';
import type { CardTally } from '@/lib/deck-analysis/card-tally';
import { inTen, type CommanderOdds, type TappedFact } from '@/lib/deck-analysis/deck-facts';
import { Button } from '@/components/shared/Button';
import { CardGroupSheet } from './CardGroupSheet';
import { tallyToEntries, useCardCarousel } from './useCardCarousel';
import { useDeckFacts } from './use-deck-facts';
import { useProducedMana } from './use-produced-mana';
import './DeckFacts.css';

/**
 * A few plain facts about this deck (§ Analysis states facts): when the
 * commander can be cast, how often the first three land drops happen, and how
 * many lands can enter tapped. A line that can't be known isn't there.
 */
export function DeckFacts({
  cards,
  commandCount,
  format,
  owner,
}: {
  /** Command zone first, then the mainboard, one entry per copy. */
  cards: ScryfallCard[];
  commandCount: number;
  format: string;
  /** False on the shared deck page, which speaks of "this deck". */
  owner: boolean;
}): JSX.Element | null {
  const titleId = useId();
  const config = DECK_FORMAT_CONFIGS[format as DeckFormat];
  const mana = useProducedMana(cards);
  const [commanders, library] = useMemo(
    () => [mana.slice(0, commandCount), mana.slice(commandCount)],
    [mana, commandCount]
  );
  const { facts, odds, pending } = useDeckFacts(
    commanders,
    library,
    !!config?.hasCommander,
    config?.deckSize ?? Infinity
  );
  const carousel = useCardCarousel('Lands that can enter tapped');
  const [showLands, setShowLands] = useState(false);

  const waiting = !!facts?.castable.length && !odds;
  const hasLines =
    !!facts && (facts.landDrops !== null || !!facts.tapped || waiting || !!odds?.length);
  if (!pending && !hasLines) return null;

  const tapped = facts?.tapped;
  const pick = (card: CardTally) => {
    if (tapped) void carousel.open(tallyToEntries(tapped.cards), card.name);
  };

  return (
    <section className="deck-facts" aria-labelledby={titleId} aria-busy={pending || waiting}>
      <h5 id={titleId} className="deck-identity-card-eyebrow">
        Early game
      </h5>
      {pending ? (
        <div className="deck-facts-skel" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      ) : (
        facts && (
          <>
            <ul className="deck-facts-list">
              {waiting && (
                <li className="deck-facts-row">
                  <span className="deck-facts-skel" aria-hidden="true">
                    <span />
                  </span>
                </li>
              )}
              {odds?.map((o) => (
                <li key={o.name} className="deck-facts-row">
                  {commanderLine(o, commanders.length > 1, owner)}
                </li>
              ))}
              {facts.landDrops !== null && (
                <li className="deck-facts-row">
                  {owner ? 'You make your' : 'This deck makes its'} first three land drops in{' '}
                  {inTen(facts.landDrops)}, before mulligans.
                </li>
              )}
              {tapped && (
                <li className="deck-facts-row">
                  {tappedLine(tapped, owner)}
                  {tappedNote(tapped) && (
                    <span className="deck-facts-sub">{tappedNote(tapped)}</span>
                  )}
                  {tapped.tapped > 0 && (
                    <Button
                      variant="link"
                      className="deck-facts-open"
                      onClick={() => setShowLands(true)}
                      iconEnd={<ArrowRight width={12} height={12} />}
                    >
                      {tapped.tapped === 1 ? 'See the land' : 'See the lands'}
                    </Button>
                  )}
                </li>
              )}
            </ul>
            <p className="deck-facts-scope">
              No opponents, {facts.onDraw ? 'drawing a card from turn 1' : 'on the play'}.
            </p>
          </>
        )
      )}
      {showLands && tapped && (
        <CardGroupSheet
          title="Lands that can enter tapped"
          tally={[...tapped.cards].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))}
          onPick={pick}
          onClose={() => setShowLands(false)}
        />
      )}
      {carousel.preview}
    </section>
  );
}

function commanderLine(o: CommanderOdds, several: boolean, owner: boolean): string {
  const who = several ? o.name : owner ? 'Your commander' : "This deck's commander";
  const hand = owner ? 'your' : 'the';
  return `${who} can be cast by turn ${o.turn} in ${inTen(o.chance)}, keeping ${hand} first seven cards.`;
}

function tappedLine({ tapped, lands }: TappedFact, owner: boolean): string {
  const whose = owner ? 'your' : "this deck's";
  if (lands === 1) {
    return `${owner ? 'Your' : "This deck's"} one land ${tapped ? 'can' : "can't"} enter tapped.`;
  }
  if (tapped === 0) return `None of ${whose} ${lands} lands can enter tapped.`;
  return `${tapped} of ${whose} ${lands} lands can enter tapped.`;
}

/** What the count includes and leaves out, only where the deck has such a card. */
function tappedNote({ spellLands, fetchTapped, payLife }: TappedFact): string {
  const notes: string[] = [];
  if (spellLands > 0) notes.push(`Counts ${spellLands} spell-or-land ${plural(spellLands)}.`);
  if (fetchTapped > 0)
    notes.push(`${fetchTapped} ${fetchTapped === 1 ? 'fetches' : 'fetch'} a land tapped.`);
  if (payLife > 0)
    notes.push(
      `${payLife} you can pay life for ${payLife === 1 ? "isn't" : "aren't"} counted as tapped.`
    );
  return notes.join(' ');
}

const plural = (n: number): string => (n === 1 ? 'card' : 'cards');
