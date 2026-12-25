import type { ScryfallCard } from '@/deck-builder/types';
import type { IllegalPair } from '@/lib/deck/deck-validation';
import type { DeckManaData } from '@/lib/deck-analysis/deck-mana-types';
import type { AnalysisTabId } from '@/lib/deck-analysis/deck-view';
import { DeckAnalysisView } from './DeckAnalysisView';
import type { useDeckAnalysis } from './use-deck-analysis';
import type { DeckDisplayProps } from './deck-display-types';

type Derived = ReturnType<typeof useDeckAnalysis>;

interface Props {
  view: AnalysisTabId;
  /** The props DeckDisplay was given; the analysis views read the pass-through ones. */
  host: DeckDisplayProps;
  format: NonNullable<DeckDisplayProps['format']>;
  formatLabel: string;
  illegalCardNames: string[];
  illegalPair: IllegalPair | null;
  allCards: ScryfallCard[];
  manaCards: readonly ScryfallCard[];
  manaData: DeckManaData;
  deckCardsByName: Derived['deckCardsByName'];
  shownRoles: Derived['shownRoles'];
  validation: Derived['validation'];
  castability: Derived['castability'];
  identity: Derived['identity'];
}

/**
 * One analysis view (stats / power / tune / …) of the deck. Most of what it
 * shows is the host's own props passed straight through; the rest is what
 * DeckDisplay derived from the card list.
 */
export function DeckAnalysisPane({
  view,
  host,
  format,
  formatLabel,
  illegalCardNames,
  illegalPair,
  allCards,
  manaCards,
  manaData,
  deckCardsByName,
  shownRoles,
  validation,
  castability,
  identity,
}: Props) {
  return (
    <DeckAnalysisView
      view={view}
      illegalCardNames={illegalCardNames}
      illegalPair={illegalPair}
      formatLabel={formatLabel}
      allCards={allCards}
      manaCards={manaCards}
      readOnly={host.readOnly ?? false}
      manaData={manaData}
      bracketEstimation={host.bracketEstimation}
      deckCardsByName={deckCardsByName}
      bracketOverride={host.bracketOverride}
      bracketMissesCombos={host.bracketMissesCombos}
      podCombos={host.podCombos}
      onSetBracketOverride={host.onSetBracketOverride}
      clockLibrary={host.clockLibrary}
      speedPath={host.speedPath}
      bracketExtrasSlot={host.bracketExtrasSlot}
      tableReadSlot={host.tableReadSlot}
      tableReadSummary={host.tableReadSummary}
      winConditions={host.winConditions}
      engineAxes={host.engineAxes}
      statedBeforeUpdate={host.statedBeforeUpdate}
      combosError={host.combosError}
      onRetryCombos={host.onRetryCombos}
      onChooseCommander={host.onChooseCommander}
      archetypeOverride={host.archetypeOverride}
      onSetArchetypeOverride={host.onSetArchetypeOverride}
      roleCounts={shownRoles.roleCounts}
      buildReport={host.buildReport}
      averageSalt={host.averageSalt}
      saltiestCards={host.saltiestCards}
      edhrecNumDecks={host.edhrecNumDecks}
      combosSlot={host.combosSlot}
      coachFeedSlot={host.coachFeedSlot}
      engineSlot={host.engineSlot}
      winConditionSlot={host.winConditionSlot}
      tableRecordSlot={host.tableRecordSlot}
      aiReviewSlot={host.aiReviewSlot}
      validation={validation}
      castability={castability}
      analysisState={host.analysisState ?? 'ready'}
      onNavigateToTune={host.onNavigateToTune}
      onRetryAnalysis={host.onRetryAnalysis}
      winCategory={host.winCategory}
      commander={host.commander}
      partnerCommander={host.partnerCommander}
      format={format}
      identity={identity}
      scoreRevealKey={host.scoreRevealKey}
      onAddSuggestedCard={host.onAddSuggestedCard}
      addingSuggestedCardNames={host.addingSuggestedCardNames}
      oneAwayCombos={host.oneAwayCombos}
      ownedOracleIds={host.ownedOracleIds}
      landUpgradeCount={host.landUpgradeCount}
    />
  );
}
