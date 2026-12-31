/**
 * The Power tab's plain words (STYLE_GUIDE decks § Power tab). The detector,
 * the estimator and the synergy engine keep their own terms and counts; this
 * is the one place they are turned into what a player would say.
 */
import {
  bracketBorderline,
  floorOf,
  bracketsBelow,
  ratingOnlyComboFloor,
  type BracketEstimation,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';
import type { WinCondition, WinConCategory } from '@/deck-builder/services/winConditions/types';

/** "your deck" for its owner, "this deck" on a shared page. */
export type Voice = 'owner' | 'reader';

/** A win path's plain name, for the "Ways to win" list. */
export const PLAIN_PATH: Record<WinConCategory, string> = {
  'infinite-combo': 'Infinite combo',
  'alt-win': 'A card that wins outright',
  mill: 'Running them out of cards',
  poison: 'Poison counters',
  'go-wide': 'Going wide with tokens',
  aristocrats: 'Sacrificing creatures',
  burn: 'Direct damage',
  voltron: 'Commander damage',
  combat: 'Attacking with creatures',
  none: '',
};

/** The same path as it reads inside "It can win by …". */
const BY_PATH: Record<WinConCategory, string> = {
  'infinite-combo': 'an infinite combo',
  'alt-win': 'a card that says you win',
  mill: 'running opponents out of cards',
  poison: 'poison counters',
  'go-wide': 'going wide with tokens',
  aristocrats: 'sacrificing creatures',
  burn: 'direct damage',
  voltron: 'commander damage',
  // A creature count is not a way the deck wins.
  combat: '',
  none: '',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Thassa's Oracle says you win the game." */
function saysYouWin(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} says you win the game.`;
  const shown =
    names.length > 3 ? [...names.slice(0, 3), plural(names.length - 3, 'more card')] : [...names];
  const last = shown.pop();
  return `${shown.join(', ')} and ${last} say you win the game.`;
}

/** What the deck runs, counted by type line, for the sentences that say so. */
export interface Gear {
  equipment: number;
  auras: number;
}

/**
 * One plain sentence on how the deck wins, from the detector's path. No counts
 * from the detector: its lists are built to rank paths, not to be exact, so a
 * number is said only where the type line gives it.
 */
export function winSentence(path: WinCondition, gear?: Gear): string {
  switch (path.category) {
    case 'infinite-combo':
      // Already plain: how many lines, and one of them by name.
      return `${path.label === 'Combo' ? 'Wins with a combo.' : 'Wins with an infinite combo.'} ${path.summary}`;
    case 'alt-win':
      return saysYouWin(path.evidence);
    case 'mill':
      return 'Wins by running opponents out of cards.';
    case 'poison':
      return 'Wins with poison counters.';
    case 'go-wide': {
      const engine = path.summary.match(/^(.+?) makes tokens \(/)?.[1];
      const lead = engine ? ` Tokens keep coming from ${engine.split(',')[0]}.` : '';
      return `Wins by going wide with tokens.${lead}`;
    }
    case 'aristocrats':
      return 'Wins by sacrificing creatures.';
    case 'burn':
      return 'Wins with damage straight to opponents.';
    case 'voltron': {
      // An "enchant creature" Aura may be removal, so no claim about who wears it.
      const has = [
        gear && gear.equipment > 0 && `${gear.equipment} Equipment`,
        gear && gear.auras > 0 && plural(gear.auras, 'Aura'),
      ].filter(Boolean);
      return `Wins with commander damage.${has.length ? ` The deck has ${has.join(' and ')}.` : ''}`;
    }
    case 'combat': {
      // The count is all that is known; "How it wins" leaves this path out.
      const n = Number(path.summary.match(/(\d+) creature/)?.[1] ?? 0);
      return n ? `${n} of the cards are creatures.` : '';
    }
    default:
      return '';
  }
}

/** Paths the page lists without calling any of them the way the deck wins. */
export function otherWaysSentence(paths: readonly WinCondition[]): string {
  const ways = paths
    .filter((p) => p.category !== 'alt-win')
    .map((p) => BY_PATH[p.category])
    .filter(Boolean);
  const joined =
    ways.length > 1
      ? `${ways.slice(0, -1).join(', ')} or ${ways[ways.length - 1]}`
      : (ways[0] ?? '');
  const named = saysYouWin(paths.find((p) => p.category === 'alt-win')?.evidence ?? []);
  return [joined && `It can win by ${joined}.`, named].filter(Boolean).join(' ');
}

/** The one sentence on how the deck wins, or '' when nothing certain is known. */
export function howItWins(
  win: { primary: WinCondition | null; secondary: readonly WinCondition[] } | undefined,
  gear?: Gear
): string {
  if (!win) return '';
  if (!win.primary) return otherWaysSentence(win.secondary);
  return win.primary.category === 'combat' ? '' : winSentence(win.primary, gear);
}

/**
 * The one line for a borderline estimate, with both sides of it, or null when
 * the rules settle the number. No score: what the call turns on, in words.
 */
export function borderlineSentence(est: BracketEstimation): string | null {
  const other = bracketBorderline(est);
  if (other == null) return null;
  if (ratingOnlyComboFloor(est)) {
    return `Close call with Bracket ${other}: Commander Spellbook rates the combo for Bracket 4, but the list has little to find it early.`;
  }
  if (other > est.bracket) {
    return `Close call with Bracket ${other}: the cards are nearly strong enough, but no rule in the list asks for it.`;
  }
  return floorOf(est.hardFloors) >= 4
    ? `Close call with Bracket ${other}: strong cards push it up, though the rules alone say ${other}.`
    : `Close call with Bracket ${other}: strong cards push it up, though no rule in the list does.`;
}

const OURS = "Wizards' rules don't cover this: it is SpellControl's own reading.";

/** Each floor reason's rule, in one short sentence. */
const RULE: ReadonlyArray<[RegExp, (bracket: number) => string]> = [
  [
    /fast mana/i,
    (b) => `Bracket ${b - 1} allows ${b === 5 ? 'up to three' : 'no'} fast mana Game Changers.`,
  ],
  [
    /game changer/i,
    (b) =>
      b === 3
        ? 'Brackets 1 and 2 allow no Game Changers.'
        : `Bracket ${b - 1} allows up to ${b === 5 ? 'six' : 'three'} Game Changers.`,
  ],
  [/land denial/i, () => 'Brackets 1 to 4 allow no mass land denial.'],
  [
    /rules? out Brackets/,
    (b) => `Commander Spellbook rules a combo here out of ${bracketsBelow(b)}.`,
  ],
  [/two-card \+|multi-card/i, () => OURS],
  [/two-card/i, () => 'Brackets 1 to 3 allow no two-card combos.'],
  [/extra turn/i, () => "Brackets 1 to 3 aren't for taking several extra turns."],
];

/**
 * Why the estimate sits above Bracket 2, in one short sentence: the rule that
 * decides it (the fold holds every rule in full), or that strength alone did
 * it. Null at Bracket 2.
 */
export function raisedBecause(est: BracketEstimation): string | null {
  if (est.bracket <= 2) return null;
  if (est.bracket > floorOf(est.hardFloors)) {
    return 'No single rule does this: the strength of the cards raised it.';
  }
  const floor = est.hardFloors.find((f) => f.bracket === est.bracket);
  if (!floor) return null;
  return RULE.find(([re]) => re.test(floor.reason))?.[1](est.bracket) ?? floor.detail ?? null;
}
