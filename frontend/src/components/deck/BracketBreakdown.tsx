import './BracketBreakdown.css';
import { useMemo, useState, type JSX, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { InfoTip } from '@/components/overlays/InfoTip';
import { SegmentedControl } from '../shared/form';
import type {
  BracketEstimation,
  BracketFloor,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';
import {
  bracketBorderline,
  bracketLabel,
  floorOf,
  ratingOnlyComboFloor,
  softScorePoints,
  SOFT_SCORE,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';
import {
  BRACKET_SCHEME,
  DECEMBER_2026_BRACKET_SCHEME,
  readSpeed,
  TURN_EXPECTATIONS,
  type ClockSignal,
} from '@spellcontrol/deck-metrics';
import { safeLocalStorage } from '@/lib/util/safe-local-storage';
import { formatBracketLabel } from '@/lib/deck-analysis/format-bracket-label';
import { KeepTogether } from '@/components/shared/SeparatedList';
import { bracketSpeedLine, SPEED_MILESTONES } from '@/lib/deck-analysis/bracket-speed-line';
import type { SpeedPath } from '@/lib/mana-sim/speed-path';
import { bracketPodLine, type PodCombo } from '@/lib/deck-analysis/bracket-pod-line';
import { canShare, openShareSheet } from '@/lib/util/web-share';
import { CLOCK_EARLY_TURN, clockShare, type ClockCard } from '@/lib/mana-sim/opening-hand-sim';
import { useAssemblyClock } from '@/lib/mana-sim/use-assembly-clock';
import type { ScryfallCard } from '@/deck-builder/types';
import { useCardCarousel } from './useCardCarousel';
import { MeterBar } from '../shared/MeterBar';
import { Chip } from '../shared/Chip';
import { imageFromCard } from '@/lib/cards/card-thumbs';
import { scryfallArtCrop } from '@/lib/offline/slim-to-scryfall';
import { Button } from '@/components/shared/Button';

/** Actual deck `ScryfallCard`s by name. Passed so the card preview shows the
 *  printing in the deck instead of re-fetching the default printing by name. */
type DeckCardMap = ReadonlyMap<string, ScryfallCard>;

// The soft-score weights come from the estimator package itself, so the bars
// can't drift from the score they explain.
const {
  fastManaCap: FAST_MANA_CAP,
  fastManaPer: FAST_MANA_PER,
  tutorCap: TUTOR_CAP,
  tutorPer: TUTOR_PER,
  curveCap: CMC_CAP,
  curveThreshold: CMC_THRESHOLD,
  interactionCap: INTERACTION_CAP,
  enginePer: ENGINE_PER,
  engineCap: ENGINE_CAP,
  bumpAt: ELEVATE_BUMP_THRESHOLD,
  unlimitedAt: ELEVATE_UNLIMITED_THRESHOLD,
  unlimitedMinGameChangers: UNLIMITED_MIN_GAME_CHANGERS,
} = SOFT_SCORE;

/** The static page that says how the estimate is made and how it was checked. */
const BRACKET_METHOD_HREF = '/guides/bracket-estimator.html';

/** Set once the owner has read the December 2026 notice (ruling D10). */
export const BRACKET_UPDATE_SEEN_KEY = 'spellcontrol-bracket-update-2026-12-seen';

/**
 * The one-time note that the brackets changed under the reader's feet: a deck
 * that read 4 last week can read 5 today with no card changed. Shown until
 * dismissed, once per device, and only while the app runs the new scheme.
 */
function BracketUpdateNotice(): JSX.Element | null {
  const [seen, setSeen] = useState(
    () =>
      BRACKET_SCHEME !== DECEMBER_2026_BRACKET_SCHEME ||
      safeLocalStorage.getItem(BRACKET_UPDATE_SEEN_KEY) === '1'
  );
  if (seen) return null;
  return (
    <div className="bracket-update-notice" role="note" aria-label="Bracket update">
      <p className="bracket-update-notice-text">
        <strong>The brackets changed on December 14, 2026.</strong> Bracket 4 is now{' '}
        <KeepTogether>{bracketLabel(4)}</KeepTogether>, with up to six Game Changers, and what was
        Bracket 4 reads as <KeepTogether>{formatBracketLabel(5)}</KeepTogether>. Estimates use the
        new rules.
      </p>
      <div className="bracket-update-notice-actions">
        {/* The checker page holds the FAQ this points at, so no link there. */}
        {typeof window !== 'undefined' && window.location.pathname !== '/bracket' && (
          <a className="text-link" href="/bracket">
            What changed
          </a>
        )}
        <Button
          variant="link"
          onClick={() => {
            void safeLocalStorage.setItem(BRACKET_UPDATE_SEEN_KEY, '1');
            setSeen(true);
          }}
        >
          Got it
        </Button>
      </div>
    </div>
  );
}

const HARD_FLOOR_TIP =
  'A hard floor is the lowest bracket this deck can be. Cut the cards that set it to go lower.';
// One consolidated explainer for the power signal — intro + every signal —
// so the four rows don't each need their own info icon (which read as clutter).
const SOFT_SCORE_TIP: ReactNode = (
  <>
    <p className="info-tip-lead">
      The power signal (0–100) can raise your bracket <strong>above</strong> the hard floor, never
      below it. Five signals add to it:
    </p>
    <ul className="info-tip-list">
      <li>
        <strong>Mana acceleration</strong>: rocks and rituals that make more mana than they cost.
        Sol Ring is exempt. 8 pts each, max 40. Not the same list as the fast mana Game Changers,
        which set a floor.
      </li>
      <li>
        <strong>Tutors</strong>: cards that search your library for anything. 5 pts each, max 25.
      </li>
      <li>
        <strong>Low curve</strong>: an average mana value below 3.5 earns up to 20 pts.
      </li>
      <li>
        <strong>Interaction</strong>: removal, counterspells and board wipes. Up to 15 pts.
      </li>
      <li>
        <strong>Combo engines</strong>: complete combos that set no floor. Combos through the same
        card count once. 10 pts each, max 20.
      </li>
    </ul>
  </>
);

const SPEED_TIP: ReactNode = (
  <>
    <p className="info-tip-lead">
      An estimate, not a rule. It plays the deck&apos;s own win path alone, with no opponents,
      mulligans to a keepable seven, and counts the games where it is in place before each turn.
    </p>
    <p>
      Wizards&apos; December 2026 update expects around {TURN_EXPECTATIONS[1]} turns of setup at
      Bracket 1, {TURN_EXPECTATIONS[2]} at Bracket 2, {TURN_EXPECTATIONS[3]} at Bracket 3 and{' '}
      {TURN_EXPECTATIONS[4]} at Bracket 4. Bracket 5 has no minimum.
    </p>
    <p>A deck with no win path to time, such as a pure combat deck, shows nothing here.</p>
  </>
);

function CardChips({
  names,
  deckCardsByName,
  joined = false,
}: {
  names: string[];
  deckCardsByName?: DeckCardMap;
  /** The cards form one combo: show "+" between them. */
  joined?: boolean;
}) {
  const carousel = useCardCarousel('Bracket cards');
  if (names.length === 0) return null;
  const entries = names.map((name) => ({
    name,
    label: 'Contributing card',
    card: deckCardsByName?.get(name),
  }));
  return (
    <>
      <ul className={`bracket-breakdown-chips${joined ? ' bracket-breakdown-chips--joined' : ''}`}>
        {names.map((name) => (
          <li key={name} className="bracket-breakdown-chip">
            <button
              type="button"
              className="bracket-breakdown-chip-btn"
              onClick={() => void carousel.open(entries, name)}
              aria-label={`Preview ${name}`}
            >
              <span className="card-name-chip-text" title={name}>
                {name}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {carousel.preview}
    </>
  );
}

/** A card's art crop from the deck's own copy, front face first. The swap
 *  mends an offline copy, whose "art_crop" is the full card (deck hero rule). */
function artCropOf(card: ScryfallCard | undefined): string | undefined {
  const art = card && imageFromCard(card, 'art_crop');
  return art && scryfallArtCrop(art);
}

/**
 * The cards that set a floor, shown as their art: a floor is a claim about
 * specific cards, and "4 Game Changers" reads faster as four pictures than as
 * four outlined names. A card with no art on hand falls back to its name.
 * Tapping one previews it, the same carousel the name chips open.
 */
function CardArtTiles({
  names,
  deckCardsByName,
}: {
  names: string[];
  deckCardsByName?: DeckCardMap;
}) {
  const carousel = useCardCarousel('Bracket cards');
  if (names.length === 0) return null;
  const entries = names.map((name) => ({
    name,
    label: 'Contributing card',
    card: deckCardsByName?.get(name),
  }));
  return (
    <>
      <ul className="bracket-breakdown-art">
        {names.map((name) => {
          const art = artCropOf(deckCardsByName?.get(name));
          return (
            <li key={name}>
              <button
                type="button"
                className="bracket-breakdown-art-btn"
                onClick={() => void carousel.open(entries, name)}
                aria-label={`Preview ${name}`}
              >
                {art ? (
                  <img className="bracket-breakdown-art-img" src={art} alt="" loading="lazy" />
                ) : (
                  <span className="bracket-breakdown-art-img bracket-breakdown-art-img--none" />
                )}
                <span className="bracket-breakdown-art-name">{name}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {carousel.preview}
    </>
  );
}

/** Which contributing card names a given hard floor should surface. */
function floorChips(reason: string, breakdown: BracketEstimation['breakdown']): string[] {
  const r = reason.toLowerCase();
  if (r.includes('fast mana game changer')) return breakdown.fastManaGameChangerNames ?? [];
  if (r.includes('game changer')) return breakdown.gameChangerNames;
  if (r.includes('land denial')) return breakdown.massLandDenialNames;
  if (r.includes('extra turn')) return breakdown.extraTurnNames;
  if (r.includes('stax')) return breakdown.staxPieceNames;
  if (r.includes('combo')) return breakdown.comboPieceNames ?? [];
  return [];
}

/** An estimation persisted before combo pieces were recorded: show counts instead. */
function comboFloorNote(reason: string, breakdown: BracketEstimation['breakdown']): string | null {
  const r = reason.toLowerCase();
  if (!r.includes('combo') || breakdown.comboPieceNames) return null;
  const { twoCardComboCount: two, multiCardComboCount: multi } = breakdown;
  // Byte-identical to the pre-E97 note when the floor is two-card-only.
  if (multi === 0) return `${two} two-card combo${two === 1 ? '' : 's'} detected`;
  if (two === 0) return `${multi} multi-card combo${multi === 1 ? '' : 's'} detected`;
  return `${two} two-card + ${multi} multi-card combo${two + multi === 1 ? '' : 's'} detected`;
}

/** One row in the soft-score table: component name, value/max, detail, chips. */
function SoftScoreRow({
  label,
  value,
  max,
  detail,
  chips,
  deckCardsByName,
}: {
  label: string;
  value: number;
  max: number;
  detail: string;
  chips?: string[];
  deckCardsByName?: DeckCardMap;
}) {
  return (
    <div className="deck-bracket-row" role="row">
      <div className="deck-bracket-cell deck-bracket-cell-label" role="cell">
        <span className="bracket-breakdown-bar-label">{label}</span>
        <span className="bracket-breakdown-bar-value">
          {value}/{max}
        </span>
        <MeterBar className="bracket-breakdown-bar" value={value} max={max} />
      </div>
      <div className="deck-bracket-cell deck-bracket-cell-detail" role="cell">
        <p className="bracket-breakdown-bar-detail">{detail}</p>
        {chips && <CardChips names={chips} deckCardsByName={deckCardsByName} />}
      </div>
    </div>
  );
}

type Bracket = 1 | 2 | 3 | 4 | 5;

function counted(n: number, noun: string, none: string): string {
  return n === 0 ? none : `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** One side of a judgment call: the bracket it reads as and why. */
interface Side {
  bracket: number;
  why: string;
}

/**
 * The call the estimate hangs on, argued both ways, with ours marked. Rendered
 * only when the deck is borderline: a bracket the rules settle has nothing to
 * argue. Ends with the owner's answer, which is the deck's stated Bracket.
 */
function JudgmentCall({
  question,
  chips,
  sides,
  ours,
  verdict,
  deckCardsByName,
  answer,
}: {
  question: string;
  chips?: string[];
  sides: [Side, Side];
  ours: number;
  verdict: string;
  deckCardsByName?: DeckCardMap;
  answer: ReactNode;
}): JSX.Element {
  const [lo, hi] = [...sides].sort((a, b) => a.bracket - b.bracket);
  return (
    <div className="bracket-breakdown-section bracket-call">
      <h4 className="bracket-breakdown-heading">
        <span className="bracket-call-kind bracket-call-kind--judgment">Judgment</span>
        Bracket {lo.bracket} or {hi.bracket}
      </h4>
      <p className="bracket-call-question">{question}</p>
      {chips && <CardChips names={chips} deckCardsByName={deckCardsByName} joined />}
      <div className="bracket-call-sides">
        {[hi, lo].map((s) => (
          <div
            key={s.bracket}
            className={`bracket-call-side${s.bracket === ours ? ' is-ours' : ''}`}
          >
            <p className="bracket-call-side-head">
              Reads as <strong>{s.bracket}</strong>
              {s.bracket === ours && <span className="bracket-call-ours">Our call</span>}
            </p>
            <p className="bracket-call-side-why">{s.why}</p>
          </div>
        ))}
      </div>
      <p className="bracket-call-verdict">{verdict}</p>
      {answer}
    </div>
  );
}

/** "Which does your table play it at?" Picking one states the deck's Bracket. */
function BracketAnswer({
  choices,
  stated,
  onChoose,
}: {
  choices: number[];
  stated: number | null;
  onChoose: (bracket: Bracket) => void;
}): JSX.Element {
  return (
    <div className="bracket-call-answer">
      <p className="bracket-call-answer-q" aria-hidden="true">
        Which does your table play it at?
      </p>
      {/* 0 matches no option: nothing is picked until the owner answers. */}
      <SegmentedControl
        ariaLabel="Which bracket does your table play it at?"
        value={stated ?? 0}
        options={choices.map((b) => ({ value: b, label: formatBracketLabel(b) }))}
        onChange={(b) => onChoose(b as Bracket)}
      />
      <p className="bracket-breakdown-footnote">
        {stated == null
          ? "Your answer becomes this deck's Bracket. The estimate stays beside it."
          : `This deck's Bracket is now ${stated}.`}
      </p>
    </div>
  );
}

/** The sentence an owner reads out before a game; a phone can also share it. */
function PodLine({ text }: { text: string }): JSX.Element {
  return (
    <div className="bracket-breakdown-section">
      <h4 className="bracket-breakdown-heading">Tell your pod</h4>
      <div className="bracket-pod">
        <p className="bracket-pod-text">{text}</p>
        {canShare() && (
          <div className="bracket-pod-actions">
            <Button onClick={() => void openShareSheet({ text })}>Share</Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The judgment a borderline estimate hangs on, or null when the rules settle it. */
function judgmentFor(
  estimation: BracketEstimation,
  ratingFloor: BracketFloor | null,
  hasSolRing: boolean,
  /** The share online by turn 6; 'pending' while the clock still runs, null when there is none. */
  earlyShare: number | 'pending' | null
): {
  question: string;
  chips?: string[];
  sides: [Side, Side];
  verdict: string;
} | null {
  const { breakdown, bracket, softScore, hardFloors } = estimation;
  if (ratingFloor?.ruthlessCombos) {
    const [first, ...rest] = ratingFloor.ruthlessCombos;
    const which =
      rest.length === 0
        ? 'this combo'
        : rest.length === 1
          ? `this combo and ${rest[0].join(' + ')}`
          : `this combo and ${rest.length} more`;
    return {
      question: 'It turns on one question: does the combo come together early?',
      chips: first,
      sides: [
        {
          bracket: 4,
          why: `Commander Spellbook rates ${which} Ruthless, its rating for combos that belong at Bracket 4 and up.`,
        },
        {
          bracket: 3,
          // Sol Ring is exempt from fast mana (a precon staple), but a player
          // who sees it in the list would read "no fast mana" as a mistake.
          why: `The list has ${counted(breakdown.tutorCount, 'tutor', 'no tutors')} and ${counted(
            breakdown.fastManaCount,
            'mana accelerant',
            'no mana acceleration'
          )}${hasSolRing ? ' besides Sol Ring' : ''}, too few to call the combo fast.${
            earlyShare == null
              ? ''
              : ` In 1,000 goldfish games it's assembled by turn ${CLOCK_EARLY_TURN} ${
                  earlyShare === 'pending'
                    ? 'in … of them'
                    : earlyShare === 0
                      ? 'in none of them'
                      : `in ${clockShare(earlyShare)} of them`
                }.`
          }`,
        },
      ],
      verdict:
        "Spellbook's rating sets the estimate: Bracket 4, borderline 3. If your table counts late combos as Bracket 3, say so before the game.",
    };
  }

  const neighbour = bracketBorderline(estimation);
  if (neighbour == null) return null;
  const floor = floorOf(hardFloors);
  const hi = Math.max(bracket, neighbour);
  const lo = Math.min(bracket, neighbour);
  const at = floor >= 4 ? SOFT_SCORE.unlimitedAt : SOFT_SCORE.bumpAt;
  const gap = Math.abs(softScore - at);
  const where =
    gap === 0
      ? `right on the Bracket ${hi} line`
      : `${gap} point${gap === 1 ? '' : 's'} ${softScore > at ? 'over' : 'under'} the Bracket ${hi} line`;
  return {
    question: 'It turns on how strong the cards are overall.',
    sides: [
      { bracket: hi, why: `Power signal ${softScore}/100, ${where}.` },
      {
        bracket: lo,
        why:
          lo >= 4
            ? 'The cards set a floor of Bracket 4, and nothing in them forces Bracket 5, so that step is a call on power alone.'
            : `Nothing in the list sets a Bracket ${hi} floor.`,
      },
    ],
    verdict: `The power signal decides it, so the estimate is Bracket ${bracket}, borderline ${neighbour}.`,
  };
}

export function BracketBreakdown({
  estimation,
  deckCardsByName,
  combosUncounted = false,
  podCombos,
  bracketOverride = null,
  clockLibrary,
  speedPath,
  tableSlot,
  onSetBracketOverride,
}: {
  estimation: BracketEstimation;
  deckCardsByName?: DeckCardMap;
  /** The estimate was made before the combo match answered. A combo is what
   *  most often sets a floor, so "no hard floors" can't be claimed yet. */
  combosUncounted?: boolean;
  /** The deck's complete combos, for the pod line; omitted while unknown. */
  podCombos?: readonly PodCombo[];
  /** The owner's stated bracket, or null on Auto. */
  bracketOverride?: Bracket | null;
  /** The owner's control. Without it (someone else's deck) there is no
   *  answer to give and no pod line to copy. */
  onSetBracketOverride?: (bracket: Bracket | null) => void;
  /** Mainboard cards, one per copy (the Win conditions clock's library).
   *  With it, the rating-only judgment says how often the combo is assembled
   *  by the early turn, from the same seeded clock. */
  clockLibrary?: readonly ClockCard[];
  /** The win path to time for the Speed read (`speedPathOf`), or null when the
   *  deck has none. Needs `clockLibrary` too. */
  speedPath?: SpeedPath | null;
  /** How the deck does at the table (BracketTableRead), owner only. Sits
   *  above the pod line, since it is evidence the pod may ask about. */
  tableSlot?: ReactNode;
}): JSX.Element {
  const { breakdown, hardFloors, softScore, bracket } = estimation;

  // Bracket 2 when nothing fires: the estimator never infers Exhibition.
  const floor = floorOf(hardFloors);

  // A Bracket 4 that rests on Spellbook's rating alone is a judgment call, not
  // a settled floor: the combo counts as settled at 3 (the rules allow it late)
  // and the question of whether it's early is argued below.
  const ratingFloor = combosUncounted ? null : ratingOnlyComboFloor(estimation);
  const settledFloors: BracketFloor[] = hardFloors.map((f) =>
    f === ratingFloor
      ? {
          bracket: 3,
          reason: 'Two-card infinite combos',
          detail:
            'This estimate was made before the December 2026 update, when Bracket 3 allowed them late in a game.',
        }
      : f
  );
  const settledFloor = floorOf(settledFloors);
  // How often the Ruthless combos come together early, from the same seeded
  // clock the Win conditions panel runs: the "Reads as 3" side's evidence.
  const ruthlessPath = useMemo(() => {
    const ruthlessCombos = combosUncounted
      ? null
      : ratingOnlyComboFloor(estimation)?.ruthlessCombos;
    return ruthlessCombos?.map((names) => ({ names, need: names.length })) ?? null;
  }, [estimation, combosUncounted]);
  const { clock: earlyClock, pending: earlyPending } = useAssemblyClock(
    clockLibrary,
    ruthlessPath,
    {
      iterations: 1000,
      wildcards: estimation.breakdown.tutorNames,
    }
  );
  // While the clock runs the sentence holds its place ("in … of them"), so the
  // paragraph keeps its length when the share lands.
  const earlyShare = earlyClock
    ? (earlyClock.assembledBy[CLOCK_EARLY_TURN] ?? 0)
    : earlyPending
      ? 'pending'
      : null;

  // The Speed read: the deck's own win path, timed, against the turn its
  // estimated bracket expects games to last to. Hidden when the deck has no path
  // to time, or when the combos that make the path are still being counted.
  const speedWildcards = speedPath?.tutors;
  const { clock: speedClock, pending: speedPending } = useAssemblyClock(
    clockLibrary,
    combosUncounted ? null : (speedPath?.assembly ?? null),
    { iterations: 1000, wildcards: speedWildcards ? [...speedWildcards] : undefined }
  );
  const speedSignal: ClockSignal | null = speedClock;
  const speedReading = readSpeed(speedSignal, bracket);

  const judgment = combosUncounted
    ? null
    : judgmentFor(estimation, ratingFloor, !!deckCardsByName?.has('Sol Ring'), earlyShare);
  const lowPowerCombos = breakdown.lowPowerComboCount ?? 0;
  const loops = breakdown.loopCombos ?? [];
  const engines = breakdown.loopEngineCount ?? 0;

  const pts = softScorePoints(breakdown);
  const fastManaPts = pts.fastMana;
  const tutorPts = pts.tutors;
  const lowCurvePts = Math.round(pts.curve);
  // Interaction is the residual: it needs the deck's non-land count, which the
  // breakdown doesn't carry, and softScore is rounded.
  const interactionPts = Math.max(
    0,
    Math.min(INTERACTION_CAP, softScore - fastManaPts - tutorPts - lowCurvePts - pts.engines)
  );

  const elevatedToUnlimited =
    floor === 4 && softScore >= ELEVATE_UNLIMITED_THRESHOLD && bracket === 5;
  const elevatedByBump = floor < 4 && softScore >= ELEVATE_BUMP_THRESHOLD && bracket > floor;

  // Distance to the next threshold the power signal can still cross. The
  // estimator only elevates two ways (bracketEstimator.ts): floor 4 reaches
  // Bracket 5 at `unlimitedAt`, floor < 4 bumps one bracket at 66. Once a deck
  // has crossed its applicable threshold there's no further score-driven move,
  // so this is null — the "elevated" notes below already say what happened.
  // The power route to 5 also needs the Game Changers; points alone can't get
  // a deck there. A floor of 5 is set by contents, so no score moves it.
  const unlimitedNeedsGameChangers =
    floor === 4 && bracket < 5 && breakdown.gameChangerCount < UNLIMITED_MIN_GAME_CHANGERS;
  const nextThreshold: { need: number; at: number; target: string } | null =
    floor >= 4
      ? floor === 4 && bracket < 5 && !unlimitedNeedsGameChangers
        ? {
            need: ELEVATE_UNLIMITED_THRESHOLD - softScore,
            at: ELEVATE_UNLIMITED_THRESHOLD,
            target: formatBracketLabel(5),
          }
        : null
      : bracket === floor
        ? {
            need: ELEVATE_BUMP_THRESHOLD - softScore,
            at: ELEVATE_BUMP_THRESHOLD,
            target: formatBracketLabel(Math.min(floor + 1, 4)),
          }
        : null;

  // Sort hard floors strongest-first for display.
  const sortedFloors = [...settledFloors].sort((a, b) => b.bracket - a.bracket);

  const isOwner = !!onSetBracketOverride;
  const answer =
    judgment && onSetBracketOverride ? (
      <BracketAnswer
        choices={judgment.sides.map((s) => s.bracket).sort((a, b) => a - b)}
        stated={bracketOverride}
        onChoose={onSetBracketOverride}
      />
    ) : null;

  return (
    <section className="bracket-breakdown" aria-label="Bracket breakdown">
      <BracketUpdateNotice />
      {/* ── 1. Settled ── what the rules fix: deterministic floors. A deck
          that could still read higher says "at least". */}
      <div className="bracket-breakdown-section">
        <h4 className="bracket-breakdown-heading">
          <span className="bracket-call-kind">Settled</span>
          {combosUncounted || judgment || bracket > settledFloor ? 'At least ' : ''}Bracket{' '}
          {settledFloor}
          <InfoTip label="a hard floor" text={HARD_FLOOR_TIP} />
        </h4>
        {sortedFloors.length === 0 ? (
          <p className="bracket-breakdown-empty">
            {combosUncounted ? (
              "No hard floors yet. Combos aren't counted, and a combo can set one."
            ) : (
              <>
                No hard floors, so the deck starts at{' '}
                <KeepTogether>{formatBracketLabel(floor)}</KeepTogether>.
              </>
            )}
          </p>
        ) : (
          // One row per floor: the bracket it sets, why, and the cards that
          // set it, as their art. It was a two-column table inside a bordered
          // box inside the panel, for what is usually one reason.
          <ul
            className="list-stack list-stack--flush bracket-breakdown-floors"
            aria-label="Hard floors"
          >
            {sortedFloors.map((f, i) => {
              // The rewritten combo row shows no art: the judgment below
              // names the deciding pair, and the Combos panel lists them all.
              const chips = hardFloors.includes(f) ? floorChips(f.reason, breakdown) : [];
              const comboNote = comboFloorNote(f.reason, breakdown);
              return (
                <li key={`${f.bracket}-${f.reason}-${i}`} className="bracket-breakdown-floor">
                  <Chip className="bracket-breakdown-floor-tag" tone="accent">
                    Bracket {f.bracket}
                  </Chip>
                  <div className="bracket-breakdown-floor-body">
                    <span className="bracket-breakdown-floor-reason">{f.reason}</span>
                    {f.detail && <span className="bracket-breakdown-floor-detail">{f.detail}</span>}
                    {comboNote && (
                      <span className="bracket-breakdown-floor-detail">{comboNote}</span>
                    )}
                    <CardArtTiles names={chips} deckCardsByName={deckCardsByName} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {loops.length > 0 ? (
          <div className="bracket-breakdown-loops">
            <p className="bracket-breakdown-footnote">
              {loops.length === 1
                ? 'Sets no floor: Commander Spellbook rates it fine at Bracket 2, or it needs more than two cards. Adds to the power signal.'
                : `These ${loops.length} combos set no floor: Commander Spellbook rates them fine at Bracket 2, or they need more than two cards. They add to the power signal.`}
            </p>
            <ul className="list-stack list-stack--tight bracket-breakdown-loop-list">
              {loops.map((cards) => (
                <li key={cards.join('+')}>
                  <CardChips names={cards} deckCardsByName={deckCardsByName} />
                </li>
              ))}
            </ul>
          </div>
        ) : (
          lowPowerCombos > 0 && (
            <p className="bracket-breakdown-footnote">
              {lowPowerCombos === 1
                ? '1 more combo is in the deck, but'
                : `${lowPowerCombos} more combos are in the deck, but`}{' '}
              Commander Spellbook rates {lowPowerCombos === 1 ? 'it' : 'them'} fine at Bracket 2, so
              no floor.
            </p>
          )
        )}
        {breakdown.extraTurnCount === 1 && (
          // Ruling D6: a count can't see recursion, so say what the rule asks.
          <p className="bracket-breakdown-footnote">
            One extra-turn card sets no floor. If the deck can recur it, the rules count it as a
            plan to take several, which is Bracket 4. The estimate doesn't check for recursion.
          </p>
        )}
      </div>

      {judgment && (
        <JudgmentCall
          {...judgment}
          ours={bracket}
          deckCardsByName={deckCardsByName}
          answer={answer}
        />
      )}

      {/* ── 2. Power signal ── the score on its 0–100 scale with the line it
          would have to reach to move the bracket ticked, so "how close is it"
          reads at a glance. The bare "51/100" never said what 51 meant. */}
      <div className="bracket-breakdown-section bracket-breakdown-signal">
        <div className="bracket-breakdown-signal-head">
          <h4 className="bracket-breakdown-heading">Power signal</h4>
          <span className="bracket-breakdown-summary-score">{softScore}/100</span>
        </div>
        <MeterBar
          className="bracket-breakdown-signal-meter"
          value={softScore}
          max={100}
          tick={nextThreshold?.at}
        />
        {/* The scale's ends, and the tick's number under the tick, so the
            notch reads as a line on a 0–100 scale, not a stray mark. */}
        <div className="bracket-breakdown-signal-scale" aria-hidden>
          <span>0</span>
          {nextThreshold && (
            <span className="bracket-breakdown-signal-at" style={{ left: `${nextThreshold.at}%` }}>
              {nextThreshold.at}
            </span>
          )}
          <span>100</span>
        </div>
        {nextThreshold && (
          <p className="bracket-breakdown-summary-note bracket-breakdown-distance">
            <strong>{nextThreshold.need}</strong> more power{' '}
            {nextThreshold.need === 1 ? 'point' : 'points'} ({softScore} → {nextThreshold.at}) would
            move this to{' '}
            <span className="bracket-breakdown-target">
              <KeepTogether>{nextThreshold.target}</KeepTogether>
            </span>
            .
          </p>
        )}
        {unlimitedNeedsGameChangers && (
          <p className="bracket-breakdown-summary-note bracket-breakdown-distance">
            Reaching <KeepTogether>{bracketLabel(5)}</KeepTogether> on power also needs at least{' '}
            {UNLIMITED_MIN_GAME_CHANGERS} Game Changers; this deck runs {breakdown.gameChangerCount}
            .
          </p>
        )}
      </div>
      {/* ── 3. The working ── the 0–100 tuning components and the arithmetic
          that turns floor + signal into the bracket, behind a disclosure: the
          scale above states the figure, this shows how it adds up. */}
      <details className="bracket-breakdown-section bracket-breakdown-details">
        <summary className="bracket-breakdown-heading bracket-breakdown-summary-toggle">
          <span>How the points add up</span>
          <ChevronDown width={14} height={14} strokeWidth={1.8} aria-hidden />
        </summary>
        <p className="bracket-breakdown-signal-lede">
          Five signals add points.
          <InfoTip label="the power signal" text={SOFT_SCORE_TIP} wide />
        </p>
        <div className="deck-bracket-table" role="table" aria-label="Power signal">
          <div className="deck-bracket-row deck-bracket-head" role="row">
            <span className="deck-bracket-cell deck-bracket-col-head" role="columnheader">
              Signal
            </span>
            <span className="deck-bracket-cell deck-bracket-col-head" role="columnheader">
              Detail
            </span>
          </div>
          <SoftScoreRow
            label="Mana acceleration"
            value={fastManaPts}
            max={FAST_MANA_CAP}
            detail={
              breakdown.fastManaCount > 0
                ? `${breakdown.fastManaCount} source${breakdown.fastManaCount === 1 ? '' : 's'} × ${FAST_MANA_PER} pts`
                : 'No mana acceleration'
            }
            chips={breakdown.fastManaNames}
            deckCardsByName={deckCardsByName}
          />
          <SoftScoreRow
            label="Tutors"
            value={tutorPts}
            max={TUTOR_CAP}
            detail={
              breakdown.tutorCount > 0
                ? `${breakdown.tutorCount} tutor${breakdown.tutorCount === 1 ? '' : 's'} × ${TUTOR_PER} pts`
                : 'No tutors detected'
            }
            chips={breakdown.tutorNames}
            deckCardsByName={deckCardsByName}
          />
          <SoftScoreRow
            label="Low curve"
            value={lowCurvePts}
            max={CMC_CAP}
            detail={`Avg mana value ${breakdown.averageCmc.toFixed(2)}${
              breakdown.averageCmc < CMC_THRESHOLD
                ? ` (${(CMC_THRESHOLD - breakdown.averageCmc).toFixed(2)} below ${CMC_THRESHOLD})`
                : ` (no bonus above ${CMC_THRESHOLD})`
            }`}
          />
          <SoftScoreRow
            label="Interaction"
            value={interactionPts}
            max={INTERACTION_CAP}
            detail={`${breakdown.interactionCount} removal, counters + boardwipes`}
          />
          <SoftScoreRow
            label="Combo engines"
            value={pts.engines}
            max={ENGINE_CAP}
            detail={
              engines > 0
                ? `${engines} engine${engines === 1 ? '' : 's'} × ${ENGINE_PER} pts${
                    loops.length > engines
                      ? ` (${loops.length} combos; combos through one card count once)`
                      : ''
                  }`
                : 'No combos outside the floor'
            }
          />
          <div className="deck-bracket-row deck-bracket-total-row" role="row">
            <span className="deck-bracket-cell deck-bracket-total-label" role="cell">
              Total
            </span>
            <span className="deck-bracket-cell deck-bracket-total-value" role="cell">
              {softScore}/100
            </span>
          </div>
        </div>

        <div className="bracket-breakdown-summary">
          <p className="bracket-breakdown-summary-line">
            Floor Bracket <strong>{floor}</strong> + power signal <strong>{softScore}/100</strong> →{' '}
            <KeepTogether>{formatBracketLabel(bracket)}</KeepTogether>
          </p>
          {elevatedToUnlimited && (
            <p className="bracket-breakdown-summary-note">
              Power signal ≥ {ELEVATE_UNLIMITED_THRESHOLD} with floor 4 elevated this to{' '}
              <KeepTogether>{bracketLabel(5)}.</KeepTogether>
            </p>
          )}
          {elevatedByBump && (
            <p className="bracket-breakdown-summary-note">
              Power signal ≥ {ELEVATE_BUMP_THRESHOLD} bumped the floor from Bracket {floor} up to
              Bracket {bracket}.
            </p>
          )}
        </div>
      </details>
      {(speedReading || speedPending) && (
        <div className="bracket-breakdown-section bracket-speed">
          <h4 className="bracket-breakdown-heading">
            Speed <InfoTip label="the speed estimate" text={SPEED_TIP} wide />
          </h4>
          {speedReading ? (
            <>
              <p className="bracket-speed-line">{bracketSpeedLine(speedReading)}</p>
              <div
                className="bracket-speed-steps"
                role="img"
                aria-label={`Share of games with the win path in place before each turn: ${SPEED_MILESTONES.map(
                  (m) =>
                    `before turn ${m.turn}, ${clockShare(speedSignal?.assembledBy[m.turn - 1] ?? 0)}`
                ).join('; ')}`}
              >
                {SPEED_MILESTONES.map((m) => (
                  <div
                    key={m.turn}
                    className={`bracket-speed-step${m.bracket === speedReading.bracket ? ' bracket-speed-step--here' : ''}`}
                  >
                    <span className="bracket-speed-share">
                      {clockShare(speedSignal?.assembledBy[m.turn - 1] ?? 0)}
                    </span>
                    <MeterBar
                      value={(speedSignal?.assembledBy[m.turn - 1] ?? 0) * 100}
                      max={100}
                      minPct={2}
                    />
                    <span className="bracket-speed-turn">Before T{m.turn}</span>
                  </div>
                ))}
              </div>
              <p className="bracket-breakdown-footnote">
                Estimate from a goldfish simulation of the deck&apos;s own win path.
              </p>
            </>
          ) : (
            <span className="bracket-speed-skel" aria-hidden />
          )}
        </div>
      )}
      <p className="bracket-breakdown-footnote">
        Estimated from the card list alone. Use it to start the Rule 0 talk.{' '}
        <a className="text-link" href={BRACKET_METHOD_HREF}>
          How this is estimated
        </a>
      </p>
      {tableSlot}
      {isOwner && !combosUncounted && (
        <PodLine
          text={bracketPodLine(
            estimation,
            bracketOverride,
            judgment ? (bracketBorderline(estimation) ?? null) : null,
            podCombos
          )}
        />
      )}
    </section>
  );
}
