import { useMemo, type JSX } from 'react';
import './WinConditionPanel.css';
import { Hourglass, Tag, Trophy } from 'lucide-react';
import type {
  WinConditionAnalysis,
  WinCondition,
} from '@/deck-builder/services/winConditions/types';
import { tagOnlyWinCons } from '@/deck-builder/services/winConditions/winConTags';
import { assemblyClockSentence, clockShare, type ClockCard } from '@/lib/mana-sim/opening-hand-sim';
import { useAssemblyClock } from '@/lib/mana-sim/use-assembly-clock';
import { isKillClock, speedPathOf } from '@/lib/mana-sim/speed-path';
import { InfoTip } from '@/components/overlays/InfoTip';
import { useCardCarousel, type CarouselEntry } from './useCardCarousel';
import { PLAIN_PATH, winSentence, type Voice } from '@/lib/deck-analysis/power-words';
import { IconButton } from '@/components/shared/Button';
import { Chip } from '@/components/shared/Chip';

export interface WinConditionPanelProps {
  analysis: WinConditionAnalysis;
  /**
   * Mainboard cards (one entry per physical copy, commanders excluded) — feeds
   * the assembly clock on the primary path, which needs each card's mana value
   * and land/ramp classification, not just its name. Omit to hide the clock.
   */
  library?: readonly ClockCard[];
  /**
   * Card names the user has manually tagged as a win condition (E125) —
   * display-only cross-link with the engine's own evidence, never fed back
   * into detection. A name already surfaced as engine evidence gets a
   * "tagged by you" mark on that existing row instead of a duplicate entry;
   * anything else renders in its own small section. Absent/empty = no tags.
   */
  winConTags?: readonly string[];
  /**
   * Toggle a card's Wincon tag (fired only from a direct click — never
   * automatic). Omit to render every evidence chip read-only.
   */
  onToggleWinConTag?: (cardName: string) => void;
}

export { isKillClock };

/**
 * Shared methodology explainer for the kill-turn clock — one ⓘ per concept
 * (STYLE_GUIDE Info tooltips); also used by DeckTestHandPanel's and the
 * playtest stats sheet's clock lines. Only ever rendered next to a kill-category
 * clock (see {@link isKillClock}), so it can speak plainly about winning.
 */
export function assemblyClockTip(): JSX.Element {
  return (
    <>
      <span className="info-tip-lead">
        Share of 1,000 practice games where the way to win is fully cast by that turn, in your
        colors, after mulligans to a keepable seven. Rituals and opponents aren&apos;t modeled.
      </span>
    </>
  );
}

/** The strip's turns: fixed, so two decks' strips compare column for column. */
const CLOCK_STEPS = [4, 6, 8, 10, 12, 15];

/**
 * One evidence chip: tap the name to preview the card; tap the trailing Tag
 * glyph to mark/unmark it as a win condition (E125, user-confirmed — the
 * click IS the confirmation, nothing tags itself). `onToggleTag` absent
 * renders the chip name-preview only, no tag control.
 */
function WinConEvidenceItem({
  name,
  tagged,
  onTap,
  onToggleTag,
}: {
  name: string;
  tagged: boolean;
  onTap: () => void;
  onToggleTag?: (name: string) => void;
}): JSX.Element {
  return (
    <li className="win-con-evidence-item">
      <button
        type="button"
        className="win-con-evidence-button"
        onClick={onTap}
        aria-label={`Preview ${name}`}
      >
        <span className="card-name-chip-text" title={name}>
          {name}
        </span>
      </button>
      {onToggleTag && (
        <IconButton
          className="win-con-evidence-tag-btn"
          aria-pressed={tagged}
          title={tagged ? 'Tagged by you as a win condition' : 'Tag as Wincon'}
          onClick={() => onToggleTag(name)}
          label={tagged ? `Untag ${name} as Wincon` : `Tag ${name} as Wincon`}
          icon={
            <Tag width={14} height={14} strokeWidth={1.8} fill={tagged ? 'currentColor' : 'none'} />
          }
        />
      )}
    </li>
  );
}

function WinConRow({
  wincon,
  voice,
  primary,
  taggedNames,
  onToggleTag,
  onTapCard,
}: {
  wincon: WinCondition;
  voice: Voice;
  primary: boolean;
  taggedNames: Set<string>;
  onToggleTag?: (name: string) => void;
  onTapCard: (entries: CarouselEntry[], tappedName: string) => void;
}): JSX.Element {
  const entries = wincon.evidence.map((name) => ({ name, label: wincon.label }));
  // Combat is the detector's fallback off a creature count: never the main way,
  // and the count is all its row says.
  const main = primary && wincon.category !== 'combat';
  const summary = main ? '' : winSentence(wincon, voice);

  return (
    <div className={`win-con-row${main ? ' win-con-row--primary' : ''}`}>
      <div className="win-con-row-head">
        {main && (
          <Trophy className="win-con-trophy" width={14} height={14} strokeWidth={1.8} aria-hidden />
        )}
        <span className="win-con-label">
          {wincon.label === 'Combo' ? wincon.label : PLAIN_PATH[wincon.category]}
        </span>
        {main && (
          <Chip className="win-con-tag" tone="accent">
            Main way
          </Chip>
        )}
      </div>
      {/* The main way's sentence is "How it wins" at the top of the tab. */}
      {summary && <p className="win-con-summary">{summary}</p>}
      {wincon.evidence.length > 0 && (
        <ul className="win-con-evidence" aria-label={`Evidence for ${wincon.label}`}>
          {wincon.evidence.map((name) => (
            <WinConEvidenceItem
              key={name}
              name={name}
              tagged={taggedNames.has(name)}
              onTap={() => void onTapCard(entries, name)}
              onToggleTag={onToggleTag}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * "Ways to win" on the Power tab: the main way and the others, their cards
 * (with the owner's win-condition tags) and the assembly clock. Nothing to
 * state, nothing shown.
 */
export function WinConditionPanel({
  analysis,
  library,
  winConTags,
  onToggleWinConTag,
}: WinConditionPanelProps): JSX.Element {
  const carousel = useCardCarousel('Win conditions');
  const voice: Voice = onToggleWinConTag ? 'owner' : 'reader';

  // "Typically kills by turn N" for the primary path. Null (→ hidden) when the
  // path isn't a kill category, the analysis predates the assembly field, the
  // path has no discrete assembly (generic combat), or the deck no longer
  // holds the pieces.
  // Kill categories only — a strategic mass's "assembled" turn measures its
  // evidence-pool size, not its speed (see isKillClock). Null (→ hidden) when
  // the analysis predates the assembly field, the path has no discrete
  // assembly (generic combat), or the deck no longer holds the pieces.
  const timedPath = useMemo(() => speedPathOf(analysis), [analysis]);
  const { clock, pending } = useAssemblyClock(library, timedPath?.assembly ?? null, {
    iterations: 1000,
    wildcards: analysis.tutors,
  });

  const taggedNames = useMemo(() => new Set(winConTags ?? []), [winConTags]);
  // Names the engine already lists as evidence get their mark on that row
  // instead (WinConEvidenceItem) — this is only the leftover tags, so one
  // never silently vanishes when the live analysis moves on without it.
  const tagOnly = useMemo(() => tagOnlyWinCons(analysis, winConTags ?? []), [analysis, winConTags]);
  const tagOnlyEntries = tagOnly.map((name) => ({ name, label: 'Tagged by you' }));

  // Dashed border reads "you said so", not "the engine found this" — same
  // box weight as a backup path, deliberately not accent-styled like the
  // primary pick so it can't be mistaken for a second detected path.
  const taggedSection = tagOnly.length > 0 && (
    <div className="win-con-row win-con-row--tagged">
      <div className="win-con-row-head">
        <Tag className="win-con-tagged-icon" width={14} height={14} strokeWidth={1.8} aria-hidden />
        <span className="win-con-label">Tagged by you</span>
      </div>
      <p className="win-con-summary">
        {tagOnly.length} card{tagOnly.length === 1 ? '' : 's'} you've marked as a win condition
      </p>
      <ul className="win-con-evidence" aria-label="Cards tagged by you">
        {tagOnly.map((name) => (
          <WinConEvidenceItem
            key={name}
            name={name}
            tagged
            onTap={() => void carousel.open(tagOnlyEntries, name)}
            onToggleTag={onToggleWinConTag}
          />
        ))}
      </ul>
    </div>
  );

  return (
    <section className="win-con-panel" aria-label="Win condition analysis">
      {analysis.primary && (
        <WinConRow
          wincon={analysis.primary}
          voice={voice}
          primary
          taggedNames={taggedNames}
          onToggleTag={onToggleWinConTag}
          onTapCard={carousel.open}
        />
      )}
      {(clock || pending) && analysis.primary && (
        <div className="win-con-clock" aria-busy={pending}>
          <p className="win-con-clock-line">
            <Hourglass
              className="win-con-clock-icon"
              width={14}
              height={14}
              strokeWidth={1.8}
              aria-hidden
            />
            {clock ? (
              <span>{assemblyClockSentence(clock, analysis.primary.category)}</span>
            ) : (
              <span className="win-con-clock-skel" aria-hidden />
            )}
            <InfoTip
              label="the assembly estimate"
              className="win-con-clock-tip touch-ghost"
              text={assemblyClockTip()}
            />
          </p>
          {/* The same shares as a strip. The sentence carries the reading;
              the image label spells every column out for a screen reader. */}
          <div
            className="win-con-clock-steps"
            role={clock ? 'img' : undefined}
            aria-label={
              clock
                ? `Share of games with it assembled: ${CLOCK_STEPS.map(
                    (t) => `by turn ${t}, ${clockShare(clock.assembledBy[t] ?? 0)}`
                  ).join('; ')}`
                : undefined
            }
            aria-hidden={clock ? undefined : true}
          >
            {CLOCK_STEPS.map((t) => {
              const share = clock?.assembledBy[t] ?? 0;
              return (
                <div key={t} className="win-con-clock-step">
                  <span className="win-con-clock-bar">
                    <span
                      className="win-con-clock-fill"
                      style={{ height: `${Math.round(share * 100)}%` }}
                    />
                  </span>
                  <span className="win-con-clock-share">
                    {clock ? clockShare(share) : '\u00a0'}
                  </span>
                  <span className="win-con-clock-turn">T{t}</span>
                </div>
              );
            })}
          </div>
          <p className="win-con-clock-scope">
            Estimated from 1,000 practice games. Combat and poison damage aren&apos;t simulated.
          </p>
        </div>
      )}
      {analysis.secondary.length > 0 && (
        <>
          {/* With no primary these are the ways, not others to one. */}
          {analysis.primary && <h4 className="win-con-secondary-title">Other ways</h4>}
          {analysis.secondary.map((wc) => (
            <WinConRow
              key={wc.category}
              wincon={wc}
              voice={voice}
              primary={false}
              taggedNames={taggedNames}
              onToggleTag={onToggleWinConTag}
              onTapCard={carousel.open}
            />
          ))}
        </>
      )}
      {taggedSection}
      {carousel.preview}
    </section>
  );
}
