/**
 * Which fields of a synced row only make sense together. A save rebased onto a
 * newer row (changed-rows.ts) takes a whole group from itself when any field in
 * it changed, so the result is never a mix neither device had: a cube's cards
 * from one and its reservations from the other (E1201).
 *
 * Every field of every kind is listed, so a new one does not type-check until
 * it is put in a group or marked independent (`null`).
 */
import type { SavedCube } from '@/store/cube';
import type { BinderDef, EnrichedCard, ListDef } from '@/types/index';
import type { EntityKind } from './entity-store';
import type { ImportHistoryEntry } from './local-cards';

type Groups<T> = Record<keyof Required<T>, string | null>;

const CARD: Groups<EnrichedCard> = {
  // Which printing this copy is, and everything read off that printing.
  scryfallId: 'printing',
  name: 'printing',
  oracleId: 'printing',
  setCode: 'printing',
  setName: 'printing',
  collectorNumber: 'printing',
  rarity: 'printing',
  finish: 'printing',
  foil: 'printing',
  cmc: 'printing',
  typeLine: 'printing',
  colorIdentity: 'printing',
  colors: 'printing',
  edhrecRank: 'printing',
  manaCost: 'printing',
  oracleText: 'printing',
  legalities: 'printing',
  imageSmall: 'printing',
  imageNormal: 'printing',
  imageNormalBack: 'printing',
  imageLarge: 'printing',
  imageLargeBack: 'printing',
  frameEffects: 'printing',
  fullArt: 'printing',
  borderColor: 'printing',
  layout: 'printing',
  finishes: 'printing',
  promoTypes: 'printing',
  releasedAt: 'printing',
  sldDrop: 'printing',
  sldDropReleasedAt: 'printing',
  // An amount and its currency.
  acquiredPrice: 'paid',
  acquiredCurrency: 'paid',
  priceOverride: 'override',
  priceOverrideCurrency: 'override',
  // Where the copy came from.
  importId: 'source',
  sourceCategory: 'source',
  sourceFormat: 'source',
  copyId: null,
  condition: null,
  language: null,
  notes: null,
  altered: null,
  proxy: null,
  misprint: null,
  updatedAt: null,
  // Never on a synced row.
  purchasePrice: null,
  pricedAt: null,
  tags: null,
  spareCopy: null,
};

const BINDER: Groups<BinderDef> = {
  // Which copies are in it: a copy is pinned or excluded, not both.
  mode: 'members',
  pinnedCopyIds: 'members',
  pinnedKeys: 'members',
  excludedCopyIds: 'members',
  excludedKeys: 'members',
  manualOrder: 'members',
  manualKeys: 'members',
  // How they run across pages: break depth and value orders index the sorts.
  sorts: 'pages',
  sortValueOrders: 'pages',
  sectionMode: 'pages',
  pageBreakDepth: 'pages',
  packSections: 'pages',
  sparePockets: 'pages',
  id: null,
  name: null,
  position: null,
  filterGroups: null,
  pocketSize: null,
  doubleSided: null,
  fixedCapacity: null,
  color: null,
  tradeable: null,
  isSample: null,
  hideDeckAllocated: null,
  keepPrintingsTogether: null,
  lastReviewedSnapshot: null,
  coverScryfallId: null,
  createdAt: null,
  updatedAt: null,
};

const CUBE: Groups<SavedCube> = {
  // The list, what reserves copies for it, and what a rebuild keeps.
  cube: 'cube',
  size: 'cube',
  picks: 'cube',
  isPhysical: 'cube',
  locked: 'cube',
  banned: 'cube',
  settings: 'cube',
  suppliers: 'cube',
  id: null,
  name: null,
  savedAt: null,
};

const LIST: Groups<ListDef> = {
  // A rule list computes its members; a plain one stores them.
  entries: 'contents',
  rule: 'contents',
  kind: 'contents',
  id: null,
  name: null,
  order: null,
  createdAt: null,
  updatedAt: null,
};

const IMPORT: Groups<ImportHistoryEntry> = {
  id: null,
  name: null,
  count: null,
  format: null,
  addedAt: null,
  isSample: null,
};

/** `whole`: not rebased, the save keeps its own row. */
export const FIELD_GROUPS: Record<EntityKind, Record<string, string | null> | 'whole'> = {
  card: CARD,
  import: IMPORT,
  list: LIST,
  binder: BINDER,
  cube: CUBE,
  // A deck clash is the server's to report.
  deck: 'whole',
  // Play history is the server's own record; nothing edits these rows.
  game: 'whole',
};
