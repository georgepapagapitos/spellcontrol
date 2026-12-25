/**
 * The bracket side of the upgrade plan (E458), built once per deck state and
 * injected into `planUpgrades`: which cards raise the bracket, which are Game
 * Changers, and the Estimate with a plan applied.
 */
import { HARDCODED_GAME_CHANGERS } from '@spellcontrol/deck-metrics';
import {
  estimateBracket,
  isExtraTurnFloor,
  isFastMana,
  isMassLandDenialFloor,
  isStaxPiece,
  isTutor,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';
import { isPowerSignal } from '@/deck-builder/services/deckBuilder/bracketFit';
import { createLandWorth } from '@/deck-builder/services/deckBuilder/landUpgrades';
import { getCardRole } from '@/deck-builder/services/tagger/client';
import { getCachedCard } from '@/deck-builder/services/scryfall/client';
import { comboMatchesToDetected } from '@/deck-builder/services/deckBuilder/commanderDeckAnalysis';
import type { ScryfallCard } from '@/deck-builder/types';
import type { WinConditionAnalysis } from '@/deck-builder/services/winConditions/types';
import type { ComboMatch, ComboMatchResponse } from '@/types/combos';
import type { Change } from './deck-change';
import { createCoachProtections } from './coach-protections';
import { analyzeDeckSynergy } from '@/deck-builder/services/synergy/deckSynergy';
import { isBasicFetcher, isBasicName } from './upgrade-plan';

export interface UpgradePlanToolsInput {
  /** The mainboard, commanders excluded. */
  deckCards: ScryfallCard[];
  /** Locked and must-include cards (`keptFromCuts`): never cut. */
  kept?: ReadonlySet<string>;
  commanderNames: string[];
  combos: { inDeck: ComboMatch[]; oneAway: ComboMatch[] } | null | undefined;
  roleCounts: Record<string, number>;
  /** The deck's persisted Estimate: the number the Power tab shows. */
  estimate: number;
  /** The owner's stated bracket, when set. */
  stated: number | null | undefined;
  /** EDHREC play-rate per deck card (the deck's persisted cardInclusionMap). */
  cardInclusionMap?: Record<string, number>;
  /** The commander card(s), whose abilities mark the plan the Coach protects. */
  commanders: ScryfallCard[];
  /** The staples the analysis lists as missing (the deck's gapAnalysis). */
  gaps?: readonly { name: string; inclusion: number }[];
  /** The cards Coach already flags as weak (optimizer removals and misfits): the
   *  missing-staple floor doesn't hold them, as in the replace prompt. */
  flagged?: readonly { name: string }[];
  /** The deck's win paths: an alt-win card is a finisher, never a cut. */
  winConditions?: Pick<WinConditionAnalysis, 'primary' | 'secondary'> | null;
}

export interface UpgradePlanTools {
  estimate: number;
  /**
   * The bracket a plan holds and "Stay at" names: the stated one, unless the
   * list already estimates higher. A deck stated at 2 that reads 4 can't be
   * promised a 2 by adding cards.
   */
  current: number;
  gameChangersInDeck: number;
  isGameChanger: (name: string) => boolean;
  raisesBracket: (c: Change) => boolean;
  /** The Estimate with these adds and cuts applied. */
  estimateAfter: (addNames: string[], cutNames: string[]) => number;
  /**
   * The deck's weakest cards by play-rate, weakest first. The optimizer's own
   * cut list is deliberately short (a tuned deck has few clear cuts), which
   * left a budget plan with money and nowhere to put it; these come after it.
   */
  weakestCuts: Change[];
  /**
   * Whether the Coach's protections hold `cutName` against this add. The plan
   * takes no cut they hold, whatever list offered it.
   */
  protects: (add: Change, cutName: string) => boolean;
  /** Set by the deck page: the protections aren't whole until the card facts load. */
  cardFacts?: { ready: boolean; failed: boolean; retry: () => void };
  /** Why a card moves the bracket, in the player's words ("Tutor"). */
  bracketReason: (c: Change) => string;
  /** What a land is worth to this deck (`createLandWorth`), null if it isn't
   *  just a mana source. */
  landWorth: (name: string, card?: ScryfallCard) => number | null;
  /** Basic lands in the list, and lands in it that fetch a basic. */
  basics: number;
  fetchers: number;
}

const GAME_CHANGERS = new Set<string>(HARDCODED_GAME_CHANGERS);
/** Play-rate at or under which a card is a cut candidate. A precon's own new
 *  cards sit near 0; its staples run far above this. */
const WEAK_INCLUSION = 35;

export function buildUpgradePlanTools(input: UpgradePlanToolsInput): UpgradePlanTools {
  const { deckCards, commanderNames, combos, roleCounts } = input;
  const isGameChanger = (name: string) => GAME_CHANGERS.has(name);
  const nonLand = deckCards.filter((c) => !/\bLand\b/.test(c.type_line ?? ''));
  // E1078: left on its own computation on purpose. It feeds the bracket
  // estimator's curveThreshold, whose numbers must not move.
  const averageCmc =
    nonLand.length > 0 ? nonLand.reduce((s, c) => s + (c.cmc ?? 0), 0) / nonLand.length : 0;

  function raw(addNames: string[], cutNames: string[]): number {
    const names = deckCards.map((c) => c.name);
    for (const cut of cutNames) {
      const i = names.indexOf(cut);
      if (i >= 0) names.splice(i, 1);
    }
    names.push(...addNames);
    const present = new Set([...names, ...commanderNames]);
    // A combo counts when every piece is present: cuts break in-deck combos,
    // and an add can complete a one-away combo.
    const live = [...(combos?.inDeck ?? []), ...(combos?.oneAway ?? [])].filter((m) =>
      m.combo.cards.every((c) => present.has(c.cardName))
    );
    const detected = comboMatchesToDetected(
      { inDeck: live } as unknown as ComboMatchResponse,
      deckCards
    );
    return estimateBracket(
      [...names, ...commanderNames],
      detected,
      averageCmc,
      undefined,
      roleCounts,
      GAME_CHANGERS,
      commanderNames
    ).bracket;
  }

  // The one protection set every Coach cut path reads (coach-protections.ts).
  const inclusion = input.cardInclusionMap ?? {};
  const protection = createCoachProtections({
    commanders: input.commanders,
    invested: analyzeDeckSynergy(deckCards).invested,
    inclusionOf: (n) => inclusion[n],
    gameChangerNames: GAME_CHANGERS,
    altWinNames: new Set(
      [input.winConditions?.primary, ...(input.winConditions?.secondary ?? [])]
        .filter((w) => w?.category === 'alt-win')
        .flatMap((w) => w!.evidence)
    ),
    gaps: input.gaps,
    flagged: new Set((input.flagged ?? []).map((f) => f.name.toLowerCase())),
  });
  const byName = new Map(deckCards.map((c) => [c.name, c]));
  // The card cache hands out a new copy on every read, so the first one found
  // stands for the name: a plan asks about the same pair many times over, and
  // the reads below are kept by card object.
  const cached = new Map<string, ScryfallCard>();
  const cardNamed = (name: string): ScryfallCard | undefined => {
    let found = cached.get(name);
    if (!found) {
      found = getCachedCard(name) ?? undefined;
      if (found) cached.set(name, found);
    }
    return found;
  };
  const exemptions = new WeakMap<ScryfallCard, Map<string, boolean>>();
  const protects = (add: Change, cutName: string): boolean => {
    // Locks and must-includes come first: no like-for-like swap opens them.
    if (input.kept?.has(cutName)) return true;
    const cut = byName.get(cutName);
    const held = cut ? protection(cut) : null;
    if (!held?.exempt) return !!held;
    // An engine or commander-plan card may leave for one that does its job. Gap
    // and optimizer adds carry no card: it is in the cache the analysis filled.
    const incoming = add.card ?? cardNamed(add.name);
    if (!incoming) return true;
    let byCut = exemptions.get(incoming);
    if (!byCut) exemptions.set(incoming, (byCut = new Map()));
    let answer = byCut.get(cutName);
    if (answer === undefined) byCut.set(cutName, (answer = !held.exempt(incoming)));
    return answer;
  };

  // Never a combo piece or a basic; the planner's role floor covers the rest.
  const comboPieces = new Set(
    (combos?.inDeck ?? []).flatMap((m) => m.combo.cards.map((c) => c.cardName))
  );
  // A card with no play rate (not on the commander's page, or not read yet) is
  // unknown, not weak: only the Coach's own cut lists may offer it.
  const weakestCuts: Change[] = deckCards
    .filter(
      (c) =>
        !/\bBasic\b/.test(c.type_line ?? '') &&
        !comboPieces.has(c.name) &&
        !input.kept?.has(c.name) &&
        inclusion[c.name] > 0 &&
        inclusion[c.name] <= WEAK_INCLUSION &&
        // A soft hold (with a like-for-like exit) is left to `protects`.
        (protection(c)?.exempt !== undefined || !protection(c))
    )
    .sort((a, b) => inclusion[a.name] - inclusion[b.name])
    .map((c) => ({
      id: `plan:cut:${c.name}`,
      type: 'cut',
      lane: 'upgrade',
      name: c.name,
      role: getCardRole(c.name) ?? undefined,
      typeLine: c.type_line,
      inclusion: inclusion[c.name],
    }));

  const worthOfLand = createLandWorth(
    deckCards,
    new Set(input.commanders.flatMap((c) => c.color_identity ?? [])),
    input.commanders
  );

  // Kept by card: a plan asks what the same lands are worth for every slot.
  const landWorths = new WeakMap<ScryfallCard, number | null>();

  // Report the change against the persisted Estimate, so "before" is the
  // number the Power tab shows even where this recompute's inputs differ.
  const base = raw([], []);
  return {
    estimate: input.estimate,
    current: Math.max(input.stated ?? 0, input.estimate),
    gameChangersInDeck: [...deckCards.map((c) => c.name), ...commanderNames].filter(isGameChanger)
      .length,
    isGameChanger,
    raisesBracket: (c) =>
      c.isGameChanger === true || c.lane === 'combos' || isPowerSignal(c.name, GAME_CHANGERS),
    weakestCuts,
    protects,
    landWorth: (name, card) => {
      // Gap and optimizer adds carry no card: it is in the cache the analysis filled.
      const found = card ?? deckCards.find((c) => c.name === name) ?? cardNamed(name);
      if (!found) return null;
      let worth = landWorths.get(found);
      if (worth === undefined) landWorths.set(found, (worth = worthOfLand(found)));
      return worth;
    },
    bracketReason: (c) =>
      c.isGameChanger || isGameChanger(c.name)
        ? 'Game Changer'
        : c.lane === 'combos'
          ? 'Completes a combo'
          : isTutor(c.name)
            ? 'Tutor'
            : isFastMana(c.name)
              ? 'Fast mana'
              : isExtraTurnFloor(c.name)
                ? 'Extra turns'
                : isMassLandDenialFloor(c.name)
                  ? 'Mass land denial'
                  : isStaxPiece(c.name)
                    ? 'Stax'
                    : 'Raises the bracket',
    basics: deckCards.filter((c) => isBasicName(c.name)).length,
    fetchers: deckCards.filter((c) =>
      isBasicFetcher({ id: c.name, type: 'add', lane: 'lands', name: c.name, card: c })
    ).length,
    estimateAfter: (addNames, cutNames) =>
      Math.min(5, Math.max(1, input.estimate + raw(addNames, cutNames) - base)),
  };
}
