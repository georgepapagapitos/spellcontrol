import { useState, useEffect, useMemo, Suspense, type JSX } from 'react';
import { retryableLazy } from '@/lib/util/retryable-lazy';
import { ArrowRight } from 'lucide-react';
import './DeckIdentityCard.css';
import type { ScryfallCard } from '@/deck-builder/types';
import { buildCommanderKey } from '@/lib/deck/commander-key';
import { getCommanderStats } from '@/lib/discover/aggregates-client';
import { CommanderPopularityStat } from './CommanderPopularityStat';
import { DeckFacts } from './DeckFacts';
import type {
  CheckStatus,
  ValidationResult,
} from '@/deck-builder/services/deckBuilder/validationChecklist';
import type { LaneId } from '@/lib/coach/deck-change';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { type SelectOption } from '@/lib/util/select-option';
import { Button } from '@/components/shared/Button';
import { Surface } from '@/components/shared/Surface';
import type { Archetype } from '@/deck-builder/types';
import { ARCHETYPE_LABEL } from '@/deck-builder/services/deckBuilder/strategyVocabulary';
import {
  engineSentence,
  type DeckIdentity,
} from '@/deck-builder/services/deckBuilder/deckIdentity';
import type { WinConCategory } from '@/deck-builder/services/winConditions/types';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';
import { creatureTypePlurals, parseCard } from '@/deck-builder/services/synergy/text';
import { getFrontFaceTypeLine } from '@/deck-builder/services/scryfall/client';
import { gluePhrases } from '@/lib/util/glue-phrases';

// The radar is its own chunk; the band mounts it straight away (it is the
// section's lead visual, no longer behind an expander) and holds its height
// while the chunk loads so nothing below it jumps.
const PlaystyleRadar = retryableLazy(() =>
  import('./PlaystyleRadar').then((m) => ({ default: m.PlaystyleRadar }))
);

// ── Types ──────────────────────────────────────────────────────────────────

export interface DeckIdentityCardProps {
  commander: ScryfallCard | null;
  partnerCommander?: ScryfallCard | null;
  format: string;
  /** 'pending' while the first analysis hasn't landed: the popularity stat waits. */
  analysisState: 'pending' | 'ready' | 'error';
  /** The deck's main win path, which a named engine has to agree with. */
  winCategory?: WinConCategory;
  validation: ValidationResult;
  /**
   * EDHREC's own sample size for this commander (its `numDecks`) — already
   * fetched by the analysis hook for other purposes;
   * threaded here rather than re-fetched. Feeds CommanderPopularityStat.
   * `null`/`undefined` reads as "unknown" (not "0 decks"), same as `0`.
   */
  edhrecNumDecks?: number | null;
  /** The live-computed deck identity from deriveDeckIdentity(). null for non-commander decks. */
  identity: DeckIdentity | null;
  /** User-pinned archetype; null/absent = auto. Already folded into `identity` upstream. */
  archetypeOverride?: Archetype | null;
  /** Set/clear the manual archetype override. When absent the label is read-only. */
  onSetArchetypeOverride?: (archetype: Archetype | null) => void;
  /** Deep-link handler for a failing check → the Coach lane that fixes it. */
  onNavigate?: (lane: LaneId) => void;
  /**
   * The deck's cards (commander included) — the radar and the engine
   * sentence both read them, so their numbers match.
   */
  cards?: ScryfallCard[];
}

// ── Constants ──────────────────────────────────────────────────────────────

/** Glyph per check status — never color alone (§ Glyph literacy). */
const STATUS_GLYPH: Record<CheckStatus, string> = { pass: '✓', fail: '✗', pending: '…' };

/** A failing check → the Coach lane that can fix it. */
const CHECK_TO_LANE: Record<string, LaneId> = { colors: 'lands' };

// ── Helpers ───────────────────────────────────────────────────────────────

/** Win paths that are also a plain name for how a deck plays. */
const PATH_NAMES: Partial<Record<WinConCategory | 'none', string>> = {
  voltron: 'Voltron',
  mill: 'Mill',
};

/** Fewest creatures of one type before the type speaks for the deck. */
const TRIBE_MIN = 12;

/** A commander that asks for Humans ("Humans you control"), not one that only
 *  meets them ("Whenever a Human deals damage to you", "non-Human"). */
const WANTS_HUMANS =
  /(?<!non-)\bhumans?\b[^.]*\byou control\b|\byou control\b[^.]*(?<!non-)\bhumans?\b|(?<!non-)\bhuman (?:creature )?spells?\b/i;

/** Human is on a great many creatures by accident: name it only when the
 *  commander or the deck's payoffs ask for it. */
function asksForHumans(
  commanders: readonly ScryfallCard[],
  library: readonly ScryfallCard[]
): boolean {
  if (commanders.some((c) => WANTS_HUMANS.test(parseCard(c).oracle))) return true;
  const typal = analyzeDeckSynergy([...library]).axes.find((a) => a.axis === 'tribal');
  return !!typal?.payoffs.some((p) => /\bHumans?\b/.test(p.reason));
}

/** The creature type most of the creatures share, plural ("Vampires"). */
function sharedCreatureType(
  commanders: readonly ScryfallCard[],
  cards: readonly ScryfallCard[]
): string | null {
  const counts = new Map<string, number>();
  let creatures = 0;
  for (const card of cards) {
    const [types, subtypes] = getFrontFaceTypeLine(card).split('—');
    if (!/\bCreature\b/.test(types)) continue;
    creatures++;
    for (const t of subtypes?.trim().split(/\s+/) ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const top = [...counts].sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] < TRIBE_MIN || top[1] * 2 <= creatures) return null;
  if (top[0] === 'Human' && !asksForHumans(commanders, cards)) return null;
  // The type line's own capitals: the plural tables are keyed "Elf", "Eldrazi".
  return creatureTypePlurals(top[0])[0];
}

// ── Main component ─────────────────────────────────────────────────────────

/**
 * The glance band that leads the deck stats: what the deck plays as (the
 * playstyle radar beside the archetype, with one sentence on its engine),
 * then every deck check with its figure. The roll-up words live elsewhere (the
 * strip's "All clear"); the deck is not graded (§ Deck view: one fact, one
 * place).
 */
export function DeckIdentityCard({
  commander,
  partnerCommander,
  format,
  analysisState,
  winCategory,
  validation,
  edhrecNumDecks: edhrecNumDecksProp,
  identity: detected,
  archetypeOverride,
  onSetArchetypeOverride,
  onNavigate,
  cards = [],
}: DeckIdentityCardProps): JSX.Element {
  // Commander-popularity stat (social W4): SpellControl's own threshold-gated
  // platform count, blended with EDHREC's numDecks (threaded in via the
  // edhrecNumDecks prop — see below — rather than re-fetched here). Skipped
  // entirely for a no-commander deck or PDH (no EDHREC data there either).
  const commanderKey =
    commander && format !== 'paupercommander'
      ? buildCommanderKey(commander.oracle_id, partnerCommander?.oracle_id)
      : null;
  // Result keyed by the commanderKey it was resolved for — comparing keys at
  // render time (below) derives both "loading" and "stale from a since-changed
  // commander" for free, with no separate loading flag and no synchronous
  // setState anywhere in the effect body (react-hooks/set-state-in-effect):
  // the only setState call happens after the `await`, in the async continuation.
  const [resolved, setResolved] = useState<{ key: string; ownCount: number | null } | null>(null);
  useEffect(() => {
    if (!commanderKey) return;
    let cancelled = false;
    void (async () => {
      const stats = await getCommanderStats(commanderKey);
      if (cancelled) return;
      setResolved({ key: commanderKey, ownCount: stats?.deckCount ?? null });
    })();
    return () => {
      cancelled = true;
    };
  }, [commanderKey]);
  const effectiveOwnCount =
    commanderKey && resolved?.key === commanderKey ? resolved.ownCount : null;
  const effectiveStatsLoading = !!commanderKey && resolved?.key !== commanderKey;
  // Absent while analysis is pending (or never computed) reads as 0, which
  // with the loading gate below never renders a premature/wrong number.
  const edhrecNumDecks = edhrecNumDecksProp ?? 0;

  // The engine is read off the 99, as the analysis behind the Power tab reads it.
  const inCommandZone = (commander ? 1 : 0) + (partnerCommander ? 1 : 0);
  const named = !!detected?.archetypeLabel;
  const lead = useMemo(() => {
    const library = cards.slice(inCommandZone);
    const spells = library.filter((c) => !getFrontFaceTypeLine(c).toLowerCase().includes('land'));
    // A named archetype is read without the win path, so the sentence is too:
    // the two lines name one engine.
    return engineSentence(
      analyzeDeckSynergy(library),
      spells,
      // Voltron keeps it: the path is what counts the commander as a payoff.
      named && winCategory !== 'voltron' ? undefined : winCategory,
      cards.slice(0, inCommandZone)
    );
  }, [cards, inCommandZone, winCategory, named]);

  // Archetype picker: "Auto" plus the full archetype vocabulary, alphabetized.
  // The headline states the archetype; the closed trigger says whose call it
  // is, so it reads as an edit chip rather than a second copy of the name.
  const triggerLabel = archetypeOverride ? 'Your pick' : 'Auto';
  const archetypeOptions: SelectOption<string>[] = [
    { value: '', label: 'Auto', triggerLabel },
    ...Object.entries(ARCHETYPE_LABEL)
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([value, label]) => ({ value, label, triggerLabel })),
  ];

  // A deck that is only its commander plays as nothing yet.
  const commandZone = (commander ? 1 : 0) + (partnerCommander ? 1 : 0);
  const identity = commandZone > 0 && cards.length === commandZone ? null : detected;
  // What it plays as, only where something certain can be said: the archetype
  // the cards support, a creature type most creatures share, or the path the
  // win panel names (when no other engine is named beside it).
  const playsAs = identity
    ? (identity.archetypeLabel ??
      sharedCreatureType(cards.slice(0, commandZone), cards.slice(commandZone)) ??
      (lead ? null : (PATH_NAMES[winCategory ?? 'none'] ?? null)))
    : null;

  return (
    <Surface
      as="section"
      variant="framed"
      className="deck-identity-card"
      aria-label="Deck identity"
    >
      <div className="deck-identity-card-glance">
        {/* ── What it plays as ── */}
        <div className="deck-identity-card-plays">
          {playsAs && <span className="deck-identity-card-eyebrow">Plays as</span>}
          <div className="deck-identity-card-archetype-row">
            {playsAs && <h4 className="deck-identity-card-archetype">{playsAs}</h4>}
            {identity && <span className="deck-identity-card-pacing">{identity.pacingShort}</span>}
            {identity && onSetArchetypeOverride && (
              <SelectMenu
                ariaLabel="Change deck archetype"
                className="deck-identity-card-archetype-menu"
                value={archetypeOverride ?? ''}
                options={archetypeOptions}
                onChange={(v) => onSetArchetypeOverride(v === '' ? null : (v as Archetype))}
              />
            )}
          </div>
          {lead && <p className="deck-identity-card-lead">{gluePhrases(lead)}</p>}
          <CommanderPopularityStat
            edhrecNumDecks={edhrecNumDecks}
            ownCount={effectiveOwnCount}
            loading={analysisState !== 'ready' || effectiveStatsLoading}
            variant="card"
          />
        </div>

        {/* ── The radar: the section's lead visual ── */}
        <div className="deck-identity-card-radar">
          <Suspense fallback={<div className="deck-identity-card-radar-loading" />}>
            <PlaystyleRadar cards={cards} />
          </Suspense>
        </div>

        {/* ── The working behind the verdicts ── */}
        <div className="deck-identity-card-verdicts">
          <div className="deck-identity-card-block">
            <div className="deck-identity-card-block-head">
              <span className="deck-identity-card-eyebrow">Deck checks</span>
            </div>
            <ul className="deck-identity-card-checks" aria-label="Deck checks">
              {validation.checks.map((check) => {
                const lane = check.status !== 'pass' ? CHECK_TO_LANE[check.id] : undefined;
                return (
                  <li key={check.id} className={`deck-identity-card-check is-${check.status}`}>
                    <span className="deck-identity-card-check-glyph" aria-hidden="true">
                      {STATUS_GLYPH[check.status]}
                    </span>
                    <span className="deck-identity-card-check-label">{check.label}</span>
                    <span className="deck-identity-card-check-detail">{check.detail}</span>
                    {lane && onNavigate && (
                      <Button
                        variant="link"
                        onClick={() => onNavigate(lane)}
                        aria-label={`${check.label} ${check.detail}, fix in Coach`}
                        iconEnd={<ArrowRight width={12} height={12} />}
                      >
                        Fix in Coach
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
          {/* The owner's page is the one that can change the archetype. */}
          <DeckFacts
            cards={cards}
            commandCount={inCommandZone}
            format={format}
            owner={!!onSetArchetypeOverride}
          />
        </div>
      </div>
    </Surface>
  );
}
