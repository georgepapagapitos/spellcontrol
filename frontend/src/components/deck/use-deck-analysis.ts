import { useMemo } from 'react';
import type { DeckFormat, DeckFormatConfig, ScryfallCard } from '@/deck-builder/types';
import { analyzeDeck } from '@/lib/deck-analysis/deck-analysis';
import { useCastability } from './use-castability';
import { colorWord } from '@/lib/deck-analysis/castability';
import { buildManaData } from '@/lib/deck-analysis/build-mana-data';
import { sideboardLimit, type IllegalPair } from '@/lib/deck/deck-validation';
import { computeRoleCounts } from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import {
  countTaplands,
  countCounterspells,
  buildValidationChecklist,
  summarizeValidation,
} from '@/deck-builder/services/deckBuilder/validationChecklist';
import {
  deriveDeckIdentity,
  resolveAutoArchetype,
} from '@/deck-builder/services/deckBuilder/deckIdentity';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';
import { useCommanderProfile } from '@/lib/deck/use-commander-profile';
import { useProducedMana } from './use-produced-mana';
import { buildSynergyByName } from './deck-display-derive';
import type { DeckDisplayCard, DeckDisplayProps } from './deck-display-types';

interface Args {
  cards: DeckDisplayCard[];
  sideboardCount: number;
  commander: ScryfallCard | null;
  partnerCommander: ScryfallCard | null | undefined;
  format: DeckFormat;
  formatConfig: DeckFormatConfig;
  /** A visitor's view of a shared deck. */
  readOnly?: boolean;
  illegalCardNames: string[];
  illegalPair: IllegalPair | null;
  taggerReady: boolean;
  selectedThemes: DeckDisplayProps['selectedThemes'];
  archetypeOverride: DeckDisplayProps['archetypeOverride'];
  buildReport: DeckDisplayProps['buildReport'];
  roleCounts: DeckDisplayProps['roleCounts'];
  roleTargets: DeckDisplayProps['roleTargets'];
  rampSubtypeCounts: DeckDisplayProps['rampSubtypeCounts'];
  removalSubtypeCounts: DeckDisplayProps['removalSubtypeCounts'];
  boardwipeSubtypeCounts: DeckDisplayProps['boardwipeSubtypeCounts'];
  cardDrawSubtypeCounts: DeckDisplayProps['cardDrawSubtypeCounts'];
  /** The deck's bracket, for the land range. */
  bracket?: number | null;
}

/**
 * Everything the deck view derives from its card list: the flat card list,
 * the commander profile and deck identity, per-card synergy reasons, mana
 * data, the live role counts and the pass/fail health checklist.
 */
export function useDeckAnalysis({
  cards,
  sideboardCount,
  commander,
  partnerCommander,
  format,
  formatConfig,
  readOnly,
  illegalCardNames,
  illegalPair,
  taggerReady,
  selectedThemes,
  archetypeOverride,
  buildReport,
  roleCounts,
  roleTargets,
  rampSubtypeCounts,
  removalSubtypeCounts,
  boardwipeSubtypeCounts,
  cardDrawSubtypeCounts,
  bracket,
}: Args) {
  // Flat list for stats panels (commanders included, since color identity
  // and curve are commander-relevant too).
  const allCards = useMemo<ScryfallCard[]>(() => {
    const list: ScryfallCard[] = [];
    if (commander) list.push(commander);
    if (partnerCommander) list.push(partnerCommander);
    for (const dc of cards) list.push(dc.card);
    return list;
  }, [commander, partnerCommander, cards]);

  // The deck's own copies by name, so the bracket tiles show its art and
  // printing. Built here from the cards every caller already passes: the
  // shared deck page once left it out and its tiles came up blank.
  const deckCardsByName = useMemo(() => {
    const m = new Map<string, ScryfallCard>();
    for (const c of allCards) if (!m.has(c.name)) m.set(c.name, c);
    return m;
  }, [allCards]);

  // The deck's legal color identity = the commander(s)' combined identity.
  // Undefined when there's no commander, which skips the identity validation gate.
  const commanderIdentity = useMemo<string[] | undefined>(() => {
    if (!commander) return undefined;
    const set = new Set<string>();
    for (const c of [commander, partnerCommander]) {
      for (const k of c?.color_identity ?? []) set.add(k);
    }
    return [...set];
  }, [commander, partnerCommander]);

  // The commander's parsed ability profile — shared by the per-card synergy
  // reasons and the deck-identity strip.
  const commanderProfile = useCommanderProfile(commander, partnerCommander);

  // Live-computed deck identity (archetype + pacing + themes). On Auto the
  // archetype follows the deck's own engine when one clearly leads, the same
  // engine the Power tab and the playstyle radar read (`resolveAutoArchetype`
  // has the precedence), so the strip can't say Goodstuff while Power says
  // Voltron. The engine is pure oracle-text work over the list, so it is
  // ready on first paint with no flash from one label to another.
  const deckEngine = useMemo(() => analyzeDeckSynergy(allCards), [allCards]);
  const identity = useMemo(
    () =>
      commanderProfile
        ? deriveDeckIdentity({
            profile: commanderProfile,
            selectedThemes,
            cards: allCards,
            persistedArchetype: resolveAutoArchetype({
              override: archetypeOverride,
              build: buildReport,
              engine: deckEngine,
            }),
          })
        : null,
    [commanderProfile, selectedThemes, allCards, buildReport, archetypeOverride, deckEngine]
  );

  // "Why this card" synergy reasons, keyed by card name.
  const synergyByName = useMemo<Map<string, string[]>>(
    () => buildSynergyByName(commanderProfile, cards),
    [commanderProfile, cards]
  );

  // Mana curve / color demand+production / type breakdown / drill-downs — the
  // shared pure builder so this view and the deck-compare page agree exactly.
  // Deck rows store each card as the cache had it when the card was added, so a
  // deck built before #2011 carries no `produced_mana` at all and the analysis
  // falls back to oracle text — which never reads `{C}`. Backfill it first.
  const manaCards = useProducedMana(allCards);
  const manaData = useMemo(
    () => buildManaData(manaCards, commander, partnerCommander),
    [manaCards, commander, partnerCommander]
  );

  // One count per role for everything on this page that shows one: the role
  // chips, the Roles panel and the deck checks. Live from the mainboard, each
  // card under its one counted role (`countedRoleOf`), commander excluded, the
  // same count the generator, the analysis and the AI's check_bracket use. A
  // generated deck's stored `roleCounts` is a snapshot from generation time;
  // it only stands in until the tagger loads, then the live count takes over,
  // so an edit moves every number together.
  const liveRoles = useMemo(
    () => (taggerReady ? computeRoleCounts(cards.map((dc) => dc.card)) : null),
    [cards, taggerReady]
  );
  const shownRoles = liveRoles ?? {
    roleCounts,
    rampSubtypeCounts,
    removalSubtypeCounts,
    boardwipeSubtypeCounts,
    cardDrawSubtypeCounts,
  };

  // Pass/fail deck-health checklist for the Stats board — legality gates plus
  // the soft role/curve targets, derived from the live list + role analysis.
  // Lives here rather than in DeckAnalysisView so the Deck view can report the
  // same verdict upward (E223's tab badge) without a second, drifting
  // computation.
  const sideboardCap = sideboardLimit(formatConfig);

  // Lands, colors and tapped lands, read the way the Coach and Color panel do.
  const commandCount = (commander ? 1 : 0) + (partnerCommander ? 1 : 0);
  const [simCommanders, simLibrary] = useMemo(
    () => [manaCards.slice(0, commandCount), manaCards.slice(commandCount)],
    [manaCards, commandCount]
  );
  const castability = useCastability(simCommanders, simLibrary);
  const landsRole = useMemo(
    () =>
      formatConfig.hasCommander
        ? analyzeDeck(
            {
              format,
              commander,
              partnerCommander: partnerCommander ?? null,
              mainboard: cards.map((c, i) => ({ slotId: String(i), card: c.card })),
              bracket,
            },
            taggerReady
          ).roles.find((r) => r.key === 'lands')
        : undefined,
    [format, formatConfig, commander, partnerCommander, cards, bracket, taggerReady]
  );
  const taplands = useMemo(() => countTaplands(allCards), [allCards]);
  const validation = useMemo(
    () =>
      buildValidationChecklist({
        cards: allCards,
        commanderIdentity,
        roleCounts: shownRoles.roleCounts,
        roleTargets,
        // Said to the owner only: a visitor can't run the analysis.
        expectsRoleTargets: !!formatConfig.hasCommander && !!commander && !readOnly,
        drawTutors: shownRoles.cardDrawSubtypeCounts?.tutor,
        counterspells: countCounterspells(allCards),
        // The static format band (no curve read yet) isn't worth a check, and
        // without a bracket the owner and a visitor would read different ranges.
        lands:
          bracket && landsRole?.suggested != null
            ? { count: landsRole.effective ?? landsRole.count, range: landsRole.range }
            : undefined,
        castableAverage: castability?.average,
        starvedColors: castability?.starved.map(colorWord),
        castablePending: !!commander && !castability && manaData.averageCmc > 0,
        taplands: commander ? taplands : undefined,
        averageCmc: manaData.averageCmc,
        format: formatConfig,
        illegalCardNames,
        illegalPair,
        sideboard:
          sideboardCap === null ? undefined : { count: sideboardCount, limit: sideboardCap },
      }),
    [
      allCards,
      commanderIdentity,
      shownRoles.roleCounts,
      shownRoles.cardDrawSubtypeCounts,
      roleTargets,
      commander,
      landsRole,
      bracket,
      castability,
      taplands,
      readOnly,
      manaData.averageCmc,
      formatConfig,
      illegalCardNames,
      illegalPair,
      sideboardCap,
      sideboardCount,
    ]
  );
  const health = useMemo(() => summarizeValidation(validation), [validation]);

  return {
    allCards,
    deckCardsByName,
    identity,
    synergyByName,
    manaCards,
    manaData,
    liveRoles,
    shownRoles,
    validation,
    health,
    castability,
  };
}
