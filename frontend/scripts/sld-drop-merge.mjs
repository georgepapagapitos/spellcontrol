// Pure helper for refresh-sld-drops.mjs: refuse a refresh that loses too much of
// the committed number -> drop map. No network, no fs.
//
// This used to also carry the committed membership forward when upstream stopped
// listing bonus cards by number. Pack codes are now resolved to one drop per card
// (sld-drop-packs.mjs), so a rebuild reproduces them on its own and a mapping
// upstream deliberately removes stays removed.

/** Largest share of the committed number/drop pairs a refresh may lose (after
 *  carry-forward and the date prune). Measured 2026-10: the legitimate churn
 *  of a refresh is the date-pruned misfilings, under 1% of ~2,400 pairs, so 2%
 *  (~49 pairs) leaves room for that and still stops a structural change, which
 *  loses hundreds. */
export const MAX_SHRINK_RATIO = 0.02;

/**
 * A drop's identity across spellings: lowercase, `&` read as "and", everything
 * but letters and digits dropped. Upstream respells product names without
 * changing the drop (mtg-sealed-content 3ff5e027d3 and c004cef77c, 2026-11-05:
 * "Jim Hensons" became "Jim Henson's", "Dungeons and Dragons" became
 * "Dungeons & Dragons", "Air Bender" became "Airbender"), and an exact-name
 * comparison read those 334 unchanged pairs as lost (E1129).
 *
 * The app's `?drop=` lookup normalizes the same way: frontend/src/lib/cards/
 * sld-drops.ts `sldDropKey`. A Node script can't import that TypeScript module,
 * so the three lines are duplicated; change both together.
 */
export const dropKey = (name) =>
  String(name)
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '');

/**
 * Key → the one drop name it stands for. Two different names under one key
 * would merge two drops into one identity and hide a real loss, so that throws
 * instead (the --allow-shrink override still applies).
 */
function namesByKey(drops, label) {
  const out = new Map();
  for (const { name } of drops) {
    const key = dropKey(name);
    const seen = out.get(key);
    if (seen !== undefined && seen !== name) {
      throw new Error(
        `Two ${label} Secret Lair drops share the normalized key "${key}": ` +
          `"${seen}" and "${name}". The shrink guard can't tell them apart.`
      );
    }
    out.set(key, name);
  }
  return out;
}

const pairKeys = (drops) =>
  new Set(drops.flatMap((d) => d.numbers.map((n) => `${dropKey(d.name)}\t${n}`)));

/**
 * Throw when `next` lost more than `maxRatio` of `previous`'s number/drop pairs.
 * A pair counts as kept when the same number is in a drop with the same
 * `dropKey`, so a respelled drop is a rename, not a loss; a renamed drop that
 * also sheds numbers still loses those pairs. Returns
 * `{ before, lost, renames }` otherwise: `lost` as "name\tnumber" with the
 * committed spelling, `renames` as `{ from, to, numbers }` (pairs carried over).
 * Gains are not netted against losses: a refresh that swaps 100 pairs for 100
 * others still rewrote the map.
 */
export function assertNoShrink(next, previous, maxRatio = MAX_SHRINK_RATIO) {
  const prevDrops = previous ?? [];
  const prevNames = namesByKey(prevDrops, 'committed');
  const nextNames = namesByKey(next, 'refreshed');
  const before = pairKeys(prevDrops);
  if (before.size === 0) return { before: 0, lost: [], renames: [] };
  const after = pairKeys(next);
  const lost = [...before]
    .filter((k) => !after.has(k))
    .map((k) => {
      const [key, number] = k.split('\t');
      return `${prevNames.get(key)}\t${number}`;
    });

  const renames = [];
  for (const drop of prevDrops) {
    const key = dropKey(drop.name);
    const to = nextNames.get(key);
    if (to === undefined || to === drop.name) continue;
    const numbers = drop.numbers.filter((n) => after.has(`${key}\t${n}`)).length;
    renames.push({ from: drop.name, to, numbers });
  }

  if (lost.length > before.size * maxRatio) {
    const sample = lost
      .slice(0, 5)
      .map((k) => k.replaceAll('\t', ' #'))
      .join(', ');
    throw new Error(
      `Secret Lair drop map lost ${lost.length} of ${before.size} number/drop pairs ` +
        `(limit ${(maxRatio * 100).toFixed(0)}%), e.g. ${sample}. ` +
        'Suspect an upstream format change. Re-run with --allow-shrink to write anyway.'
    );
  }
  return { before: before.size, lost, renames };
}
