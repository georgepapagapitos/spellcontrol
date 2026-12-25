/**
 * The Power tab's plain words (STYLE_GUIDE decks § Power tab). The detector,
 * the estimator and the synergy engine keep their own terms and counts; this
 * is the one place they are turned into what a player would say.
 */
import {
  bracketBorderline,
  floorOf,
  ratingOnlyComboFloor,
  type BracketEstimation,
} from '@/deck-builder/services/deckBuilder/bracketEstimator';
import type { AxisKey } from '@/deck-builder/services/synergy/axes';
import type { WinCondition, WinConCategory } from '@/deck-builder/services/winConditions/types';

/** "your deck" for its owner, "this deck" on a shared page. */
export type Voice = 'owner' | 'reader';

/** Engine axes whose own names are deck-building slang. */
const PLAIN_AXIS: Partial<Record<AxisKey, string>> = {
  tribal: 'Creature types',
  superfriends: 'Planeswalkers',
  enchantress: 'Enchantments',
  landfall: 'Lands',
};

/** A theme's plain name: "Tokens / go-wide" reads "Tokens". A known creature
 *  type names the creature-type theme. */
export function plainAxisLabel(
  axis: { axis: AxisKey; label: string },
  tribe?: string | null
): string {
  if (axis.axis === 'tribal' && tribe) return tribe;
  return PLAIN_AXIS[axis.axis] ?? axis.label.split(' / ')[0];
}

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
const cards = (n: number) => plural(n, 'card');

/** The first number before `word` in a detector summary, or 0. */
function figure(summary: string, word: string): number {
  const m = summary.match(new RegExp(`(\\d+) ${word}`));
  return m ? Number(m[1]) : 0;
}

const sentence = (parts: Array<string | false>, joiner: string, tail = '.') => {
  const said = parts.filter(Boolean);
  return said.length > 0 ? ` ${said.join(joiner)}${tail}` : '';
};

/** "Thassa's Oracle says you win the game." */
function saysYouWin(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} says you win the game.`;
  const shown =
    names.length > 3 ? [...names.slice(0, 3), plural(names.length - 3, 'more card')] : [...names];
  const last = shown.pop();
  return `${shown.join(', ')} and ${last} say you win the game.`;
}

/**
 * One plain sentence on how the deck wins, from the detector's path and its
 * summary's counts. A summary that no longer parses falls back to the path
 * alone, never to the detector's own wording.
 */
export function winSentence(path: WinCondition, voice: Voice): string {
  const s = path.summary;
  switch (path.category) {
    case 'infinite-combo':
      // Already plain: how many lines, and one of them by name.
      return `${path.label === 'Combo' ? 'Wins with a combo.' : 'Wins with an infinite combo.'} ${s}`;
    case 'alt-win':
      return saysYouWin(path.evidence);
    case 'mill': {
      const n = figure(s, 'mill');
      return `Wins by running opponents out of cards.${n ? ` ${cards(n)} mill or add to it.` : ''}`;
    }
    case 'poison': {
      const n = figure(s, 'infect');
      return `Wins with poison counters.${n ? ` ${cards(n)} use them.` : ''}`;
    }
    case 'go-wide': {
      const makers = figure(s, 'token maker');
      const pumps = figure(s, 'anthem');
      const engine = s.match(/^(.+?) makes tokens \(/)?.[1];
      const lead = engine ? ` Tokens keep coming from ${engine.split(',')[0]}.` : '';
      const team = voice === 'owner' ? 'your team' : 'its team';
      return `Wins by going wide.${lead}${sentence(
        [
          makers > 0 && `${cards(makers)} ${makers === 1 ? 'makes' : 'make'} tokens`,
          pumps > 0 && `${cards(pumps)} ${pumps === 1 ? 'pumps' : 'pump'} ${team}`,
        ],
        ' and '
      )}`;
    }
    case 'aristocrats': {
      const outlets = figure(s, 'sacrifice outlet');
      const pays = figure(s, 'payoff');
      const drains = figure(s, 'drain');
      return `Wins by sacrificing creatures.${sentence(
        [
          outlets > 0 && `${cards(outlets)} can sacrifice`,
          pays > 0 && `${cards(pays)} reward it`,
          drains > 0 && `${cards(drains)} drain opponents`,
        ],
        ', '
      )}`;
    }
    case 'burn': {
      const spells = figure(s, 'direct-damage spell');
      const engines = figure(s, 'damage engine');
      return `Wins with damage straight to opponents.${sentence(
        [spells > 0 && plural(spells, 'spell'), engines > 0 && plural(engines, 'permanent')],
        ' and ',
        ' deal it.'
      )}`;
    }
    case 'voltron': {
      const gear = figure(s, 'equipment');
      const auras = figure(s, 'aura');
      // An "enchant creature" Aura may be removal, so no claim about who wears it.
      const owned = sentence(
        [gear > 0 && `${gear} Equipment`, auras > 0 && plural(auras, 'Aura')],
        ' and '
      );
      return `Wins with commander damage.${owned && ` The deck has${owned}`}`;
    }
    case 'combat': {
      const n = figure(s, 'creature');
      // The count is all that is known; "How it wins" leaves this path out.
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
  voice: Voice
): string {
  if (!win) return '';
  if (!win.primary) return otherWaysSentence(win.secondary);
  return win.primary.category === 'combat' ? '' : winSentence(win.primary, voice);
}

/**
 * The one line for a borderline estimate, with both sides of it, or null when
 * the rules settle the number. No score: what the call turns on, in words.
 */
export function borderlineSentence(est: BracketEstimation): string | null {
  const other = bracketBorderline(est);
  if (other == null) return null;
  if (ratingOnlyComboFloor(est)) {
    return `Close call with Bracket ${other}: Commander Spellbook rates the combo Ruthless, but the list has little to find it early.`;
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
  [/fast mana/i, (b) => `Bracket ${b - 1} allows ${b === 5 ? 'up to three' : 'none'} of these.`],
  [
    /game changer/i,
    (b) =>
      b === 3
        ? 'Brackets 1 and 2 allow no Game Changers.'
        : `Bracket ${b - 1} allows up to ${b === 5 ? 'six' : 'three'} Game Changers.`,
  ],
  [/land denial/i, () => 'Brackets 1 to 4 allow no mass land denial.'],
  [/two-card \+|multi-card/i, () => OURS],
  [/two-card/i, () => 'Brackets 1 to 3 allow no two-card combos.'],
  [/extra turn/i, () => "Brackets 1 to 3 aren't for taking several extra turns."],
  [/stax/i, () => OURS],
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
