/**
 * Cards a commander page lists that generation never pools: EDHREC's
 * `highliftcards` (the page's most distinctive cards, listed nowhere else) and
 * `battles`. Coach reads them for play rates, cuts, protections, gaps and
 * suggestions. The generator must not: routing high-lift cards into its pool
 * failed the quality gate (E1052). So they live in the page's `analysisOnly`,
 * which only the analysis opens.
 */
import type { EDHRECCard, EDHRECCommanderData, ScryfallCard } from '@/deck-builder/types';
import { getByCardName } from '@/lib/cards/card-text';

type Cardlists = EDHRECCommanderData['cardlists'];

/** Cardlist tags parsed into `analysisOnly`, with the card type each implies. */
export const UNPOOLED_TAGS: ReadonlyMap<string, string> = new Map([
  ['highliftcards', 'Unknown'],
  ['battles', 'Battle'],
]);

/** Every unpooled card once (its best row), leaving out what the pool already holds. */
export function unpooledOnly(cards: EDHRECCard[], pooled: Cardlists): EDHRECCard[] {
  const have = new Set([...pooled.allNonLand, ...pooled.lands].map((c) => c.name));
  const best = new Map<string, EDHRECCard>();
  for (const card of cards) {
    if (have.has(card.name)) continue;
    const existing = best.get(card.name);
    if (!existing || card.inclusion > existing.inclusion) best.set(card.name, card);
  }
  return [...best.values()].sort((a, b) => b.inclusion - a.inclusion);
}

/**
 * The page's unpooled lists, parsed by the client's own card parser. `pooled`
 * is what the pool took, so nothing appears twice.
 */
export function parseUnpooled<R>(
  rawLists: Array<{ tag: string; cardviews?: R[] }> | undefined,
  parse: (raw: R, tag: string) => EDHRECCard,
  pooled: Cardlists
): EDHRECCard[] {
  const cards = (rawLists ?? []).flatMap((list) => {
    const type = UNPOOLED_TAGS.get(list.tag.toLowerCase());
    if (!type) return [];
    return (list.cardviews ?? []).map((raw) => ({ ...parse(raw, list.tag), primary_type: type }));
  });
  return unpooledOnly(cards, pooled);
}

const SPELL_TYPES = [
  'Creature',
  'Planeswalker',
  'Instant',
  'Sorcery',
  'Artifact',
  'Enchantment',
  'Battle',
];

/**
 * The page as Coach's suggestion surfaces read it: the unpooled cards join the
 * nonland pool or the lands. EDHREC ships no type line for them, so each one is
 * looked up; a card the lookup can't type stays out of the pools (its play rate
 * still counts, see `buildPlayRateIndex`) rather than being offered as the
 * wrong kind of card.
 */
export async function withUnpooledCards(
  data: EDHRECCommanderData,
  lookup: (names: string[]) => Promise<Map<string, ScryfallCard>>
): Promise<EDHRECCommanderData> {
  const extra = data.analysisOnly ?? [];
  if (extra.length === 0) return data;
  let found: Map<string, ScryfallCard>;
  try {
    found = await lookup(extra.map((c) => c.name));
  } catch {
    return data;
  }
  const spells: EDHRECCard[] = [];
  const lands: EDHRECCard[] = [];
  for (const card of extra) {
    const full = getByCardName(found, card.name);
    const typeLine = full?.card_faces?.[0]?.type_line ?? full?.type_line;
    if (!typeLine) continue;
    if (/\bLand\b/.test(typeLine)) lands.push({ ...card, primary_type: 'Land' });
    else {
      const type = SPELL_TYPES.find((t) => typeLine.includes(t));
      if (type) spells.push({ ...card, primary_type: type });
    }
  }
  const byInclusion = (a: EDHRECCard, b: EDHRECCard) => b.inclusion - a.inclusion;
  return {
    ...data,
    cardlists: {
      ...data.cardlists,
      allNonLand: [...data.cardlists.allNonLand, ...spells].sort(byInclusion),
      lands: [...data.cardlists.lands, ...lands].sort(byInclusion),
    },
  };
}

/** The page with every unpooled row beside the pool, for readers that only want a card's numbers. */
export function withUnpooledRows(data: EDHRECCommanderData): EDHRECCommanderData {
  const extra = data.analysisOnly ?? [];
  if (extra.length === 0) return data;
  return {
    ...data,
    cardlists: { ...data.cardlists, allNonLand: [...data.cardlists.allNonLand, ...extra] },
  };
}
