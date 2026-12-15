// E1142: why a deck's basics could not fill its land slots, and what the
// player is told: the note on a deck that ships and the refusal on one that
// can't. A leaf, so the generator, the target-miss report and the invariant
// checker (which re-renders a refusal to hold it to the deck) share one copy.
import type { DeckFormat } from '@/deck-builder/types';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import { GENERATED_LAND_FLOOR_RATIO } from '@/lib/deck/deck-validation';
import { trackedBasicCopies, type FreeBasicCopies } from './freeBasicCopies';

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

/** The basics a deck of this identity fills with: Wastes for a colorless one. */
export function basicsOf(identity: readonly string[]): string[] {
  const colored = identity.flatMap((c) => BASIC_OF_COLOR[c] ?? []);
  return colored.length > 0 ? colored : ['Wastes'];
}

/**
 * E1142: why a deck short of lands could not fill the gap with basics, read
 * per basic of its identity (Wastes for a colorless deck). Null when some basic
 * still had room, since then basics were not what ran out. `free` is the one
 * free-copies answer (freeBasicCopies): a tracked basic is limited by its count,
 * an untracked or unlimited one by nothing but a failed lookup, read from
 * `failed` and never guessed from a basic with no copy seated.
 */
export function basicShortfall(
  identity: readonly string[],
  lands: readonly { name: string }[],
  banned: ReadonlySet<string> | undefined,
  free: FreeBasicCopies,
  /** Basics whose lookup failed during the build (state.failedBasics). */
  failed?: ReadonlySet<string>
): BasicShortfall | null {
  const basics = basicsOf(identity);
  const limit = trackedBasicCopies(free);
  const out: BasicShortfall = { excluded: [], noneFree: [], failed: [] };
  for (const name of basics) {
    const seated = lands.filter((l) => l.name === name).length;
    if (banned?.has(name)) out.excluded.push(name);
    else if (limit && seated >= limit(name)) out.noneFree.push({ name, free: limit(name) });
    else if (seated === 0 && failed?.has(name)) out.failed.push(name);
    else return null;
  }
  return out;
}

/** The shortfall as a clause: "you excluded Plains and have only 5 free Islands,
 *  and too few other lands fit this deck". `short` is what ran out besides the
 *  basic: lands, or (a deck on its land plan that still came up short) spells. */
export function basicShortfallCause(
  why: BasicShortfall,
  colorless: boolean,
  short: 'lands' | 'spells' = 'lands'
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
    short === 'spells'
      ? 'too few spells fit this deck'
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
  failed?: ReadonlySet<string>;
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
  const why = basicShortfall(p.identity, p.lands, p.banned, p.freeCopies, p.failed);
  if (!why) return null;
  const colorless = p.identity.length === 0;
  if (landsOnPlan) {
    // The lands are on plan, so the land-count note has nothing to add.
    const cause = basicShortfallCause(why, colorless, 'spells');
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
