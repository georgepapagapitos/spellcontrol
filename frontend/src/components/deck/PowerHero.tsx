import type { JSX, ReactNode } from 'react';
import './PowerHero.css';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { bracketLabel } from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { type SelectOption } from '@/lib/util/select-option';
import { useAnimatedNumber } from '@/lib/util/use-animated-number';
import { KeepTogether, SeparatedList } from '@/components/shared/SeparatedList';
import { formatBracketLabel } from '@/lib/deck-analysis/format-bracket-label';
import { LoadError } from '@/components/shared/LoadError';

export interface PowerHeroProps {
  /** Override-aware bracket number (1–5), or null when not yet estimated. */
  bracket: number | null;
  /**
   * Session-scoped reveal key. When provided, plays a 0→target reveal tween
   * the first time this key is seen. Pass null/undefined to skip the reveal.
   */
  revealKey?: string | null;
  /** True when the headline bracket is the owner's stated bracket rather than the auto estimate. */
  bracketOverridden: boolean;
  /**
   * The auto-estimated bracket, independent of any stated override. With a
   * stated bracket it is the second half of the one-sentence verdict.
   */
  bracketEstimate?: number | null;
  /** Primary synergy axis label, e.g. "Tokens / go-wide". */
  engineLabel?: string;
  /** Producer count for the primary axis. */
  engineProducers?: number;
  /** Payoff count for the primary axis. */
  enginePayoffs?: number;
  /** True when the synergy analysis flagged a lopsided engine. */
  engineLopsided?: boolean;
  comboInDeck: number;
  /** One-away combos: every piece but one is in the deck. */
  comboOneAway: number;
  /** The one-away combos whose missing piece the user already owns. */
  comboOwnedMissing: number;
  /** Combos that couldn't be checked for the card they don't name. */
  comboUnchecked?: number;
  combosLoading: boolean;
  /**
   * The estimate was made before the combo match answered (slow or failed).
   * Combos only raise a bracket, so the number reads as a floor ("At least
   * Bracket 3") until an estimate that saw them lands.
   */
  bracketMissesCombos?: boolean;
  /**
   * The combo match failed: the combo line becomes the load-failure strip
   * instead of claiming "No combos in deck".
   */
  combosError?: string | null;
  /** Re-run the combo match. Shown as the strip's Retry when `combosError` is set. */
  onRetryCombos?: () => void;
  /**
   * The first estimate is still being worked out (it waits for the combo check).
   * With no bracket yet, the line says so instead of showing "Bracket —".
   */
  bracketPending?: boolean;
  /** Reveal the Bracket panel below. When omitted, the bracket line is static. */
  onViewBracket?: () => void;
  /** Reveal the Engine panel below. When omitted, the engine line is static. */
  onViewEngine?: () => void;
  /** Reveal the Combos panel below. When omitted, the combo line is static. */
  onViewCombos?: () => void;
  /** One-line win-condition summary, e.g. "Wins via Infinite combo · backup: Mill". */
  winConditionSummary?: string;
  /** True when noClearWinCondition — renders a warn tone instead of normal text. */
  winConditionWarn?: boolean;
  /** Reveal the Win conditions panel below. When omitted, the line is static. */
  onViewWinConditions?: () => void;
  /**
   * UX-313: the user's pinned target bracket (1–5) or null for Auto.
   * When provided alongside onSetBracketOverride, the PowerHero surfaces a
   * visible "Target: N ▾" SelectMenu so the user can set/change the target
   * without going into the Bracket panel below. The control drives the
   * Bracket filter of the Coach feed (prescriptive card moves).
   */
  bracketOverride?: 1 | 2 | 3 | 4 | 5 | null;
  /** The stated bracket was set before the December 2026 update and now reads one higher. */
  statedBeforeUpdate?: boolean;
  /** Set/clear the manual bracket override. Only called when bracketOverride is provided. */
  onSetBracketOverride?: (bracket: 1 | 2 | 3 | 4 | 5 | null) => void;
}

/** A "go to detail" affordance: a typographic chevron in the surrounding font
 *  (congruent + baseline-aligned), tinted with the app's interactive accent.
 *  Spacing comes from the flex `gap` in the bracket/combo lines and from an
 *  explicit space in the inline engine label. */
function LinkChevron(): JSX.Element {
  return (
    <span className="power-hero-link-chevron" aria-hidden="true">
      {'›'}
    </span>
  );
}

/**
 * A hero summary line. When `onClick` is provided it renders as a tappable
 * button (full-row hover/tap target) that jumps to the matching detail panel
 * below; otherwise it's static text in `as`. The chevron lives in `children`
 * (caller-placed, gated on the callback) so it sits inline with the right line.
 */
function HeroLink({
  onClick,
  ariaLabel,
  contentClassName,
  as: Tag = 'p',
  children,
}: {
  onClick?: () => void;
  ariaLabel: string;
  contentClassName: string;
  as?: 'p' | 'div';
  children: React.ReactNode;
}): JSX.Element {
  if (!onClick) {
    return <Tag className={contentClassName}>{children}</Tag>;
  }
  return (
    <button type="button" className="power-hero-link" onClick={onClick} aria-label={ariaLabel}>
      <span className={contentClassName}>{children}</span>
    </button>
  );
}

/** Options for the deck's Bracket SelectMenu. "Auto" clears the stated bracket. */
const BRACKET_OPTIONS: SelectOption<string>[] = [
  { value: '', label: 'Auto (use the estimate)', triggerLabel: 'Auto' },
  ...[1, 2, 3, 4, 5].map((b) => {
    const label = `${b} · ${bracketLabel(b)}`;
    return { value: String(b), label, triggerLabel: label };
  }),
];

/**
 * The back half of the one-sentence verdict for a deck with a stated bracket
 * ("Set to Bracket 3 · Clash" + this). `isFloor` reads "at least", because
 * combos only raise a bracket.
 */
function verdictTail(stated: number, estimate: number, isFloor: boolean): ReactNode {
  // Exhibition is a theme-first intent the estimator can't confirm, and Bracket 2
  // is its floor, so an estimate at 2 is no mismatch.
  if (stated === 1 && estimate <= 2 && !isFloor) return ', a theme-first build.';
  const atLeast = isFloor ? 'at least ' : '';
  if (estimate === stated) return `, and the list plays ${atLeast}there.`;
  return (
    <>
      , but the list plays {atLeast}
      <KeepTogether>{formatBracketLabel(estimate)}.</KeepTogether>
    </>
  );
}

/**
 * The hero's combo line. The two counts are different combos, so the second
 * clause names its own bucket in the Combos panel's words ("one card away"):
 * "3 combos in deck · none you can complete now" read as if the three
 * complete combos were the unfinished ones (E385).
 */
function comboLine(
  inDeck: number,
  oneAway: number,
  ownedMissing: number,
  unchecked: number
): string[] {
  const parts: string[] = [];
  // With some unchecked, "none" isn't known.
  if (inDeck > 0) parts.push(`${inDeck} ${inDeck === 1 ? 'combo' : 'combos'} in deck`);
  else if (unchecked === 0) parts.push('No combos in deck');
  if (ownedMissing > 0) {
    parts.push(`${ownedMissing}${inDeck > 0 ? ' more' : ''} you can finish from your collection`);
  } else if (oneAway > 0) parts.push(`${oneAway} one card away`);
  if (unchecked > 0) parts.push(`${unchecked} ${unchecked === 1 ? 'combo' : 'combos'} not checked`);
  return parts;
}

/**
 * The Power-tab verdict hero: a two-pillar summary that leads with how strong a
 * deck is (Power level, self-explained via its bracket floors) and what it does
 * (Gameplan — the primary engine + combo counts). The combo line already says
 * how many one-away combos the user can complete, so there is no separate
 * collection chip repeating it. Each pillar line
 * can deep-link (tap to reveal) the matching detail panel below; values map to
 * existing fields computed by the page.
 *
 * UX-313: when `onSetBracketOverride` is provided, the Power level pillar
 * surfaces a "Bracket: N ▾" SelectMenu so the user can state the deck's
 * bracket directly from the hero rather than hunting for the buried select in
 * the Bracket panel below.
 */
export function PowerHero({
  bracket,
  bracketOverridden,
  bracketEstimate,
  engineLabel,
  engineProducers,
  enginePayoffs,
  engineLopsided,
  comboInDeck,
  comboOneAway,
  comboOwnedMissing,
  comboUnchecked = 0,
  combosLoading,
  bracketMissesCombos,
  combosError,
  onRetryCombos,
  bracketPending,
  onViewBracket,
  onViewEngine,
  onViewCombos,
  winConditionSummary,
  winConditionWarn,
  onViewWinConditions,
  bracketOverride,
  onSetBracketOverride,
  statedBeforeUpdate,
  revealKey,
}: PowerHeroProps): JSX.Element {
  // Animate the bracket number (1–5). When bracket is null, hold at 0 (won't show).
  // The bracket values are all within 5 of each other so the tween always runs.
  const { display: bracketDisplay } = useAnimatedNumber(bracket ?? 0, {
    revealMs: 600,
    revealKey: bracket != null && revealKey ? `${revealKey}:power` : null,
  });

  const producers = engineProducers ?? 0;
  const payoffs = enginePayoffs ?? 0;
  const engineBalanced = producers > 0 && payoffs > 0 && !engineLopsided;
  // An estimate made before the combo match answered is a floor. On Auto it
  // is the headline; with a stated bracket it is the second half of the verdict.
  const estimateIsFloor =
    !!bracketMissesCombos && (bracketOverridden ? bracketEstimate != null : bracket != null);
  const bracketIsFloor = estimateIsFloor && !bracketOverridden;
  // One sentence, one number to believe. The hard floor lives in the Bracket
  // panel's breakdown, not here.
  const statedVerdict =
    bracketOverridden && bracket != null && bracketEstimate != null
      ? verdictTail(bracket, bracketEstimate, estimateIsFloor)
      : null;

  // UX-313: "Bracket" control — shows when the caller provides the override callback.
  const showTargetControl = !!onSetBracketOverride;
  const targetValue = bracketOverride != null ? String(bracketOverride) : '';

  return (
    <section className="power-hero" aria-label="Deck power summary">
      <div className="power-hero-pillars">
        {/* ── Power level ── */}
        <div className="power-hero-pillar">
          <span className="power-hero-eyebrow">Power level</span>
          {/* The headline row: the one verdict sentence, with the control that
              sets the stated bracket beside it rather than on a row of its own. */}
          <div className="power-hero-headline">
            {bracket == null && bracketPending ? (
              <p className="power-hero-bracket is-loading" aria-live="polite">
                <Loader2 className="power-hero-spinner" aria-hidden="true" />
                Estimating bracket…
              </p>
            ) : (
              <HeroLink
                onClick={onViewBracket}
                ariaLabel="View bracket details"
                contentClassName="power-hero-bracket"
              >
                {/* The chevron rides inside the sentence behind a no-break
                    space, so it can only end the last line. As a flex item of
                    its own it wrapped onto a line by itself once the longer
                    December 2026 tier names made the sentence wrap. */}
                {bracket != null ? (
                  <span>
                    {statedVerdict != null ? 'Set to ' : bracketIsFloor ? 'At least ' : ''}
                    <KeepTogether>
                      Bracket <strong className="power-hero-bracket-num">{bracketDisplay}</strong>
                      {'\u00A0·\u00A0'}
                      {bracketLabel(bracket)}
                    </KeepTogether>
                    {statedVerdict}
                    {onViewBracket && (
                      <>
                        {'\u00A0'}
                        <LinkChevron />
                      </>
                    )}
                  </span>
                ) : (
                  <span>
                    Bracket —
                    {onViewBracket && (
                      <>
                        {'\u00A0'}
                        <LinkChevron />
                      </>
                    )}
                  </span>
                )}
              </HeroLink>
            )}
            {showTargetControl && (
              <SelectMenu
                label="Bracket"
                ariaLabel="Set this deck's bracket"
                value={targetValue}
                options={BRACKET_OPTIONS}
                onChange={(v) => {
                  onSetBracketOverride!(v === '' ? null : (Number(v) as 1 | 2 | 3 | 4 | 5));
                }}
                className="power-hero-target-menu"
              />
            )}
          </div>
          {statedBeforeUpdate && bracketOverridden && (
            <p className="power-hero-because">
              Set before the December 2026 update. Bracket{'\u00A0'}4 then is Bracket{'\u00A0'}5
              now.
            </p>
          )}
          {estimateIsFloor && (
            <p className="power-hero-because">
              {combosError
                ? "Combos weren't checked, so it may be higher."
                : 'Still checking combos, so it may be higher.'}
            </p>
          )}
        </div>

        {/* ── Gameplan ── */}
        <div className="power-hero-pillar">
          <span className="power-hero-eyebrow">Gameplan</span>
          {engineLabel ? (
            <HeroLink
              onClick={onViewEngine}
              ariaLabel="View engine details"
              contentClassName="power-hero-engine"
              as="div"
            >
              <span className="power-hero-engine-label">
                <KeepTogether>{engineLabel}</KeepTogether>
                {onViewEngine && (
                  <>
                    {'\u00A0'}
                    <LinkChevron />
                  </>
                )}
              </span>
              <span className="power-hero-engine-verdict">
                <SeparatedList>
                  {engineLopsided ? (
                    <span className="power-hero-lopsided">
                      <AlertTriangle className="power-hero-warn-icon" aria-hidden="true" />
                      Lopsided
                    </span>
                  ) : engineBalanced ? (
                    <span className="power-hero-balanced">Balanced engine</span>
                  ) : null}
                  <span className="power-hero-engine-counts">
                    {producers} {producers === 1 ? 'enabler' : 'enablers'}, {payoffs}{' '}
                    {payoffs === 1 ? 'payoff' : 'payoffs'}
                  </span>
                </SeparatedList>
              </span>
            </HeroLink>
          ) : (
            <p className="power-hero-muted">No dominant engine yet</p>
          )}
          {combosLoading ? (
            <p className="power-hero-combos is-loading" aria-live="polite">
              <Loader2 className="power-hero-spinner" aria-hidden="true" />
              Checking for combos…
            </p>
          ) : combosError ? (
            <LoadError
              // Say what failed: a server's own sentence ("Too many
              // requests.") read on its own under Gameplan named nothing.
              message={
                /^(couldn['\u2019]t|could not)\b/i.test(combosError)
                  ? combosError
                  : `Couldn't check combos. ${combosError}`
              }
              onRetry={onRetryCombos}
            />
          ) : (
            <HeroLink
              onClick={onViewCombos}
              ariaLabel="View combos"
              contentClassName="power-hero-combos"
            >
              <SeparatedList plain>
                {comboLine(comboInDeck, comboOneAway, comboOwnedMissing, comboUnchecked).map(
                  (part) => (
                    <span key={part}>{part}</span>
                  )
                )}
              </SeparatedList>
              {onViewCombos && <LinkChevron />}
            </HeroLink>
          )}
          {winConditionSummary && (
            <HeroLink
              onClick={onViewWinConditions}
              ariaLabel="View win conditions"
              contentClassName={`power-hero-wincon${winConditionWarn ? ' power-hero-wincon--warn' : ''}`}
            >
              {winConditionWarn && (
                <AlertTriangle
                  className="power-hero-warn-icon"
                  width={12}
                  height={12}
                  aria-hidden
                />
              )}{' '}
              {winConditionSummary}
              {onViewWinConditions && <LinkChevron />}
            </HeroLink>
          )}
        </div>
      </div>
    </section>
  );
}
