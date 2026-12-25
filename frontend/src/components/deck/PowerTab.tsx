import './PowerTab.css';
import { cloneElement, isValidElement, useMemo, type JSX, type ReactNode } from 'react';
import type { Archetype, DeckFormat, ScryfallCard } from '@/deck-builder/types';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import type { BracketEstimation } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import {
  resolveAutoArchetype,
  type DeckIdentity,
} from '@/deck-builder/services/deckBuilder/deckIdentity';
import { archetypeWord } from '@/deck-builder/services/deckBuilder/archetypeChecks';
import { countedRoleOf } from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import type { SynergyAxisView } from '@/deck-builder/services/synergy/analysis';
import type { WinConditionAnalysis } from '@/deck-builder/services/winConditions/types';
import type { BuildReport } from '@/deck-builder/types';
import type { PodCombo } from '@/lib/deck-analysis/bracket-pod-line';
import { sharedCreatureType } from '@/lib/deck-analysis/shared-creature-type';
import { howItWins, plainAxisLabel, type Voice } from '@/lib/deck-analysis/power-words';
import { formatChance, roleOdds, type OddsRole } from '@/lib/deck-analysis/role-odds';
import { ARCHETYPE_LABEL } from '@/deck-builder/services/deckBuilder/strategyVocabulary';
import type { ClockCard } from '@/lib/mana-sim/opening-hand-sim';
import type { SpeedPath } from '@/lib/mana-sim/speed-path';
import { EmptyState } from '@/components/shared/EmptyState';
import { Button } from '@/components/shared/Button';
import { BracketBreakdown } from './BracketBreakdown';
import { PowerHeader } from './PowerHeader';
import { PowerPlays } from './PowerPlays';
import { PowerCounts } from './PowerCounts';
import { PowerFold } from './PowerFold';
import { DeckAnalysisSkeleton } from './DeckAnalysisSkeleton';
import { ArchetypeCheckList } from './ArchetypeChecks';
import { useArchetypeChecks } from '@/lib/deck-analysis/use-archetype-checks';

type Bracket = 1 | 2 | 3 | 4 | 5;

/** The same names the counts above use. */
const ODDS_LABEL: Record<OddsRole, string> = {
  ramp: 'Ramp',
  removal: 'Removal',
  cardDraw: 'Card draw',
  boardwipe: 'Board wipes',
};

/** Names that say nothing about a plan, or that a creature type says better. */
const UNNAMED = new Set([
  ARCHETYPE_LABEL.tribal,
  ARCHETYPE_LABEL.goodstuff,
  ARCHETYPE_LABEL.midrange,
]);

export interface PowerTabProps {
  format: string;
  readOnly: boolean;
  commandZone: readonly ScryfallCard[];
  /** The mainboard, commander excluded. */
  cards: readonly ScryfallCard[];
  deckCardsByName: ReadonlyMap<string, ScryfallCard>;
  colorIdentity: readonly string[];
  identity: DeckIdentity | null;
  analysisState: 'pending' | 'ready' | 'error';
  onRetryAnalysis?: () => void;
  onChooseCommander?: () => void;
  bracketEstimation?: BracketEstimation;
  bracketOverride?: Bracket | null;
  statedBeforeUpdate?: boolean;
  onSetBracketOverride?: (bracket: Bracket | null) => void;
  bracketMissesCombos?: boolean;
  combosError?: string | null;
  onRetryCombos?: () => void;
  podCombos?: readonly PodCombo[];
  legalityNote?: string | null;
  clockLibrary?: readonly ClockCard[];
  speedPath?: SpeedPath | null;
  bracketExtrasSlot?: ReactNode;
  tableReadSlot?: ReactNode;
  tableReadSummary?: ReactNode;
  winConditions?: WinConditionAnalysis;
  winConditionSlot?: ReactNode;
  engineAxes?: readonly SynergyAxisView[];
  engineSlot?: ReactNode;
  combosSlot?: ReactNode;
  roleCounts?: Record<string, number>;
  archetypeOverride?: Archetype | null;
  buildReport?: BuildReport;
}

/**
 * The deck page's Power tab (STYLE_GUIDE decks § Power tab): the bracket once,
 * how the deck plays, its combos, what its cards do and answer, then the
 * working folded away. Each block renders only when it has something to say.
 */
export function PowerTab(props: PowerTabProps): JSX.Element {
  const {
    format,
    readOnly,
    commandZone,
    cards,
    deckCardsByName,
    colorIdentity,
    identity,
    analysisState,
    bracketEstimation,
    bracketOverride = null,
    roleCounts,
    winConditions,
    engineAxes,
  } = props;
  const voice: Voice = readOnly ? 'reader' : 'owner';
  const config = DECK_FORMAT_CONFIGS[format as DeckFormat];
  const noCommander = !!config?.hasCommander && commandZone.length === 0;

  const tribe = useMemo(() => sharedCreatureType(commandZone, cards), [commandZone, cards]);
  const label = identity?.archetypeLabel;
  const name = tribe ?? (label && !UNNAMED.has(label) ? label : null);
  // The name heads "How it plays", which is there only with something to say.
  const heading = howItWins(winConditions, voice) ? name : null;

  const archetype = useMemo(
    () =>
      resolveAutoArchetype({
        override: props.archetypeOverride,
        build: props.buildReport,
        cards,
        commanders: commandZone,
      }),
    [props.archetypeOverride, props.buildReport, cards, commandZone]
  );
  const checks = useArchetypeChecks(cards, commandZone, archetype);

  const odds = useMemo(() => {
    const cheapRamp = cards.filter((c) => countedRoleOf(c) === 'ramp' && (c.cmc ?? 0) <= 2).length;
    const rows: Array<[OddsRole, number]> = [
      ['ramp', cheapRamp],
      ['removal', roleCounts?.removal ?? roleCounts?.singleRemoval ?? 0],
      ['cardDraw', roleCounts?.cardDraw ?? roleCounts?.cardAdvantage ?? 0],
      ['boardwipe', roleCounts?.boardwipe ?? roleCounts?.boardWipes ?? 0],
    ];
    return rows.flatMap(([role, n]) => {
      const o = roleOdds(role, n, cards.length);
      return o ? [{ role, ...o }] : [];
    });
  }, [cards, roleCounts]);

  // Every theme but the one the heading already names.
  const otherThemes = (engineAxes ?? [])
    .filter((a) => a.producers + a.payoffs > 0)
    .map((a) => plainAxisLabel(a, tribe))
    .filter((l) => l !== heading);
  const themeSummary =
    otherThemes.length > 2
      ? `${otherThemes.slice(0, 2).join(', ')}, ${otherThemes.length - 2} more`
      : otherThemes.join(', ');

  if (cards.length === 0) {
    return (
      <div className="power-tab">
        <EmptyState
          status
          tagline={
            noCommander
              ? 'Choose a commander to see how this deck plays.'
              : 'Add cards to see the bracket and how the deck plays.'
          }
          actions={
            noCommander && props.onChooseCommander ? (
              <Button variant="primary" onClick={props.onChooseCommander}>
                Choose a commander
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  }

  const have = cards.length + commandZone.length;
  const unfinished =
    config?.deckSize && have < config.deckSize ? { have, of: config.deckSize } : null;
  const hasBracket = !!bracketEstimation || bracketOverride != null;

  return (
    <div className="power-tab">
      <div className="power-top">
        {noCommander ? (
          <EmptyState
            tagline="Choose a commander to see the bracket."
            actions={
              props.onChooseCommander && (
                <Button variant="primary" onClick={props.onChooseCommander}>
                  Choose a commander
                </Button>
              )
            }
          />
        ) : analysisState === 'error' && !hasBracket ? (
          <DeckAnalysisSkeleton status="error" onRetry={props.onRetryAnalysis} />
        ) : (
          <PowerHeader
            estimation={bracketEstimation}
            stated={bracketOverride}
            statedBeforeUpdate={props.statedBeforeUpdate}
            missesCombos={props.bracketMissesCombos}
            combosError={props.combosError}
            onRetryCombos={props.onRetryCombos}
            podCombos={props.podCombos}
            deckCardsByName={deckCardsByName}
            onSetBracket={props.onSetBracketOverride}
            legalityNote={props.legalityNote}
            pending={analysisState === 'pending'}
            voice={voice}
            unfinished={unfinished}
          />
        )}
        <PowerPlays win={winConditions} name={name} cardsByName={deckCardsByName} voice={voice} />
      </div>

      {props.combosSlot && (
        <section className="power-section" aria-labelledby="power-combos-title">
          <h3 id="power-combos-title" className="power-h">
            Combos
          </h3>
          {props.combosSlot}
        </section>
      )}

      <PowerCounts
        cards={cards}
        colorIdentity={colorIdentity}
        roleCounts={roleCounts}
        readOnly={readOnly}
      />

      <div className="power-folds">
        {bracketEstimation && (
          <PowerFold title="How the bracket is estimated">
            <BracketBreakdown
              estimation={bracketEstimation}
              deckCardsByName={deckCardsByName}
              combosUncounted={props.bracketMissesCombos}
              bracketOverride={bracketOverride}
              onSetBracketOverride={props.onSetBracketOverride}
              clockLibrary={props.clockLibrary}
              speedPath={props.speedPath}
              tableSlot={props.bracketExtrasSlot}
              hideNotice
            />
          </PowerFold>
        )}
        {odds.length > 0 && (
          <PowerFold title="Odds by turn">
            <p className="power-note">
              The chance of at least one card by that turn, on the play, before a mulligan. Ramp
              counts 2 mana or less.
            </p>
            <ul className="list-stack power-odds">
              {odds.map((o) => (
                <li key={o.role}>
                  <span>{ODDS_LABEL[o.role]}</span>
                  <span>
                    <b>{formatChance(o.chance)}</b> by turn {o.turn}
                  </span>
                </li>
              ))}
            </ul>
          </PowerFold>
        )}
        {props.winConditionSlot && (
          <PowerFold title="Ways to win">{props.winConditionSlot}</PowerFold>
        )}
        {otherThemes.length > 0 && isValidElement(props.engineSlot) && (
          <PowerFold title="Other themes in the deck" summary={themeSummary}>
            {cloneElement(props.engineSlot, { tribe, omit: heading } as object)}
          </PowerFold>
        )}
        {checks.length > 0 && archetype && (
          <PowerFold title={`${archetypeWord(archetype)} checks`}>
            <ArchetypeCheckList checks={checks} />
          </PowerFold>
        )}
        {props.tableReadSlot && (
          <PowerFold title="Your games with this deck" summary={props.tableReadSummary}>
            {props.tableReadSlot}
          </PowerFold>
        )}
      </div>
    </div>
  );
}
