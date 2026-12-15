// The precon label under the December 14, 2026 bracket scheme: the contents
// floor read from Commander Spellbook's /estimate-bracket answer and the
// official Game Changer list. Shared by build-fixtures.mjs (a full rebuild from
// raw sources) and relabel.mjs (a relabel of the committed corpus, whose
// decklists and Spellbook answers are frozen).
//
// It is a MINIMUM from contents, the same as before the update:
//  - Spellbook's deck tag: E/C -> 2, O/P/S -> 3, R -> 4. The tag was assigned
//    under the October 2025 scheme, so it never says 5 on its own.
//  - Game Changers on the official list: 1-3 -> 3, 4-6 -> 4, 7+ -> 5.
//  - Permanent Fast Mana Game Changers: 1-3 -> 4, 4+ -> 5.
//  - Mass land denial Spellbook flags -> 5 (Brackets 1-4 allow none).
//  - Two or more extra-turn cards Spellbook flags -> 4.
//  - A combo Spellbook counts (not Exhibition/Core, ruling D2) that is two
//    cards, or the commander plus at most two more -> 4 (Brackets 1-3 allow no
//    two-card combos).

const SB_TAG_BRACKET = { E: 2, C: 2, O: 3, P: 3, S: 3, R: 4 };
const LOW_POWER = new Set(['E', 'C']);
const front = (n) => n.split(' // ')[0];

/**
 * @param names every card name in the list, commanders included
 * @param commanders the commander names
 * @param sb `{tag, landDenial[], extraTurns[], combos['T:A + B', ...]}` or undefined
 * @param gc the official Game Changer names
 * @param fastManaGc the official Permanent Fast Mana Game Changer names (front faces)
 */
export function preconLabel(names, commanders, sb, gc, fastManaGc) {
  const why = [];
  let label = 2;
  const lift = (to, reason) => {
    label = Math.max(label, to);
    why.push(reason);
  };

  const gcIn = [...new Set(names)].filter((n) => gc.has(n) || gc.has(front(n)));
  const gcFronts = [...new Set(gcIn.map(front))];
  if (gcFronts.length > 0) {
    const n = gcFronts.length;
    lift(
      n >= 7 ? 5 : n >= 4 ? 4 : 3,
      `${n} Game Changer${n === 1 ? '' : 's'} on the official list`
    );
  }
  const fast = gcFronts.filter((n) => fastManaGc.has(n));
  if (fast.length > 0) {
    lift(
      fast.length >= 4 ? 5 : 4,
      `${fast.length} Permanent Fast Mana Game Changer${fast.length === 1 ? '' : 's'}`
    );
  }
  if (sb) {
    const t = SB_TAG_BRACKET[sb.tag];
    if (t) lift(t, `Commander Spellbook rates the list ${sb.tag}`);
    if (sb.tag === 'B') why.push('B means a banned card; the label rests on the other contents');
    if (sb.landDenial.length > 0) lift(5, 'mass land denial Spellbook flags');
    if (sb.extraTurns.length >= 2)
      lift(4, `${sb.extraTurns.length} extra-turn cards Spellbook flags`);
    const cmd = new Set(commanders);
    const floors = sb.combos.filter((c) => {
      const [tag, pieces] = [c.slice(0, c.indexOf(':')), c.slice(c.indexOf(':') + 1).split(' + ')];
      if (LOW_POWER.has(tag)) return false;
      if (pieces.length <= 2) return true;
      return pieces.some((p) => cmd.has(p)) && pieces.filter((p) => !cmd.has(p)).length <= 2;
    });
    if (floors.length > 0) {
      lift(4, `a two-card or commander combo Spellbook counts (${floors[0].slice(2)})`);
    }
  }
  return { label, labelSource: why.join('; ') || 'Battlecruiser baseline' };
}

export const PRECON_LABEL_RULE =
  'max(2, Commander Spellbook /estimate-bracket tag (E/C -> 2, O/P/S -> 3, R -> 4), Game Changers on the official list (1-3 -> 3, 4-6 -> 4, 7+ -> 5), Permanent Fast Mana Game Changers (1-3 -> 4, 4+ -> 5), mass land denial Spellbook flags -> 5, two or more extra-turn cards Spellbook flags -> 4, a combo Spellbook counts (not E/C) of two cards or the commander plus at most two -> 4). The December 14, 2026 scheme. Bracket 2 (Battlecruiser) is the baseline for a modern precon; the label is a MINIMUM from contents, not a read of how the list plays.';
