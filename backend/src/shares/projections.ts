/**
 * Public projections for shared resources. These shape the payload that goes
 * over the wire on `GET /api/shares/public/:token` — i.e. what a friend (or
 * search engine, or scraper) sees when they open a share link.
 *
 * The owner's stored shape (StoredCollection / BinderDef / Deck / ListDef in
 * the frontend, or raw JSONB on the server) carries internal fields that are
 * either noise (importId, lastReviewedSnapshot, pinnedKeys) or owner-only
 * affordances (pinned copyIds, manual order shadows). Projecting drops those
 * so the public shape is a stable, narrower contract — easy to evolve the
 * stored shape without changing what's exposed.
 *
 * Note: input shapes are typed as `unknown`-ish records because per-entity
 * `data` JSONB is opaque to the backend (see routes/sync.ts). Projection
 * functions are defensive — missing/extra fields are tolerated; only the
 * projected fields are guaranteed. The materialized owner view passed in by
 * shares/context.ts mirrors the legacy `user_data` shape so these projectors
 * don't need to know that sync moved to per-row storage.
 */

import {
  anyBinderUsesSpareCopies,
  decorateWithSpareCopies,
  materializeBinders,
  type BinderDef,
  type EnrichedCard,
  type SetMap,
} from '@spellcontrol/binder-routing';
import type { GameEvent } from '@spellcontrol/game-core';
import {
  asBracketScheme,
  modernScryfallImage,
  type BracketScheme,
} from '@spellcontrol/deck-metrics';
import { signatureMissesCombos } from './bracket-floor';
import { anyBinderUsesTagRules, decorateCardsWithTags } from './card-tags';
import { anyBinderUsesSetSorts, decorateCardsWithSldDrops } from './card-sld-drops';
import { anyBinderUsesReleaseDateSort, decorateCardsWithReleaseDates } from './card-release-dates';

/** Owner identity passed to every project* function — same shape everywhere
 *  so a display-name preference propagates uniformly across share kinds. */
export interface ShareOwner {
  username: string;
  displayName: string | null;
}

export interface PublicCard {
  name: string;
  scryfallId: string;
  oracleId?: string;
  setCode: string;
  setName: string;
  collectorNumber: string;
  rarity: string;
  finish: 'nonfoil' | 'foil' | 'etched';
  foil: boolean;
  condition?: string;
  language?: string;
  altered?: boolean;
  proxy?: boolean;
  misprint?: boolean;
  purchasePrice: number;
  cmc?: number;
  typeLine?: string;
  colorIdentity?: string[];
  colors?: string[];
  imageSmall?: string;
  imageNormal?: string;
  imageNormalBack?: string;
  layout?: string;
  manaCost?: string;
  /**
   * Fields the shared-view filter matches on (oracle text / format legality /
   * treatment / border). `legalities` is trimmed to the formats the filter
   * offers (see FILTERABLE_FORMATS) to keep the public payload lean.
   */
  oracleText?: string;
  legalities?: Record<string, string>;
  frameEffects?: string[];
  fullArt?: boolean;
  borderColor?: string;
  /** Profile collection only (never on /s/:token links): EDHREC popularity rank. */
  edhrecRank?: number;
  /** Profile collection, owner and accepted friends only: this exact copy is
   *  claimed by one of the owner's decks or physical cubes. A boolean; never a
   *  deck id or name. */
  inDeck?: boolean;
  /** Same audience: the owner has a free copy of this card beyond the one they
   *  keep (`summarizeCardUse`, the friend hub's "spare"). */
  spare?: boolean;
  /** Per-copy quantity is always 1 — this is a per-physical-copy shape. */
}

export interface PublicCollection {
  ownerUsername: string;
  ownerDisplayName: string | null;
  uploadedAt?: number;
  cards: PublicCard[];
}

export interface PublicListEntry {
  name: string;
  scryfallId: string;
  setCode: string;
  collectorNumber: string;
  finish: 'nonfoil' | 'foil' | 'etched';
  oracleId?: string;
  quantity: number;
  /** Owner's note. v1 includes by design — see share-scope question. */
  note?: string;
  /** Owner's target price. v1 includes by design. */
  targetPrice?: number;
  /** Currency the target price was entered in; absent = USD. */
  currency?: 'USD' | 'EUR';
}

export interface PublicList {
  ownerUsername: string;
  ownerDisplayName: string | null;
  id: string;
  name: string;
  entries: PublicListEntry[];
  updatedAt?: number;
}

export interface PublicDeckCard {
  /** Inline ScryfallCard from the deck slot. Owner's stored shape already
   *  carries everything we need; we pass it through minus null/undefineds. */
  card: unknown;
}

export interface PublicDeck {
  ownerUsername: string;
  ownerDisplayName: string | null;
  id: string;
  name: string;
  format: string;
  commander: unknown;
  partnerCommander: unknown;
  cards: PublicDeckCard[];
  sideboard: PublicDeckCard[];
  color: string;
  /**
   * Deck-describing analysis, projected so a visitor sees the same Stats and
   * Power tabs the owner does (unified deck view). Everything here describes
   * the DECK. The owner's coaching surfaces — `gapAnalysis`, `hiddenGems`,
   * `optimizeSwaps`, `costPlan`, `bracketFit`, `misfits`, `aiScope` — describe
   * what the OWNER should do next against their OWN collection, and are
   * deliberately withheld. That split is the contract; `projections.test.ts`
   * asserts the withheld half never appears in a payload.
   */
  averageSalt?: number;
  bracketEstimation?: unknown;
  /** The estimate ran before the combo match answered, so it is only a floor.
   *  Derived from the owner-private `gradeBracketSignature`, which stays withheld. */
  bracketEstimateIsFloor?: boolean;
  /** Owner's self-declared bracket; wins over the estimate on every surface. */
  bracketOverride?: 1 | 2 | 3 | 4 | 5 | null;
  /** The scheme `bracketOverride` was stated under (E1153); absent = legacy. */
  bracketScheme?: BracketScheme;
  /** The owner's cover card by name (pickDeckCover); display-only. */
  coverCardName?: string;
  deckGrade?: { letter: string; headline: string };
  /** 0-100 PlanScore with sub-scores — the Power tab's headline number. */
  planScore?: unknown;
  /** Producer↔payoff axis balance; drives the Power tab's Engine panel. */
  synergyAnalysis?: unknown;
  /** Detected win paths; drives the Power tab's Win conditions panel. */
  winConditions?: unknown;
  /** Card names the owner hand-marked as a win condition (display-only). */
  winConTags?: string[];
  /** Role have/want counts + per-role subtype tallies (Stats breakdowns). */
  roleCounts?: Record<string, number>;
  roleTargets?: Record<string, number>;
  rampSubtypeCounts?: Record<string, number>;
  removalSubtypeCounts?: Record<string, number>;
  boardwipeSubtypeCounts?: Record<string, number>;
  cardDrawSubtypeCounts?: Record<string, number>;
  /** Per-card EDHREC inclusion % — the "why this card" row chip. */
  cardInclusionMap?: Record<string, number>;
  /** EDHREC's sample size for this commander (its own `numDecks`). */
  edhrecNumDecks?: number | null;
  /** Owner-pinned archetype; wins over the live derivation on the identity card. */
  archetypeOverride?: string | null;
  /** Generated decks only: how the build measured up to its intent. */
  buildReport?: unknown;
  /** Generated decks only: per-category target counts for the section gauges. */
  categoryTargets?: unknown;
  saltiestCards?: Array<{ name: string; salt: number }>;
  /** Provenance when the deck came from a known MTG product (a precon).
   *  `setName`/`releaseDate` are stamped on the house account's precons
   *  (precons/precon-deck.ts), which credit the product rather than a person. */
  sourceProduct?: {
    code: string;
    fileName: string;
    name: string;
    setName?: string;
    releaseDate?: string;
  };
  /** Long-form strategy notes (rendered client-side via markdown-lite). Capped
   *  to 5000 chars on this public projection only — the owner's own local
   *  copy has no such cap. Absent when the owner never wrote one. */
  primer?: string;
  /** True only when `primer` above was actually cut by the 5000-char cap —
   *  lets a renderer distinguish "genuinely ends here" from "cut off
   *  mid-sentence" without guessing from the raw length. */
  primerTruncated?: boolean;
  /** Copy lineage, stamped once at copy time — see store/decks.ts. */
  /** `official`: the origin is published by the house account, verified
   *  server-side (shares/lineage.ts), never read from the stored blob. */
  forkedFrom?: { slug: string; ownerUsername: string; deckName: string; official?: true };
  updatedAt?: number;
}

/** One grouped section of a shared binder (color / type / rarity / … bucket). */
export interface PublicBinderSection {
  key: string;
  label: string;
  /** Color-pip styling — present only when the binder groups by color. */
  pip?: { background: string; border: string };
  cards: PublicCard[];
  /**
   * Per-card group label, parallel to `cards`. Present only for merged
   * sections, where `label` is a joined run of every group on the shared
   * pages and so says nothing useful about one card.
   */
  cardLabels?: string[];
}

export interface PublicBinder {
  ownerUsername: string;
  ownerDisplayName: string | null;
  id: string;
  name: string;
  color: string;
  /**
   * The binder's live contents, grouped into the same sections the owner
   * sees. Physical pagination (BinderPage) is dropped — a shared web view
   * renders a sectioned grid, not a pocket layout.
   */
  sections: PublicBinderSection[];
  totalCards: number;
  /** Sum of purchasePrice across the binder — a Scryfall-snapshot approximation. */
  totalValue: number;
  updatedAt?: number;
}

/** One card in a shared cube — oracle-level, plus the "why" (its color bucket). */
export interface PublicCubeCard {
  name: string;
  oracleId: string;
  colors: string[];
  cmc: number;
  typeLine: string;
  /** ColorBucket the card was slotted into (W/U/B/R/G/multicolor/colorless/land). */
  bucket: string;
  reason: string;
}

export interface PublicCubeGap {
  severity: 'short' | 'note';
  text: string;
}

export interface PublicCube {
  ownerUsername: string;
  ownerDisplayName: string | null;
  id: string;
  name: string;
  size: number;
  cards: PublicCubeCard[];
  /** Achieved count per color bucket — drives the balance display. */
  byBucket: Record<string, number>;
  /** Target count per color bucket — the "good cubes run this" comparison. */
  targetByBucket: Record<string, number>;
  gaps: PublicCubeGap[];
  shortfall: number;
  poolSize: number;
  savedAt?: number;
}

type AnyRecord = Record<string, unknown>;

export function asRecord(x: unknown): AnyRecord | null {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as AnyRecord) : null;
}

export function asString(x: unknown): string | undefined {
  return typeof x === 'string' && x.length > 0 ? x : undefined;
}

function asNumber(x: unknown): number | undefined {
  return typeof x === 'number' && Number.isFinite(x) ? x : undefined;
}

function asBool(x: unknown): boolean | undefined {
  return typeof x === 'boolean' ? x : undefined;
}

function asStringArray(x: unknown): string[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out = x.filter((s): s is string => typeof s === 'string');
  return out.length > 0 ? out : undefined;
}

/**
 * Coerce a `Record<string, number>` tally (role counts, subtype counts,
 * inclusion percentages). Drops non-numeric values rather than trusting a
 * synced blob's shape; returns undefined for an empty/absent map so the field
 * is omitted from the payload entirely.
 */
function asCountMap(x: unknown): Record<string, number> | undefined {
  const r = asRecord(x);
  if (!r) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(r)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Coerce the `{ name, salt }[]` saltiest-cards list. */
function asSaltList(x: unknown): Array<{ name: string; salt: number }> | undefined {
  if (!Array.isArray(x)) return undefined;
  const out: Array<{ name: string; salt: number }> = [];
  for (const entry of x) {
    const r = asRecord(entry);
    if (!r) continue;
    const name = asString(r.name);
    const salt = asNumber(r.salt);
    if (name && salt !== undefined) out.push({ name, salt });
  }
  return out.length > 0 ? out : undefined;
}

/** Coerce the 1-5 bracket scale; anything else reads as "not set". */
function asBracket(x: unknown): 1 | 2 | 3 | 4 | 5 | undefined {
  return x === 1 || x === 2 || x === 3 || x === 4 || x === 5 ? x : undefined;
}

function asFinish(x: unknown): 'nonfoil' | 'foil' | 'etched' {
  return x === 'foil' || x === 'etched' ? x : 'nonfoil';
}

/**
 * Formats the shared-view filter can query. `legalities` is projected down to
 * just these keys so the public payload doesn't ship all ~20 Scryfall formats
 * per card for filters that can only ask about seven. Mirrors
 * SHARED_FORMAT_OPTIONS in the frontend FilterFieldEditor.
 */
const FILTERABLE_FORMATS = [
  'standard',
  'pioneer',
  'modern',
  'legacy',
  'vintage',
  'commander',
  'pauper',
] as const;

/** Trim a card's legalities to the filterable formats (non-empty string values).
 *  Shared with the friend-collection projection (routes/friends.ts) so both
 *  public card surfaces expose the same format set. */
export function pickLegalities(raw: unknown): Record<string, string> | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const out: Record<string, string> = {};
  for (const fmt of FILTERABLE_FORMATS) {
    const v = asString(rec[fmt]);
    if (v) out[fmt] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Coerce a record's values to numbers, dropping non-finite entries. */
function numberMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  const rec = asRecord(raw);
  if (rec) {
    for (const [k, v] of Object.entries(rec)) {
      const n = asNumber(v);
      if (n !== undefined) out[k] = n;
    }
  }
  return out;
}

/** Find an item by its `id` field in an array of unknown records. */
function findInArray(arr: unknown, id: string): unknown {
  if (!Array.isArray(arr)) return null;
  return arr.find((item) => {
    const r = asRecord(item);
    return r && asString(r.id) === id;
  });
}

/**
 * ⚠️ This is a field ALLOWLIST for public consumption — every key is copied
 * explicitly, so a new `EnrichedCard` field stays private until added here.
 * Keep it that way for `acquiredPrice` (cost basis): what someone paid for a
 * card is private financial data, not part of a shared binder. `purchasePrice`
 * below is the market price, which is public Scryfall reference data.
 */
/**
 * How long a deck name may be anywhere the public sees it (board E342).
 *
 * The editor's rename input is capped at the same number and the sync route
 * takes the name as opaque JSONB, so a name this long only arrives from an
 * older client or a hand-written payload — but it arrives: a 400-character
 * name titled the browser tab, filled the `og:title`, set the hero `h1` and
 * stretched the /u/ tile. 80 is what Moxfield allows.
 *
 * The STORED name is left alone. It is the user's data, and truncating what
 * someone already saved is a worse trade than truncating how it is displayed.
 */
export const DECK_NAME_MAX = 80;

/** A deck name trimmed to what a title, an og tag or a tile can carry. */
export function clampDeckName(name: string): string {
  return name.length <= DECK_NAME_MAX ? name : name.slice(0, DECK_NAME_MAX).trimEnd();
}

/**
 * Can the public view render this collection row / list entry at all?
 *
 * This is `projectCard`'s own guard, exported so a caller that only needs a
 * COUNT agrees with the page by construction. The collection unfurl used to
 * count raw rows while the page counted projected ones, so a single
 * unrenderable row (the dev account has one: a name with `scryfallId: ''`)
 * made the link preview say 11,533 cards over a page that said 11,532 — board
 * E343. Counting is the only reason this is separate from `projectCard`:
 * materializing 11.5k objects to answer "how many" is what the og lookup's
 * "small constant-time read" comment exists to avoid.
 */
export function isProjectableCard(raw: unknown): boolean {
  const r = asRecord(raw);
  return !!r && !!asString(r.name) && !!asString(r.scryfallId);
}

/** Deck slots are rendered by `card` alone — `projectSlots`' own guard. */
export function isProjectableSlot(raw: unknown): boolean {
  const s = asRecord(raw);
  return !!s && !!s.card;
}

/** How many of `raw`'s entries the public view would actually render. */
export function countProjectable(raw: unknown, ok: (x: unknown) => boolean): number {
  return Array.isArray(raw) ? raw.reduce((n, x) => (ok(x) ? n + 1 : n), 0) : 0;
}

export function projectCard(raw: unknown): PublicCard | null {
  const r = asRecord(raw);
  if (!r || !isProjectableCard(r)) return null;
  const name = asString(r.name)!;
  const scryfallId = asString(r.scryfallId)!;
  return {
    name,
    scryfallId,
    oracleId: asString(r.oracleId),
    setCode: asString(r.setCode) ?? '',
    setName: asString(r.setName) ?? '',
    collectorNumber: asString(r.collectorNumber) ?? '',
    rarity: asString(r.rarity) ?? '',
    finish: asFinish(r.finish),
    foil: asBool(r.foil) ?? false,
    condition: asString(r.condition),
    language: asString(r.language),
    altered: asBool(r.altered),
    proxy: asBool(r.proxy),
    misprint: asBool(r.misprint),
    purchasePrice: asNumber(r.purchasePrice) ?? 0,
    cmc: asNumber(r.cmc),
    typeLine: asString(r.typeLine),
    colorIdentity: asStringArray(r.colorIdentity),
    colors: asStringArray(r.colors),
    // Stored rows still carry the JPEG URLs Scryfall retires on 2027-01-01.
    imageSmall: modernScryfallImage(asString(r.imageSmall)),
    imageNormal: modernScryfallImage(asString(r.imageNormal)),
    imageNormalBack: modernScryfallImage(asString(r.imageNormalBack)),
    layout: asString(r.layout),
    manaCost: asString(r.manaCost),
    oracleText: asString(r.oracleText),
    legalities: pickLegalities(r.legalities),
    frameEffects: asStringArray(r.frameEffects),
    fullArt: asBool(r.fullArt),
    borderColor: asString(r.borderColor),
  };
}

/**
 * `decorate` lets one caller add fields to each projected copy from its raw
 * row without widening what every other caller (share links) emits.
 */
export function projectCollection(
  owner: ShareOwner,
  collection: unknown,
  decorate?: (raw: Record<string, unknown>, card: PublicCard) => void
): PublicCollection {
  const r = asRecord(collection);
  const rawCards = r && Array.isArray(r.cards) ? r.cards : [];
  const cards: PublicCard[] = [];
  for (const raw of rawCards) {
    const p = projectCard(raw);
    if (p) {
      if (decorate) decorate(asRecord(raw)!, p);
      cards.push(p);
    }
  }
  return {
    ownerUsername: owner.username,
    ownerDisplayName: owner.displayName,
    uploadedAt: r ? asNumber(r.uploadedAt) : undefined,
    cards,
  };
}

export function projectList(owner: ShareOwner, listRaw: unknown): PublicList | null {
  const r = asRecord(listRaw);
  if (!r) return null;
  const id = asString(r.id);
  const name = asString(r.name);
  if (!id || !name) return null;
  const rawEntries = Array.isArray(r.entries) ? r.entries : [];
  const entries: PublicListEntry[] = [];
  for (const raw of rawEntries) {
    const e = asRecord(raw);
    if (!e) continue;
    if (!isProjectableCard(e)) continue;
    const entryName = asString(e.name)!;
    const sid = asString(e.scryfallId)!;
    entries.push({
      name: entryName,
      scryfallId: sid,
      setCode: asString(e.setCode) ?? '',
      collectorNumber: asString(e.collectorNumber) ?? '',
      finish: asFinish(e.finish),
      oracleId: asString(e.oracleId),
      quantity: asNumber(e.quantity) ?? 1,
      note: asString(e.note),
      targetPrice: asNumber(e.targetPrice),
      currency: e.currency === 'EUR' ? 'EUR' : e.currency === 'USD' ? 'USD' : undefined,
    });
  }
  return {
    ownerUsername: owner.username,
    ownerDisplayName: owner.displayName,
    id,
    name,
    entries,
    updatedAt: asNumber(r.updatedAt),
  };
}

const PRIMER_MAX = 5000;

/** Defensively parse a stored `forkedFrom` blob — a well-formed object needs
 *  all three string fields; anything else (missing field, wrong type,
 *  malformed shape) coerces to `undefined` rather than a partial object.
 *  The stored `official` flag is dropped: the blob is the owner's own data, so
 *  a public view gets `official` only from `verifyLineage` (shares/lineage.ts),
 *  which checks who published the origin. */
function pickForkedFrom(
  raw: unknown
): { slug: string; ownerUsername: string; deckName: string } | undefined {
  const r = asRecord(raw);
  if (!r) return undefined;
  const slug = asString(r.slug);
  const ownerUsername = asString(r.ownerUsername);
  const deckName = asString(r.deckName);
  return slug && ownerUsername && deckName ? { slug, ownerUsername, deckName } : undefined;
}

export function projectDeck(owner: ShareOwner, deckRaw: unknown): PublicDeck | null {
  const r = asRecord(deckRaw);
  if (!r) return null;
  const id = asString(r.id);
  const rawName = asString(r.name);
  if (!id || !rawName) return null;
  const name = clampDeckName(rawName);
  // DeckCard already wraps `card: ScryfallCard` and `slotId` — for public,
  // only the card data matters (slotId is owner-side).
  const projectSlots = (xs: unknown): PublicDeckCard[] => {
    if (!Array.isArray(xs)) return [];
    const out: PublicDeckCard[] = [];
    for (const slot of xs) {
      const s = asRecord(slot);
      if (isProjectableSlot(s)) out.push({ card: s!.card });
    }
    return out;
  };
  const rawPrimer = asString(r.primer);
  const primer = rawPrimer?.slice(0, PRIMER_MAX);
  return {
    ownerUsername: owner.username,
    ownerDisplayName: owner.displayName,
    id,
    name,
    format: asString(r.format) ?? 'commander',
    commander: r.commander ?? null,
    partnerCommander: r.partnerCommander ?? null,
    cards: projectSlots(r.cards),
    sideboard: projectSlots(r.sideboard),
    color: asString(r.color) ?? '#888',
    averageSalt: asNumber(r.averageSalt),
    bracketEstimation: r.bracketEstimation,
    bracketEstimateIsFloor: signatureMissesCombos(r.gradeBracketSignature) || undefined,
    bracketOverride: asBracket(r.bracketOverride),
    // The viewer reads the override in today's scheme off this stamp (E1153).
    bracketScheme: asBracketScheme(r.bracketScheme),
    coverCardName: asString(r.coverCardName),
    deckGrade: (() => {
      const g = asRecord(r.deckGrade);
      if (!g) return undefined;
      const letter = asString(g.letter);
      const headline = asString(g.headline);
      return letter && headline ? { letter, headline } : undefined;
    })(),
    // Deck-describing analysis (see the PublicDeck doc). The owner's coaching
    // fields — gapAnalysis / hiddenGems / optimizeSwaps / costPlan /
    // bracketFit / misfits / aiScope — are absent by omission: this projection
    // is an allowlist, so a new Deck field is withheld until someone adds it
    // here on purpose.
    // Scored without all its card lookups: not the deck's score (E1218).
    planScore: String(r.gradeBracketSignature).endsWith('#partial')
      ? undefined
      : (r.planScore ?? undefined),
    synergyAnalysis: r.synergyAnalysis ?? undefined,
    winConditions: r.winConditions ?? undefined,
    winConTags: asStringArray(r.winConTags),
    roleCounts: asCountMap(r.roleCounts),
    roleTargets: asCountMap(r.roleTargets),
    rampSubtypeCounts: asCountMap(r.rampSubtypeCounts),
    removalSubtypeCounts: asCountMap(r.removalSubtypeCounts),
    boardwipeSubtypeCounts: asCountMap(r.boardwipeSubtypeCounts),
    cardDrawSubtypeCounts: asCountMap(r.cardDrawSubtypeCounts),
    cardInclusionMap: asCountMap(r.cardInclusionMap),
    edhrecNumDecks: typeof r.edhrecNumDecks === 'number' ? r.edhrecNumDecks : undefined,
    archetypeOverride: asString(r.archetypeOverride),
    buildReport: r.buildReport ?? undefined,
    categoryTargets: r.categoryTargets ?? undefined,
    saltiestCards: asSaltList(r.saltiestCards),
    sourceProduct: (() => {
      const sp = asRecord(r.sourceProduct);
      if (!sp) return undefined;
      const code = asString(sp.code);
      const fileName = asString(sp.fileName);
      const name = asString(sp.name);
      if (!code || !fileName || !name) return undefined;
      const setName = asString(sp.setName);
      const releaseDate = asString(sp.releaseDate);
      return {
        code,
        fileName,
        name,
        ...(setName ? { setName } : {}),
        ...(releaseDate ? { releaseDate } : {}),
      };
    })(),
    primer,
    primerTruncated: rawPrimer !== undefined && rawPrimer.length > PRIMER_MAX ? true : undefined,
    forkedFrom: pickForkedFrom(r.forkedFrom),
    updatedAt: asNumber(r.updatedAt),
  };
}

/** Find a single list by id inside a stored collection blob. */
export function findListById(collection: unknown, listId: string): unknown {
  const r = asRecord(collection);
  if (!r || !Array.isArray(r.lists)) return null;
  return r.lists.find((l) => {
    const e = asRecord(l);
    return e && asString(e.id) === listId;
  });
}

/** Find a single deck by id in the decks array. */
export function findDeckById(decks: unknown, deckId: string): unknown {
  return findInArray(decks, deckId);
}

/** Find a saved cube by id in the cubes array. */
export function findCubeById(cubes: unknown, cubeId: string): unknown {
  return findInArray(cubes, cubeId);
}

/**
 * Project a saved cube to its public read-only shape. The owner's stored blob
 * is a `SavedCube` ({ id, name, size, cube: GeneratedCube, savedAt }); the
 * backend has no cube types, so every field is parsed defensively (mirrors
 * projectDeck). Picks whose nested card lacks name/oracleId are dropped rather
 * than rendered blank.
 */
export function projectCube(owner: ShareOwner, cubeRaw: unknown): PublicCube | null {
  const r = asRecord(cubeRaw);
  if (!r) return null;
  const id = asString(r.id);
  const name = asString(r.name);
  if (!id || !name) return null;

  const cube = asRecord(r.cube);
  const rawPicks = cube && Array.isArray(cube.picks) ? cube.picks : [];
  const cards: PublicCubeCard[] = [];
  for (const p of rawPicks) {
    const pick = asRecord(p);
    if (!pick) continue;
    const card = asRecord(pick.card);
    if (!card) continue;
    const cardName = asString(card.name);
    const oracleId = asString(card.oracleId);
    if (!cardName || !oracleId) continue;
    cards.push({
      name: cardName,
      oracleId,
      colors: asStringArray(card.colors) ?? [],
      cmc: asNumber(card.cmc) ?? 0,
      typeLine: asString(card.typeLine) ?? '',
      bucket: asString(pick.bucket) ?? '',
      reason: asString(pick.reason) ?? '',
    });
  }

  const byBucket = numberMap(cube?.byBucket);
  const targetByBucket = numberMap(cube?.targetByBucket);

  const gaps: PublicCubeGap[] = [];
  const rawGaps = cube && Array.isArray(cube.gaps) ? cube.gaps : [];
  for (const g of rawGaps) {
    const gr = asRecord(g);
    if (!gr) continue;
    const sev = asString(gr.severity);
    const text = asString(gr.text);
    if ((sev === 'short' || sev === 'note') && text) gaps.push({ severity: sev, text });
  }

  return {
    ownerUsername: owner.username,
    ownerDisplayName: owner.displayName,
    id,
    name,
    size: asNumber(r.size) ?? asNumber(cube?.size) ?? 0,
    cards,
    byBucket,
    targetByBucket,
    gaps,
    shortfall: asNumber(cube?.shortfall) ?? 0,
    poolSize: asNumber(cube?.poolSize) ?? cards.length,
    savedAt: asNumber(r.savedAt),
  };
}

/** Find a single binder def by id in the binders array. */
export function findBinderById(binders: unknown, binderId: string): unknown {
  return findInArray(binders, binderId);
}

/**
 * Project a shared binder: route the owner's whole collection through ALL
 * their binders with the isomorphic `@spellcontrol/binder-routing` engine
 * (so first-match-wins priority matches the owner's own app), then pick out
 * the shared binder's materialized contents.
 *
 * `bindersRaw` must be the full binders array, not just the shared one — a
 * card that matches the shared binder might belong to a higher-priority
 * binder, and only full-set materialization gets that right.
 *
 * Deck-allocation hiding (`hideDeckAllocated`) is best-effort here: the
 * server passes no allocated-copy set, so a binder set to hide deck cards
 * will still show them in the shared view. Acceptable for a live read-only
 * projection; revisit if it matters.
 */
export function projectBinder(
  owner: ShareOwner,
  binderId: string,
  collection: unknown,
  bindersRaw: unknown,
  /** Scryfall set metadata — the Release-date sort dates every non-SLD card from it. */
  setMap?: SetMap,
  /**
   * Every copy the owner's decks and cubes claim (`collectAllocatedCopyIds`).
   * Read only by a "Spare copies" rule, which decides per copy and needs to
   * know which copies are already spoken for; absent reads as "none claimed".
   */
  allocatedCopyIds: ReadonlySet<string> = new Set()
): PublicBinder | null {
  if (!Array.isArray(bindersRaw)) return null;
  const binders = bindersRaw.filter((b): b is AnyRecord => asRecord(b) !== null);
  const target = binders.find((b) => asString(b.id) === binderId);
  if (!target) return null;

  const col = asRecord(collection);
  const rawCards = col && Array.isArray(col.cards) ? col.cards : [];

  // Decorate with Scryfall oracle tags so a binder whose rule reads an otag
  // (e.g. "mana-rock") projects the same membership the owner sees. Only pays
  // the cost (and loads the snapshot) when a binder actually uses a tag rule.
  const tagged = anyBinderUsesTagRules(binders)
    ? decorateCardsWithTags(rawCards as EnrichedCard[])
    : (rawCards as EnrichedCard[]);
  // Each printing's own release date: a Release-date sort dates a rolling
  // container set (SLD/PLST/PRM/SLP/SLC) per printing, so without this the shared
  // view orders those cards differently from the owner's. Also stamped for a Set
  // sort, because the drop pick below reads it. Must run BEFORE the drops.
  const usesDrops = anyBinderUsesSetSorts(binders);
  const dated =
    usesDrops || anyBinderUsesReleaseDateSort(binders)
      ? decorateCardsWithReleaseDates(tagged)
      : tagged;
  // Same again for Secret Lair drops: a Set / Release-date sort sections an SLD
  // card by its drop, the one closest to its release date, and only decorated
  // cards carry one.
  const dropped = usesDrops ? decorateCardsWithSldDrops(dated) : dated;
  // And for a "Spare copies" rule: which copy is spare is a whole-collection
  // fact, decided by the same binder-routing function the owner's app uses.
  const cards = anyBinderUsesSpareCopies(binders)
    ? decorateWithSpareCopies(dropped, allocatedCopyIds)
    : dropped;

  let materialized;
  try {
    const result = materializeBinders(cards, binders as unknown as BinderDef[], {
      search: '',
      setMap,
    });
    materialized = result.binders.find((b) => b.def.id === binderId);
  } catch {
    // Malformed binder/card JSONB — treat as not found rather than 500.
    return null;
  }
  if (!materialized) return null;

  const sections: PublicBinderSection[] = [];
  for (const sec of materialized.sections) {
    const cards: PublicCard[] = [];
    const cardLabels: string[] = [];
    sec.cards.forEach((raw, i) => {
      const p = projectCard(raw);
      if (!p) return;
      cards.push(p);
      if (sec.cardLabels) cardLabels.push(sec.cardLabels[i] ?? sec.label);
    });
    sections.push({
      key: sec.key,
      label: sec.label,
      pip: sec.pip,
      cards,
      ...(cardLabels.length ? { cardLabels } : {}),
    });
  }

  return {
    ownerUsername: owner.username,
    ownerDisplayName: owner.displayName,
    id: binderId,
    name: asString(target.name) ?? 'Binder',
    color: asString(target.color) ?? '#888',
    sections,
    totalCards: materialized.totalCards,
    totalValue: materialized.totalValue,
    updatedAt: asNumber(target.updatedAt),
  };
}

/** One seat in a shared game recap — no account identity, ever (see
 *  projectGameResult's own doc comment). */
export interface PublicGameResultParticipant {
  seat: number;
  name: string;
  deckId: string | null;
  deckName: string | null;
  commander: string | null;
  colorIdentity: string[];
  finalLife: number;
  eliminated: boolean;
}

export interface PublicGameResultShare {
  sessionId: string;
  format: string;
  startingLife: number;
  winnerSeat: number | null;
  /** Co-op Horde only: which side won, and against which horde. */
  coopOutcome: 'won' | 'lost' | null;
  hordeId: string | null;
  participants: PublicGameResultParticipant[];
  notableEvents: GameEvent[] | null;
  endedAt: number;
  durationMs: number;
}

/**
 * Project a `game_results` row (the owner-agnostic canonical finished-game
 * record — see shares/context.ts) to its public recap shape. Defensive
 * parsing mirrors every other projector in this file, even though this row
 * is backend-written rather than client-supplied JSONB.
 *
 * Deliberately omits `userId` AND `username` from every participant (only
 * the in-game `name` ships) — mirrors the game-night RSVP precedent: other
 * players didn't personally choose to publish this recap, so their account
 * identity stays private even though their table conduct doesn't. Also
 * omits the raw `code` (meaningless post-game). Returns null for
 * malformed/missing data rather than throwing.
 *
 * Unlike every other project* function here, this takes no `ownerUsername`
 * — the sharer's identity is attached separately by the OG/share-consuming
 * layer (see shares/og.ts), since the participant list itself never needs it.
 */
export function projectGameResult(raw: unknown): PublicGameResultShare | null {
  const r = asRecord(raw);
  if (!r) return null;
  const sessionId = asString(r.sessionId);
  const format = asString(r.format);
  const startingLife = asNumber(r.startingLife);
  const endedAt = asNumber(r.endedAt);
  const durationMs = asNumber(r.durationMs);
  if (
    !sessionId ||
    !format ||
    startingLife === undefined ||
    endedAt === undefined ||
    durationMs === undefined ||
    !Array.isArray(r.participants)
  ) {
    return null;
  }

  const participants: PublicGameResultParticipant[] = [];
  for (const rawParticipant of r.participants) {
    const p = asRecord(rawParticipant);
    if (!p) continue;
    const seat = asNumber(p.seat);
    const name = asString(p.name);
    if (seat === undefined || !name) continue;
    participants.push({
      seat,
      name,
      deckId: asString(p.deckId) ?? null,
      deckName: asString(p.deckName) ?? null,
      commander: asString(p.commander) ?? null,
      colorIdentity: asStringArray(p.colorIdentity) ?? [],
      finalLife: asNumber(p.finalLife) ?? 0,
      eliminated: asBool(p.eliminated) ?? false,
    });
  }

  return {
    sessionId,
    format,
    startingLife,
    // A horde row saved with a survivor's seat before E1204 names no winner.
    winnerSeat: format !== 'horde' && typeof r.winnerSeat === 'number' ? r.winnerSeat : null,
    coopOutcome: r.coopOutcome === 'won' || r.coopOutcome === 'lost' ? r.coopOutcome : null,
    hordeId: asString(r.hordeId) ?? null,
    participants,
    notableEvents: Array.isArray(r.notableEvents) ? (r.notableEvents as GameEvent[]) : null,
    endedAt,
    durationMs,
  };
}
