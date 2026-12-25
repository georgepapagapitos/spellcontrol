import { useMemo, useState, type JSX } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ScryfallCard } from '@/deck-builder/types';
import {
  answersOf,
  drawsCards,
  getsCardsBack,
  makesMana,
  mightAnswer,
  protectsYours,
  removesOne,
  searchesLibrary,
  wipesBoard,
  type Target,
} from '@/lib/deck-analysis/card-jobs';
import type { CardTally } from '@/lib/deck-analysis/card-tally';
import { CardGroupSheet } from './CardGroupSheet';
import { useCardCarousel, tallyToEntries } from './useCardCarousel';

interface Tile {
  key: string;
  label: string;
  /** What the count counts, said in the sheet it opens. */
  means: string;
  tally: CardTally[];
}

/** Each job's rule and the words that state it. */
const JOBS: ReadonlyArray<[string, string, string, (c: ScryfallCard) => boolean]> = [
  [
    'ramp',
    'Ramp',
    'Make mana or put extra lands onto the battlefield. Lands not counted.',
    makesMana,
  ],
  [
    'cardDraw',
    'Card draw',
    'Draw you cards, or put cards from your library into your hand.',
    drawsCards,
  ],
  [
    'removal',
    'Removal',
    'Take out or shut down one opposing creature, artifact, enchantment or planeswalker at a time.',
    removesOne,
  ],
  ['boardwipe', 'Board wipes', 'Hit many permanents at once.', wipesBoard],
  [
    'protection',
    'Protection',
    'Give your other things hexproof, indestructible, protection, shroud, ward or phasing.',
    protectsYours,
  ],
  ['recursion', 'Gets cards back', 'Bring cards back from a graveyard.', getsCardsBack],
  [
    'tutor',
    'Tutors',
    'Search your library for a card. Basic land searches are under Ramp.',
    searchesLibrary,
  ],
];

const TARGETS: ReadonlyArray<[Target, string, string]> = [
  ['creature', 'Creatures', 'Deal with an opposing creature.'],
  ['artifact', 'Artifacts', 'Deal with an opposing artifact.'],
  ['enchantment', 'Enchantments', 'Deal with an opposing enchantment.'],
  ['planeswalker', 'Planeswalkers', 'Deal with an opposing planeswalker.'],
  ['graveyard', 'Graveyards', "Take cards out of other players' graveyards, or shut them off."],
  ['stack', 'Spells', 'Counter a spell or ability.'],
];

/** The colors that can answer each target at all; a zero elsewhere is no gap. */
const CAN: Record<Target, string> = {
  creature: 'WUBRG',
  artifact: 'WURG',
  enchantment: 'WUG',
  planeswalker: 'WUBRG',
  graveyard: 'WUBRG',
  stack: 'U',
};

/** One entry per name, copies counted, in name order. */
export function tallyWhere(
  cards: readonly ScryfallCard[],
  test: (c: ScryfallCard) => boolean
): CardTally[] {
  const by = new Map<string, CardTally>();
  for (const card of cards) {
    const t = by.get(card.name);
    if (t) t.count++;
    else if (test(card)) by.set(card.name, { name: card.name, count: 1, card });
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const total = (tally: readonly CardTally[]) => tally.reduce((n, t) => n + t.count, 0);

/** "Nothing here deals with artifacts or graveyards." */
function nothingLine(targets: Target[], whose: string): string {
  // "Spells" fits a tile; a sentence says which spells.
  const words = targets.map((t) =>
    t === 'stack' ? 'spells on the stack' : TARGETS.find(([k]) => k === t)![1].toLowerCase()
  );
  const list =
    words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
  return `Nothing ${whose} deals with ${list}.`;
}

/**
 * "What your cards do" and "What you can answer": plain counts, each opening its
 * cards under the rule it was counted by. No targets and no warning colors
 * (STYLE_GUIDE § Analysis states facts); a count of zero is left out.
 */
export function PowerCounts({
  cards,
  colorIdentity,
  readOnly = false,
}: {
  /** The mainboard, commander excluded. */
  cards: readonly ScryfallCard[];
  colorIdentity: readonly string[];
  readOnly?: boolean;
}): JSX.Element {
  const does = useMemo<Tile[]>(
    () =>
      JOBS.map(([key, label, means, test]) => ({
        key,
        label,
        means,
        tally: tallyWhere(cards, test),
      })).filter((t) => t.tally.length > 0),
    [cards]
  );

  const [answers, gaps] = useMemo(() => {
    const tiles: Tile[] = [];
    const none: Target[] = [];
    for (const [target, label, means] of TARGETS) {
      const tally = tallyWhere(cards, (c) => {
        const a = answersOf(c);
        return a.single.has(target) || a.mass.has(target);
      });
      if (tally.length > 0) tiles.push({ key: target, label, means, tally });
      // "Nothing" is said only when not one card so much as hints at it.
      else if (
        (colorIdentity.length === 0 || colorIdentity.some((c) => CAN[target].includes(c))) &&
        !cards.some((c) => mightAnswer(c, target))
      )
        none.push(target);
    }
    return [tiles, none];
  }, [cards, colorIdentity]);

  const [open, setOpen] = useState<Tile | null>(null);
  const carousel = useCardCarousel('Deck cards');
  const whose = readOnly ? 'in this deck' : 'here';

  const grid = (tiles: Tile[]) => (
    <ul className="power-counts">
      {tiles.map((t) => {
        const n = total(t.tally);
        return (
          <li key={t.key}>
            <button
              type="button"
              className="power-count"
              onClick={() => setOpen(t)}
              aria-label={`${t.label}, ${n} ${n === 1 ? 'card' : 'cards'}`}
            >
              <span className="power-count-num">{n}</span>
              <span className="power-count-label">{t.label}</span>
              <ChevronRight className="power-count-chevron" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      {/* Every card listed fits its rule; the rules are read from card text, so
          one worded unusually can be missed. Said, not hidden. */}
      {(does.length > 0 || answers.length > 0) && (
        <p className="power-counts-basis">
          Counted from card text, {readOnly ? 'the commander' : 'your commander'} aside. A few cards
          may be missed.
        </p>
      )}
      {does.length > 0 && (
        <section className="power-section" aria-labelledby="power-does-title">
          <h3 id="power-does-title" className="power-h">
            {readOnly ? 'What the cards do' : 'What your cards do'}
          </h3>
          {grid(does)}
        </section>
      )}
      {(answers.length > 0 || gaps.length > 0) && (
        <section className="power-section" aria-labelledby="power-answers-title">
          <h3 id="power-answers-title" className="power-h">
            {readOnly ? 'What it can answer' : 'What you can answer'}
          </h3>
          {answers.length > 0 && grid(answers)}
          {gaps.length > 0 && <p className="power-counts-none">{nothingLine(gaps, whose)}</p>}
        </section>
      )}
      {open && (
        <CardGroupSheet
          title={open.label}
          subtitle={open.means}
          tally={open.tally}
          onPick={(picked) => void carousel.open(tallyToEntries(open.tally), picked.name)}
          onClose={() => setOpen(null)}
        />
      )}
      {carousel.preview}
    </>
  );
}
