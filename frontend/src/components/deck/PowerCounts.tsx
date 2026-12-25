import { useMemo, useState, type JSX } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ScryfallCard } from '@/deck-builder/types';
import {
  answerCoverageByTarget,
  type AnswerTarget,
} from '@/deck-builder/services/deckBuilder/answerCoverage';
import { countedRoleOf } from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import {
  summarizeSupportRoles,
  type SupportRole,
} from '@/deck-builder/services/deckBuilder/supportRoles';
import {
  getBoardwipeSubtype,
  getCardDrawSubtype,
  getRampSubtype,
  getRemovalSubtype,
} from '@/deck-builder/services/tagger/client';
import { useCardFactsReady } from '@/lib/deck/use-card-facts-ready';
import { useTaggerReady } from '@/lib/cards/use-tagger-ready';
import { ROLE_BADGE_BY_TONE } from '@/lib/deck-analysis/role-badges';
import type { CardTally } from '@/lib/deck-analysis/card-tally';
import { CardGroupSheet, type CardAnnotation } from './CardGroupSheet';
import { useCardCarousel, tallyToEntries } from './useCardCarousel';

interface Tile {
  key: string;
  label: string;
  count: number;
  names: ReadonlySet<string>;
  /** Extra line in the sheet ("4 at instant speed"). */
  detail?: string;
  subtype?: (name: string) => string | null;
}

const ROLES = [
  ['ramp', 'Ramp', getRampSubtype],
  ['cardDraw', 'Card draw', getCardDrawSubtype],
  ['removal', 'Removal', getRemovalSubtype],
  ['boardwipe', 'Board wipes', getBoardwipeSubtype],
] as const;

const SUPPORT: ReadonlyArray<[SupportRole, string]> = [
  ['protection', 'Protection'],
  ['recursion', 'Gets cards back'],
  ['tutor', 'Tutors'],
  ['manaSink', 'Mana sinks'],
];

const TARGET_LABEL: Record<AnswerTarget, string> = {
  creature: 'Creatures',
  artifact: 'Artifacts',
  enchantment: 'Enchantments',
  planeswalker: 'Planeswalkers',
  graveyard: 'Graveyards',
  stack: 'Spells',
};

/** The stored count's older keys, read until the live count takes over. */
const roleCount = (counts: Record<string, number> | undefined, key: string): number =>
  counts?.[key] ??
  (key === 'removal'
    ? counts?.singleRemoval
    : key === 'boardwipe'
      ? counts?.boardWipes
      : key === 'cardDraw'
        ? counts?.cardAdvantage
        : undefined) ??
  0;

function tallyFor(cards: readonly ScryfallCard[], names: ReadonlySet<string>): CardTally[] {
  const by = new Map<string, CardTally>();
  for (const card of cards) {
    if (!names.has(card.name)) continue;
    const t = by.get(card.name);
    if (t) t.count++;
    else by.set(card.name, { name: card.name, count: 1, card });
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** "Nothing here deals with artifacts or graveyards." */
function nothingLine(targets: AnswerTarget[], whose: string): string {
  // "Spells" fits a tile; a sentence says which spells.
  const words = targets.map((t) =>
    t === 'stack' ? 'spells on the stack' : TARGET_LABEL[t].toLowerCase()
  );
  const list =
    words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
  return `Nothing ${whose} deals with ${list}.`;
}

/**
 * "What your cards do" and "What you can answer": plain counts, each opening its
 * cards. No targets and no warning colors (STYLE_GUIDE § Analysis states
 * facts); a count of zero is left out.
 */
export function PowerCounts({
  cards,
  colorIdentity,
  roleCounts,
  readOnly = false,
}: {
  /** The mainboard, commander excluded (the same cards the role counts use). */
  cards: readonly ScryfallCard[];
  colorIdentity: readonly string[];
  roleCounts?: Record<string, number>;
  readOnly?: boolean;
}): JSX.Element {
  const taggerReady = useTaggerReady();
  const { ready: factsReady, failed: factsFailed } = useCardFactsReady();
  const support = useMemo(
    () => (factsReady ? summarizeSupportRoles(cards) : []),
    [cards, factsReady]
  );
  const coverage = useMemo(
    () => answerCoverageByTarget([...cards], [...colorIdentity]),
    [cards, colorIdentity]
  );

  const does = useMemo<Tile[]>(() => {
    const out: Tile[] = [];
    for (const [key, label, subtype] of ROLES) {
      out.push({
        key,
        label,
        count: roleCount(roleCounts, key),
        names: new Set(
          taggerReady ? cards.filter((c) => countedRoleOf(c) === key).map((c) => c.name) : []
        ),
        subtype,
      });
    }
    for (const [role, label] of SUPPORT) {
      const names = support.find((r) => r.role === role)?.names ?? [];
      out.push({ key: role, label, count: names.length, names: new Set(names) });
    }
    return out.filter((t) => t.count > 0);
  }, [cards, roleCounts, support, taggerReady]);

  const [answers, gaps] = useMemo(() => {
    const tiles: Tile[] = [];
    const none: AnswerTarget[] = [];
    const hate = support.find((r) => r.role === 'graveyardHate')?.names ?? [];
    for (const row of coverage ?? []) {
      // One "Graveyards" count: the answer read and the graveyard-hate role
      // read the same question with different rules.
      const names =
        row.target === 'graveyard' ? new Set([...row.names, ...hate]) : new Set(row.names);
      if (names.size === 0) {
        if (row.fillable && (row.target !== 'graveyard' || factsReady)) none.push(row.target);
        continue;
      }
      tiles.push({
        key: row.target,
        label: TARGET_LABEL[row.target],
        count: names.size,
        names,
        detail:
          row.target === 'graveyard'
            ? undefined
            : `${row.instant} at instant speed${
                row.durable < row.count ? `, ${row.durable} exile or destroy` : ''
              }`,
      });
    }
    return [tiles, none];
  }, [coverage, support, factsReady]);

  const [open, setOpen] = useState<Tile | null>(null);
  const carousel = useCardCarousel('Deck cards');
  const tally = useMemo(() => (open ? tallyFor(cards, open.names) : []), [cards, open]);
  const annotate = open?.subtype
    ? (t: CardTally): CardAnnotation | null => {
        const tone = open.subtype!(t.name);
        const title = tone ? ROLE_BADGE_BY_TONE[tone]?.title : null;
        return title && title !== open.label ? { tone: 'neutral', label: title } : null;
      }
    : undefined;

  // The four counts the deck already knows show at once; the rest of the roles
  // read a second data file, and hold their places until it lands.
  const waiting = factsReady || factsFailed ? 0 : SUPPORT.length;
  const loading = does.length === 0 && waiting > 0;
  const whose = readOnly ? 'in this deck' : 'here';

  const grid = (tiles: Tile[], placeholders = 0) => (
    <ul className="power-counts">
      {tiles.map((t) => (
        <li key={t.key}>
          <button
            type="button"
            className="power-count"
            disabled={t.names.size === 0}
            onClick={() => setOpen(t)}
            aria-label={`${t.label}, ${t.count} ${t.count === 1 ? 'card' : 'cards'}`}
          >
            <span className="power-count-num">{t.count}</span>
            <span className="power-count-label">{t.label}</span>
            <ChevronRight className="power-count-chevron" aria-hidden="true" />
          </button>
        </li>
      ))}
      {Array.from({ length: placeholders }, (_, i) => (
        <li key={`wait-${i}`} aria-hidden="true">
          <span className="power-count power-count-wait">
            <span className="power-head-skel is-short" />
          </span>
        </li>
      ))}
    </ul>
  );

  return (
    <>
      {loading ? (
        <div className="power-counts-loading" role="status" aria-label="Counting cards">
          <span className="power-head-skel is-short" aria-hidden="true" />
          <span className="power-counts-skel" aria-hidden="true" />
        </div>
      ) : (
        does.length > 0 && (
          <section className="power-section" aria-labelledby="power-does-title">
            <h3 id="power-does-title" className="power-h">
              {readOnly ? 'What the cards do' : 'What your cards do'}
            </h3>
            {grid(does, waiting)}
          </section>
        )
      )}
      {coverage && (answers.length > 0 || gaps.length > 0) && (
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
          subtitle={open.detail}
          tally={tally}
          annotate={annotate}
          onPick={(picked) => void carousel.open(tallyToEntries(tally), picked.name)}
          onClose={() => setOpen(null)}
        />
      )}
      {carousel.preview}
    </>
  );
}
