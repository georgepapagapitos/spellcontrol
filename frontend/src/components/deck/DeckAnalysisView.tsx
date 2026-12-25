// Full-width analysis views (Stats / Power / Tune tabs) rendered atop the
// deck card list. Split out of DeckDisplay.tsx purely to shrink the file —
// no logic changes.
import '@/styles/deck-builder-analysis.css';
import { useMemo } from 'react';
import { ChevronDown } from 'lucide-react';
import type { ScryfallCard, Archetype } from '@/deck-builder/types';
import type { ComboMatch } from '@/types/combos';
import type { LaneId } from '@/lib/coach/deck-change';
import { usePanelCascade, panelCascadeClass } from '@/lib/util/use-panel-cascade';
import type { BracketEstimation } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { ARCHETYPE_LABEL } from '@/deck-builder/services/deckBuilder/strategyVocabulary';
import type { ValidationResult } from '@/deck-builder/services/deckBuilder/validationChecklist';
import type { BuildReport } from '@/deck-builder/types';
import { legalityCaveat, type IllegalPair } from '@/lib/deck/deck-validation';
import { BuildReportPanel } from './BuildReportPanel';
import type { ClockCard } from '@/lib/mana-sim/opening-hand-sim';
import type { SpeedPath } from '@/lib/mana-sim/speed-path';
import { DeckAnalysisSkeleton } from './DeckAnalysisSkeleton';
import { DeckColorPanel } from './DeckColorPanel';
import type { WinConCategory } from '@/deck-builder/services/winConditions/types';
import type { PodCombo } from '@/lib/deck-analysis/bracket-pod-line';
import type { CastabilityReport } from '@/lib/deck-analysis/castability';
import { DeckCurvePhases } from './DeckCurvePhases';
import { DeckTypeBreakdown } from './DeckTypeBreakdown';
import { SaltiestPanel } from './SaltiestPanel';
import { DeckIdentityCard } from './DeckIdentityCard';
import { PowerTab } from './PowerTab';
import type { SynergyAxisView } from '@/deck-builder/services/synergy/analysis';
import type { WinConditionAnalysis } from '@/deck-builder/services/winConditions/types';
import { type DeckManaData } from '@/lib/deck-analysis/deck-mana-types';
import type { AnalysisTabId } from '@/lib/deck-analysis/deck-view';

const NO_CARDS: ReadonlyMap<string, ScryfallCard> = new Map();

/** Renders a single analysis view's content full-width (no header / tabs /
 *  collapse — the hub tab bar in the page does the switching). */

export function DeckAnalysisView({
  view,
  allCards,
  manaCards,
  readOnly = false,
  manaData,
  bracketEstimation,
  deckCardsByName,
  illegalCardNames = [],
  illegalPair = null,
  formatLabel = 'Commander',
  bracketOverride,
  bracketMissesCombos,
  podCombos,
  onSetBracketOverride,
  clockLibrary,
  speedPath,
  archetypeOverride,
  onSetArchetypeOverride,
  roleCounts,
  buildReport,
  averageSalt,
  saltiestCards,
  edhrecNumDecks,
  combosSlot,
  coachFeedSlot,
  engineSlot,
  winConditionSlot,
  winConditions,
  engineAxes,
  statedBeforeUpdate,
  combosError,
  onRetryCombos,
  bracketExtrasSlot,
  tableReadSlot,
  tableReadSummary,
  onChooseCommander,
  tableRecordSlot,
  aiReviewSlot,
  analysisState = 'ready',
  onNavigateToTune,
  onRetryAnalysis,
  winCategory,
  commander,
  partnerCommander,
  format,
  identity,
  scoreRevealKey,
  onAddSuggestedCard,
  addingSuggestedCardNames,
  oneAwayCombos,
  ownedOracleIds,
  landUpgradeCount,
  validation,
  castability,
}: {
  view: AnalysisTabId;
  allCards: ScryfallCard[];
  /** `allCards` with mana production backfilled (use-produced-mana), commanders
   *  first: what the castability simulation reads. */
  manaCards?: readonly ScryfallCard[];
  /** The shared deck page: advice reads as a description of the deck. */
  readOnly?: boolean;
  manaData: DeckManaData;
  bracketEstimation?: BracketEstimation;
  deckCardsByName?: ReadonlyMap<string, ScryfallCard>;
  /** Cards not legal in the format (banned included). A bracket describes a
   *  legal deck, so the Bracket panel says these come first. */
  illegalCardNames?: string[];
  /** A command zone pairing the rules refuse; named in the same note. */
  illegalPair?: IllegalPair | null;
  /** The format's display name, for that note ("Commander"). */
  formatLabel?: string;
  bracketOverride?: 1 | 2 | 3 | 4 | 5 | null;
  /** The estimate was made before the combo match answered, so it is a floor
   *  (combos only raise a bracket). See useCommanderBracketAnalysis. */
  bracketMissesCombos?: boolean;
  podCombos?: readonly PodCombo[];
  onSetBracketOverride?: (bracket: 1 | 2 | 3 | 4 | 5 | null) => void;
  /** Mainboard, one entry per copy: lets the Bracket judgment quote the combo clock. */
  clockLibrary?: readonly ClockCard[];
  /** The win path the Bracket panel's Speed read times; null when there is none. */
  speedPath?: SpeedPath | null;
  /** Owner extras under the estimate's working: Spellbook's read and the feedback form. */
  bracketExtrasSlot?: React.ReactNode;
  /** "Your games with this deck" (owner only), with its one-line summary. */
  tableReadSlot?: React.ReactNode;
  tableReadSummary?: React.ReactNode;
  archetypeOverride?: Archetype | null;
  onSetArchetypeOverride?: (archetype: Archetype | null) => void;
  roleCounts?: Record<string, number>;
  buildReport?: BuildReport;
  averageSalt?: number;
  saltiestCards?: Array<{ name: string; salt: number }>;
  /** EDHREC's own sample size for this commander (its `numDecks`); feeds
   *  CommanderPopularityStat (social W4) in DeckIdentityCard. */
  edhrecNumDecks?: number | null;
  /** Folded-in panels from the page (own their data fetching). */
  combosSlot?: React.ReactNode;
  /** CoachFeed slot — replaces improveSlot/nextBestMoveSlot/costSlot/bracketFitSlot. */
  coachFeedSlot?: React.ReactNode;
  engineSlot?: React.ReactNode;
  winConditionSlot?: React.ReactNode;
  /** The detector's paths and the synergy axes, for the Power tab's own words. */
  winConditions?: WinConditionAnalysis;
  engineAxes?: readonly SynergyAxisView[];
  statedBeforeUpdate?: boolean;
  combosError?: string | null;
  onRetryCombos?: () => void;
  onChooseCommander?: () => void;
  tableRecordSlot?: React.ReactNode;
  /** Opt-in AI review (T96) — brings its own panel chrome + hidden states. */
  aiReviewSlot?: React.ReactNode;
  /** The deck's legal color identity (commander union); drives the identity gate. */
  /** UX-310: 'pending' shows skeleton placeholders on Tune/Power while analysis loads.
   *  E162: 'error' shows a failure message + retry instead of skeletoning forever. */
  analysisState?: 'pending' | 'ready' | 'error';
  /** UX-311: deep-link from a DeckIdentityCard shortfall to the Tune lane that fixes it. */
  onNavigateToTune?: (lane: LaneId) => void;
  /** E162: retries a failed/stalled first analysis. */
  onRetryAnalysis?: () => void;
  winCategory?: WinConCategory;
  /** Stronger owned lands found for this deck → the Mana base "Re-analyze lands" CTA. */
  landUpgradeCount?: number;
  /** Session-scoped reveal key for score animations. Null/undefined suppresses the reveal. */
  scoreRevealKey?: string | null;
  /** Commander card, for DeckIdentityCard's commander popularity. */
  commander?: ScryfallCard | null;
  /** Partner commander card, for the same commander key. */
  partnerCommander?: ScryfallCard | null;
  /** Deck format label for DeckIdentityCard. */
  format: string;
  /** Live-computed deck identity for DeckIdentityCard. */
  identity: import('@/deck-builder/services/deckBuilder/deckIdentity').DeckIdentity | null;
  /** One-tap add on a Build Report suggestion row. Omitted → rows stay read-only. */
  onAddSuggestedCard?: (cardName: string) => void;
  /** Card names with an add in flight from a Build Report row. */
  addingSuggestedCardNames?: ReadonlySet<string>;
  /** Live Spellbook one-away combos for the Build Report section (E78-P4). */
  oneAwayCombos?: ComboMatch[];
  /** Owned oracle ids — ranks owned-missing-piece combos first. */
  ownedOracleIds?: ReadonlySet<string>;
  /** Deck-health checklist — computed once in DeckDisplay so the tab badge can't drift. */
  validation: ValidationResult;
  /** The castability read the deck checks use, so the Color panel shows the same one. */
  castability?: CastabilityReport | null;
}) {
  const legalityNote = legalityCaveat(illegalCardNames, illegalPair, formatLabel);
  // Lower-cased in-deck names for the Build Report's "+ Add" gate (never
  // re-propose a card already in the deck — mirrors DeckEditorPage's
  // deckCardNames memo used by the Coach feed).
  const buildReportDeckNames = useMemo(
    () => new Set(allCards.map((c) => c.name.toLowerCase())),
    [allCards]
  );

  // The commander (and partner): the Types panel files them as their own row,
  // the way the deck list does.
  const commandZone = useMemo(
    () => [commander, partnerCommander].filter((c): c is ScryfallCard => !!c),
    [commander, partnerCommander]
  );
  // Support roles and answer coverage read the mainboard without the command
  // zone, the same cards the role counts use; the commander's identity says
  // which targets the deck's colors could answer at all.
  const supportCards = useMemo(() => {
    const zone = new Set(commandZone.map((c) => c.name));
    return allCards.filter((c) => !zone.has(c.name));
  }, [allCards, commandZone]);
  const supportIdentity = useMemo(
    () => [...new Set(commandZone.flatMap((c) => c.color_identity ?? []))],
    [commandZone]
  );
  // The simulation's two halves. `manaCards` lists the command zone first.
  const [simCommanders, simLibrary] = useMemo(() => {
    if (!manaCards) return [undefined, undefined];
    const n = commandZone.length;
    return [manaCards.slice(0, n), manaCards.slice(n)];
  }, [manaCards, commandZone.length]);

  // The parent `.deck-display` is the tabpanel for the active view; this just
  // renders the view's content. `current` aliases `view` so the per-view blocks
  // below stay untouched.
  const current = view;

  // Panel cascade: staggered entrance when analysis first becomes ready.
  // Keyed to scoreRevealKey so it fires once per analysis delivery (same registry
  // as the score number reveals — remounts and tab switches don't replay).
  const cascade = usePanelCascade(scoreRevealKey ? `${scoreRevealKey}:cascade` : null);

  return (
    <div className="deck-analysis-view">
      {current === 'stats' && (
        <div className="deck-bento deck-bento--stats">
          {/* Deck identity hero — leads the stats tab with the deck's visual identity,
              functional verdict, and build health. Renders always (no checks guard).
              deck-analysis-slot spans the hero across the 2-col board (E158) —
              this cascade wrapper is the grid item, so DeckIdentityCard's own
              grid-column rule can't reach the board from one level down. */}
          <div
            className={`deck-analysis-slot ${panelCascadeClass(0, cascade.animating) ?? ''}`.trim()}
          >
            <DeckIdentityCard
              commander={commander ?? null}
              partnerCommander={partnerCommander}
              format={format}
              analysisState={analysisState}
              winCategory={winCategory}
              validation={validation}
              edhrecNumDecks={edhrecNumDecks ?? null}
              identity={identity}
              archetypeOverride={archetypeOverride}
              onSetArchetypeOverride={onSetArchetypeOverride}
              onNavigate={onNavigateToTune}
              readOnly={readOnly}
              cards={allCards}
            />
          </div>
          {/* The panels sit on two rows sized to what they hold (§ Deck stats
              sit under the list): the curve beside the type counts, then
              colour beside the salt and the table record. Each row is a flex
              line whose wide member takes two shares; under ~900px of board
              the rows stack. A panel that has nothing to show is simply
              absent, and its row closes up. */}
          <div className={`deck-stats-row ${panelCascadeClass(1, cascade.animating) ?? ''}`.trim()}>
            <Panel title="Mana curve" className="deck-stats-row-main">
              <DeckCurvePhases
                manaCurve={manaData.manaCurve}
                curveByColor={manaData.curveByColor}
                averageCmc={manaData.averageCmc}
                cardsByCmc={manaData.cardsByCmc}
              />
            </Panel>
            <Panel title="Types">
              <DeckTypeBreakdown
                typeCounts={manaData.typeBreakdown}
                cardsByType={manaData.cardsByType}
                commandZone={commandZone}
              />
            </Panel>
          </div>
          <div className={`deck-stats-row ${panelCascadeClass(2, cascade.animating) ?? ''}`.trim()}>
            <Panel title="Color" className="deck-stats-row-main">
              <DeckColorPanel
                colorDist={manaData.colorDist}
                manaProduction={manaData.manaProduction}
                cardsByColor={manaData.cardsByColor}
                landUpgradeCount={landUpgradeCount}
                onReanalyzeLands={onNavigateToTune ? () => onNavigateToTune('lands') : undefined}
                simCommanders={simCommanders}
                simLibrary={simLibrary}
                castability={castability}
                readOnly={readOnly}
                bracket={bracketOverride ?? bracketEstimation?.bracket ?? null}
              />
            </Panel>
            {saltiestCards && saltiestCards.length > 0 && (
              <Panel title="Saltiest cards">
                <SaltiestPanel cards={saltiestCards} averageSalt={averageSalt} />
              </Panel>
            )}
            {/* Table record: this deck's real tracked W/L. Owns its own
                compact empty state for a never-played deck. */}
            {tableRecordSlot && <Panel title="Table record">{tableRecordSlot}</Panel>}
          </div>
          {/* Build report: how the generator built this deck. It is a record
              of the build, not a stat, so it rests as one row naming the
              archetype the generator used and opens in place (every "+ Add"
              and the "Fix gaps" link still work inside). A disclosure rather
              than a sheet because the public shared deck renders these same
              stats and has no sheet to open. */}
          {buildReport && (
            <details
              className={`deck-stats-report ${panelCascadeClass(3, cascade.animating) ?? ''}`.trim()}
            >
              <summary className="deck-stats-report-summary">
                <span className="deck-stats-report-eyebrow">Build report</span>
                <span className="deck-stats-report-line">
                  {/* The generator's archetype set the role targets and land
                      count; "Plays as" above reads the deck's cards. Worded as
                      targets so the two don't read as a contradiction. */}
                  {buildReport.archetype
                    ? `Generated with ${ARCHETYPE_LABEL[buildReport.archetype]} targets`
                    : 'How the generator built this deck'}
                </span>
                <ChevronDown className="deck-stats-report-chevron" aria-hidden={true} />
              </summary>
              <div className="deck-stats-report-body">
                <BuildReportPanel
                  report={buildReport}
                  onFixGaps={onNavigateToTune ? () => onNavigateToTune('fill-gaps') : undefined}
                  onAddCard={onAddSuggestedCard}
                  deckCardNames={buildReportDeckNames}
                  addingCardNames={addingSuggestedCardNames}
                  oneAwayCombos={oneAwayCombos}
                  ownedOracleIds={ownedOracleIds}
                />
              </div>
            </details>
          )}
        </div>
      )}

      {current === 'power' && (
        <PowerTab
          format={format}
          readOnly={readOnly}
          commandZone={commandZone}
          cards={supportCards}
          deckCardsByName={deckCardsByName ?? NO_CARDS}
          colorIdentity={supportIdentity}
          identity={identity}
          analysisState={analysisState}
          onRetryAnalysis={onRetryAnalysis}
          onChooseCommander={onChooseCommander}
          bracketEstimation={bracketEstimation}
          bracketOverride={bracketOverride}
          statedBeforeUpdate={statedBeforeUpdate}
          onSetBracketOverride={onSetBracketOverride}
          bracketMissesCombos={bracketMissesCombos}
          combosError={combosError}
          onRetryCombos={onRetryCombos}
          podCombos={podCombos}
          legalityNote={legalityNote}
          clockLibrary={clockLibrary}
          speedPath={speedPath}
          bracketExtrasSlot={bracketExtrasSlot}
          tableReadSlot={tableReadSlot}
          tableReadSummary={tableReadSummary}
          winConditions={winConditions}
          winConditionSlot={winConditionSlot}
          engineAxes={engineAxes}
          engineSlot={engineSlot}
          combosSlot={combosSlot}
          roleCounts={roleCounts}
          archetypeOverride={archetypeOverride}
          buildReport={buildReport}
        />
      )}

      {current === 'tune' && (
        <div className="deck-bento deck-bento--tune">
          {(analysisState === 'pending' || analysisState === 'error') && !coachFeedSlot && (
            <DeckAnalysisSkeleton status={analysisState} onRetry={onRetryAnalysis} />
          )}
          {coachFeedSlot}
          {/* AI review (T96 → T102) — the reading belongs with the coach, not
              the statistics. Additive: the slot brings its own panel chrome and
              renders nothing when the feature is unavailable, so no Panel
              wrapper here, and it sits below the coach's own suggestions. */}
          {aiReviewSlot}
        </div>
      )}
    </div>
  );
}

function Panel({
  title,
  children,
  wide,
  className,
}: {
  title: string;
  children: React.ReactNode;
  /** Span the full surface width (for list-heavy panels whose items lay out in
   *  their own multi-column grid, e.g. Cards to consider). */
  wide?: boolean;
  /** Additional CSS classes (e.g. cascade animation classes). */
  className?: string;
}) {
  const cls = ['deck-stats-panel', wide ? 'deck-stats-panel--wide' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={cls}>
      <h4 className="deck-stats-panel-title">{title}</h4>
      {children}
    </div>
  );
}
