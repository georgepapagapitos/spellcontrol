/**
 * Whether a commander cares about creatures dying or being sacrificed. Sacrifice
 * alone isn't aristocrats: Ragost and Ygra sacrifice Food.
 */
import { parseCard, resolveCreatureType, type CardLike } from './text';

const DEATHS =
  /\b(?:creature|permanent)s?\b[^.]*\b(?:dies|die|dying)\b|\bsacrifices? (?:(?:x|a|an|another|two|one or more) )?(?:other |nontoken )?(?:creature|permanent)s?\b/;

export function caresAboutDeaths(commanders: readonly CardLike[]): boolean {
  return commanders.some((c) => {
    const { oracle } = parseCard(c);
    if (DEATHS.test(oracle)) return true;
    // "Sacrifice X Squirrels": a creature type is a creature.
    const fed = oracle.match(/\bsacrifice (?:x|a|an|another|two) ([a-z']+)/);
    return !!fed && resolveCreatureType(fed[1]) !== undefined && fed[1] !== 'food';
  });
}

/** A commander whose sacrifices are Food: the sacrifice engine goes unnamed. */
export function feedsOnFood(commanders: readonly CardLike[]): boolean {
  return (
    !caresAboutDeaths(commanders) && commanders.some((c) => /\bfoods?\b/.test(parseCard(c).oracle))
  );
}
