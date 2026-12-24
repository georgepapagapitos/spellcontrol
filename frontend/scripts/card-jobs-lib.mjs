// Builds card-jobs.json: the small per-card index the deck view's "Similar
// cards" section ranks from. Per commander-legal card: color identity, EDHREC
// popularity rank, and the oracle tags that say what the card DOES. The full
// otag-index.json keeps every community tag and no identity or rank.

/** Tags about printing cycles, names, trivia or card shape, never a job. */
const NOT_A_JOB =
  /^(cycle|card-names|namesake|meme|flavor|french-vanilla|virtual-french|single-|drawback|triggered-ability|activated-ability|static-ability|repeatable-crime|cheaper-than-mv|more-expensive-than-mv|alternative-cost|intervening-if|flowstone|quadratic|exponential|inverted-effects|manaless-value|refund|full-refund|rhystic|hybrid|vanilla|fun-ruling|alliteration|type-errata|unique-type-line|draft-signpost|invitational|color-break)|achievement|storyline|stackable|-effect$|^(blue|red|white|black|green)-/;

export const isJobTag = (slug) => !NOT_A_JOB.test(slug);

/**
 * @param {{ generatedAt: string, tags: { s: string }[], cards: Record<string, number[]> }} otags
 *   the name-keyed oracle tag index (otag-index.json).
 * @param {Iterable<{ name: string, color_identity?: string[], edhrec_rank?: number,
 *   legalities?: Record<string, string> }>} cards Scryfall oracle cards.
 */
export function buildCardJobs(otags, cards) {
  // A tag only one card carries can never be shared.
  const uses = new Map();
  for (const ids of Object.values(otags.cards)) {
    for (const i of ids) uses.set(i, (uses.get(i) ?? 0) + 1);
  }
  const slugs = [];
  const slugIndex = new Map();
  const out = {};
  const legal = [...cards]
    .filter((c) => c.legalities?.commander === 'legal')
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const card of legal) {
    const ids = [];
    for (const i of otags.cards[card.name] ?? []) {
      const slug = otags.tags[i]?.s;
      if (!slug || uses.get(i) < 2 || !isJobTag(slug)) continue;
      let j = slugIndex.get(slug);
      if (j === undefined) {
        j = slugs.push(slug) - 1;
        slugIndex.set(slug, j);
      }
      ids.push(j.toString(36));
    }
    const identity = (card.color_identity ?? []).join('');
    const rank = card.edhrec_rank ? card.edhrec_rank.toString(36) : '';
    out[card.name] = `${identity}|${rank}|${ids.join(' ')}`;
  }
  return { generatedAt: otags.generatedAt, tags: slugs, cards: out };
}
