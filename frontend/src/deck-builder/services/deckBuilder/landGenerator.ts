// Land base generation: non-basic land selection (EDHREC + Scryfall fallback),
// channel/MDFC/tapland pacing boosts, and pip-proportional basics.
// Extracted verbatim from deckGenerator.ts.
import { logger } from '@/lib/util/logger';
import { BASIC_LAND_NAMES } from '@/lib/collection/allocations';
import { freeBasicCopies, trackedBasicCopies } from './freeBasicCopies';
import {
  planBasicPrintings,
  type BasicPrintingAvail,
} from '@/lib/collection/collection-availability';
import type {
  EDHRECCard,
  ScryfallCard,
  MaxRarity,
  DeckSize,
  CollectionStrategy,
  Pacing,
  ManaPhilosophy,
} from '@/deck-builder/types';
import {
  upgradeCardPrintings,
  isChannelLand,
  isMdfcLand,
  CHANNEL_LANDS,
  getCardByName,
  getCachedCard,
} from '@/deck-builder/services/scryfall/client';
import { isTapland } from '@/deck-builder/services/tagger/client';
import { BudgetTracker } from './budgetTracker';
import { fetchMeritLands, landCandidatePrices } from './landBudgetReserve';
import { pickFromPrefetched } from './cardPicking';
import { fetchPassingWindows, windowFetcher } from './fetchPassingWindows';
import { fillWithScryfall, type FillHardGates } from './scryfallFill';
import {
  constrainsToCollection,
  fitsColorIdentity,
  fitsLandSlot,
  isOwnedBudgetExempt,
  notInCollection,
  violatesUserCaps,
} from './deckFilters';
import {
  planBasicColorSplit,
  weightedColorDemand,
  colorsNeedingSources,
  fetchedBasicRequirement,
  WUBRG,
} from './manabaseMath';
import { producedManaColors } from '@/lib/deck-analysis/mana-sources';
import { isColorlessOnlyLand, landPowerScore, untappedConditionOutOfReach } from './landPower';
import { COMMANDER_STAPLE_INCLUSION } from './premiumCards';
import { computeManaPhilosophyBoosts } from './manaPhilosophy';
import { planJobServed, readDeckLandPlan } from './landPlan';

/** Ceiling for the color-deficit nonbasic boost — a bounded re-rank (below the
 *  MDFC/channel boosts), never a new eligibility path. */
export const COLOR_DEMAND_BOOST_MAX = 25;

// Basic land names to filter out from EDHREC suggestions — canonical set lives
// in lib/collection/allocations; re-exported here so existing './landGenerator' importers
// keep working.
export { BASIC_LAND_NAMES };

/** Priority boost for Kamigawa channel lands — near-auto-includes in their color. */
export const CHANNEL_LAND_BOOST = 80;
/** Priority boost for MDFC spell/lands — strictly better than spell-only equivalents. */
export const MDFC_LAND_BOOST = 50;
/** Ceiling for the intrinsic land-power (merit) boost (E116). Bounded re-rank —
 *  scaled by landPowerScore/100 — so a genuinely strong land EDHREC hasn't rated
 *  yet (0 inclusion) can compete with mid-inclusion staples, without steamrolling
 *  a proven high-inclusion pick. Sized between COLOR_DEMAND (25) and MDFC (50). */
export const LAND_POWER_BOOST_MAX = 40;
/** Boost for a land that serves the deck's plan (landPlan.ts, E1030): the most
 *  the color-demand and merit boosts can pay a land for its colors alone, so a
 *  plan land at the same page inclusion is never out-ranked on colors. */
export const PLAN_LAND_BOOST = COLOR_DEMAND_BOOST_MAX + LAND_POWER_BOOST_MAX;

/** Pushes a second colorless-only land in a multicolor deck below every real
 *  candidate (inclusion tops out near 100). */
export const COLORLESS_FILLER_PENALTY = 1000;
/** A land whose untapped condition the deck cannot meet ranks like a tapland. */
export const UNMET_CONDITION_PENALTY = 25;

const TAPLAND_PENALTIES: Record<Pacing, number> = {
  'aggressive-early': -30,
  'fast-tempo': -20,
  balanced: -10,
  midrange: -5,
  'late-game': 0,
};

// Stamp a basic-land copy with a real owned printing (id/set/collector_number)
// so the deck binds to the user's actual copies, or fall back to the default
// printing when unowned (`p === null`). Copies of the same printing share
// `card.id`, so the deck view aggregates them into one row instead of N rows.
function stampBasic(basicCard: ScryfallCard, p: BasicPrintingAvail | null): ScryfallCard {
  if (!p) return { ...basicCard };
  return {
    ...basicCard,
    id: p.scryfallId,
    set: p.set,
    collector_number: p.collectorNumber,
    set_name: p.setName,
  };
}

// Count color pips across all cards' mana costs (including hybrid mana)
export function countColorPips(cards: ScryfallCard[]): Record<string, number> {
  const pips: Record<string, number> = {};
  // Match any mana symbol: {W}, {U/B}, {2/R}, {G/P}, etc.
  const symbolPattern = /\{([^}]+)\}/g;
  const colorLetters = new Set(['W', 'U', 'B', 'R', 'G']);
  for (const card of cards) {
    const costs: string[] = [];
    if (card.mana_cost) costs.push(card.mana_cost);
    // Double-faced cards store mana cost on each face
    if (card.card_faces) {
      for (const face of card.card_faces) {
        if (face.mana_cost) costs.push(face.mana_cost);
      }
    }
    for (const cost of costs) {
      let match;
      while ((match = symbolPattern.exec(cost)) !== null) {
        // Extract every color letter from the symbol (handles hybrid like W/U, 2/R, G/P)
        for (const char of match[1]) {
          if (colorLetters.has(char)) {
            pips[char] = (pips[char] || 0) + 1;
          }
        }
      }
    }
  }
  return pips;
}

// Generate lands from EDHREC data + basics
export async function generateLands(
  edhrecLands: EDHRECCard[],
  colorIdentity: string[],
  count: number,
  usedNames: Set<string>,
  basicCount: number,
  format: DeckSize,
  nonLandCards: ScryfallCard[],
  onProgress?: (message: string, percent: number) => void,
  bannedCards: Set<string> = new Set(),
  maxCardPrice: number | null = null,
  maxRarity: MaxRarity = null,
  maxCmc: number | null = null,
  budgetTracker: BudgetTracker | null = null,
  collectionNames?: Set<string>,
  collectionAvailableCounts?: Map<string, number>,
  currency: 'USD' | 'EUR' = 'USD',
  arenaOnly: boolean = false,
  scryfallQuery: string = '',
  preferredSet?: string,
  collectionStrategy: CollectionStrategy = 'full',
  collectionOwnedPercent: number = 100,
  ignoreOwnedBudget: boolean = false,
  ignoreOwnedRarity: boolean = false,
  pacing: Pacing = 'balanced',
  priorityBoosts?: Map<string, number>,
  basicPrintings?: Map<string, BasicPrintingAvail[]>,
  // Same hard gates every other pick path enforces (E71 controls audit).
  // Without this, lands bypass the game-changer cap AND never get flagged
  // isGameChanger — Field of the Dead lands unnoticed in a Bracket-2 deck.
  gates?: FillHardGates,
  // Mana-philosophy wheel (E231). `null`/omitted = OFF and the boost pass below
  // is skipped entirely, so the manabase is byte-identical while unset.
  manaPhilosophy: ManaPhilosophy | null = null,
  // Format-keyed legality (notLegalForFormat) — undefined defaults to
  // commander. Threaded to both land pick paths and the Command Tower
  // named-staple pick below (E-arena-leak: Path of Ancestry, not_legal in
  // brawl, shipped in a 60-card Brawl build with no legality gate at all).
  mtgFormat?: string,
  // Extra seat gate for Scryfall-sourced lands: permanents-only builds pass one
  // that refuses a spell // land MDFC whose front face is an instant or sorcery.
  landAllowed?: (card: ScryfallCard) => boolean,
  // Out-param: the fixing nonbasics that cleared every gate but were not picked,
  // best first. The coherence repair draws on it when it must give up a picked
  // colorless land, so the deck keeps its nonbasic count instead of a basic.
  spares?: ScryfallCard[],
  // The commander builds around one creature type: a land that makes any color
  // for its creatures (Unclaimed Territory, Cavern of Souls) then fixes every color.
  tribal: boolean = false,
  // Out: each basic whose lookup failed (after the retry), for the shortfall report.
  failedBasicNames?: Set<string>
): Promise<ScryfallCard[]> {
  const lands: ScryfallCard[] = [];
  // E561: the nonbasic reserve held back from the spell picks comes back now.
  const heldForLands = budgetTracker?.releaseLandReserve() ?? 0;
  // Free-copy counts bind only when the caller passed them. The app's default
  // strategy is 'available' even with collection mode off, where no collection
  // is passed: every land then read as zero free copies, so default builds
  // seated no basics and no Command Tower (E1118).
  const enforceAvailableCounts = collectionStrategy === 'available' && !!collectionAvailableCounts;
  const availableCount = (name: string): number =>
    enforceAvailableCounts ? (collectionAvailableCounts?.get(name) ?? 0) : Infinity;
  // A basic seats up to its free copies, and an excluded one not at all: an
  // exclusion holds for a basic like any card (E1142). A collection that lists
  // no basic seats none here, as before: owned nonbasics take the basic slots
  // and the land top-up pads basics after (freeBasicCopies).
  const freeBasics = freeBasicCopies(collectionStrategy, collectionAvailableCounts);
  const basicRoom = (name: string): number =>
    bannedCards.has(name) || freeBasics === 'untracked'
      ? 0
      : (trackedBasicCopies(freeBasics)?.(name) ?? Infinity);
  const basicSeatable = (name: string): boolean =>
    !bannedCards.has(name) && (freeBasics === 'untracked' || basicRoom(name) > 0);

  // Filter out basic lands from EDHREC suggestions - we add those separately
  const nonBasicEdhrecLands = edhrecLands.filter((land) => !BASIC_LAND_NAMES.has(land.name));

  logger.debug('[DeckGen] generateLands:', {
    totalEdhrecLands: edhrecLands.length,
    nonBasicEdhrecLands: nonBasicEdhrecLands.length,
    basicTarget: basicCount,
    totalTarget: count,
  });

  // First, get non-basic lands from EDHREC
  const nonBasicTarget = count - basicCount;
  // More of the page's lands, by the same picker and gates, for basic slots the
  // free copies can't fill (see the end of this function).
  let morePageLands:
    ((n: number, accept?: (card: ScryfallCard) => boolean) => ScryfallCard[]) | undefined;

  // No EDHREC land list (oracle-role, art-theme and historical pools, or a
  // Scryfall-only fallback build): the merit widen below seeds the candidates
  // and the SAME ranking as the EDHREC path orders them, instead of leaving the
  // whole nonbasic target to the unranked Scryfall fallback.
  const seedFromScryfall = nonBasicEdhrecLands.length === 0;
  if (nonBasicTarget > 0) {
    onProgress?.('Loading utility lands', 82);
    logger.debug(
      `[DeckGen] Picking ${nonBasicTarget} non-basic lands from ${nonBasicEdhrecLands.length} EDHREC suggestions`
    );

    // Batch fetch candidate lands — fetch more than needed to account for filtering.
    // Owned-only builds drop unowned names BEFORE the cut: cutting first kept the
    // top 12 of the page, the picker then threw away the unowned ones, and a
    // Zo-Zu build asked for 6 nonbasics seated 3 while owning more on the page.
    const ownedOnly = constrainsToCollection(collectionStrategy);
    const landCandidateNames = nonBasicEdhrecLands
      .filter((c) => !usedNames.has(c.name) && !bannedCards.has(c.name))
      .filter((c) => !ownedOnly || !notInCollection(c.name, collectionNames))
      .map((c) => c.name);

    // Ensure channel lands for this color identity are always fetched and in
    // the candidate list, even if EDHREC doesn't recommend them for this commander
    const channelNames: string[] = [];
    const edhrecLandNames = new Set(nonBasicEdhrecLands.map((c) => c.name));
    for (const [name, color] of Object.entries(CHANNEL_LANDS)) {
      if (!colorIdentity.includes(color) || usedNames.has(name) || bannedCards.has(name)) continue;
      channelNames.push(name);
      if (!edhrecLandNames.has(name)) {
        nonBasicEdhrecLands.push({
          name,
          sanitized: name,
          primary_type: 'Land',
          inclusion: 0,
          num_decks: 0,
        });
      }
    }

    const fetchLandWindow = windowFetcher(preferredSet, arenaOnly, scryfallQuery);
    // E1003: gate first, then cut. The ranked candidates used to be sliced to 2x the
    // target before the price / rarity / Arena caps ran, so a tight cap that failed
    // the top of the page left the pool empty while cheap lands sat past the cut.
    // More windows follow only while fewer than the target clear the caps capsFilteredLands applies.
    const landCardMap = await fetchPassingWindows(
      landCandidateNames,
      nonBasicTarget,
      nonBasicTarget * 2,
      fetchLandWindow,
      (card) =>
        fitsLandSlot(card) &&
        !violatesUserCaps(
          card,
          {
            maxRarity,
            maxCmc,
            arenaOnly,
            maxCardPrice,
            currency,
            mtgFormat,
            ignoreOwnedRarity,
            ignoreOwnedBudget,
          },
          collectionNames
        )
    );
    const missingChannels = channelNames.filter((n) => !landCardMap.has(n));
    if (missingChannels.length > 0) {
      for (const [name, card] of await fetchLandWindow(missingChannels))
        landCardMap.set(name, card);
    }

    // Merit widen (E116): EDHREC's `lands` list can't yet include a strong
    // brand-new land, and the Scryfall fallback below only fires on a shortfall
    // (and is itself edhrec_rank-ordered, which buries new prints). Seed the
    // candidate pool with the newest on-identity nonbasic lands so a genuinely
    // strong new land is at least SEEN; the landPowerScore boost below is what
    // lets it out-rank filler on merit. Zero-inclusion candidates, same shape as
    // the channel-land injection above. Best-effort — a failure leaves the
    // EDHREC-sourced pool + shortfall fallback intact.
    //
    // Plain nonbasic lands only — MDFC spell/lands are excluded: they already
    // carry MDFC_LAND_BOOST (+50), so widening the pool with off-EDHREC MDFCs
    // let that boost over-select them against higher-inclusion plain utility
    // lands (the E116 A/B lost Phyrexian Tower / Urborg / Bojuka Bog on Meren
    // to MDFCs). The widen's real job is the PLAIN fixers EDHREC misses — new
    // duals / rainbow lands — which is also the headline use case.
    const widened = new Map(
      (
        await fetchMeritLands(
          colorIdentity,
          (c) => usedNames.has(c.name) || bannedCards.has(c.name) || landCardMap.has(c.name)
        )
      ).map((c) => [c.name, c])
    );
    if (seedFromScryfall) {
      // These lands came from no EDHREC list and so skipped the query the
      // fallback search applies: hold them to the user's filter and mode
      // constraint (an era or motif) the same way.
      if (preferredSet) {
        for (const [name, card] of widened) if (card.set !== preferredSet) widened.delete(name);
      }
      await upgradeCardPrintings(widened, scryfallQuery, true);
    }
    for (const card of widened.values()) {
      landCardMap.set(card.name, card);
      if (!edhrecLandNames.has(card.name)) {
        edhrecLandNames.add(card.name);
        nonBasicEdhrecLands.push({
          name: card.name,
          sanitized: card.name,
          primary_type: 'Land',
          inclusion: 0,
          num_decks: 0,
        });
      }
    }

    // Build priority boost / penalty map for pacing-aware land selection
    const landPenalties = new Map<string, number>();

    // Flex land boosts: channel lands and MDFCs have low EDHREC inclusion but are
    // format staples — boost aggressively so they're picked over generic lands.
    for (const [name, card] of landCardMap) {
      if (isChannelLand(card)) {
        landPenalties.set(name, (landPenalties.get(name) ?? 0) + CHANNEL_LAND_BOOST);
      } else if (isMdfcLand(card)) {
        landPenalties.set(name, (landPenalties.get(name) ?? 0) + MDFC_LAND_BOOST);
      }
    }

    // A staple of this commander's page (40%+) keeps the priority its color
    // reading earned before the paid, sacrifice and restricted abilities were
    // left out of it: the color COUNT changes, a staple's slot does not
    // (Phyrexian Tower, 41.8% on Meren, taps {B}{B} only by sacrificing).
    const inclusionOf = new Map(edhrecLands.map((l) => [l.name, l.inclusion ?? 0]));
    const readingFor = (name: string) => ({
      allAbilities: (inclusionOf.get(name) ?? 0) >= COMMANDER_STAPLE_INCLUSION,
      typalFixing: tribal,
    });

    // Color-demand boost: nudge lands that produce the colors this deck's
    // costs actually lean on (weighted pip demand), so an on-color dual
    // outranks an off-color utility land at similar inclusion and utility
    // never starves color sources. Bounded re-rank: EDHREC priority stays
    // primary; a 5-color fixer earns the full cap, colorless utility earns 0.
    const demand = weightedColorDemand(nonLandCards);
    const identitySet = new Set(colorIdentity);
    const totalDemand = WUBRG.reduce((s, c) => s + (identitySet.has(c) ? demand[c] : 0), 0);
    if (totalDemand > 0) {
      for (const [name, card] of landCardMap) {
        const produced = producedManaColors(card, identitySet, readingFor(name));
        let share = 0;
        for (const c of WUBRG) {
          if (identitySet.has(c) && produced.includes(c)) share += demand[c] / totalDemand;
        }
        const boost = Math.round(COLOR_DEMAND_BOOST_MAX * Math.min(1, share));
        if (boost > 0) landPenalties.set(name, (landPenalties.get(name) ?? 0) + boost);
      }
    }

    // Merit boost (E116): scale the intrinsic land-power score into a bounded
    // re-rank so a strong land with little/no EDHREC inclusion (especially a new
    // one seeded by the merit widen above) competes with mid-inclusion staples.
    // Popularity stays primary via calculateCardPriority; this is a nudge on top,
    // like the color-demand boost, never a new eligibility gate.
    //
    // Skip channel + MDFC lands: they already get their own dedicated boosts
    // (CHANNEL_LAND_BOOST / MDFC_LAND_BOOST) above, and landPowerScore rewards
    // the same traits — stacking a third boost double-counts them and floods the
    // manabase with MDFCs at the cost of high-inclusion untapped duals (observed
    // in the E116 A/B on Sythis). Merit's unique job is the lands those boosts
    // DON'T cover — plain fixers, especially new ones.
    //
    // E118 (deck-context fixing need): the merit call's identity is reduced to
    // the colors still short of the coverage bar once spell sources + planned
    // basics are counted (see colorsNeedingSources). Fixing credit for an
    // already-over-target color is surplus — it let a tapped 2-color gate
    // out-rank an untapped utility land in the E116 gate (Grim Backwoods
    // case). When every demanded color still needs sources, meritIdentity
    // equals the full identity and this is byte-identical to before.
    // landPowerScore itself stays deck-agnostic; only this call site narrows.
    const meritIdentity = colorsNeedingSources(nonLandCards, identitySet, basicCount, tribal);
    for (const [name, card] of landCardMap) {
      if (isChannelLand(card) || isMdfcLand(card)) continue;
      const merit = landPowerScore(card, meritIdentity, readingFor(name));
      if (merit > 0) {
        const boost = Math.round((LAND_POWER_BOOST_MAX * merit) / 100);
        landPenalties.set(name, (landPenalties.get(name) ?? 0) + boost);
      }
    }

    // Plan boost (E1030): a land doing the deck's job (Tectonic Edge in a
    // land-destruction deck, Great Furnace in an artifact deck) outranks a land
    // that only adds color. The color-demand and merit boosts above pay a land
    // for its colors alone, so without this a mono-red stax deck seated Great
    // Furnace and Cori Mountain Monastery over the Tectonic Edge it owned.
    //
    // E1033: in two or more colors, fixing comes first. A plan land there earns
    // the boost only when it fixes too: it supplies two of the deck's colors,
    // tapping for them or as a fetch that finds a nonbasic dual (Wooded
    // Foothills, not Cabaretti Courtyard's "basic Forest"). Boosting fetchers of
    // basics and one-color cycling lands cost a landfall Tatyova five Simic duals
    // in the gate. The others keep their page rank and their place as non-filler.
    const plan = readDeckLandPlan(nonLandCards);
    const servesPlan = (card: ScryfallCard) => planJobServed(card, plan) !== undefined;
    const fixes = (name: string, card: ScryfallCard) => {
      const colors = new Set(
        producedManaColors(card, identitySet, readingFor(name)).filter((c) => identitySet.has(c))
      );
      const fetch = fetchedBasicRequirement(card);
      const findsDuals = !!fetch && !fetch.anyBasic && !/\bbasic\b/i.test(card.oracle_text ?? '');
      if (findsDuals) for (const c of fetch.colors) if (identitySet.has(c)) colors.add(c);
      return colors.size >= 2;
    };
    for (const [name, card] of landCardMap) {
      if (servesPlan(card) && (colorIdentity.length < 2 || fixes(name, card)))
        landPenalties.set(name, (landPenalties.get(name) ?? 0) + PLAN_LAND_BOOST);
    }

    // Fallback ranker guards (E1004). In a multicolor deck a land that taps for
    // {C} only (Voldaren Estate, Unclaimed Territory: their colors are restricted
    // to a creature type) takes a slot a fixer needs, and the coherence repair
    // swaps two or more of them for basics when a color runs short, shipping the
    // deck under its nonbasic target. Keep the best one; the rest rank below every
    // real candidate, so they only fill a pool with nothing else in it. A plan
    // land is not filler.
    if (colorIdentity.length >= 2) {
      let keeper: string | undefined;
      for (const [name, card] of landCardMap) {
        if (!isColorlessOnlyLand(card, readingFor(name)) || isMdfcLand(card)) continue;
        if (!keeper || (inclusionOf.get(name) ?? 0) > (inclusionOf.get(keeper) ?? 0)) keeper = name;
      }
      for (const [name, card] of landCardMap) {
        if (
          name === keeper ||
          !isColorlessOnlyLand(card, readingFor(name)) ||
          isMdfcLand(card) ||
          servesPlan(card)
        ) {
          continue;
        }
        landPenalties.set(name, (landPenalties.get(name) ?? 0) - COLORLESS_FILLER_PENALTY);
      }
    }
    // A land that is untapped only on a condition the deck cannot meet is a tapland.
    for (const [name, card] of landCardMap) {
      if (untappedConditionOutOfReach(card)) {
        landPenalties.set(name, (landPenalties.get(name) ?? 0) - UNMET_CONDITION_PENALTY);
      }
    }

    // Tapland penalties based on deck pacing
    const basePenalty = TAPLAND_PENALTIES[pacing];
    if (basePenalty !== 0) {
      for (const [name, card] of landCardMap) {
        if (isTapland(name)) {
          // MDFC taplands get half penalty — the spell side compensates
          const penalty = isMdfcLand(card) ? Math.round(basePenalty / 2) : basePenalty;
          landPenalties.set(name, (landPenalties.get(name) ?? 0) + penalty);
        }
      }
    }

    // Mana-philosophy wheel (E231): the user's blend over what kind of manabase
    // to build. Applied last among the intrinsic boosts so it re-ranks on top of
    // them (fixing / channel / MDFC / merit / pacing) rather than replacing any
    // — same bounded-re-rank tradition as every other signal here. Unset (the
    // shipped default) skips this entirely.
    if (manaPhilosophy) {
      for (const [name, boost] of computeManaPhilosophyBoosts(
        landCardMap,
        identitySet,
        manaPhilosophy,
        currency
      )) {
        landPenalties.set(name, (landPenalties.get(name) ?? 0) + boost);
      }
    }

    // Merge any external priority boosts
    if (priorityBoosts) {
      for (const [name, boost] of priorityBoosts) {
        landPenalties.set(name, (landPenalties.get(name) ?? 0) + boost);
      }
    }

    // E-arena-leak: nonbasic utility/storage lands (e.g. Dreadship Reef) come
    // from the same EDHREC-per-commander cardlist as every other candidate —
    // gate them against the user's hard caps here too, defense-in-depth on
    // top of pickFromPrefetched's own per-candidate checks (LIVE-CONFIRMED
    // shipping under arenaOnly with games: ['paper','mtgo']).
    const capsFilteredLands = nonBasicEdhrecLands.filter((c) => {
      const sc = landCardMap.get(c.name);
      return (
        !sc ||
        // E525: the merit widen trusted its `t:land` query and EDHREC's list
        // its own label; the card's front face decides.
        (fitsLandSlot(sc) &&
          (!landAllowed || landAllowed(sc)) &&
          !violatesUserCaps(
            sc,
            {
              maxRarity,
              maxCmc,
              arenaOnly,
              maxCardPrice,
              currency,
              mtgFormat,
              ignoreOwnedRarity,
              ignoreOwnedBudget,
            },
            collectionNames
          ))
      );
    });
    // E561: with money held for them, pace the picks so the cheapest candidates still seat the tail.
    if (budgetTracker && heldForLands > 0) {
      const prices = landCandidatePrices(
        capsFilteredLands.flatMap((c) => landCardMap.get(c.name) ?? []),
        colorIdentity,
        {
          maxRarity,
          maxCmc,
          arenaOnly,
          maxCardPrice,
          currency,
          mtgFormat,
          ignoreOwnedRarity,
          ignoreOwnedBudget,
        },
        collectionNames
      );
      const seats = Math.min(nonBasicTarget, prices.length);
      if (seats > 0) budgetTracker.planLandPhase(seats, prices[seats - 1]);
    }
    morePageLands = (n, accept) => {
      // The bracket ceilings hold for lands too: Ancient Tomb, Gaea's Cradle and
      // Gemstone Caverns are fast mana Game Changers, and one floors a deck at 4.
      // A scratch copy counts this call's own picks (the picker takes several at
      // once); the real guard records what was seated.
      // ponytail: the picker asks cardAllowed before its price/color/rarity
      // checks, so a fast mana land it then rejects still takes a scratch slot
      // and can hold back a later one in the same call. Conservative (never
      // overshoots); a post-accept hook in pickFromPrefetched would make it exact.
      const guard = gates?.bracketGuard;
      const scratch = guard?.clone();
      const ceilingOk = (card: ScryfallCard) => {
        if (!scratch) return true;
        if (scratch.exceedsCeiling(card.name)) return false;
        scratch.record(card.name);
        return true;
      };
      const picked = pickFromPrefetched(
        capsFilteredLands,
        landCardMap,
        n,
        usedNames,
        colorIdentity,
        bannedCards,
        maxCardPrice,
        gates?.maxGameChangers ?? Infinity,
        gates?.gameChangerCount ?? { value: 0 },
        maxRarity,
        maxCmc,
        budgetTracker,
        collectionNames,
        landPenalties.size > 0 ? landPenalties : undefined,
        currency,
        gates?.gameChangerNames ?? new Set(),
        arenaOnly,
        collectionStrategy,
        collectionOwnedPercent,
        ignoreOwnedBudget,
        ignoreOwnedRarity,
        gates?.isSaltBlocked || accept || scratch
          ? (card) =>
              !gates?.isSaltBlocked?.(card.name) && (!accept || accept(card)) && ceilingOk(card)
          : undefined,
        undefined,
        0.5,
        mtgFormat
      );
      for (const card of picked) guard?.record(card.name);
      return picked;
    };
    const nonBasics = morePageLands(nonBasicTarget);
    lands.push(...nonBasics);
    if (spares) {
      const rank = (c: EDHRECCard) => (c.inclusion ?? 0) + (landPenalties.get(c.name) ?? 0);
      const picked = new Set(nonBasics.map((c) => c.name));
      for (const c of [...capsFilteredLands].sort((a, b) => rank(b) - rank(a))) {
        const sc = landCardMap.get(c.name);
        if (!sc || picked.has(sc.name) || usedNames.has(sc.name) || isMdfcLand(sc)) continue;
        // A spare is seated later by the coherence repair, so it clears the
        // collection here: an "available only" Zo-Zu build got Sokenzan and
        // Memorial to War, neither owned, in place of its Tectonic Edge.
        if (ownedOnly && notInCollection(sc.name, collectionNames)) continue;
        if (availableCount(sc.name) <= 0) continue;
        if (
          !fitsColorIdentity(sc, colorIdentity) ||
          isColorlessOnlyLand(sc, { typalFixing: tribal })
        )
          continue;
        if (
          producedManaColors(sc, identitySet, { typalFixing: tribal }).every(
            (p) => !identitySet.has(p)
          )
        )
          continue;
        spares.push(sc);
      }
    }
    logger.debug(
      `[DeckGen] Got ${nonBasics.length} non-basic lands:`,
      nonBasics.map((l) => l.name)
    );
  }

  // If we didn't get enough from EDHREC, search Scryfall for more: lands that
  // make the deck's colors first, then any land in identity. The second query
  // is what a mono-color deck plays as nonbasics (Rogue's Passage, Reliquary
  // Tower); the colored query alone can't see a land that taps for {C}.
  const fallbackQueries =
    colorIdentity.length > 0
      ? [
          `t:land (${colorIdentity.map((c) => `o:{${c}}`).join(' OR ')}) -t:basic`,
          't:land -t:basic',
        ]
      : ['t:land id:c -t:basic'];
  for (const query of fallbackQueries) {
    if (lands.length >= nonBasicTarget) break;
    onProgress?.('Selecting non-basic lands', 87);
    const moreLands = await fillWithScryfall(
      query,
      colorIdentity,
      nonBasicTarget - lands.length,
      usedNames,
      bannedCards,
      maxCardPrice,
      maxRarity,
      maxCmc,
      budgetTracker,
      collectionNames,
      currency,
      arenaOnly,
      scryfallQuery,
      collectionStrategy,
      ignoreOwnedBudget,
      ignoreOwnedRarity,
      landAllowed,
      undefined,
      gates,
      mtgFormat,
      'land'
    );
    lands.push(...moreLands);
  }

  // Add Command Tower for multicolor Commander decks (unless banned)
  if (
    format === 99 &&
    colorIdentity.length >= 2 &&
    // E1005: 'No nonbasics' (nonBasicTarget 0) is the user's call, a Tower included.
    // And only into a free nonbasic slot: with the picks already at the target,
    // the Tower took a basic's place and shipped one nonbasic over the count.
    lands.length < nonBasicTarget &&
    !usedNames.has('Command Tower') &&
    !bannedCards.has('Command Tower') &&
    !(
      constrainsToCollection(collectionStrategy) &&
      notInCollection('Command Tower', collectionNames)
    ) &&
    availableCount('Command Tower') > 0
  ) {
    try {
      const commandTower = await getCardByName('Command Tower', arenaOnly);
      // E526: a named pick clears the same caps as every other land pick.
      // It checked legality alone and shipped at $0.56 under a $0.50 cap.
      const ownedExempt = isOwnedBudgetExempt('Command Tower', collectionNames, ignoreOwnedBudget);
      const blocked =
        !!gates?.isSaltBlocked?.('Command Tower') ||
        violatesUserCaps(
          commandTower,
          {
            maxRarity,
            maxCmc,
            arenaOnly,
            maxCardPrice: budgetTracker?.getEffectiveCap(maxCardPrice) ?? maxCardPrice,
            currency,
            mtgFormat,
            ignoreOwnedRarity,
            ignoreOwnedBudget,
          },
          collectionNames
        );
      if (!blocked) {
        lands.push(commandTower);
        usedNames.add('Command Tower');
        if (!ownedExempt) budgetTracker?.deductCard(commandTower);
      }
    } catch {
      // Ignore if not found
    }
  }

  budgetTracker?.endLandPhase();

  // Fill remaining with basic lands (use cached cards for efficiency)
  const basicsNeeded = Math.max(0, count - lands.length);
  const basicTypes: Record<string, string> = {
    W: 'Plains',
    U: 'Island',
    B: 'Swamp',
    R: 'Mountain',
    G: 'Forest',
  };

  const colorless = !colorIdentity.some((c) => basicTypes[c]);
  // An excluded basic's color leaves the split, so its slots go to the other
  // colors' basics in proportion to their need.
  const colorsWithBasics = colorIdentity.filter(
    (c) => basicTypes[c] && !bannedCards.has(basicTypes[c])
  );
  const fetchedBasics = new Map<string, ScryfallCard>();

  if (colorsWithBasics.length > 0 && basicsNeeded > 0) {
    onProgress?.('Adding basic lands', 92);

    // Split basics to close each color's residual source deficit — weighted pip
    // demand vs what the picked nonbasics + the deck's rocks/dorks already
    // produce (see manabaseMath). Falls back to pip proportion, then even split.
    const landsPerColor = planBasicColorSplit({
      nonLandCards,
      pickedLands: lands,
      identity: new Set(colorIdentity),
      colors: colorsWithBasics,
      basicsNeeded,
      typalFixing: tribal,
    });

    logger.debug('[DeckGen] Basic land distribution by residual deficit:', { landsPerColor });

    // Colors whose basic fetch failed even after a retry — reallocated below
    // to an already-fetched basic instead of silently shrinking the land
    // count (the old behavior: `continue` with no fallback, see Fix 1 in
    // iter-6 Slice B).
    const failedBasics: { basicName: string; countForColor: number }[] = [];
    let fallbackBasic: { basicName: string; basicCard: ScryfallCard } | undefined;

    for (const color of colorsWithBasics) {
      const basicName = basicTypes[color];
      const countForColor = Math.min(landsPerColor[color], basicRoom(basicName));

      // Try to get cached basic land first (prefetched at start of deck generation)
      let basicCard = getCachedCard(basicName, arenaOnly);
      if (!basicCard) {
        try {
          basicCard = await getCardByName(basicName, arenaOnly);
        } catch {
          try {
            basicCard = await getCardByName(basicName, arenaOnly); // retry once
          } catch {
            failedBasics.push({ basicName, countForColor });
            failedBasicNames?.add(basicName);
            continue;
          }
        }
      }

      fallbackBasic ??= { basicName, basicCard };
      fetchedBasics.set(basicName, basicCard);
      // Split copies across the user's owned printings (largest group first)
      // so the deck pulls real stacks of their basics — 12 of one Forest
      // printing + 8 of another — instead of N copies of one default printing.
      const plan = planBasicPrintings(countForColor, basicPrintings?.get(basicName) ?? []);
      for (const p of plan) lands.push(stampBasic(basicCard, p));
    }

    // Reallocate any color that failed both attempts to the first basic that
    // did fetch successfully, so a transient fetch blip drops the deck's
    // requested land count instead of the specific color's count.
    if (failedBasics.length > 0 && fallbackBasic) {
      for (const { countForColor } of failedBasics) {
        const plan = planBasicPrintings(
          countForColor,
          basicPrintings?.get(fallbackBasic.basicName) ?? []
        );
        for (const p of plan) lands.push(stampBasic(fallbackBasic.basicCard, p));
      }
    }
  } else if (colorless && basicsNeeded > 0 && basicSeatable('Wastes')) {
    // Colorless deck — use Wastes as the basic land
    onProgress?.('Adding basic lands', 92);
    let wastesCard = getCachedCard('Wastes', arenaOnly);
    if (!wastesCard) {
      try {
        wastesCard = await getCardByName('Wastes', arenaOnly);
      } catch {
        failedBasicNames?.add('Wastes');
      }
    }
    if (wastesCard) {
      fetchedBasics.set('Wastes', wastesCard);
      const countForColor = Math.min(basicsNeeded, basicRoom('Wastes'));
      const plan = planBasicPrintings(countForColor, basicPrintings?.get('Wastes') ?? []);
      for (const p of plan) lands.push(stampBasic(wastesCard, p));
    }
  }

  // A basic held to its free copies ("available") left land slots empty, and
  // the deck filled them with spells: Ulamog owned 6 free Wastes and shipped
  // 28 lands of 36 with 85 free colorless lands unplayed. The slots go to the
  // identity's other basics with free copies, then to more owned nonbasic
  // lands, the page's first. 'No nonbasics' (nonBasicTarget 0) is the user's
  // call and stays one, unless no basic can be seated at all: excluded, not
  // found, or no free copy (E1142). Then a colorless deck's stand-ins make
  // {C}, as the Wastes they replace would.
  for (const [name, card] of fetchedBasics) {
    const room = basicRoom(name) - lands.filter((l) => l.name === name).length;
    for (let i = 0; i < Math.min(room, count - lands.length); i++) lands.push({ ...card });
  }
  const noBasicSeats = ![...fetchedBasics.keys()].some(basicSeatable);
  const accept =
    colorless && noBasicSeats
      ? (card: ScryfallCard) =>
          producedManaColors(card, new Set()).includes('C') && (!landAllowed || landAllowed(card))
      : undefined;
  if (lands.length < count && (nonBasicTarget > 0 || noBasicSeats)) {
    lands.push(...(morePageLands?.(count - lands.length, accept) ?? []));
    for (const query of fallbackQueries) {
      if (lands.length >= count) break;
      lands.push(
        ...(await fillWithScryfall(
          query,
          colorIdentity,
          count - lands.length,
          usedNames,
          bannedCards,
          maxCardPrice,
          maxRarity,
          maxCmc,
          budgetTracker,
          collectionNames,
          currency,
          arenaOnly,
          scryfallQuery,
          collectionStrategy,
          ignoreOwnedBudget,
          ignoreOwnedRarity,
          accept ?? landAllowed,
          undefined,
          gates,
          mtgFormat,
          'land'
        ))
      );
    }
  }

  return lands.slice(0, count);
}
