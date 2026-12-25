import { modernScryfallImage, reconcileGameChangerFlag } from '@spellcontrol/deck-metrics';
import type { ScryfallCard } from '@/deck-builder/types';
import type { SlimCard, SlimCardFace } from './types';

/**
 * Derive a Scryfall art-crop URL from a full-card image URL. The slim bundle
 * only carries the `normal` image, but Scryfall CDN URLs differ solely by the
 * size segment (`.../grid/...` vs `.../art/...`), so the crop is a pure
 * string swap. Any of the JPEG card sizes swaps: a Coach row can carry the
 * `small` image, and swapping only `/normal/` squeezed that whole card into
 * an art-crop box (E415). URLs with no such segment pass through unchanged.
 */
export function scryfallArtCrop(imageNormal: string): string {
  // The JPEG art_crop retires 2027-01-01 (E1088), so the crop is the WebP `art`.
  return modernScryfallImage(imageNormal).replace(
    /\/(thumb|grid|display|crop|small|normal|large)\//,
    '/art/'
  );
}

/**
 * Inflate a SlimCard back into a ScryfallCard-shaped object so existing
 * consumers (deck builder, card lists, combo UI) don't need to learn about
 * the slim shape. Fields the slim payload doesn't carry (`set_name`, the
 * rich price object) are filled with safe defaults. `rarity` is carried by
 * slim payloads built by builder v3+; older payloads fall back to 'common'.
 */
export function slimToScryfall(s: SlimCard): ScryfallCard {
  const card: ScryfallCard = {
    id: s.scryfallId,
    oracle_id: s.oracleId,
    name: s.name,
    mana_cost: s.manaCost,
    cmc: s.cmc,
    type_line: s.typeLine,
    // Payloads stored before E1247 dropped empty text. A card with a type line
    // and no faces to hold its text has none.
    oracle_text: s.oracleText ?? (s.typeLine && !s.faces ? '' : undefined),
    colors: s.colors,
    color_identity: s.colorIdentity,
    keywords: s.keywords ?? [],
    produced_mana: s.producedMana,
    rarity: s.rarity ?? 'common', // pre-v3 slim payloads dropped rarity
    layout: s.layout,
    set: s.set,
    set_name: s.setName ?? s.set,
    collector_number: s.collectorNumber,
    edhrec_rank: s.edhrecRank,
    image_uris: s.imageNormal
      ? {
          small: modernScryfallImage(s.imageSmall ?? s.imageNormal),
          normal: modernScryfallImage(s.imageNormal),
          large: modernScryfallImage(s.imageLarge ?? s.imageNormal),
          // ScryfallCard's image_uris type marks these as required; png/
          // border_crop are never rendered, so pass the normal URL through.
          png: modernScryfallImage(s.imageLarge ?? s.imageNormal),
          border_crop: modernScryfallImage(s.imageNormal),
          // art_crop IS rendered (deck thumbnails) — derive the real crop so we
          // don't show the full card frame where a cropped art is expected.
          art_crop: scryfallArtCrop(s.imageNormal),
        }
      : undefined,
    card_faces: s.faces?.map(slimFaceToScryfall),
    prices: {
      usd: s.usdPrice ?? null,
      usd_foil: null,
      usd_etched: null,
      eur: s.eurPrice ?? null,
      eur_foil: null,
      tix: null,
    },
    legalities: {
      commander: s.legalities.commander ?? 'not_legal',
      ...s.legalities,
    },
  };
  // The bulk on this device may predate the latest Game Changer update (E1153).
  if (reconcileGameChangerFlag(s.name, s.isGameChanger)) card.isGameChanger = true;
  if (s.tokens && s.tokens.length > 0) card.tokens = s.tokens;
  return card;
}

function slimFaceToScryfall(f: SlimCardFace): NonNullable<ScryfallCard['card_faces']>[number] {
  return {
    name: f.name,
    mana_cost: f.manaCost,
    type_line: f.typeLine ?? '',
    oracle_text: f.oracleText ?? (f.typeLine ? '' : undefined),
    colors: f.colors,
    image_uris: f.imageNormal
      ? {
          small: modernScryfallImage(f.imageSmall ?? f.imageNormal),
          normal: modernScryfallImage(f.imageNormal),
          large: modernScryfallImage(f.imageLarge ?? f.imageNormal),
          art_crop: scryfallArtCrop(f.imageNormal),
        }
      : undefined,
  };
}
