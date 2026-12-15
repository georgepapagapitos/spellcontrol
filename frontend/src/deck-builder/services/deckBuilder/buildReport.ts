import {
  Archetype,
  type ArchetypeProvenance,
  type BuildReport,
  type Customization,
  type DeckCategory,
  type GeneratedDeck,
  type ThemeResult,
} from '@/deck-builder/types';
import { BRACKET_SCHEME } from '@spellcontrol/deck-metrics';
import { buildSynergyFingerprint, topMatchedTags } from './synergyFingerprint';
import { getCardPrice, getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { isRoleExcess } from './deckAnalyzer';
import { countProtectionPieces } from './commanderDeckAnalysis';
import { ARCHETYPE_LABEL } from './strategyVocabulary';
import { describeThemeFidelity } from './themeFidelity';
import { AXES } from '@/deck-builder/services/synergy/axes';
import type { ArchetypeEvidence } from './roleTargets';
import { buildsFromOwnedCards, skipsOwnedCards } from './deckFilters';

const AXIS_LABEL = new Map(AXES.map((a) => [a.key, a.label]));

/** The owned-share gap note's reason, in two parts. The unowned cards the swap
 *  may not take (staples, combo pieces, protection, must-includes) stay in over
 *  the share. Each unowned card the user's price bar let take an owned card's
 *  slot is named, with its price (E571). */
function ownedGapReason(
  held: number | undefined,
  unowned: number,
  boughtOver: readonly { name: string; price: string | null; surplus: boolean }[],
  symbol: string
): string {
  const kind = 'staple, combo piece, protection piece or must-include';
  const parts: string[] = [];
  if (held && held >= unowned) {
    parts.push(
      `${unowned === 1 ? 'The one card' : 'Every card'} you don't own is a ${kind}, so ${unowned === 1 ? 'it was not' : 'none was'} swapped for one of yours.`
    );
  } else if (held) {
    parts.push(
      `${held} of the ${unowned} cards you don't own ${held === 1 ? 'is a' : 'are each a'} ${kind}, and stay${held === 1 ? 's' : ''} in over your share.`
    );
  }
  for (const { name, price, surplus } of boughtOver.slice(0, 3)) {
    const why = surplus ? 'the card you own was extra for its role' : 'it is much more played';
    parts.push(
      `${name} was added over a card you own because ${why}${price ? ` and it costs ${symbol}${price}` : ''}.`
    );
  }
  if (boughtOver.length > 3) parts.push(`${boughtOver.length - 3} more were added the same way.`);
  if (unowned - (held ?? 0) - boughtOver.length > 0 || parts.length === 0) {
    parts.push("The rest didn't fit your limits or a role cap.");
  }
  return parts.join(' ');
}

/** "12 payoffs", "1 payoff": an average rounded to a whole card. */
function plural(n: number, noun: string): string {
  const whole = Math.round(n);
  return `${whole} ${noun}${whole === 1 ? '' : 's'}`;
}

// Archetypes where a deck built with ZERO protection/free-interaction pieces
// is a real gap worth flagging — Voltron (one big threat that needs Lightning
// Greaves/Swiftfoot Boots/Heroic Intervention-class insurance) for v1. Not
// broadened beyond this without panel evidence (E87-new Slice A).
const PROTECTION_MOTIVATED_ARCHETYPES: Archetype[] = [Archetype.VOLTRON];

/**
 * Compose the report's archetype disclosure — the archetype AND which
 * precedence tier decided it (S3: single-sourcing the archetype label), so
 * the report never just asserts a value without saying where it came from.
 * When more than one theme was selected, appends the multi-theme caveat:
 * generation's role targets/land math only ever follow the FIRST selected
 * theme (see `inferArchetype` in roleTargets.ts) — later themes still shape
 * the card pool, but silently, so this makes that explicit.
 */
export function buildArchetypeNote(params: {
  archetype: Archetype;
  provenance: ArchetypeProvenance;
  isLowConfidence: boolean;
  firstThemeName?: string;
  multiThemeSelected: boolean;
  /** For `card-evidence`: the deciding engine in the commander's average deck. */
  evidence?: ArchetypeEvidence;
}): string {
  const label = ARCHETYPE_LABEL[params.archetype];
  let base: string;
  switch (params.provenance) {
    case 'user-theme':
      base = `Built as ${label}, from your ${params.firstThemeName ?? label} theme pick.`;
      break;
    case 'card-evidence': {
      const ev = params.evidence;
      base = ev
        ? `Built as ${label}, from this commander's decks. They average ${plural(ev.producers, `${AXIS_LABEL.get(ev.axis) ?? ev.axis} producer`)} and ${plural(ev.payoffs, 'payoff')}.`
        : `Built as ${label}, from this commander's decks.`;
      break;
    }
    case 'edhrec-dominant':
      base = `Built as ${label}, from EDHREC's top theme for this commander.`;
      break;
    case 'neutral':
      base = `Built as balanced ${label}. No one strategy leads this commander's decks.`;
      break;
    case 'oracle-text':
      base = params.isLowConfidence
        ? `Built as ${label}, from the commander's card text. EDHREC has no theme data.`
        : `Built as ${label}, from the commander's card text.`;
      break;
  }
  const multiClause = params.multiThemeSelected
    ? ` Role targets and land count follow ${params.firstThemeName}, the first theme you picked. Your other themes still shape the pool.`
    : '';
  return base + multiClause;
}

/**
 * Assemble the compact, persisted "build report" recording how a generated
 * deck measured up to its build intent — the "fill + flag" feature: we keep
 * building, but flag what we couldn't hit (target vs estimated bracket, which
 * EDHREC pool we fell back to, % owned, basics padded, role gaps).
 *
 * Pure and unit-testable: it reads only the (mostly optional) fields off the
 * in-memory GeneratedDeck plus the relevant customization knobs and a set of
 * owned card names. Nothing is fetched or mutated.
 */
export function assembleBuildReport(input: {
  generated: GeneratedDeck;
  customization: Customization;
  collectionNames: Set<string>;
  claimedConflicts?: number;
  /** Owned, identity-legal names the collection strategy left out: under
   *  "Available only" the ones whose every copy is committed elsewhere (the
   *  mirror of claimedConflicts), under "Skip my cards" every one. */
  committedExcluded?: number;
  /** The deck's selected themes, for the archetype-note's "your X theme
   *  pick" / multi-theme disclosure. Undefined for non-theme generators
   *  (e.g. oracle-role, art-theme) — the note still discloses the archetype
   *  itself, just without a theme name. */
  selectedThemes?: ThemeResult[];
}): BuildReport {
  const {
    generated,
    customization,
    collectionNames,
    claimedConflicts,
    committedExcluded,
    selectedThemes,
  } = input;

  // "Skip my cards" reads the collection only to leave it out, so the deck
  // was not built from it.
  const builtFromCollection = generated.builtFromCollection ?? buildsFromOwnedCards(customization);
  const collectionStrategy = customization.collectionStrategy;

  const report: BuildReport = {
    targetBracket: customization.targetBracket,
    // Bracket 2 is the baseline when no estimation ran — the estimator never
    // auto-assigns Exhibition (1). See the estimator's BASELINE_BRACKET.
    estimatedBracket: generated.bracketEstimation?.bracket ?? 2,
    dataSource: generated.dataSource ?? 'base',
    builtFromCollection,
    bracketScheme: BRACKET_SCHEME,
  };

  // Archetype disclosure (S3): the single source of truth for "what archetype
  // was this deck built as" — persisted alongside its provenance so the label
  // the deck page/report show can never disagree with what generation
  // actually used for role targets / auto land count / type floor.
  if (generated.detectedArchetype != null) {
    report.archetype = generated.detectedArchetype;
    report.archetypeProvenance = generated.archetypeProvenance;
    const selected = (selectedThemes ?? []).filter((t) => t.isSelected);
    report.archetypeNote = buildArchetypeNote({
      archetype: generated.detectedArchetype,
      provenance: generated.archetypeProvenance ?? 'oracle-text',
      isLowConfidence: generated.archetypeIsLowConfidence ?? false,
      firstThemeName: selected[0]?.name,
      multiThemeSelected: selected.length > 1,
      evidence: generated.archetypeEvidence,
    });
  }

  // Alternative generators: record how the deck was built for the report header.
  const mode = generated.generationMode ?? customization.generationMode ?? 'edhrec';
  if (mode !== 'edhrec') {
    report.generationMode = mode;
    report.generationModeDetail = generated.generationModeDetail;
    if (generated.generationRelaxedNote) report.generationNote = generated.generationRelaxedNote;
  }

  // Staples <-> Synergy dial disclosure — undefined at the 0.5 Balanced
  // default, and when the dial's seed note already says what it did.
  const brewLevel = customization.brewLevel ?? 0.5;
  if (!generated.dialSeedNote && brewLevel > 0.5) {
    report.brewDialNote = 'Leaned toward high-synergy cards over play rate.';
  } else if (!generated.dialSeedNote && brewLevel < 0.5) {
    report.brewDialNote = 'Leaned toward the most-played cards over synergy.';
  }

  // Archetype-aware land count auto-tune disclosure (undefined when the user
  // set land count explicitly, or the default 37 was already the right call).
  if (generated.targetMisses && generated.targetMisses.length > 0)
    report.targetMisses = generated.targetMisses;
  if (generated.commanderPreviewNote) report.commanderPreviewNote = generated.commanderPreviewNote;
  if (generated.landCountNote) report.landCountNote = generated.landCountNote;
  if (generated.poolExhaustionNote) report.poolExhaustionNote = generated.poolExhaustionNote;
  if (generated.thinPoolFillNote) report.thinPoolFillNote = generated.thinPoolFillNote;
  if (generated.unownedLeftOutNote) report.unownedLeftOutNote = generated.unownedLeftOutNote;
  if (generated.priceCapLeftOutNote) report.priceCapLeftOutNote = generated.priceCapLeftOutNote;
  if (generated.mustIncludeSkippedNote)
    report.mustIncludeSkippedNote = generated.mustIncludeSkippedNote;
  if (generated.mustIncludeOverrideNote)
    report.mustIncludeOverrideNote = generated.mustIncludeOverrideNote;
  if (generated.forcedPreviewNote) report.forcedPreviewNote = generated.forcedPreviewNote;
  if (generated.budgetNote) report.budgetNote = generated.budgetNote;
  if (generated.roleCapOverflowNote) report.roleCapOverflowNote = generated.roleCapOverflowNote;
  if (generated.priceSanityNote) report.priceSanityNote = generated.priceSanityNote;
  if (generated.printingPriceNote) report.printingPriceNote = generated.printingPriceNote;
  if (generated.bracketPriceDisclosureNote)
    report.bracketPriceDisclosureNote = generated.bracketPriceDisclosureNote;
  if (generated.gameChangerBracketConflictNote)
    report.gameChangerBracketConflictNote = generated.gameChangerBracketConflictNote;
  if (generated.wipeAsymmetryNote) report.wipeAsymmetryNote = generated.wipeAsymmetryNote;
  if (generated.qualifiedPayoffGateNote)
    report.qualifiedPayoffGateNote = generated.qualifiedPayoffGateNote;
  if (generated.comboAuditBracketBlockNote)
    report.comboAuditBracketBlockNote = generated.comboAuditBracketBlockNote;
  if (generated.landSqueezeTrimNote) report.landSqueezeTrimNote = generated.landSqueezeTrimNote;
  if (generated.bracketPoolFallbackNote)
    report.bracketPoolFallbackNote = generated.bracketPoolFallbackNote;
  if (generated.dialSeedNote) report.dialSeedNote = generated.dialSeedNote;
  if (generated.takeNote) report.takeNote = generated.takeNote;
  if (generated.themeFidelity)
    report.themeFidelityNote = describeThemeFidelity(generated.themeFidelity);
  if (generated.archetypeBlendNote) report.archetypeBlendNote = generated.archetypeBlendNote;
  if (generated.similarPoolNote) report.similarPoolNote = generated.similarPoolNote;
  if (generated.similarPoolNames && generated.similarPoolNames.length > 0)
    report.similarPoolNames = generated.similarPoolNames;
  // Load-bearing, not just disclosure: the analysis hook reads these back out
  // of the persisted report to exempt blended cards from the misfit pass. Drop
  // them here and the Coach starts recommending cuts of the injected cards.
  if (generated.archetypeBlendNames && generated.archetypeBlendNames.length > 0)
    report.archetypeBlendNames = generated.archetypeBlendNames;
  if (generated.integrityNotes && generated.integrityNotes.length > 0)
    report.integrityNotes = generated.integrityNotes;
  if (generated.comboUpsideNotes && generated.comboUpsideNotes.length > 0)
    report.comboUpsideNotes = generated.comboUpsideNotes;
  if (generated.comboCompletionNotes && generated.comboCompletionNotes.length > 0)
    report.comboCompletionNotes = generated.comboCompletionNotes;
  if (generated.roleDeficitNotes && generated.roleDeficitNotes.length > 0)
    report.roleDeficitNotes = generated.roleDeficitNotes;
  // A swap record's `added` card can itself be displaced by a LATER phase
  // (pick-time reshuffle, squeeze, trim) — the record stays (its cut half
  // really happened and stays explained), but claiming an add that isn't in
  // the final deck is a stale disclosure (E161 gate-found: krenko's
  // coherence-added Phyrexian Altar was displaced downstream while its
  // "swapped in" story survived verbatim). Truth source: the final
  // categories; annotate, never delete.
  const finalNames = new Set<string>();
  for (const cards of Object.values(generated.categories)) {
    for (const c of cards) {
      finalNames.add(c.name);
      if (c.name.includes(' // ')) finalNames.add(c.name.split(' // ')[0]);
    }
  }
  // A later phase can also put back a card an earlier repair cut: the whole-deck
  // search (E513: "Skrelv, Defector Mite -> Tainted Observer ... cut a synergy
  // engine piece" over a deck that had Skrelv back in it), a surplus conversion
  // or a fixup (E561: Krenko budget50's "Goblin Piledriver -> Rummaging Goblin"
  // beside a conversion that seated Piledriver again). The final deck is the
  // truth source, whoever put it back.
  const annotateDisplacedAdds = <T extends { cut: string; added: string; reason: string }>(
    repairs: T[]
  ): T[] =>
    repairs.map((r) => {
      let reason = r.reason;
      if (!finalNames.has(r.added)) reason += ` ${r.added} was cut later.`;
      if (finalNames.has(r.cut)) reason += ` ${r.cut} was put back later.`;
      return reason === r.reason ? r : { ...r, reason };
    });

  // Flagship seatings are add-claiming records too (E161 gate round 2: the
  // ramp backfill donated isshin's flagship-seated Relentless Assault for
  // Smothering Tithe, and the seat record still asserted the card held a
  // justified slot).
  if (generated.wholeDeckSearchSwaps && generated.wholeDeckSearchSwaps.length > 0)
    report.wholeDeckSearchSwaps = generated.wholeDeckSearchSwaps;
  if (generated.wholeDeckSearchNote) report.wholeDeckSearchNote = generated.wholeDeckSearchNote;
  if (generated.flagshipSeatings && generated.flagshipSeatings.length > 0)
    report.flagshipSeatings = annotateDisplacedAdds(generated.flagshipSeatings);

  // Strategy only meaningful when actually building from the collection.
  if (builtFromCollection) {
    report.collectionStrategy = collectionStrategy;

    // % of non-commander mainboard cards owned by the user.
    const mainboard = (Object.keys(generated.categories) as DeckCategory[]).flatMap(
      (cat) => generated.categories[cat]
    );
    if (mainboard.length > 0) {
      const owned = mainboard.filter((card) => collectionNames.has(card.name)).length;
      report.ownedPercentActual = Math.round((owned / mainboard.length) * 100);
    } else {
      report.ownedPercentActual = 0;
    }

    // Requested owned-% target only applies in partial mode.
    if (collectionStrategy === 'partial') {
      const target = customization.collectionOwnedPercent;
      report.ownedPercentTarget = target;

      // The partial quota is a share of NONLAND cards (lands have their own
      // partial-mode pass), so the delivered share is measured on the same
      // basis. E404: measured over the whole mainboard it read "15% (target
      // 25%)" for a deck at 21.5% of its nonland cards.
      const nonland = mainboard.filter(
        (card) => !getFrontFaceTypeLine(card).toLowerCase().includes('land')
      );
      if (nonland.length > 0) {
        const ownedCount = nonland.filter((card) => collectionNames.has(card.name)).length;
        const ownedTargetCount = Math.round((nonland.length * target) / 100);
        report.ownedPercentActual = Math.round((ownedCount / nonland.length) * 100);

        // Any shortfall is disclosed, with its reason. `eligible` counts every
        // owned nonland card that fits the deck's colors (EDHREC's pool plus
        // the rest of the collection), so a count under the target means the
        // collection itself ran out; otherwise the generator's own limits held
        // the rest back. E404: the old note fired only for the first case, so
        // Krenko at 25% shipped short with nothing said.
        const eligible = generated.partialOwnedEligibleCount;
        if (ownedCount < ownedTargetCount) {
          const used = `${ownedCount} ${ownedCount === 1 ? 'was' : 'were'} used`;
          report.ownedPercentGapNote =
            eligible != null && eligible < ownedTargetCount
              ? `You asked for ${target}% owned cards, but only ${eligible} of ` +
                `your cards fit this commander's colors. ${used}.`
              : `You asked for ${target}% owned cards and got ${report.ownedPercentActual}%. ` +
                ownedGapReason(
                  generated.partialOwnedHeldCount,
                  nonland.length - ownedCount,
                  // Only swaps the final deck still shows: a later pass can cut the
                  // add or put the owned card back (E1048).
                  (generated.fixupRepairs ?? []).flatMap((r) => {
                    const card = nonland.find((c) => c.name === r.added);
                    if (!card || finalNames.has(r.cut)) return [];
                    if (!collectionNames.has(r.cut) || collectionNames.has(r.added)) return [];
                    return [
                      {
                        name: r.added,
                        price: getCardPrice(card, customization.currency ?? 'USD'),
                        surplus: r.overOwned === 'surplus',
                      },
                    ];
                  }),
                  customization.currency === 'EUR' ? '€' : '$'
                );
        }
      }
    }
  }

  // Basic lands added as last-resort filler (collection + filter shortfall).
  const basicsPadded = (generated.collectionShortfall ?? 0) + (generated.filterShortfall ?? 0);
  if (basicsPadded > 0) {
    report.basicsPadded = basicsPadded;
  }

  // Cards pulled from outside the collection to complete an owned-only build.
  if (generated.collectionRelaxedCount && generated.collectionRelaxedCount > 0) {
    report.collectionRelaxed = generated.collectionRelaxedCount;
    report.collectionRelaxedNames = generated.collectionRelaxedNames;
  }

  // Owned cards substituted in for unowned staples ("Wanted X → used your Y").
  if (generated.collectionSubstitutions && generated.collectionSubstitutions.length > 0) {
    report.collectionSubstitutions = generated.collectionSubstitutions;
  }

  // Provenance for the deck's off-EDHREC cards — the ones the fallback fill added
  // because the EDHREC (or, in collection mode, owned∩EDHREC) pool ran short
  // (this is where the "0% inclusion" cards come from). For each we surface the
  // deck-synergy tags it shares with the rest of the deck, so the user can see
  // WHY it was picked (or that it was a pure slot-filler with no shared tags).
  // Needs the inclusion map to tell EDHREC-sourced cards from fills — that's
  // the only real dependency, so this fires for every build, not just
  // collection ones (S2): collectionSubstitutions/liftedByMap below are read
  // optionally and simply stay empty for a non-collection build.
  if (generated.cardInclusionMap) {
    const inclusionMap = generated.cardInclusionMap;
    const substituted = new Set((generated.collectionSubstitutions ?? []).map((s) => s.usedName));
    const nonLand = (Object.keys(generated.categories) as DeckCategory[])
      .filter((cat) => cat !== 'lands')
      .flatMap((cat) => generated.categories[cat]);
    const fingerprint = buildSynergyFingerprint(nonLand.map((c) => c.name));
    const liftedByMap = generated.liftedByMap;
    const synergyFills: Array<{ name: string; matchedTags: string[]; liftedBy?: string[] }> = [];
    for (const card of nonLand) {
      if (card.isMustInclude) continue; // a user-forced pick, not a fill
      if (card.isThemeSynergyCard) continue; // came from EDHREC's synergy lists
      if (substituted.has(card.name)) continue; // already shown as a substitution
      if ((inclusionMap[card.name] ?? 0) > 0) continue; // has an EDHREC signal
      synergyFills.push({
        name: card.name,
        matchedTags: topMatchedTags(card.name, fingerprint),
        liftedBy: liftedByMap?.[card.name.toLowerCase()],
      });
    }
    if (synergyFills.length > 0) report.synergyFills = synergyFills;
  }

  // Per-role "wanted N, got M" gaps where the deck fell short of target — and
  // the symmetric case, a role significantly crowding out the rest of the deck
  // (>1.5x target and >4 cards over; e.g. a ramp bucket at 24 vs an 11 target
  // eating the spell-density budget). Report only — nothing here auto-cuts.
  const roleTargets = generated.roleTargets;
  const roleExcesses: Array<{ role: string; have: number; want: number }> = [];
  if (roleTargets) {
    const roleCounts = generated.roleCounts ?? {};
    const roleGaps: Array<{ role: string; have: number; want: number }> = [];
    for (const [role, want] of Object.entries(roleTargets)) {
      const have = roleCounts[role] ?? 0;
      if (have < want) {
        roleGaps.push({ role, have, want });
      } else if (isRoleExcess(have, want)) {
        roleExcesses.push({ role, have, want });
      }
    }
    if (roleGaps.length > 0) {
      report.roleGaps = roleGaps;
    }
    if (roleExcesses.length > 0) {
      report.roleExcesses = roleExcesses;
    }
  }

  // buildRoleCapOverflowNote (deckGenerator.ts) always appends a "see
  // Overbuilt roles below" cross-reference — true only when roleExcesses
  // (Overbuilt roles) actually rendered. A role-surplus rebalance pass (E87)
  // can shrink every surplus below isRoleExcess's 1.3x threshold while still
  // tripping this pass's own (lower) over-cap bar, leaving roleExcesses empty
  // and the note pointing at a section that no longer exists. Strip the
  // dangling clause rather than change the threshold (out of scope).
  if (report.roleCapOverflowNote && roleExcesses.length === 0) {
    report.roleCapOverflowNote = report.roleCapOverflowNote.replace(
      / See Overbuilt roles for the total\.$/,
      ''
    );
  }

  // Protection/free-interaction piece count (E87-new Slice A) — always
  // rendered, including 0: the motivating gap is decks (esp. Voltron) that
  // silently generate none of these. Never role-tracked (parallel class, not
  // a RoleKey), so computed independently of roleTargets/roleCounts.
  const nonLandCards = (Object.keys(generated.categories) as DeckCategory[])
    .filter((cat) => cat !== 'lands')
    .flatMap((cat) => generated.categories[cat]);
  report.protectionCount = countProtectionPieces(nonLandCards);
  if (
    report.protectionCount === 0 &&
    generated.detectedArchetype != null &&
    PROTECTION_MOTIVATED_ARCHETYPES.includes(generated.detectedArchetype)
  ) {
    report.protectionZeroNote =
      'No protection for your one big threat. Voltron wants protection like Heroic Intervention or Swiftfoot Boots.';
  }

  // Coaching: cards that are owned but all copies are committed to other decks.
  if (claimedConflicts != null && claimedConflicts > 0) {
    report.claimedConflicts = claimedConflicts;
  }
  if (committedExcluded != null && committedExcluded > 0) {
    if (skipsOwnedCards(customization)) report.ownedExcluded = committedExcluded;
    else report.committedExcluded = committedExcluded;
  }

  // Manabase self-explanation: sources built vs castability-weighted targets.
  if (generated.manabase && generated.manabase.lines.length > 0) {
    report.manabase = generated.manabase;
  }

  // Generation-end coherence audit: cards the final deck may not support.
  if (generated.coherenceFindings && generated.coherenceFindings.length > 0) {
    report.coherenceFindings = generated.coherenceFindings;
  }

  // Coherence repairs: swaps the bounded repair pass applied (nothing moves silently).
  if (generated.coherenceRepairs && generated.coherenceRepairs.length > 0) {
    report.coherenceRepairs = annotateDisplacedAdds(generated.coherenceRepairs);
  }

  // Post-gen fixup repairs (E167): same "nothing moves silently" ethos —
  // critical role-gap / dead-curve-slot swaps get the same displaced-add
  // annotation as every other repair phase.
  if (generated.fixupRepairs && generated.fixupRepairs.length > 0) {
    report.fixupRepairs = annotateDisplacedAdds(generated.fixupRepairs);
  }

  // Budget-convergence swaps (E79): same "nothing moves silently" ethos.
  if (generated.budgetRepairs && generated.budgetRepairs.length > 0) {
    report.budgetRepairs = annotateDisplacedAdds(generated.budgetRepairs);
  }

  // Role-surplus → payoff conversions (E87): same "nothing moves silently" ethos.
  if (generated.surplusConversions && generated.surplusConversions.length > 0) {
    report.surplusConversions = annotateDisplacedAdds(generated.surplusConversions);
  }

  // "Hidden synergy" package picks — generation-time EDHREC lift suggestions.
  // Unconditional on builtFromCollection: unlike synergyFills these aren't
  // owned-build provenance, they're a suggestion regardless of build mode.
  if (generated.packagePicks && generated.packagePicks.length > 0) {
    report.packagePicks = generated.packagePicks;
    report.liftPicksNote = generated.liftPicksNote;
  }
  if (generated.buildAround) report.buildAround = generated.buildAround;

  // Per-card pick provenance (S2 — "why is this here"): start from what
  // generation itself recorded (EDHREC/theme/staple/wildcard/boost/combo-floor/
  // Scryfall-fill — see deckGenerator.ts), then let every swap phase's own
  // disclosure win for any card it added. A repair/converge/rebalance reason is
  // always more specific than whatever reason that name got before the swap —
  // and reusing these EXISTING {cut, added, reason} records (already rendered
  // in BuildReportPanel) means no new plumbing inside those phases.
  if (generated.cardProvenance) {
    const cardProvenance: Record<string, string> = { ...generated.cardProvenance };
    const repairSources = [
      report.coherenceRepairs,
      report.fixupRepairs,
      report.budgetRepairs,
      report.surplusConversions,
      report.flagshipSeatings,
    ];
    for (const repairs of repairSources) {
      for (const r of repairs ?? []) {
        // Only cards that actually SHIPPED get a provenance entry — a
        // repair's add that a later phase displaced must not leave an
        // orphaned "Swapped in" key (same gate-found stale-disclosure class
        // as annotateDisplacedAdds above; the annotated repair record is
        // where that story lives).
        if (!finalNames.has(r.added)) continue;
        cardProvenance[r.added] = `Swapped in: ${r.reason}`;
      }
    }
    report.cardProvenance = cardProvenance;
  }

  return report;
}
