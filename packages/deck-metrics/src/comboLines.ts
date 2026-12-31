// Combo classification for the bracket estimator: which complete combos count
// toward the combo floor, which floor Bracket 4 on their own, and how many
// independent lines a set of combos makes. Split out of index.ts (file size
// ratchet); index.ts re-exports the public names.
import type { DetectedCombo } from './index';

/**
 * Commander Spellbook's number (`spellbookBracket`, Spellbook 8.1) is the lowest
 * bracket that allows a combo or leaves it to a judgment call. 3, 4 and 5 rule
 * the brackets below out, so they are floors. 1 and 2 never are.
 */
const LOWEST_NUMBERED_FLOOR = 3;

/** A result that wins the game or goes infinite, in Spellbook's wording
 *  ("Infinite colorless mana", "Near-infinite lifeloss", "Each opponent loses
 *  the game"). "You can't lose the game" is neither. */
const WINS_OR_LOOPS = /infinite|^(?!.*can't).*\b(wins?|loses?) the game/i;

/**
 * Two named cards that win or loop: Brackets 1 to 3 allow none (December 14,
 * 2026), though Spellbook leaves many of them to the table. An unnamed-card
 * requirement (`--` in the id) is a third card, met or not. The commander
 * counts as one of the two when it is a named piece.
 */
export function isSureTwoCardCombo(
  combo: Pick<DetectedCombo, 'comboId' | 'cardCount' | 'results'>
): boolean {
  return (
    combo.cardCount === 2 &&
    !combo.comboId.includes('--') &&
    combo.results.some((r) => WINS_OR_LOOPS.test(r))
  );
}

/**
 * The floor a combo with Spellbook's number sets, 0 for none: that number from 3
 * up, and at least 4 for a sure two-card combo. Nothing else raises it.
 *
 * One exception to the two-card rule: a pair Spellbook had tagged Exhibition or
 * Core before 8.1 (the ingest keeps that tag) and still numbers 1 or 2 sets no
 * floor. A person rated it fine at Brackets 1 and 2, and nothing since says
 * otherwise. A pair with no tag, such as one added since, has no such rating.
 */
export function numberedComboFloor(
  combo: Pick<
    DetectedCombo,
    'comboId' | 'cardCount' | 'results' | 'spellbookBracket' | 'bracketTag'
  >
): number {
  const n = combo.spellbookBracket ?? 0;
  const floor = n >= LOWEST_NUMBERED_FLOOR ? n : 0;
  const exempt = floor === 0 && LOW_POWER_COMBO_TAGS.has(combo.bracketTag ?? '');
  return isSureTwoCardCombo(combo) && !exempt ? Math.max(floor, 4) : floor;
}

/** The brackets a floor at `bracket` (2 to 5) rules out, in words. */
export function bracketsBelow(bracket: number): string {
  if (bracket <= 2) return 'Bracket 1';
  return bracket === 3 ? 'Brackets 1 and 2' : `Brackets 1 to ${bracket - 1}`;
}

/**
 * Data ingested before Spellbook 8.1 carries no number, only its old tags, and
 * reads exactly as before through the rules below.
 *
 * Spellbook's old bracket tags for combos it rated as fine at Bracket 1–2:
 * `E` Exhibition (a loop that does not end the game on its own, e.g. Hullbreaker
 * Horror + Sol Ring, Gravecrawler + Phyrexian Altar) and `C` Core (a
 * precon-level finisher, e.g. The World Tree + Maskwood Nexus). These never set
 * a floor.
 *
 * The December 2026 update bars two-card combos in Brackets 1-3 by intent
 * ("you intended for those combos to happen"), without saying "infinite" or
 * "wins", and leaves each combo's call to classification. These two tags stay
 * exempt by ruling D2 (2026-12-14): a Sol Ring + Hullbreaker Horror loop is not
 * what the ban targets, and counting one would now floor a precon at 4. Spellbook's per-combo tag IS that call,
 * so the floor follows the tag rather than re-deciding from produces[]: an
 * S-tagged loop that only draws cards still floors, and a two-card infinite-mana
 * combo does too. Measured 2026-09-24 (E382): overriding the tag from produces[]
 * moved 0 decks for draw-only loops and, for every non-winning label, took
 * Jump Scare! from 4 to 2 and broke the 195/197 floor agreement with Spellbook.
 * "Doesn't end the game" is the win-condition detector's question, not this one.
 *
 * Counting them did real damage: a 197-precon calibration run (2026-09-23)
 * floored 14 precons on E/C combos alone, and "Everyone's Invited!" reached
 * Bracket 4 on seven of them. Untagged combos still count (conservative).
 * They still add power: see SOFT_SCORE.enginePer.
 */
const LOW_POWER_COMBO_TAGS = new Set(['E', 'C']);

/**
 * Does this combo need a card we can't name? Spellbook variant ids are the named
 * card ids, then `--` and the ids of "template" requirements ("an instant or
 * sorcery that untaps a creature"). A template is a Scryfall query, resolved
 * against the deck by `resolveComboTemplates` (template-query.ts) wherever the
 * caller has the deck's cards to check it against — `templatesSatisfied` is
 * that answer. Without it (deck generation's EDHREC-sourced combos, or an
 * estimation persisted before the field existed) the requirement stays
 * unverified, the same conservative default this had before resolution shipped.
 */
export function needsUnnamedCard(
  combo: Pick<DetectedCombo, 'comboId' | 'templatesSatisfied'>
): boolean {
  return combo.comboId.includes('--') && combo.templatesSatisfied !== true;
}

/** Does this combo count toward the combo floor? One predicate for the
 *  estimator and for Bracket Fit's "break this combo" list, so the coach never
 *  cuts a piece of a combo that isn't raising the bracket. */
export function countsTowardComboFloor(combo: DetectedCombo): boolean {
  if (!combo.isComplete || needsUnnamedCard(combo)) return false;
  if (combo.spellbookBracket != null) return numberedComboFloor(combo) > 0;
  return !LOW_POWER_COMBO_TAGS.has(combo.bracketTag ?? '');
}

/**
 * No number only: a counted combo that uses the commander plus at most this many other cards
 * floors at Bracket 4 outright. The commander is always available, so the deck
 * only has to draw the rest, and Commander Spellbook rates every such combo
 * Ruthless (it did for Satya + Lightning Runner and for Zimone + Yedora + one
 * more). Matched to Spellbook by ruling of 2026-09-23.
 */
const COMMANDER_COMBO_MAX_OTHER_PIECES = 2;

/** Is this the commander plus at most two other cards (see above)? */
export function isCommanderCombo(combo: DetectedCombo, commanders: ReadonlySet<string>): boolean {
  return (
    combo.cards.some((p) => commanders.has(p)) &&
    combo.cards.filter((p) => !commanders.has(p)).length <= COMMANDER_COMBO_MAX_OTHER_PIECES
  );
}

/**
 * Does this combo floor the deck at Bracket 4 or higher by itself, whatever else
 * the deck runs? With Spellbook's number, `numberedComboFloor` says so. Without
 * it: true for every counted two-card combo (the December 2026 update bars
 * two-card combos in Brackets 1-3, whatever Spellbook rates them) and for a
 * commander combo. (A deck can also reach the B4 combo floor through several
 * three-card lines plus tutors, mana acceleration or redundancy; that depends
 * on the whole list, so it isn't a property of one combo.) Bracket Fit breaks
 * these first when the target is Bracket 3 or lower.
 */
export function floorsAtFourAlone(
  combo: DetectedCombo,
  commanderNames: readonly string[] = []
): boolean {
  if (!countsTowardComboFloor(combo)) return false;
  if (combo.spellbookBracket != null) return numberedComboFloor(combo) >= 4;
  if (combo.cardCount <= 2) return true;
  return isCommanderCombo(combo, new Set(commanderNames));
}

/**
 * How many independent combo engines the deck has: every group of lines that
 * runs through one shared card counts once, since one cut or one counterspell
 * stops them all. Four combos that all need Gorma, the Gullet are one engine
 * (that floored the Witherbloom Pestilence precon at B4); two separate packages
 * of four are two engines, not five. Hubs are taken heaviest first, ties by
 * name so the answer doesn't depend on input order. An exempt piece (the
 * commander) is always available, so lines through it don't collapse.
 */
export function independentLines(
  combos: readonly DetectedCombo[],
  weight: (c: DetectedCombo) => number,
  exempt: ReadonlySet<string>
): number {
  let remaining = [...combos];
  let lines = 0;
  for (;;) {
    const shared = new Map<string, { weight: number; count: number }>();
    for (const c of remaining) {
      for (const piece of new Set(c.cards)) {
        if (exempt.has(piece)) continue;
        const e = shared.get(piece) ?? { weight: 0, count: 0 };
        e.weight += weight(c);
        e.count += 1;
        shared.set(piece, e);
      }
    }
    const hub = [...shared.entries()]
      .filter(([, e]) => e.count >= 2)
      .sort(([a, x], [b, y]) => y.weight - x.weight || a.localeCompare(b))[0];
    if (!hub) break;
    const [piece, e] = hub;
    lines += Math.min(1, e.weight);
    remaining = remaining.filter((c) => !c.cards.includes(piece));
  }
  return lines + remaining.reduce((sum, c) => sum + weight(c), 0);
}
