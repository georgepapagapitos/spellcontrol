import { modernScryfallImage } from '@spellcontrol/deck-metrics';
import { useCollectionStore } from '@/store/collection';
import type { EnrichedCard, Finish } from '@/types';
import { type ThumbVersion, useCardThumb } from './card-thumbs';

/**
 * Which printing stands for a card NAME when the player owns it: the one rule
 * the suggestion carousel and the row thumbnails both follow, so the art a row
 * shows is the art its preview opens on. Before this, the carousel opened on the
 * owned printing (a Secret Lair copy, say) while the row resolved the name to
 * Scryfall's default printing, and the two disagreed for every owned card.
 */

/** The WebP size segment that stands for each {@link ThumbVersion}. */
const WEBP_SEGMENT: Record<ThumbVersion, string> = {
  small: 'thumb',
  normal: 'grid',
  large: 'display',
  art_crop: 'art',
};

const FINISH_RANK: Record<Finish, number> = { foil: 3, etched: 2, nonfoil: 1 };

/** Each collection's best copy by lowercased name, built on the first lookup.
 *  Every row thumbnail asks on every render: reading the whole collection each
 *  time made a sheet of rows take a third of a second to repaint on a slow
 *  phone with 13,000 cards (E1230). */
const bestByName = new WeakMap<readonly EnrichedCard[], Map<string, EnrichedCard>>();

function indexByName(owned: readonly EnrichedCard[]): Map<string, EnrichedCard> {
  const index = new Map<string, EnrichedCard>();
  for (const c of owned) {
    if (!c.scryfallId) continue;
    const lower = c.name.toLowerCase();
    const held = index.get(lower);
    if (!held || (FINISH_RANK[c.finish] ?? 1) > (FINISH_RANK[held.finish] ?? 1))
      index.set(lower, c);
  }
  return index;
}

/** The best owned physical copy for a card name, preferring foil > etched >
 *  nonfoil. Undefined when the card isn't in the collection, so suggestions and
 *  unowned cards fall back to name resolution. */
export function bestOwnedCopyByName(
  name: string,
  owned: readonly EnrichedCard[] = useCollectionStore.getState().cards
): EnrichedCard | undefined {
  let index = bestByName.get(owned);
  if (!index) bestByName.set(owned, (index = indexByName(owned)));
  return index.get(name.toLowerCase());
}

/** An owned copy's CDN image at `version`. Reads the stored image when there is
 *  one, else builds the CDN path from the printing id (Scryfall's image paths
 *  are keyed by it), so a copy imported without image fields still matches. */
export function ownedCopyImage(copy: EnrichedCard, version: ThumbVersion): string {
  const segment = WEBP_SEGMENT[version];
  const stored = copy.imageNormal ?? copy.imageSmall ?? copy.imageLarge;
  // A stored JPEG URL is read as its WebP twin (E1088), then re-sized.
  if (stored)
    return modernScryfallImage(stored).replace(
      /\/(thumb|grid|display|crop|art|small|normal|large|art_crop)\//,
      `/${segment}/`
    );
  const id = copy.scryfallId;
  return `https://cards.scryfall.io/${segment}/front/${id[0]}/${id[1]}/${id}.webp`;
}

/** The owned printing's image for `name`, or undefined when it isn't owned.
 *  Subscribes to the collection, so a row repaints when the copy arrives. */
export function useOwnedPrintingImage(
  name: string | undefined,
  version: ThumbVersion
): string | undefined {
  return useCollectionStore((s) => {
    if (!name) return undefined;
    const copy = bestOwnedCopyByName(name, s.cards);
    return copy ? ownedCopyImage(copy, version) : undefined;
  });
}

/** {@link useCardThumb} for a surface whose tap opens the suggestion carousel:
 *  the owned printing when there is one, else the default printing by name. */
export function useOwnedCardThumb(
  name: string | undefined,
  version: ThumbVersion = 'normal'
): string | undefined {
  const owned = useOwnedPrintingImage(name, version);
  const byName = useCardThumb(owned ? undefined : name, version);
  return owned ?? byName;
}
