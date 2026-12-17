import { Fragment, useMemo, useState, type JSX } from 'react';
import { reportBrackets } from '@/lib/deck/bracket-scheme';
import { describeTargetMiss } from '@/deck-builder/services/deckBuilder/targetMisses';
import './BuildReportPanel.css';
import { AlertOctagon, Check, InfinityIcon, Loader2, Plus } from 'lucide-react';
import { buildAroundLines } from './build-around-lines';
import type { BuildReport, DeckDataSource, GenerationMode } from '@/deck-builder/types';
import { COMBO_REVERT_KINDS } from '@/deck-builder/types/repairKind';
import type { ComboMatch, ComboSeedContext } from '@/types/combos';
import { ROLE_TITLES, type RoleKey } from '@/lib/deck-analysis/role-badges';
import { comboPayoffScore } from '@/lib/deck-analysis/combo-payoff';
import { VerdictBadge } from './VerdictBadge';
import { COHERENCE_FINDING_LABEL } from './coherence-finding-labels';
import { OwnershipBadge } from './OwnershipBadge';
import { useOwnedNames } from '@/lib/discover/use-owned-names';
import { isOwnedName } from '@/lib/discover/browse-lists';
import { ColorPip } from '@/components/shared/ManaSymbol';
import { THIN_SAMPLE_FLOOR } from '@/components/shared/ThinDataNote';
import { InfoTip } from '@/components/overlays/InfoTip';
import {
  EXHIBITION_BRACKET_NOTE,
  formatBracketLabel,
} from '@/lib/deck-analysis/format-bracket-label';
import { Button, IconButton } from '@/components/shared/Button';
import { KeepTogether, SeparatedList } from '@/components/shared/SeparatedList';

const COLOR_WORDS: Record<string, string> = {
  W: 'White',
  U: 'Blue',
  B: 'Black',
  R: 'Red',
  G: 'Green',
  C: 'Colorless',
};

/** Headline for how an alternative generator built the deck. */
function humanizeGenerationMode(mode: GenerationMode, detail?: string): string {
  switch (mode) {
    case 'oracle-role':
      return detail === 'permanents only'
        ? 'Built by card function, permanents only'
        : 'Built by card function';
    case 'art-theme': {
      const motif = (detail ?? '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      return motif ? `Art theme: every card depicts ${motif}` : 'Art theme';
    }
    case 'historical': {
      const year = detail?.match(/\d{4}/)?.[0];
      return year ? `Historical: cards printed through ${year}` : 'Historical';
    }
    default:
      return '';
  }
}

/**
 * Canonical label for a role-gap key. Prefers the shared ROLE_TITLES map
 * (e.g. cardDraw → "Card advantage"); for any unknown key, humanizes the
 * raw key by splitting camelCase and capitalizing instead of leaking it.
 */
function humanizeRole(role: string): string {
  const known = ROLE_TITLES[role as RoleKey];
  if (known) return known;
  const spaced = role.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** "ramp", "mana-rock" → "ramp, mana rock" for the synergy-fill rationale. */
function humanizeTags(tags: string[]): string {
  return tags.map((t) => t.replace(/-/g, ' ')).join(', ');
}

/** Synergy-fill rationale, one fact each: tag match, lift connectivity, or
 *  both. Matches the packagePicks "Lifted by X, Y" phrasing. */
function synergyFillReasons(f: { matchedTags: string[]; liftedBy?: string[] }): string[] {
  const tagsPart =
    f.matchedTags.length > 0 ? `Fits your deck's ${humanizeTags(f.matchedTags)}` : '';
  const liftPart = f.liftedBy && f.liftedBy.length > 0 ? `Lifted by ${f.liftedBy.join(', ')}` : '';
  const parts = [tagsPart, liftPart].filter(Boolean);
  return parts.length > 0 ? parts : ['Slot filler, no shared synergy with the deck'];
}

/** Which cards the deck was drawn from, in the player's terms. Null when it
 *  adds nothing: with no bracket asked for, "EDHREC's decks for this
 *  commander" is what the archetype line above already says. The old
 *  "(bracket list unavailable)" read as a failure on every default build. */
export function describeDataSource(source: DeckDataSource, bracketAsked: boolean): string | null {
  const noBracketList = bracketAsked ? ' EDHREC has no list for your bracket.' : '';
  switch (source) {
    case 'theme+bracket':
      return "Drawn from EDHREC's decks for this theme at your bracket.";
    case 'theme':
      return `Drawn from EDHREC's decks for this theme.${noBracketList}`;
    case 'base+bracket':
      return "Drawn from EDHREC's decks for this commander at your bracket.";
    case 'base':
      return bracketAsked ? `Drawn from EDHREC's decks for this commander.${noBracketList}` : null;
    case 'scryfall':
      return 'Drawn from Scryfall by card function.';
    case 'paupercommander':
      return 'Drawn from Pauper Commander–legal cards, chosen by function. EDHREC has no PDH data.';
    default:
      return null;
  }
}

export function BuildReportPanel({
  report,
  onFixGaps,
  onAddCard,
  deckCardNames,
  addingCardNames,
  oneAwayCombos,
  ownedOracleIds,
  comboSeedContext,
}: {
  report: BuildReport;
  /** Jump to the Coach "Fix gaps" lane to add cards for the under-target roles.
   *  Omitted (e.g. in the quick-glance sheet) → the gaps stay informational. */
  onFixGaps?: () => void;
  /** Add a synergyFills/packagePicks card straight from its row. Omitted (e.g.
   *  the quick-glance sheet) → rows stay read-only prose, same as onFixGaps. */
  onAddCard?: (cardName: string) => void;
  /** Lower-cased names currently in the deck — gates "+ Add" vs "In deck" per
   *  row (a synergyFill card may have since been removed by the user; a
   *  packagePick may have since been added by hand). */
  deckCardNames?: ReadonlySet<string>;
  /** Card names with an add in flight (exact case, mirrors the Coach/NBM
   *  `busyNames` convention) — shows the row's spinner state. */
  addingCardNames?: ReadonlySet<string>;
  /** Spellbook combos one card away from the generated deck (E78-P4). Computed
   *  live by the host from the same useDeckCombos result the Coach uses —
   *  never persisted, since it's point-in-time collection data. Omitted /
   *  empty (offline first-run, still loading, no matches) → section absent. */
  oneAwayCombos?: ComboMatch[];
  /** Oracle ids the user owns — flags one-away combos whose missing piece is
   *  already in the collection (those rank first: they're free to finish). */
  ownedOracleIds?: ReadonlySet<string>;
  /** Combo this build was seeded from (E215), when this is the one-shot
   *  post-generation sheet. Absent everywhere else (incl. the persistent
   *  Stats-tab panel, since the seed intent isn't persisted). Confirms the
   *  combo assembled — or, honestly, that a forced pick got skipped — using
   *  `mustIncludeSkippedNote` below, which the generator already computes for
   *  exactly this build's must-includes (the combo's pieces, and nothing
   *  else, since this flow is the only source of mustIncludeCards here). */
  comboSeedContext?: ComboSeedContext | null;
}): JSX.Element {
  const [justAdded, setJustAdded] = useState<Set<string>>(new Set());
  const ownedNames = useOwnedNames();

  const renderAddButton = (name: string) => {
    if (!onAddCard) return null;
    const lower = name.toLowerCase();
    if (addingCardNames?.has(name)) {
      return (
        <IconButton
          className="build-report-add is-adding"
          disabled
          label={`Adding ${name}`}
          icon={<Loader2 className="build-report-add-spinner" />}
        />
      );
    }
    const added = justAdded.has(lower);
    if (added || deckCardNames?.has(lower)) {
      return (
        <button
          type="button"
          className="build-report-add is-added"
          disabled
          aria-label={added ? `Added ${name}` : `${name} is already in the deck`}
        >
          <Check className="build-report-add-icon" aria-hidden="true" />
          {added ? 'Added' : 'In deck'}
        </button>
      );
    }
    return (
      <button
        type="button"
        className="build-report-add"
        onClick={() => {
          setJustAdded((prev) => new Set(prev).add(lower));
          onAddCard(name);
        }}
        aria-label={`Add ${name}`}
      >
        <Plus className="build-report-add-icon" aria-hidden="true" />
        Add
      </button>
    );
  };

  const {
    targetBracket,
    estimatedBracket,
    dataSource,
    builtFromCollection,
    collectionStrategy,
    ownedPercentActual,
    ownedPercentTarget,
    ownedPercentGapNote,
    basicsPadded,
    collectionRelaxed,
    collectionRelaxedNames,
    collectionSubstitutions,
    synergyFills,
    roleGaps,
    roleExcesses,
    claimedConflicts,
    committedExcluded,
    ownedExcluded,
    generationMode,
    generationModeDetail,
    generationNote,
    commanderPreviewNote,
    archetypeNote,
    targetMisses,
    landCountNote,
    poolExhaustionNote,
    thinPoolFillNote,
    unownedLeftOutNote,
    priceCapLeftOutNote,
    mustIncludeSkippedNote,
    mustIncludeOverrideNote,
    forcedPreviewNote,
    brewDialNote,
    landSqueezeTrimNote,
    bracketPoolFallbackNote,
    dialSeedNote,
    takeNote,
    themeFidelityNote,
    archetypeBlendNote,
    similarPoolNote,
    integrityNotes,
    budgetNote,
    roleCapOverflowNote,
    roleDeficitNotes,
    priceSanityNote,
    printingPriceNote,
    bracketPriceDisclosureNote,
    gameChangerBracketConflictNote,
    wipeAsymmetryNote,
    qualifiedPayoffGateNote,
    comboAuditBracketBlockNote,
    comboUpsideNotes,
    comboCompletionNotes,
    packagePicks,
    liftPicksNote,
    buildAround,
    manabase,
    coherenceFindings,
    coherenceRepairs,
    fixupRepairs,
    budgetRepairs,
    wholeDeckSearchSwaps,
    surplusConversions,
    flagshipSeatings,
    protectionCount,
    protectionZeroNote,
  } = reportBrackets(report); // both brackets in today's scheme (E1153)
  const sourceLine = describeDataSource(dataSource, targetBracket !== 'all');

  const isPartial = collectionStrategy === 'partial';
  // A combo the build left out is not a card the build may not support (E1131).
  const combosLeftOut = (coherenceFindings ?? []).filter((f) => f.kind === 'combo-left-out').length;
  const cardFindings = (coherenceFindings?.length ?? 0) - combosLeftOut;
  // E1145: a bracket swap and a combo piece whose combo broke are their own kinds
  // of change; a combo piece put back or kept is no swap for a better fit.
  const repairs = coherenceRepairs ?? [];
  const bracketSwaps = repairs.filter((r) => r.kind === 'bracket').length;
  const brokenComboPieces = repairs.filter((r) => r.kind && COMBO_REVERT_KINDS.has(r.kind)).length;
  const fitSwaps = repairs.length - bracketSwaps - brokenComboPieces;
  const subsSummary = [
    cardFindings > 0 && (
      <>
        <strong>{cardFindings}</strong> card{cardFindings === 1 ? '' : 's'} this build may not
        support
      </>
    ),
    combosLeftOut > 0 && (
      <>
        <strong>{combosLeftOut}</strong> combo{combosLeftOut === 1 ? '' : 's'} left out
      </>
    ),
    fitSwaps > 0 && (
      <>
        <strong>{fitSwaps}</strong> swapped for a better fit
      </>
    ),
    bracketSwaps > 0 && (
      <>
        <strong>{bracketSwaps}</strong> swapped to fit{' '}
        {typeof targetBracket === 'number' ? `Bracket ${targetBracket}` : 'the bracket'}
      </>
    ),
    brokenComboPieces > 0 && (
      <>
        <strong>{brokenComboPieces}</strong> combo piece{brokenComboPieces === 1 ? '' : 's'} whose
        combo broke
      </>
    ),
  ].filter(Boolean);

  // One-away Spellbook combos, owned-missing-piece first (they're the payoff:
  // "add X — you already own it"), then by payoff quality (E83 — a wincon
  // beats a value combo regardless of raw popularity), then by global
  // popularity as the final tie-break. Rows whose missing card can't be named
  // are dropped rather than rendered blank.
  const oneAwayRows = useMemo(() => {
    const rows = (oneAwayCombos ?? []).flatMap((match) => {
      const missingId = match.missingOracleIds[0];
      const missingName = missingId
        ? match.combo.cards.find((c) => c.oracleId === missingId)?.cardName
        : undefined;
      if (!missingId || !missingName) return [];
      return [{ match, missingName, owned: ownedOracleIds?.has(missingId) ?? false }];
    });
    rows.sort(
      (a, b) =>
        Number(b.owned) - Number(a.owned) ||
        comboPayoffScore(b.match.combo.produces) - comboPayoffScore(a.match.combo.produces) ||
        b.match.combo.popularity - a.match.combo.popularity
    );
    return rows;
  }, [oneAwayCombos, ownedOracleIds]);
  const oneAwayOwnedCount = oneAwayRows.filter((r) => r.owned).length;

  return (
    <div className="build-report">
      {comboSeedContext && (
        <p
          className={`build-report-combo-seed${mustIncludeSkippedNote ? ' is-partial' : ' is-assembled'}`}
        >
          {mustIncludeSkippedNote ? (
            <AlertOctagon
              className="build-report-combo-seed-icon"
              width={14}
              height={14}
              strokeWidth={1.8}
              aria-hidden
            />
          ) : (
            <InfinityIcon
              className="build-report-combo-seed-icon"
              width={14}
              height={14}
              strokeWidth={1.8}
              aria-hidden
            />
          )}
          <span>
            <strong>
              {mustIncludeSkippedNote
                ? "Didn't fully assemble the combo you built around"
                : 'The combo you built around is in this deck'}
            </strong>
            <br />
            {mustIncludeSkippedNote ??
              `${comboSeedContext.pieceNames.join(' + ')}, all in the deck.`}
          </span>
        </p>
      )}

      {/* E1006: every number the user asked for that the deck missed, ahead of
          every other flag. */}
      {targetMisses?.map((miss) => (
        <p key={miss.key} className="build-report-flag" data-target-miss={miss.key}>
          {describeTargetMiss(miss)}
        </p>
      ))}

      {integrityNotes?.map((note) => (
        <p key={note} className="build-report-flag">
          {note}
        </p>
      ))}

      {/* E530: a previewed commander builds, and the report says it isn't
          legal yet, beside the other flags a player must not miss. */}
      {commanderPreviewNote && <p className="build-report-flag">{commanderPreviewNote}</p>}

      {generationMode && generationMode !== 'edhrec' && (
        <p className="build-report-line build-report-method">
          <strong>{humanizeGenerationMode(generationMode, generationModeDetail)}</strong>
          {generationNote && <span className="build-report-method-note">{generationNote}</span>}
        </p>
      )}

      {targetBracket === 1 ? (
        <p className="build-report-line build-report-bracket">
          Aimed Bracket <strong>1 (Exhibition)</strong>, estimated{' '}
          <strong>{estimatedBracket}</strong>. {EXHIBITION_BRACKET_NOTE}
        </p>
      ) : targetBracket === 'all' ? (
        <p className="build-report-line build-report-bracket">
          Estimated <KeepTogether as="strong">{formatBracketLabel(estimatedBracket)}</KeepTogether>
        </p>
      ) : (
        <p className="build-report-line build-report-bracket">
          Aimed for Bracket <strong>{targetBracket}</strong>, estimated{' '}
          <KeepTogether as="strong">{formatBracketLabel(estimatedBracket)}</KeepTogether>
        </p>
      )}

      {archetypeNote && <p className="build-report-line build-report-source">{archetypeNote}</p>}

      {(!generationMode || generationMode === 'edhrec') && sourceLine && (
        <p className="build-report-line build-report-source">{sourceLine}</p>
      )}

      {takeNote && <p className="build-report-line build-report-source">{takeNote}</p>}
      {dialSeedNote && <p className="build-report-line build-report-source">{dialSeedNote}</p>}
      {themeFidelityNote && (
        <p className="build-report-line build-report-source">{themeFidelityNote}</p>
      )}
      {bracketPoolFallbackNote && (
        <p className="build-report-line build-report-source">{bracketPoolFallbackNote}</p>
      )}

      {/* E221: names the real data lineage — which theme page backfilled this
          deck, and the commander sample size that justified reaching for it. */}
      {archetypeBlendNote && (
        <p className="build-report-line build-report-source">{archetypeBlendNote}</p>
      )}
      {similarPoolNote && (
        <p className="build-report-line build-report-source">{similarPoolNote}</p>
      )}

      {landCountNote && <p className="build-report-line build-report-source">{landCountNote}</p>}

      {poolExhaustionNote && <p className="build-report-flag">{poolExhaustionNote}</p>}
      {thinPoolFillNote && <p className="build-report-flag">{thinPoolFillNote}</p>}
      {unownedLeftOutNote && (
        <p className="build-report-line build-report-source">{unownedLeftOutNote}</p>
      )}
      {priceCapLeftOutNote && (
        <p className="build-report-line build-report-source">{priceCapLeftOutNote}</p>
      )}

      {/* Combo builds already surface this note in the confirmation banner
          above — don't say it twice. */}
      {mustIncludeSkippedNote && !comboSeedContext && (
        <p className="build-report-flag">{mustIncludeSkippedNote}</p>
      )}

      {mustIncludeOverrideNote && <p className="build-report-flag">{mustIncludeOverrideNote}</p>}

      {forcedPreviewNote && <p className="build-report-flag">{forcedPreviewNote}</p>}

      {brewDialNote && <p className="build-report-line build-report-source">{brewDialNote}</p>}

      {landSqueezeTrimNote && (
        <p className="build-report-line build-report-source">{landSqueezeTrimNote}</p>
      )}

      {budgetNote && <p className="build-report-line build-report-source">{budgetNote}</p>}

      {roleCapOverflowNote && (
        <p className="build-report-line build-report-source">{roleCapOverflowNote}</p>
      )}

      {roleDeficitNotes?.map((note, i) => (
        <p key={`role-deficit-${i}`} className="build-report-line build-report-source">
          {note}
        </p>
      ))}

      <p className="build-report-line build-report-source">
        <strong>{protectionCount ?? 0}</strong> protection or free-interaction{' '}
        {(protectionCount ?? 0) === 1 ? 'card' : 'cards'}
      </p>

      {protectionZeroNote && (
        <p className="build-report-line build-report-source">{protectionZeroNote}</p>
      )}

      {surplusConversions && surplusConversions.length > 0 && (
        <details className="build-report-subs">
          <summary>
            <strong>{surplusConversions.length}</strong> card
            {surplusConversions.length === 1 ? '' : 's'} from an overfilled role swapped for a
            payoff
          </summary>
          <ul className="build-report-subs-list">
            {surplusConversions.map((r) => (
              <li key={`${r.cut}-${r.added}`} className="build-report-sub">
                <div className="build-report-sub-head">
                  <span className="build-report-sub-map">
                    <strong>{r.cut}</strong> &rarr; <strong>{r.added}</strong>
                  </span>
                </div>
                <span className="build-report-sub-reason">{r.reason}</span>
                <span className="build-report-lift-chips">
                  <VerdictBadge tone="success" label="Auto-fixed" />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {flagshipSeatings && flagshipSeatings.length > 0 && (
        <details className="build-report-subs">
          <summary>
            <strong>{flagshipSeatings.length}</strong> flagship theme card
            {flagshipSeatings.length === 1 ? '' : 's'} reserved a seat
          </summary>
          <ul className="build-report-subs-list">
            {flagshipSeatings.map((r) => (
              <li key={`${r.cut}-${r.added}`} className="build-report-sub">
                <div className="build-report-sub-head">
                  <span className="build-report-sub-map">
                    <strong>{r.cut}</strong> &rarr; <strong>{r.added}</strong>
                  </span>
                </div>
                <span className="build-report-sub-reason">{r.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {priceSanityNote && (
        <p className="build-report-line build-report-source">{priceSanityNote}</p>
      )}

      {printingPriceNote && (
        <p className="build-report-line build-report-source">{printingPriceNote}</p>
      )}

      {bracketPriceDisclosureNote && (
        <p className="build-report-line build-report-source">{bracketPriceDisclosureNote}</p>
      )}

      {gameChangerBracketConflictNote && (
        <p className="build-report-line build-report-source">{gameChangerBracketConflictNote}</p>
      )}

      {wipeAsymmetryNote && (
        <p className="build-report-line build-report-source">{wipeAsymmetryNote}</p>
      )}

      {qualifiedPayoffGateNote && (
        <p className="build-report-line build-report-source">{qualifiedPayoffGateNote}</p>
      )}

      {comboAuditBracketBlockNote && (
        <p className="build-report-line build-report-source">{comboAuditBracketBlockNote}</p>
      )}

      {comboUpsideNotes && comboUpsideNotes.length > 0 && (
        <details className="build-report-subs">
          <summary>
            <strong>{comboUpsideNotes.length}</strong> expensive combo piece
            {comboUpsideNotes.length === 1 ? '' : 's'} kept for upside: why
          </summary>
          <ul className="build-report-subs-list">
            {comboUpsideNotes.map((n) => (
              <li key={n.name} className="build-report-sub">
                <span className="build-report-sub-map">
                  <strong>{n.name}</strong> ({n.price})
                </span>
                <span className="build-report-sub-reason">
                  Kept for combo upside over {n.comparedName} ({n.comparedPrice}) — {n.ownedPieces}
                  -of-{n.totalPieces} toward {n.produces} (needs {n.missingCards.join(', ')})
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {comboCompletionNotes && comboCompletionNotes.length > 0 && (
        <details className="build-report-subs">
          <summary>
            Completes <strong>{comboCompletionNotes.length}</strong> combo
            {comboCompletionNotes.length === 1 ? '' : 's'} with cards already in the deck
          </summary>
          <ul className="build-report-subs-list">
            {comboCompletionNotes.map((note, i) => (
              <li key={`${note}-${i}`} className="build-report-sub">
                <span className="build-report-sub-reason">{note}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {builtFromCollection && typeof ownedPercentActual === 'number' && (
        <p className="build-report-line">
          <strong>{ownedPercentActual}%</strong>
          {isPartial ? ' of the nonland cards' : ''} from your collection
          {isPartial && typeof ownedPercentTarget === 'number' && (
            <span className="build-report-muted"> (target {ownedPercentTarget}%)</span>
          )}
        </p>
      )}

      {ownedPercentGapNote && <p className="build-report-flag">{ownedPercentGapNote}</p>}

      {typeof collectionRelaxed === 'number' && collectionRelaxed > 0 && (
        <p className="build-report-flag">
          Your collection ran short. Added <strong>{collectionRelaxed}</strong> card
          {collectionRelaxed === 1 ? '' : 's'} from outside it to complete the deck.
          {collectionRelaxedNames && collectionRelaxedNames.length > 0 && (
            <span className="build-report-muted"> ({collectionRelaxedNames.join(', ')})</span>
          )}
        </p>
      )}

      {collectionSubstitutions && collectionSubstitutions.length > 0 && (
        <details className="build-report-subs">
          <summary>
            Used <strong>{collectionSubstitutions.length}</strong> owned card
            {collectionSubstitutions.length === 1 ? '' : 's'} in place of staples you don't own
          </summary>
          <ul className="build-report-subs-list">
            {collectionSubstitutions.map((s) => (
              <li key={s.usedName} className="build-report-sub">
                <span className="build-report-sub-map">
                  Wanted <strong>{s.wantedName}</strong>
                </span>
                <span className="build-report-sub-reason">{s.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {synergyFills && synergyFills.length > 0 && (
        <details className="build-report-subs">
          <summary>
            <strong>{synergyFills.length}</strong> card
            {synergyFills.length === 1 ? '' : 's'} had no EDHREC data for this commander
          </summary>
          <ul className="build-report-subs-list">
            {synergyFills.map((f) => (
              <li key={f.name} className="build-report-sub">
                <div className="build-report-sub-head">
                  <span className="build-report-sub-map">
                    <strong>{f.name}</strong>
                  </span>
                  {renderAddButton(f.name)}
                </div>
                <span className="build-report-sub-reason">
                  <SeparatedList>{synergyFillReasons(f)}</SeparatedList>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {buildAround && buildAround.length > 0 && (
        <details className="build-report-subs" open>
          <summary>
            Built around <strong>{buildAround.length}</strong> card
            {buildAround.length === 1 ? '' : 's'} you named
          </summary>
          <ul className="build-report-subs-list">
            {buildAroundLines(buildAround).map((line, i) => (
              <li key={buildAround[i].seed} className="build-report-sub">
                <span className="build-report-sub-map">
                  <strong>{buildAround[i].seed}</strong>
                </span>
                <span className="build-report-sub-reason">{line}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {packagePicks && packagePicks.length > 0 && (
        <details className="build-report-subs">
          <summary>
            <strong>{packagePicks.length}</strong> pick{packagePicks.length === 1 ? '' : 's'} from
            outside EDHREC's list for this commander
          </summary>
          <ul className="build-report-subs-list">
            {packagePicks.map((p) => (
              <li key={p.name} className="build-report-sub">
                <div className="build-report-sub-head">
                  <span className="build-report-sub-map">
                    <strong>{p.name}</strong>
                  </span>
                  {renderAddButton(p.name)}
                </div>
                <span className="build-report-sub-reason">
                  {p.kind === 'bomb'
                    ? `Pairs hard with ${p.liftedBy[0]}`
                    : `Lifted by ${p.liftedBy.join(', ')}`}
                </span>
                <span className="build-report-lift-chips">
                  <VerdictBadge
                    tone={p.kind === 'bomb' ? 'info' : 'neutral'}
                    label={p.kind === 'bomb' ? 'Combo-style pairing' : 'Cluster pick'}
                  />
                  {p.lowSample && <VerdictBadge tone="warn" label="Low sample" />}
                  {/* Live, not the generation-time stamp: a build that skipped the
                      collection stamped every pick unowned. */}
                  <OwnershipBadge owned={isOwnedName(ownedNames, p.name)} showUnowned />
                </span>
              </li>
            ))}
          </ul>
          {/* E224: the "Low sample" chip above named a limit without stating
              it. One disclosure for the list, since the per-pick deck counts
              aren't carried this far — the floor is the useful number anyway. */}
          {packagePicks.some((p) => p.lowSample) && (
            <p className="thin-data-note">
              Picks marked "Low sample" come from fewer than {THIN_SAMPLE_FLOOR} decks pairing those
              cards.
            </p>
          )}
          {liftPicksNote && <p className="build-report-lift-note">{liftPicksNote}</p>}
        </details>
      )}

      {oneAwayRows.length > 0 && (
        <details className="build-report-subs">
          <summary>
            <strong>{oneAwayRows.length}</strong> combo{oneAwayRows.length === 1 ? ' is' : 's are'}{' '}
            one card away
            {oneAwayOwnedCount > 0 && (
              <>
                {', '}
                you own <strong>{oneAwayOwnedCount}</strong> missing piece
                {oneAwayOwnedCount === 1 ? '' : 's'}
              </>
            )}
          </summary>
          <ul className="build-report-subs-list">
            {oneAwayRows.map(({ match, missingName, owned }) => (
              <li key={match.combo.id} className="build-report-sub">
                <div className="build-report-sub-head">
                  <span className="build-report-sub-map">
                    <strong>{match.combo.cards.map((c) => c.cardName).join(' + ')}</strong>
                  </span>
                  {renderAddButton(missingName)}
                </div>
                <span className="build-report-sub-reason">
                  Missing: <strong>{missingName}</strong>
                  {match.combo.produces.length > 0 &&
                    ` · ${match.combo.produces.slice(0, 3).join(', ')}`}
                </span>
                <span className="build-report-lift-chips">
                  <OwnershipBadge owned={owned} showUnowned />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {((coherenceFindings && coherenceFindings.length > 0) ||
        (coherenceRepairs && coherenceRepairs.length > 0)) && (
        <details className="build-report-subs">
          <summary>
            {subsSummary.map((part, i) => (
              <Fragment key={i}>
                {i > 0 && ' · '}
                {part}
              </Fragment>
            ))}
          </summary>
          <ul className="build-report-subs-list">
            {(coherenceRepairs ?? []).map((r) => (
              <li key={`${r.cut}-${r.added}`} className="build-report-sub">
                <div className="build-report-sub-head">
                  <span className="build-report-sub-map">
                    <strong>{r.cut}</strong> &rarr; <strong>{r.added}</strong>
                  </span>
                </div>
                <span className="build-report-sub-reason">{r.reason}</span>
                <span className="build-report-lift-chips">
                  {r.kind === 'comboResidual' ? (
                    <VerdictBadge tone="warn" label="Kept" />
                  ) : (
                    <VerdictBadge tone="success" label="Auto-fixed" />
                  )}
                </span>
              </li>
            ))}
            {(coherenceFindings ?? []).map((f, i) => (
              <li key={f.card ?? `deck-note-${i}`} className="build-report-sub">
                {f.card && (
                  <div className="build-report-sub-head">
                    <span className="build-report-sub-map">
                      <strong>{f.card}</strong>
                    </span>
                  </div>
                )}
                <span className="build-report-sub-reason">{f.message}</span>
                <span className="build-report-lift-chips">
                  <VerdictBadge
                    tone={f.severity === 'warn' ? 'warn' : 'info'}
                    label={COHERENCE_FINDING_LABEL[f.kind] ?? 'Engine note'}
                  />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {fixupRepairs && fixupRepairs.length > 0 && (
        <details className="build-report-subs">
          <summary>
            <strong>{fixupRepairs.length}</strong> fixup swap
            {fixupRepairs.length === 1 ? '' : 's'} auto-applied to close a critical gap
          </summary>
          <ul className="build-report-subs-list">
            {fixupRepairs.map((r) => (
              <li key={`${r.cut}-${r.added}`} className="build-report-sub">
                <div className="build-report-sub-head">
                  <span className="build-report-sub-map">
                    <strong>{r.cut}</strong> &rarr; <strong>{r.added}</strong>
                  </span>
                </div>
                <span className="build-report-sub-reason">{r.reason}</span>
                <span className="build-report-lift-chips">
                  <VerdictBadge tone="success" label="Auto-fixed" />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {budgetRepairs && budgetRepairs.length > 0 && (
        <details className="build-report-subs">
          <summary>
            <strong>{budgetRepairs.length}</strong> budget swap
            {budgetRepairs.length === 1 ? '' : 's'} auto-applied to fit your budget
          </summary>
          <ul className="build-report-subs-list">
            {budgetRepairs.map((r) => (
              <li key={`${r.cut}-${r.added}`} className="build-report-sub">
                <div className="build-report-sub-head">
                  <span className="build-report-sub-map">
                    <strong>{r.cut}</strong> &rarr; <strong>{r.added}</strong>
                  </span>
                </div>
                <span className="build-report-sub-reason">{r.reason}</span>
                <span className="build-report-lift-chips">
                  <VerdictBadge tone="success" label="Auto-fixed" />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {wholeDeckSearchSwaps && wholeDeckSearchSwaps.length > 0 && (
        <details className="build-report-subs">
          <summary>
            <strong>{wholeDeckSearchSwaps.length}</strong> swap
            {wholeDeckSearchSwaps.length === 1 ? '' : 's'} after checking the whole deck
          </summary>
          <ul className="build-report-subs-list">
            {wholeDeckSearchSwaps.map((r) => (
              <li key={`${r.cut}-${r.added}`} className="build-report-sub">
                <div className="build-report-sub-head">
                  <span className="build-report-sub-map">
                    <strong>{r.cut}</strong> &rarr; <strong>{r.added}</strong>
                  </span>
                </div>
                <span className="build-report-sub-reason">{r.reason}</span>
                <span className="build-report-lift-chips">
                  <VerdictBadge
                    tone="info"
                    label={r.discovery !== undefined ? 'Discovery pick' : 'Whole-deck check'}
                  />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {typeof basicsPadded === 'number' && basicsPadded > 0 && (
        <p className="build-report-line">
          padded <strong>{basicsPadded}</strong> basic
          {basicsPadded === 1 ? '' : 's'}
        </p>
      )}

      {claimedConflicts != null && claimedConflicts > 0 && (
        <p className="build-report-conflict-note">
          {claimedConflicts} card{claimedConflicts === 1 ? ' you own is' : 's you own are'}{' '}
          committed to other decks. Open &ldquo;Review shared cards&rdquo; to pull a copy or swap in
          a free one.
          {builtFromCollection && collectionStrategy !== 'available' && (
            <> Set collection mode to &ldquo;Available only&rdquo; to skip them next time.</>
          )}
        </p>
      )}

      {committedExcluded != null && committedExcluded > 0 && collectionStrategy === 'available' && (
        <p className="build-report-conflict-note">
          Skipped <strong>{committedExcluded}</strong> card
          {committedExcluded === 1 ? '' : 's'} in these colors, all committed to other decks. Switch
          collection mode to &ldquo;Only my cards&rdquo; to include them.
        </p>
      )}

      {ownedExcluded != null && ownedExcluded > 0 && (
        <p className="build-report-line">
          Left out <strong>{ownedExcluded}</strong> card{ownedExcluded === 1 ? '' : 's'} you own in
          these colors. Basics and must-includes still go in.
        </p>
      )}

      {manabase && manabase.lines.length > 0 && (
        <div className="build-report-mana">
          <span className="build-report-gaps-label">
            Mana sources vs target
            <InfoTip
              label="mana sources"
              text="Counts every source of that color: lands, rocks and dorks."
            />
          </span>
          <ul className="build-report-gaps-list">
            {manabase.lines.map((l) => (
              <li
                key={l.color}
                className={`build-report-gap build-report-mana-line${l.short ? ' is-short' : ''}`}
                aria-label={`${COLOR_WORDS[l.color] ?? l.color}: ${l.sources} sources, target ${l.target}${l.short ? ', short' : ''}`}
              >
                <ColorPip color={l.color} />
                <span className="build-report-gap-count">
                  {l.sources}
                  <span className="build-report-gap-target"> / {l.target}</span>
                </span>
              </li>
            ))}
          </ul>
          {manabase.note && <p className="build-report-mana-note">{manabase.note}</p>}
        </div>
      )}

      {roleGaps && roleGaps.length > 0 && (
        <div className="build-report-gaps">
          <span className="build-report-gaps-label">Role gaps</span>
          <ul className="build-report-gaps-list">
            {roleGaps.map((g) => (
              <li key={g.role} className="build-report-gap">
                <span className="build-report-gap-label">{humanizeRole(g.role)}</span>
                <span
                  className="build-report-gap-count"
                  aria-label={`${g.have} of ${g.want}`}
                  role="group"
                >
                  {g.have}
                  <span className="build-report-gap-target">
                    {' / '}
                    {g.want}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {onFixGaps && (
            <Button variant="link" onClick={onFixGaps} className="build-report-gaps-cta">
              See cards to add &rarr;
            </Button>
          )}
        </div>
      )}

      {roleExcesses && roleExcesses.length > 0 && (
        <div className="build-report-gaps">
          <span className="build-report-gaps-label">Overbuilt roles</span>
          <ul className="build-report-gaps-list">
            {roleExcesses.map((g) => (
              <li key={g.role} className="build-report-gap">
                <span className="build-report-gap-label">{humanizeRole(g.role)}</span>
                <span
                  className="build-report-gap-count"
                  aria-label={`${g.have} of ${g.want}`}
                  role="group"
                >
                  {g.have}
                  <span className="build-report-gap-target">
                    {' / '}
                    {g.want}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
