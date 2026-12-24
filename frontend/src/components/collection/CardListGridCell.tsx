import type { ReactNode } from 'react';
import type { SetMap } from '@/lib/api';
import { markGroups, type CopyBreakdown } from '@/lib/collection/copy-locations';
import type { CardLocation } from '@/lib/binder/card-locations';
import { setSymbolTitle } from '@/lib/cards/set-symbols';
import type { CubeListing } from '@/lib/cube/cube-listings';
import { CopyPlaces } from '@/components/shared/CopyPlaces';
import { ArtBadge } from '@/components/shared/ArtBadge';
import {
  CardGridCell,
  gridSetLabel,
  type GridCaptionPrefs,
} from '@/components/shared/CardGridCell';
import type { Row } from './card-list-table-config';

interface Props {
  row: Row;
  size: '1x' | '2x' | '3x';
  /** Sort-value caption, or null when the caption pref is off. */
  caption: string | null;
  /** The caption is the card's price (see CardGridCell's priceCaption). */
  priceCaption: boolean;
  captionPrefs: GridCaptionPrefs;
  selectMode: boolean;
  selected: boolean;
  /** Card names shown as more than one printing, which grow a set-code chip. */
  duplicateNames: Set<string>;
  setMap?: SetMap;
  surplusOnly: boolean;
  surplusByName: Map<string, number>;
  /** Where this tile's copies are (breakdownCopies over row.copyIds). */
  places: CopyBreakdown;
  cubeListings: CubeListing[];
  /** Pages and pockets by copyId, for the where-your-copies list. */
  locations: Pick<ReadonlyMap<string, CardLocation>, 'get'>;
  onActivate: () => void;
  menu: ReactNode;
}

/** One collection grid tile: the shared `CardGridCell` plus the two
 *  collection-only corner chips and the marks for where its copies are. Split out of
 *  CardListTable's grid render (T176); it holds no state of its own. */
export function CardListGridCell({
  row: r,
  size,
  caption,
  priceCaption,
  captionPrefs,
  selectMode,
  selected,
  duplicateNames,
  setMap,
  surplusOnly,
  surplusByName,
  places,
  cubeListings,
  locations,
  onActivate,
  menu,
}: Props) {
  const setLabel = gridSetLabel(r.card, captionPrefs);
  // Two collection-only corner chips beside the ×qty badge: a
  // set code when the same name appears as several printings
  // (redundant while the set caption is on), and the surplus
  // count while the "Tradeable surplus" filter is active.
  const set =
    setLabel === null && duplicateNames.has(r.card.name)
      ? {
          code: r.card.setCode.toUpperCase(),
          title: setSymbolTitle({
            setCode: r.card.setCode,
            setName: r.card.setName || setMap?.[r.card.setCode.toUpperCase()]?.name,
            collectorNumber: r.card.collectorNumber,
            rarity: r.card.rarity,
          }),
        }
      : undefined;
  const surplus = surplusOnly ? surplusByName.get(r.card.name) : undefined;
  // A stack with a place draws everything on one plate (CopyPlaces' lead);
  // one in no place keeps the plain ×qty corner and its chips.
  const plated = markGroups(places, cubeListings).length > 0;
  const dupChip = set ? (
    <ArtBadge className="collection-grid-set" title={set.title}>
      {set.code}
    </ArtBadge>
  ) : null;
  const surplusChip = surplus ? (
    <ArtBadge
      className="collection-grid-surplus"
      title={`${surplus} unallocated ${surplus === 1 ? 'copy' : 'copies'} beyond your kept copy`}
    >
      {surplus} free
    </ArtBadge>
  ) : null;
  return (
    <CardGridCell
      card={r.card}
      qty={r.qty}
      size={size}
      caption={caption}
      priceCaption={priceCaption}
      setLabel={setLabel}
      selectMode={selectMode}
      selected={selected}
      onActivate={onActivate}
      menu={menu}
      cornerExtras={
        dupChip || surplusChip ? (
          <>
            {dupChip}
            {surplusChip}
          </>
        ) : null
      }
      badgesHoldCorner={plated}
      badges={
        plated ? (
          <CopyPlaces
            card={r.card}
            breakdown={places}
            listedIn={cubeListings}
            locations={locations}
            placement="art"
            interactive={!selectMode}
            lead={{ qty: r.qty, set, surplus, proxy: !!r.card.proxy }}
          />
        ) : null
      }
    />
  );
}
