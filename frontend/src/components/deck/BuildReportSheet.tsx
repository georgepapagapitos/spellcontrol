import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useSheetExit } from '@/lib/overlays/use-sheet-exit';
import { usePendingItem } from '@/lib/overlays/use-pending-item';
import type { PendingAction } from '@/lib/util/pending-action';
import { useCardThumb } from '@/lib/cards/card-thumbs';
import { BuildReportPanel } from './BuildReportPanel';
import type { BuildReport } from '@/deck-builder/types';
import type { ComboMatch, ComboSeedContext } from '@/types/combos';
import { markBuildReportSeen } from '@/lib/deck/build-report-seen';
import { TAKE_EXHAUSTED_HINT } from '@/lib/deck/another-take';
import { REGENERATE_PENDING_LABEL } from '@/lib/deck/regenerate-prefill';
import './BuildReportSheet.css';
import { Button, IconButton } from '@/components/shared/Button';

interface Props {
  deckId: string;
  commanderName?: string;
  /** Direct art_crop URL (skips the CDN resolution step when available). */
  commanderImageUrl?: string;
  report: BuildReport;
  onClose: () => void;
  /** Open the Shared-copies review (shown only when the deck has owned-but-elsewhere cards). */
  onReviewConflicts?: () => void;
  /** Back to the generator with this deck's settings. Offered only when the
   *  build could not meet one of them (E1119). May return a wait (a switched
   *  deck's card lookup, lib/deck/regenerate-prefill `openRegenerate`): the
   *  sheet stays open with the button busy until it ends, and closing the
   *  sheet or choosing the other button calls the wait off (use-pending-item). */
  onAdjustSettings?: () => void | PendingAction;
  /** Back to the generator with Another take on (E1116): the same settings,
   *  different flexible picks. Offered when the build has a list to take from.
   *  May return a wait, as `onAdjustSettings`. */
  onAnotherTake?: () => void | PendingAction;
  /** The last take at these settings had next to nothing left to change
   *  (lib/deck/another-take `takeExhausted`): the button shows disabled, with why. */
  anotherTakeSpent?: boolean;
  /** Optional post-generation AI refine surface, rendered under the report.
   *  A slot rather than a direct import so this sheet stays unaware of AI and
   *  renders nothing extra when the feature is off. */
  refineSlot?: React.ReactNode;
  /** Live Spellbook one-away combos for the generated deck (E78-P4). */
  oneAwayCombos?: ComboMatch[];
  /** Owned oracle ids — ranks owned-missing-piece combos first. */
  ownedOracleIds?: ReadonlySet<string>;
  /** Combo this build was seeded from (E215) — confirms it assembled. */
  comboSeedContext?: ComboSeedContext | null;
}

/** The build left a setting unmet: a target missed, cards from outside an
 *  owned-only collection, or basics standing in for cards it couldn't find. */
function missedSettings(report: BuildReport): boolean {
  return (
    (report.targetMisses?.length ?? 0) > 0 ||
    (report.collectionRelaxed ?? 0) > 0 ||
    (report.basicsPadded ?? 0) > 0
  );
}

/**
 * One-shot post-generation report sheet.
 *
 * Shown once immediately after deck generation completes, then never again for
 * this deck. The caller is responsible for gating render with
 * `isBuildReportSeen`; this component calls `markBuildReportSeen` when it
 * first mounts so any late re-render of the parent doesn't resurrect it.
 *
 * Dismissal paths: ✕ button, backdrop tap, Escape key — all route through
 * `useSheetExit` for a symmetric slide-down exit.
 */
export function BuildReportSheet({
  deckId,
  commanderName,
  commanderImageUrl,
  report,
  onClose,
  onReviewConflicts,
  onAdjustSettings,
  onAnotherTake,
  anotherTakeSpent = false,
  refineSlot,
  oneAwayCombos,
  ownedOracleIds,
  comboSeedContext,
}: Props) {
  const sheetRef = useRef<HTMLDivElement>(null);
  // The panel ref gives the sheet initial focus, so keyboard users land
  // inside it; Escape is useSheetExit's.
  const { isClosing, beginClose, onAnimationEnd } = useSheetExit(
    onClose,
    ['sheet-fall', 'modal-panel-out'],
    { panelRef: sheetRef }
  );

  // Resolve commander art via CDN hook (no api.scryfall.com/format=image).
  const resolvedThumb = useCardThumb(commanderImageUrl ? undefined : commanderName, 'art_crop');
  const artUrl = commanderImageUrl ?? resolvedThumb;

  // Mark seen on mount so a parent re-render doesn't loop the sheet.
  // (idem-potent — markBuildReportSeen is a Set.add)
  markBuildReportSeen(deckId);

  // Which button's wait is running: the generator opens when it ends. Any
  // way the sheet closes calls it off, and so does the other button.
  const { pending, run } = usePendingItem(!isClosing);
  const leaveFor = (which: 'adjust' | 'take', action: () => void | PendingAction) =>
    run(which, true, action, beginClose);

  const handleBackdrop = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) beginClose();
  };

  return createPortal(
    <div
      className={`build-report-sheet-backdrop${isClosing ? ' is-closing' : ''}`}
      role="presentation"
      onMouseDown={handleBackdrop}
    >
      <div
        ref={sheetRef}
        tabIndex={-1}
        className={`build-report-sheet${isClosing ? ' is-closing' : ''}`}
        onAnimationEnd={onAnimationEnd}
        role="dialog"
        aria-modal="true"
        aria-label="Build report"
      >
        <div className="build-report-sheet-header">
          {artUrl && (
            <div className="build-report-sheet-art" aria-hidden>
              <img src={artUrl} alt="" className="build-report-sheet-art-img" />
              <div className="build-report-sheet-art-fade" aria-hidden />
            </div>
          )}
          <div className="build-report-sheet-title-row">
            {commanderName && <p className="build-report-sheet-commander">{commanderName}</p>}
            <IconButton
              className="build-report-sheet-close"
              onClick={() => beginClose()}
              label="Close build report"
              icon={<X width={18} height={18} strokeWidth={2} />}
            />
          </div>
          <h2 className="build-report-sheet-heading">Your deck is ready</h2>
        </div>
        <div className="build-report-sheet-body">
          <BuildReportPanel
            report={report}
            oneAwayCombos={oneAwayCombos}
            ownedOracleIds={ownedOracleIds}
            comboSeedContext={comboSeedContext}
          />
          {refineSlot}
        </div>
        <div className="build-report-sheet-footer">
          {onReviewConflicts && (report.claimedConflicts ?? 0) > 0 && (
            <Button
              onClick={() => {
                beginClose();
                onReviewConflicts();
              }}
            >
              Review shared cards
            </Button>
          )}
          {onAdjustSettings && missedSettings(report) && (
            <Button
              onClick={() => leaveFor('adjust', onAdjustSettings)}
              aria-busy={pending === 'adjust' || undefined}
              aria-disabled={pending === 'adjust' || undefined}
            >
              {pending === 'adjust' ? REGENERATE_PENDING_LABEL : 'Adjust settings'}
            </Button>
          )}
          {onAnotherTake && anotherTakeSpent && (
            <>
              <p id="build-report-take-hint" className="build-report-sheet-take-hint">
                {TAKE_EXHAUSTED_HINT}
              </p>
              <Button disabled aria-describedby="build-report-take-hint">
                Another take
              </Button>
            </>
          )}
          {onAnotherTake && !anotherTakeSpent && (
            <Button
              onClick={() => leaveFor('take', onAnotherTake)}
              aria-busy={pending === 'take' || undefined}
              aria-disabled={pending === 'take' || undefined}
            >
              {pending === 'take' ? REGENERATE_PENDING_LABEL : 'Another take'}
            </Button>
          )}
          <Button variant="primary" onClick={() => beginClose()}>
            View my deck
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
