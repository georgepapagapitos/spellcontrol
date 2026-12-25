import type { GameEvent } from '@spellcontrol/game-core';

/**
 * Public share payload types. Mirror backend/src/shares/projections.ts —
 * keep these in lockstep when fields change. Backend is the contract; this
 * file is what the frontend renders the SharedView page from.
 */

/** 'feedback' is a deck share whose viewers can also submit suggestions —
 *  same PublicDeck payload, different viewer UI. 'game-result' shares a
 *  finished online game's canonical recap — see PublicGameResultShare. */
export type ShareKind =
  'collection' | 'binder' | 'deck' | 'list' | 'cube' | 'feedback' | 'game-result';

/** Who can open a share. 'direct' = addressed to one friend (the addressee). */
export type ShareAudience = 'link' | 'friends' | 'direct';

export interface ShareRow {
  token: string;
  userId: string;
  kind: ShareKind;
  resourceId: string;
  audience: ShareAudience;
  /** Recipient user id for audience='direct'; null otherwise. */
  addresseeId: string | null;
  createdAt: number;
  revokedAt: number | null;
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
  /** Set only on a row built on this device; the server's figures are dollars. */
  priceCurrency?: 'USD' | 'EUR';
  cmc?: number;
  typeLine?: string;
  colorIdentity?: string[];
  colors?: string[];
  imageSmall?: string;
  imageNormal?: string;
  imageNormalBack?: string;
  layout?: string;
  manaCost?: string;
  /** Facet fields for the shared-view filter (oracle text / format legality /
   *  treatment / border). `legalities` is trimmed server-side to the filterable
   *  formats. Mirror backend projectCard. */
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
  note?: string;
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
  /** Inline ScryfallCard. Shape matches the owner's stored DeckCard.card. */
  card: {
    id?: string;
    name: string;
    image_uris?: { small?: string; normal?: string; large?: string; art_crop?: string };
    card_faces?: Array<{
      image_uris?: { small?: string; normal?: string; large?: string; art_crop?: string };
    }>;
    type_line?: string;
    mana_cost?: string;
    cmc?: number;
    colors?: string[];
    color_identity?: string[];
    set?: string;
    set_name?: string;
    collector_number?: string;
    rarity?: string;
    [key: string]: unknown;
  };
}

export interface PublicDeck {
  ownerUsername: string;
  ownerDisplayName: string | null;
  id: string;
  name: string;
  format: string;
  commander: PublicDeckCard['card'] | null;
  partnerCommander: PublicDeckCard['card'] | null;
  cards: PublicDeckCard[];
  sideboard: PublicDeckCard[];
  color: string;
  /**
   * Deck-describing analysis — mirrors `backend/src/shares/projections.ts`.
   * The blobs stay `unknown` here (as `bracketEstimation` always has) so this
   * leaf module never imports `@/deck-builder/types`; `lib/social/public-deck-to-deck.ts`
   * is the one place that casts them into their real shapes.
   *
   * The owner's coaching fields (gapAnalysis / hiddenGems / optimizeSwaps /
   * costPlan / bracketFit / misfits / aiScope) are deliberately NOT here — see
   * the projection's doc and its `never projects the owner-private coaching
   * fields` test.
   */
  averageSalt?: number;
  bracketEstimation?: unknown;
  /** The estimate ran before the combo match answered: read it as a floor. */
  bracketEstimateIsFloor?: boolean;
  bracketOverride?: 1 | 2 | 3 | 4 | 5 | null;
  /** The scheme `bracketOverride` was stated under (E1153); absent = legacy. */
  bracketScheme?: string;
  coverCardName?: string;
  deckGrade?: { letter: string; headline: string };
  planScore?: unknown;
  synergyAnalysis?: unknown;
  winConditions?: unknown;
  winConTags?: string[];
  roleCounts?: Record<string, number>;
  roleTargets?: Record<string, number>;
  rampSubtypeCounts?: Record<string, number>;
  removalSubtypeCounts?: Record<string, number>;
  boardwipeSubtypeCounts?: Record<string, number>;
  cardDrawSubtypeCounts?: Record<string, number>;
  cardInclusionMap?: Record<string, number>;
  edhrecNumDecks?: number | null;
  archetypeOverride?: string | null;
  buildReport?: unknown;
  categoryTargets?: unknown;
  saltiestCards?: Array<{ name: string; salt: number }>;
  /** `setName`/`releaseDate` are on official precons only (backend
   *  precons/precon-deck.ts): they credit the product in place of a person. */
  sourceProduct?: {
    code: string;
    fileName: string;
    name: string;
    setName?: string;
    releaseDate?: string;
  };
  /** Long-form strategy notes — render via `lib/util/markdown-lite.ts`. Capped to
   *  5000 chars server-side; absent when the owner never wrote one. */
  primer?: string;
  /** True only when `primer` was actually cut by the server's 5000-char cap. */
  primerTruncated?: boolean;
  /** Copy lineage, stamped once at copy time — see store/decks.ts. */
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
   * sections, where `label` is a joined run of every group sharing the pages.
   */
  cardLabels?: string[];
}

export interface PublicBinder {
  ownerUsername: string;
  ownerDisplayName: string | null;
  id: string;
  name: string;
  color: string;
  /** The binder's live contents, grouped into the owner's sections. */
  sections: PublicBinderSection[];
  totalCards: number;
  totalValue: number;
  updatedAt?: number;
}

/** One card in a shared cube — oracle-level, plus the bucket it filled. */
export interface PublicCubeCard {
  name: string;
  oracleId: string;
  colors: string[];
  cmc: number;
  typeLine: string;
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
  byBucket: Record<string, number>;
  targetByBucket: Record<string, number>;
  gaps: PublicCubeGap[];
  shortfall: number;
  poolSize: number;
  savedAt?: number;
}

/** One seat in a shared game recap — no account identity, ever (mirrors
 *  backend's projectGameResult: only the in-game `name` ships, never
 *  `userId`/`username`). */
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
  /** Co-op Horde only. Absent from a server older than E1204. */
  coopOutcome?: 'won' | 'lost' | null;
  hordeId?: string | null;
  participants: PublicGameResultParticipant[];
  notableEvents: GameEvent[] | null;
  endedAt: number;
  durationMs: number;
}

export type PublicShareResponse =
  | { kind: 'collection'; data: PublicCollection }
  | { kind: 'binder'; data: PublicBinder }
  | { kind: 'deck'; data: PublicDeck }
  | { kind: 'feedback'; data: PublicDeck }
  | { kind: 'list'; data: PublicList }
  | { kind: 'cube'; data: PublicCube }
  | { kind: 'game-result'; data: PublicGameResultShare };
