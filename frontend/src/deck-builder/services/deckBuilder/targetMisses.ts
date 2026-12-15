// E1006: one generic "target missed" channel. The deck-invariant checker
// already knows when a number the user asked for did not come out; this turns
// those findings into data the build report and the post-generation sheet show
// first, instead of each miss growing its own bespoke note.
//
// Pure and late: it reads the finished deck and changes nothing about it.
import type { DeckFormat, GeneratedDeck } from '@/deck-builder/types';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { GENERATED_LAND_FLOOR_RATIO } from '@/lib/deck/deck-validation';
import type { TargetMiss } from '@/deck-builder/types/targetMiss';
import { getCardPrice } from '@/deck-builder/services/scryfall/client';
import { frontFaceName } from '@/lib/cards/card-text';
import { checkDeckInvariants, type InvariantCheck, type InvariantContext } from './deckInvariants';
import { constrainsToCollection, exceedsBudget, isOwnedBudgetExempt } from './deckFilters';
import { trackedBasicCopies, type FreeBasicCopies } from './freeBasicCopies';
import { isDefaultLandCount } from './targetCounts';
import {
  BASIC_SHORTFALL_CLAUSE,
  countRepairSwapsToBasic,
  nonbasicOverage,
  nonbasicShortfall,
  nonbasicShortfallReason,
  shortfallClause,
  type LandPriceFacts,
} from './deckGeneration/nonbasicShortfallNote';

/**
 * Every invariant check, and the user target it grades (null = not a number
 * the user typed). Typed as a Record so a new check cannot be added without
 * deciding which side it is on; the test walks this map.
 */
export const TARGET_OF_CHECK: Record<InvariantCheck, TargetMiss['key'] | null> = {
  count: null,
  singleton: null,
  'face-name-collision': null,
  'face-name-impostor': null,
  identity: null,
  'dead-in-identity': null,
  'commander-in-99': null,
  'commander-legality': null,
  legality: null,
  banned: null,
  // A forced pick the user chose over a cap carries its own override note.
  'must-include': null,
  'max-price': null,
  budget: 'budget',
  rarity: null,
  'tiny-leaders': null,
  arena: null,
  permanents: null,
  lands: 'lands',
  nonbasic: 'nonbasic',
  'land-in-spell-slot': null,
  'spell-in-land-slot': null,
  // Graded against the generator's own plan, not a typed number.
  'land-count': null,
  // Owned-only strategies are disclosed by collectionRelaxedNames; the partial
  // owned share is the typed target.
  collection: 'owned',
  roles: null,
  'report-roles': null,
  'report-subtypes': null,
  stats: null,
  'game-changers': null,
  'bracket-game-changers': null,
  'empty-buckets': null,
  'theme-fidelity': null,
  'combo-add': null,
  errors: null,
  'build-refusal': null,
  // The stress-matrix checks (deckInvariantsSettings.ts). The over-budget
  // miss above stays on `budget`, any overage; the note's own arithmetic is a
  // checker finding, not a target the report shows.
  locked: null,
  'build-around-seeds': null,
  'budget-note': null,
  'land-range': null,
  'bracket-signals': null,
  'bracket-estimate': null,
  'color-sources': null,
  'report-consistency': null,
  'app-gate': null,
};

/** Why a deck ran out of spells and padded with basics, from what limited it. */
export function poolExhaustionCause(params: {
  collectionConstrains: boolean;
  hasScryfallQuery: boolean;
}): string {
  if (params.collectionConstrains) return 'your collection';
  if (params.hasScryfallQuery) return 'your Scryfall filter';
  return 'your budget and card limits';
}

/** Why the budget converge stopped over budget: the first clause of what it
 *  recorded (the price-data tail stays in budgetNote), else the pool that
 *  limited the swaps. Null when nothing says. */
function budgetCause(
  residual: string | undefined,
  ownedOnly: boolean,
  hasScryfallQuery: boolean
): string | null {
  const first = residual?.split('. ')[0]?.replace(/\.$/, '');
  if (first) return first;
  if (ownedOnly) return 'your collection has no cheaper card that fits';
  if (hasScryfallQuery) return 'your Scryfall filter has no cheaper card that fits';
  return null;
}

const isBasic = (c: { type_line: string }) => c.type_line.includes('Basic');

const BASIC_OF_COLOR: Record<string, string> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
};

const PLURAL: Record<string, string> = { Plains: 'Plains', Wastes: 'Wastes' };
const plural = (basic: string, n = 2) => (n === 1 ? basic : (PLURAL[basic] ?? `${basic}s`));
const list = (items: string[]) =>
  new Intl.ListFormat('en-US', { type: 'conjunction' }).format(items);

/** What kept a deck's basics from filling its land slots: the basics the player
 *  excluded, the ones held to their free copies ("Only mine") with none left,
 *  and the ones that didn't load. Each list names only basics that limited it. */
export interface BasicShortfall {
  excluded: string[];
  /** A basic and its free copies, every one of them already seated. */
  noneFree: { name: string; free: number }[];
  failed: string[];
}

/**
 * E1142: why a deck short of lands could not fill the gap with basics, read
 * per basic of its identity (Wastes for a colorless deck). Null when some basic
 * still had room, since then basics were not what ran out. `free` is the one
 * free-copies answer (freeBasicCopies): a tracked basic is limited by its count,
 * an untracked or unlimited one by nothing but a failed lookup.
 */
export function basicShortfall(
  identity: readonly string[],
  lands: readonly { name: string }[],
  banned: ReadonlySet<string> | undefined,
  free: FreeBasicCopies
): BasicShortfall | null {
  const colored = identity.flatMap((c) => BASIC_OF_COLOR[c] ?? []);
  const basics = colored.length > 0 ? colored : ['Wastes'];
  const limit = trackedBasicCopies(free);
  const out: BasicShortfall = { excluded: [], noneFree: [], failed: [] };
  for (const name of basics) {
    const seated = lands.filter((l) => l.name === name).length;
    if (banned?.has(name)) out.excluded.push(name);
    else if (limit && seated >= limit(name)) out.noneFree.push({ name, free: limit(name) });
    else if (seated === 0) out.failed.push(name);
    else return null;
  }
  return out;
}

/** The shortfall as a clause: "you excluded Plains and have only 5 free Islands,
 *  and too few other lands fit this deck". `short` is what ran out besides the
 *  basic: lands, or (a deck on its land plan that still came up short) cards. */
export function basicShortfallCause(
  why: BasicShortfall,
  colorless: boolean,
  short: 'lands' | 'cards' = 'lands'
): string {
  const you = [
    ...(why.excluded.length > 0 ? [`excluded ${list(why.excluded)}`] : []),
    ...(why.noneFree.length > 0
      ? [
          `have ${list(
            why.noneFree.map(({ name, free }) =>
              free === 0 ? `no free ${plural(name)}` : `only ${free} free ${plural(name, free)}`
            )
          )}`,
        ]
      : []),
  ];
  const parts = [
    ...(you.length > 0 ? [`you ${list(you)}`] : []),
    ...(why.failed.length > 0 ? [`${list(why.failed)} didn't load`] : []),
  ];
  const rest =
    short === 'cards'
      ? 'too few other cards fit this deck'
      : colorless
        ? 'too few other lands that make colorless mana fit this deck'
        : 'too few other lands fit this deck';
  return `${list(parts)}, and ${rest}`;
}

/** What the player can do about it, one sentence per cause. `forRefusal` ends
 *  the exclusion's with "to build it"; a deck that shipped gets "for more lands". */
export function basicShortfallFix(why: BasicShortfall, forRefusal: boolean): string {
  return [
    ...(why.excluded.length > 0
      ? [
          `Take ${list(why.excluded)} off your excluded cards ${forRefusal ? 'to build it' : 'for more lands'}.`,
        ]
      : []),
    ...(why.noneFree.length > 0
      ? [
          `Free up ${list(why.noneFree.map(({ name }) => plural(name)))} in your other decks, or build with Cards from set to “Mine first”.`,
        ]
      : []),
    ...(why.failed.length > 0 ? ['Check your connection and try again.'] : []),
  ].join(' ');
}

/** True when a land-count note already says it delivered exactly `n` lands
 *  ("Delivered 3" is not "Delivered 30"). */
export function saysDelivered(note: string | undefined, n: number): boolean {
  return new RegExp(`\\bDelivered ${n}\\b`).test(note ?? '');
}

/**
 * E1142: what a deck short of lands for want of a basic tells the player. The
 * land slots no basic could take go to other basics, then nonbasics, then
 * spells (the shortage fill), so a full deck runs land-light and `note` says
 * so: the cause, `Delivered N` (the phrase the invariant checker reads as a
 * disclosed land count) and what to do. When even spells ran out, or the
 * lands fall under the app's land floor, there is no deck to save, and
 * `refusal` says why in place of the gate's generic message. Null when the
 * shortfall is not a basic's (basicShortfall).
 */
export function basicShortfallReport(p: {
  identity: readonly string[];
  lands: readonly { name: string }[];
  banned: ReadonlySet<string>;
  freeCopies: FreeBasicCopies;
  plannedLands: number;
  cards: number;
  size: number;
  mtgFormat?: DeckFormat;
  /** The land-count note so far; the result folds into it, `Delivered N` once. */
  landCountNote?: string;
}): { note: string | undefined; refusal?: string } | null {
  const lands = p.lands.length;
  const full = p.cards >= p.size;
  // Land slots no nonbasic fills go to basics whatever the plan (an
  // all-nonbasic plan's included: "N nonbasic slots went to basics"), so a
  // land-light deck whose basics could not pad it is short for want of one.
  // The weekly stress run's Murmuring Mystic deck planned 42 nonbasic lands,
  // found 13, could not pad with its excluded Island, and shipped 13 lands
  // with no word and no refusal. A short deck is short because no basic could
  // pad it however many lands it seated (the last-resort pad seats basics,
  // never an excluded one): the run's Giada Brawl deck seated its 27 planned
  // lands, ran out of spells at 43 of 59 with Plains excluded, and reached the
  // app's gate with no refusal to say why.
  const landsOnPlan = lands >= p.plannedLands;
  if (full && landsOnPlan) return null;
  const why = basicShortfall(p.identity, p.lands, p.banned, p.freeCopies);
  if (!why) return null;
  const colorless = p.identity.length === 0;
  if (landsOnPlan) {
    // The lands are on plan, so the land-count note has nothing to add.
    const cause = basicShortfallCause(why, colorless, 'cards');
    return {
      note: p.landCountNote,
      refusal: `Couldn't build this deck: ${cause}. Only ${p.cards} of its ${p.size} cards fit, ${lands} of them lands. ${basicShortfallFix(why, true)}`,
    };
  }
  const cause = basicShortfallCause(why, colorless);
  const config = DECK_FORMAT_CONFIGS[p.mtgFormat ?? 'commander'];
  const floor = Math.round(config.mainboardSize * GENERATED_LAND_FLOOR_RATIO);
  const delivered = saysDelivered(p.landCountNote, lands)
    ? ''
    : ` Delivered ${lands} land${lands === 1 ? '' : 's'}${full ? ', and spells fill the rest' : ''}.`;
  const note = [
    p.landCountNote,
    `${cause.charAt(0).toUpperCase()}${cause.slice(1)}.${delivered}`,
    basicShortfallFix(why, false),
  ]
    .filter(Boolean)
    .join(' ');
  const refuse = (detail: string) =>
    `Couldn't build this deck: ${cause}. ${detail} ${basicShortfallFix(why, true)}`;
  if (!full) {
    return {
      note,
      refusal: refuse(`Only ${p.cards} of its ${p.size} cards fit, ${lands} of them lands.`),
    };
  }
  if (config.isSingleton && lands < floor) {
    return {
      note,
      refusal: refuse(`Only ${lands} lands fit, under the ${floor} a deck this size needs.`),
    };
  }
  return { note };
}

export function computeTargetMisses(
  deck: GeneratedDeck,
  ctx: InvariantContext,
  built: {
    effectiveNonBasicLandCount?: number;
    budgetResidualReason?: string;
    /** E1147: the land prices the build's note read its budget clause from. */
    landFacts?: LandPriceFacts;
    /** Every card the player excluded (the generator's one banned set). */
    bannedCards?: ReadonlySet<string>;
    /** The build's free-copies answer for basics (freeBasicCopies). */
    freeCopies?: FreeBasicCopies;
  } = {}
): TargetMiss[] {
  const flagged = new Set<TargetMiss['key']>();
  // The misses describe the deck as built, a refused one included: the checker
  // stands its land and count checks down on a refusal (the refusal is the
  // outcome there), and the report still names what came up short.
  for (const v of checkDeckInvariants({ ...deck, buildRefusal: undefined }, ctx)) {
    const key = TARGET_OF_CHECK[v.check];
    if (key) flagged.add(key);
  }
  const cz = ctx.customization;
  const lands = deck.categories.lands ?? [];
  const misses: TargetMiss[] = [];
  const owned = ctx.collectionNames;
  const ownedOnly = constrainsToCollection(cz.collectionStrategy ?? 'full') && !!owned;
  const cards = Object.values(deck.categories).flat();
  const currency = cz.currency ?? 'USD';

  let spend = 0;
  const exempt = !!(cz.ignoreOwnedBudget && owned);
  for (const c of cards) {
    if (isOwnedBudgetExempt(c.name, owned as Set<string> | undefined, exempt)) continue;
    const p = getCardPrice(c, currency);
    spend += p ? parseFloat(p) || 0 : 0;
  }

  if (flagged.has('nonbasic')) {
    const asked = built.effectiveNonBasicLandCount ?? cz.nonBasicLandCount;
    const short = nonbasicShortfall(lands, asked);
    if (short > 0) {
      const reason = nonbasicShortfallReason({
        short,
        repairSwaps: countRepairSwapsToBasic(deck.coherenceRepairs),
        cz,
        ownedOnly,
        spend,
        facts: built.landFacts,
      });
      misses.push({
        key: 'nonbasic',
        asked: Math.min(asked, lands.length),
        got: lands.filter((c) => !isBasic(c)).length,
        cause: shortfallClause(reason, built.landFacts, currency).replace(/\.$/, ''),
      });
    } else if (ownedOnly && nonbasicOverage(lands, asked) > 0) {
      misses.push({
        key: 'nonbasic',
        asked,
        got: lands.filter((c) => !isBasic(c)).length,
        cause: BASIC_SHORTFALL_CLAUSE.replace(/\.$/, ''),
      });
    }
  }

  if (flagged.has('lands')) {
    // An untouched land count is the auto-tune's to move; a typed one is the ask.
    const planned = deck.composition?.lands ?? cz.landCount;
    const asked = isDefaultLandCount(cz) ? planned : cz.landCount;
    const got = lands.length;
    if (got !== asked) {
      // Only a plan that wanted basics can be short for want of one.
      const wantedBasics = (built.effectiveNonBasicLandCount ?? cz.nonBasicLandCount) < asked;
      const why =
        got < asked && wantedBasics
          ? basicShortfall(ctx.colorIdentity, lands, built.bannedCards, built.freeCopies)
          : null;
      const basicCause = why ? basicShortfallCause(why, ctx.colorIdentity.length === 0) : null;
      let cause: string | null = null;
      if (got === planned) cause = 'the count is outside the range this deck size allows';
      else if (got > planned) {
        cause = `${poolExhaustionCause({
          collectionConstrains: ownedOnly,
          hasScryfallQuery: !!cz.scryfallQuery,
        })} left too few spells to fill the deck`;
      } else if (basicCause) {
        // E1142: an excluded basic, a basic with no free copy left, or one that didn't load.
        cause = basicCause;
      } else if (got < asked && ownedOnly && !deck.landCountNote) {
        // E1009: Sythis, owned-only, 8 free Forest and 8 free Plains, shipped 32
        // of 34 lands with no cause. The free basics and the owned nonbasics
        // that fit ran out, and the rest of the deck became spells. A land
        // count the generator explained itself (landCountNote) needs no second one.
        cause = 'your collection has too few lands that fit this deck';
      }
      misses.push({ key: 'lands', asked, got, cause });
    }
  }

  // $0 is a budget, not "no budget". The checker grades a budget by the share
  // it is over, which a $0 ask has no answer for, so any spend misses it here,
  // in cents as exceedsBudget reads money (a float sum of $0.00 prices is 0).
  const overBudget =
    flagged.has('budget') || (cz.deckBudget === 0 && exceedsBudget(spend, cz.deckBudget));
  if (cz.deckBudget != null && overBudget) {
    misses.push({
      key: 'budget',
      asked: cz.deckBudget,
      got: Math.round(spend * 100) / 100,
      cause: budgetCause(built.budgetResidualReason, ownedOnly, !!cz.scryfallQuery),
      currency,
    });
  }

  if (flagged.has('owned') && cz.collectionStrategy === 'partial' && owned) {
    const nonLand = cards.filter((c) => !/Land/.test(c.type_line.split(' // ')[0]));
    const held = nonLand.filter((c) => owned.has(c.name) || owned.has(frontFaceName(c.name)));
    const got = nonLand.length > 0 ? Math.round((100 * held.length) / nonLand.length) : 100;
    const asked = cz.collectionOwnedPercent ?? 0;
    if (got < asked) {
      const eligible = deck.partialOwnedEligibleCount;
      misses.push({
        key: 'owned',
        asked,
        got,
        cause:
          eligible !== undefined
            ? `only ${eligible} of your cards fit this deck`
            : "the cards you own don't fit the deck",
      });
    }
  }

  return misses;
}

/** One miss as a sentence: "Asked for 26 nonbasic lands, got 22, because …". */
export function describeTargetMiss(m: TargetMiss): string {
  const money = (n: number) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency: m.currency ?? 'USD' }).format(n);
  let head: string;
  switch (m.key) {
    case 'nonbasic':
      head = `Asked for ${m.asked} nonbasic ${m.asked === 1 ? 'land' : 'lands'}, got ${m.got}`;
      break;
    case 'lands':
      head = `Asked for ${m.asked} ${m.asked === 1 ? 'land' : 'lands'}, got ${m.got}`;
      break;
    case 'budget':
      head = `Budget of ${money(m.asked)}, deck costs ${money(m.got)}`;
      break;
    case 'owned':
      head = `Asked for ${m.asked}% of your own cards, got ${m.got}%`;
      break;
  }
  return m.cause ? `${head}: ${m.cause}.` : `${head}.`;
}
