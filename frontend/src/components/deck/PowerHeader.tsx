import { Fragment, useMemo, useState, type JSX } from 'react';
import { Share2 } from 'lucide-react';
import {
  bracketBorderline,
  bracketLabel,
  floorOf,
  type BracketEstimation,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';
import {
  bracketPodLine,
  bracketPodParts,
  type PodCombo,
  type PodFact,
  readWide,
} from '@/lib/deck-analysis/bracket-pod-line';
import { formatBracketLabel, readsAsFloor } from '@/lib/deck-analysis/format-bracket-label';
import { borderlineSentence, raisedBecause, type Voice } from '@/lib/deck-analysis/power-words';
import { type SelectOption } from '@/lib/util/select-option';
import { canShare, openShareSheet } from '@/lib/util/web-share';
import { copyToClipboard } from '@/lib/util/clipboard';
import { toast } from '@/store/toasts';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { Button } from '@/components/shared/Button';
import { LoadError } from '@/components/shared/LoadError';
import { KeepTogether } from '@/components/shared/SeparatedList';
import { BracketUpdateNotice } from './BracketUpdateNotice';
import { CardGroupSheet } from './CardGroupSheet';
import { tallyToEntries, useCardCarousel } from './useCardCarousel';
import type { ScryfallCard } from '@/deck-builder/types';

type Bracket = 1 | 2 | 3 | 4 | 5;

/** Names said in the head before "and N more" stands for the rest. */
const NAMED = 3;

/** "Auto" clears the stated bracket. The closed control names the action: the
 *  number is the heading's to say. */
const BRACKET_OPTIONS: SelectOption<string>[] = [
  { value: '', label: 'Auto (use the estimate)', triggerLabel: 'Change bracket' },
  ...[1, 2, 3, 4, 5].map((b) => ({
    value: String(b),
    label: `${b} · ${bracketLabel(b)}`,
    triggerLabel: 'Change bracket',
  })),
];

async function share(text: string): Promise<void> {
  if (canShare()) return openShareSheet({ text });
  if (await copyToClipboard(text)) toast.show({ message: 'Copied' });
  else toast.show({ message: "Couldn't copy that", tone: 'warn' });
}

export interface PowerHeaderProps {
  estimation?: BracketEstimation;
  /** The owner's stated bracket, or null on Auto. */
  stated: Bracket | null;
  /** The stated bracket predates the December 2026 update and reads one higher. */
  statedBeforeUpdate?: boolean;
  /** The estimate was made before the combo match answered, so it is a floor. */
  missesCombos?: boolean;
  combosError?: string | null;
  onRetryCombos?: () => void;
  /** The deck's complete combos; omitted while any is still unknown. */
  podCombos?: readonly PodCombo[];
  deckCardsByName: ReadonlyMap<string, ScryfallCard>;
  onSetBracket?: (bracket: Bracket | null) => void;
  legalityNote?: string | null;
  /** The first estimate is still being worked out. */
  pending: boolean;
  voice: Voice;
  /** Cards so far and the format's size, when the list is short of it. */
  unfinished?: { have: number; of: number } | null;
}

/** What the list does and does not run, long lists held back behind a count. */
function PodFacts({
  estimation,
  combos,
  unchecked,
  cardsByName,
}: {
  estimation: BracketEstimation;
  combos?: readonly PodCombo[];
  /** Combos couldn't be checked: say only what the cards prove. */
  unchecked: boolean;
  cardsByName: ReadonlyMap<string, ScryfallCard>;
}): JSX.Element {
  const { facts, absent } = bracketPodParts(estimation, combos, true, unchecked);
  const [open, setOpen] = useState<PodFact | null>(null);
  const carousel = useCardCarousel('Deck cards');
  const tally = (open?.names ?? []).map((name) => ({
    name,
    count: 1,
    card: cardsByName.get(name),
  }));

  return (
    <>
      <p className="power-head-facts">
        {facts.map((f) => {
          // The pieces of one combo are one thing, so all of them are named.
          const more = f.joiner === ', ' ? f.names.length - NAMED : 0;
          // "Kreat, the Boltbringer" in a comma list reads as two cards.
          const joiner =
            f.joiner === ', ' && f.names.some((n) => n.includes(',')) ? '; ' : f.joiner;
          return (
            <Fragment key={f.kind}>
              {f.lead}
              {(more > 0 ? f.names.slice(0, NAMED) : f.names).join(joiner)}
              {more > 0 && (
                <>
                  {' and '}
                  <Button
                    variant="link"
                    className="power-head-more"
                    aria-label={`${more} more: show all of ${f.title}`}
                    onClick={() => setOpen(f)}
                  >
                    {more} more
                  </Button>
                </>
              )}
              {'. '}
            </Fragment>
          );
        })}
        {absent}
      </p>
      {open && (
        <CardGroupSheet
          title={open.title}
          tally={tally}
          onPick={(picked) => void carousel.open(tallyToEntries(tally), picked.name)}
          onClose={() => setOpen(null)}
        />
      )}
      {carousel.preview}
    </>
  );
}

/** The one sentence why, or null where the combos can't back it. */
function saysWhy(
  estimation: BracketEstimation,
  combos: readonly PodCombo[] | undefined,
  couldBeHigher: boolean
): string | null {
  if (couldBeHigher && estimation.bracket > floorOf(estimation.hardFloors)) return null;
  const why = raisedBecause(estimation);
  return why && /combo/i.test(why) && combos?.length === 0 ? null : why;
}

/**
 * The head of the Power tab: the bracket once, what the list does and does not
 * run, and the two things an owner does with it. No score.
 */
export function PowerHeader({
  estimation,
  stated,
  statedBeforeUpdate,
  missesCombos,
  combosError,
  onRetryCombos,
  podCombos,
  deckCardsByName,
  onSetBracket,
  legalityNote,
  pending,
  voice,
  unfinished,
}: PowerHeaderProps): JSX.Element | null {
  const read = useMemo(
    () => estimation && readWide(estimation, deckCardsByName.values()),
    [estimation, deckCardsByName]
  );
  const shown = stated ?? estimation?.bracket ?? null;
  if (shown == null && !pending) return null;

  const estimate = estimation?.bracket ?? null;
  const floorOnly = !!missesCombos && estimate != null;
  const label = shown == null ? '' : formatBracketLabel(shown).replace(' · ', '\u00a0·\u00a0');
  // Combos only raise a bracket, and there is nothing above 5.
  const couldBeHigher = estimate != null && readsAsFloor(estimate, floorOnly);
  // A close call turns on the whole list, so it waits for the combos.
  const borderline = estimation && !floorOnly ? borderlineSentence(estimation) : null;
  // No rule is quoted that the combos beside it would deny, and "strength
  // alone did this" isn't known while a combo could be the reason.
  const because = estimation && saysWhy(estimation, podCombos, couldBeHigher);

  return (
    <section id="deck-power-bracket" className="power-head" aria-labelledby="power-head-title">
      {legalityNote && (
        <p className="power-head-illegal" role="note">
          {legalityNote}
        </p>
      )}
      {shown == null ? (
        <div className="power-head-loading" role="status" aria-live="polite">
          <h3 id="power-head-title" className="power-head-title">
            Estimating bracket…
          </h3>
          <span className="power-head-skel" aria-hidden="true" />
          <span className="power-head-skel is-short" aria-hidden="true" />
        </div>
      ) : (
        <h3 id="power-head-title" className="power-head-title">
          {couldBeHigher && stated == null ? 'At least ' : ''}
          {/* The dot is glued on both sides: too long for one line, the label
              breaks between words. */}
          <KeepTogether>{label}</KeepTogether>
        </h3>
      )}
      {stated != null && estimate != null && estimate !== stated && (
        <p className="power-head-line">
          {stated === 1 && estimate <= 2 && !floorOnly ? (
            'Set as a theme-first build.'
          ) : (
            <>
              {voice === 'owner' ? 'You set this.' : 'Its owner set this.'} The list plays{' '}
              {couldBeHigher ? 'at least ' : ''}
              <KeepTogether>{formatBracketLabel(estimate)}.</KeepTogether>
            </>
          )}
        </p>
      )}
      {stated != null && statedBeforeUpdate && (
        <p className="power-head-line">
          Set before the December 2026 update. Bracket{'\u00A0'}4 then is Bracket{'\u00A0'}5 now.
        </p>
      )}
      {read && (
        <PodFacts
          estimation={read}
          combos={floorOnly ? undefined : podCombos}
          unchecked={floorOnly}
          cardsByName={deckCardsByName}
        />
      )}
      {because && <p className="power-head-because">{because}</p>}
      {floorOnly &&
        (combosError ? (
          <LoadError tone="partial" message="Couldn't check combos." onRetry={onRetryCombos} />
        ) : (
          <p className="power-head-line" role="status">
            {(voice === 'owner' ? 'Still checking combos' : "The estimate didn't include combos") +
              (couldBeHigher ? ', so it may be higher.' : '.')}
          </p>
        ))}
      {borderline && <p className="power-head-line">{borderline}</p>}
      {unfinished && (
        <p className="power-head-line">
          {unfinished.have} of {unfinished.of} cards so far, so this can change.
        </p>
      )}
      {onSetBracket && (
        <div className="power-head-actions">
          {estimation && (
            <Button
              icon={<Share2 width={16} height={16} aria-hidden />}
              onClick={() =>
                void share(
                  bracketPodLine(
                    read!,
                    stated,
                    borderline ? bracketBorderline(estimation) : null,
                    floorOnly ? undefined : podCombos,
                    floorOnly
                  )
                )
              }
            >
              Share with your pod
            </Button>
          )}
          <SelectMenu
            ariaLabel="Change bracket"
            className="power-head-bracket-menu"
            value={stated == null ? '' : String(stated)}
            options={BRACKET_OPTIONS}
            onChange={(v) => onSetBracket(v === '' ? null : (Number(v) as Bracket))}
          />
        </div>
      )}
      {estimation && <BracketUpdateNotice />}
    </section>
  );
}
