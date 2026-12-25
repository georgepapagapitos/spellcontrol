import './BracketBreakdown.css';
import { useMemo, type JSX, type ReactNode } from 'react';
import { InfoTip } from '@/components/overlays/InfoTip';
import { SegmentedControl } from '../shared/form';
import type {
  BracketEstimation,
  BracketFloor,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';
import {
  bracketBorderline,
  floorOf,
  ratingOnlyComboFloor,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { readSpeed, TURN_EXPECTATIONS, type ClockSignal } from '@spellcontrol/deck-metrics';
import { formatBracketLabel, readsAsFloor } from '@/lib/deck-analysis/format-bracket-label';
import { KeepTogether } from '@/components/shared/SeparatedList';
import { bracketSpeedLine, SPEED_MILESTONES } from '@/lib/deck-analysis/bracket-speed-line';
import type { SpeedPath } from '@/lib/mana-sim/speed-path';
import { CLOCK_EARLY_TURN, clockShare, type ClockCard } from '@/lib/mana-sim/opening-hand-sim';
import { useAssemblyClock } from '@/lib/mana-sim/use-assembly-clock';
import type { ScryfallCard } from '@/deck-builder/types';
import { useCardCarousel } from './useCardCarousel';
import { MeterBar } from '../shared/MeterBar';
import { Chip } from '../shared/Chip';
import { imageFromCard } from '@/lib/cards/card-thumbs';
import { scryfallArtCrop } from '@/lib/offline/slim-to-scryfall';
import { BracketUpdateNotice } from './BracketUpdateNotice';

/** Actual deck `ScryfallCard`s by name. Passed so the card preview shows the
 *  printing in the deck instead of re-fetching the default printing by name. */
type DeckCardMap = ReadonlyMap<string, ScryfallCard>;

/** The static page that says how the estimate is made and how it was checked. */
const BRACKET_METHOD_HREF = '/guides/bracket-estimator.html';

const SPEED_TIP: ReactNode = (
  <>
    <p className="info-tip-lead">
      An estimate, not a rule. It plays the deck&apos;s own way to win in 1,000 practice games with
      no opponents, mulligans to a keepable seven, and counts the games where it is in place before
      each turn.
    </p>
    <p>
      Wizards&apos; December 2026 update expects around {TURN_EXPECTATIONS[1]} turns of setup at
      Bracket 1, {TURN_EXPECTATIONS[2]} at Bracket 2, {TURN_EXPECTATIONS[3]} at Bracket 3 and{' '}
      {TURN_EXPECTATIONS[4]} at Bracket 4. Bracket 5 has no minimum.
    </p>
    <p>
      A deck with no way to win that can be timed, such as a pure combat deck, shows nothing here.
    </p>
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
        <span className="bracket-call-kind bracket-call-kind--judgment">Close call</span>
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
  const { breakdown, bracket, hardFloors } = estimation;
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
              : ` In 1,000 practice games it's assembled by turn ${CLOCK_EARLY_TURN} ${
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
  const hi = Math.max(bracket, neighbour);
  const lo = Math.min(bracket, neighbour);
  const floor = floorOf(hardFloors);
  return {
    question: 'It turns on how strong the cards are overall.',
    sides: [
      { bracket: hi, why: `The cards are strong enough to be near the line for Bracket ${hi}.` },
      {
        bracket: lo,
        why:
          lo >= 4
            ? 'The cards set Bracket 4, and no rule in the list asks for Bracket 5.'
            : floor >= lo
              ? `The rules in the list stop at Bracket ${lo}.`
              : `No rule in the list asks for Bracket ${hi}.`,
      },
    ],
    verdict: `Card strength decides it, so the estimate is Bracket ${bracket}, with Bracket ${neighbour} close.`,
  };
}

export function BracketBreakdown({
  estimation,
  deckCardsByName,
  combosUncounted = false,
  bracketOverride = null,
  clockLibrary,
  speedPath,
  tableSlot,
  onSetBracketOverride,
  hideNotice = false,
}: {
  estimation: BracketEstimation;
  deckCardsByName?: DeckCardMap;
  /** The estimate was made before the combo match answered. A combo is what
   *  most often raises a bracket, so "no rule raises it" can't be claimed yet. */
  combosUncounted?: boolean;
  /** The owner's stated bracket, or null on Auto. */
  bracketOverride?: Bracket | null;
  /** The owner's control. Without it (someone else's deck) there is no
   *  answer to give. */
  onSetBracketOverride?: (bracket: Bracket | null) => void;
  /** Mainboard cards, one per copy (the Win conditions clock's library).
   *  With it, the rating-only judgment says how often the combo is assembled
   *  by the early turn, from the same seeded clock. */
  clockLibrary?: readonly ClockCard[];
  /** The win path to time for the Speed read (`speedPathOf`), or null when the
   *  deck has none. Needs `clockLibrary` too. */
  speedPath?: SpeedPath | null;
  /** The owner's extras under the working: Spellbook's read and the feedback form. */
  tableSlot?: ReactNode;
  /** The Power tab shows the December 2026 note itself. */
  hideNotice?: boolean;
}): JSX.Element {
  const { breakdown, hardFloors, bracket } = estimation;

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

  // Sort strongest-first for display.
  const sortedFloors = [...settledFloors].sort((a, b) => b.bracket - a.bracket);

  const answer =
    judgment && onSetBracketOverride ? (
      <BracketAnswer
        choices={judgment.sides.map((s) => s.bracket).sort((a, b) => a - b)}
        stated={bracketOverride}
        onChoose={onSetBracketOverride}
      />
    ) : null;

  const sureness = combosUncounted
    ? readsAsFloor(bracket, true)
      ? "Not final: combos aren't counted yet."
      : null
    : judgment
      ? null
      : bracket > floor
        ? 'No single rule does this: the strength of the cards raised it.'
        : floor > 2
          ? 'A rule in the list sets this.'
          : 'No rule in the list raises it, so it sits where most decks start.';

  return (
    <section className="bracket-breakdown" aria-label="Bracket breakdown">
      {!hideNotice && <BracketUpdateNotice />}
      {/* ── 1. What sets it ── the rules' own floors. A deck that could still
          read higher says "at least". */}
      <div className="bracket-breakdown-section">
        <h4 className="bracket-breakdown-heading">What sets it</h4>
        {sortedFloors.length === 0 ? (
          <p className="bracket-breakdown-empty">
            {combosUncounted ? (
              "No rule raises it yet. Combos aren't counted, and a combo can."
            ) : (
              <>
                No rule raises it, so the deck starts at{' '}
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
            aria-label="Rules that raise it"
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
                ? "Doesn't raise the bracket: Commander Spellbook rates it fine at Bracket 2, or it needs more than two cards. It counts toward how strong the cards are."
                : `These ${loops.length} combos don't raise the bracket: Commander Spellbook rates them fine at Bracket 2, or they need more than two cards. They count toward how strong the cards are.`}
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
              Commander Spellbook rates {lowPowerCombos === 1 ? 'it' : 'them'} fine at Bracket 2.
            </p>
          )
        )}
        {breakdown.extraTurnCount === 1 && (
          // Ruling D6: a count can't see recursion, so say what the rule asks.
          <p className="bracket-breakdown-footnote">
            One extra-turn card doesn't raise the bracket. If the deck can recur it, the rules count
            it as a plan to take several, which is Bracket 4. The estimate doesn't check for
            recursion.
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
      {sureness && (
        <div className="bracket-breakdown-section">
          <h4 className="bracket-breakdown-heading">How sure it is</h4>
          <p className="bracket-breakdown-empty">{sureness}</p>
        </div>
      )}

      {/* ── 2. What else it looks at ── the cards, in words. No points: a score
          was never a thing a person could act on. */}
      <div className="bracket-breakdown-section">
        <h4 className="bracket-breakdown-heading">What else it looks at</h4>
        <ul className="list-stack list-stack--tight bracket-breakdown-signals">
          <li>
            <span className="bracket-breakdown-signal-name">
              {counted(breakdown.fastManaCount, 'fast mana card', 'No fast mana')}
            </span>
            <CardChips names={breakdown.fastManaNames} deckCardsByName={deckCardsByName} />
          </li>
          <li>
            <span className="bracket-breakdown-signal-name">
              {counted(breakdown.tutorCount, 'tutor', 'No tutors')}
            </span>
            <CardChips names={breakdown.tutorNames} deckCardsByName={deckCardsByName} />
          </li>
          <li>
            <span className="bracket-breakdown-signal-name">
              Average mana value {breakdown.averageCmc.toFixed(2)}
            </span>
          </li>
          <li>
            <span className="bracket-breakdown-signal-name">
              {counted(
                breakdown.interactionCount,
                'removal spell, counterspell or board wipe',
                'No removal, counterspells or board wipes'
              ).replace(
                'spell, counterspell or board wipes',
                'spells, counterspells and board wipes'
              )}
            </span>
          </li>
        </ul>
      </div>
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
                aria-label={`Share of games with that way to win in place before each turn: ${SPEED_MILESTONES.map(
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
                Estimate from practice games of the deck&apos;s own way to win.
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
    </section>
  );
}
