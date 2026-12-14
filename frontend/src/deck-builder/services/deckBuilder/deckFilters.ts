// Card-eligibility predicates used during deck generation.
// Pure functions — no shared state, no side effects. Extracted verbatim from
// deckGenerator.ts so they can be unit-tested in isolation.
import type { ScryfallCard, MaxRarity, CollectionStrategy } from '@/deck-builder/types';
import {
  getCardPrice,
  getFrontFaceTypeLine,
  isMdfcLand,
} from '@/deck-builder/services/scryfall/client';
import { fitsColorIdentity as fitsColorIdentitySet } from '@/lib/deck/deck-validation';
import { cardManaValue } from './deckStats';
import { isPreviewOnlyIllegal } from '@/lib/deck/card-release';
import { DECK_FORMAT_CONFIGS } from '@/deck-builder/lib/constants/archetypes';
import type { DeckFormat } from '@/deck-builder/types';

// The generator's identity gate: the card's color identity fits within the
// deck's, AND the card does something in that identity (isDeadInIdentity).
// The identity rule itself lives in lib/deck/deck-validation.ts (the more general
// home, shared with the post-save legality gate) so generation-time filtering
// and validation can't drift apart (E128). The dead-card half is generation
// only: Ruby Medallion is legal in mono-green, it just never discounts a
// spell there, so validation must accept a deck that has one.
//
// E524: every generation pick path already runs this gate, so folding the
// dead-card check in here covers them all at once. The EDHREC pick, the role
// rebalance swap and the rest each gated on identity alone, and The Prismatic
// Piper (chosen green) shipped Ruby Medallion and Hazoret's Monument off a
// page that mixes every color its players chose. `commanderColors` is the
// EFFECTIVE identity, a choose-a-color commander's chosen color included.
export function fitsColorIdentity(card: ScryfallCard, commanderColors: string[]): boolean {
  return (
    fitsColorIdentitySet(card, new Set(commanderColors)) && !isDeadInIdentity(card, commanderColors)
  );
}

// Slot fit (E525): which bucket a fetched card may be seated in, decided by
// the card's FRONT face, never by the query or pool that produced it. A card
// whose front is a land is a land drop: Scryfall's `t:creature` also matches
// Dryad Arbor and Westvale Abbey // Ormendahl (a creature back face), and
// EDHREC's nonland lists carry utility lands (Nykthos, Nesting Grounds), so a
// spell-slot fill that trusted its source seated lands and shipped the deck
// over its planned land count. A spell // land MDFC fits either slot.
const FRONT_LAND = /\bLand\b/;
export function fitsSpellSlot(card: ScryfallCard): boolean {
  return !FRONT_LAND.test(getFrontFaceTypeLine(card));
}
export function fitsLandSlot(card: ScryfallCard): boolean {
  return !fitsSpellSlot(card) || isMdfcLand(card);
}

/** E1045: a deck total is a sum of two-decimal prices, and float addition can
 *  land it a hair above an exact budget (a $25.00 deck summed past 25, and the
 *  note read "$0.00 over your $25 budget"). Compare in whole cents. */
export function exceedsBudget(total: number, budget: number): boolean {
  return Math.round(total * 100) > Math.round(budget * 100);
}

/** The smallest saving that counts as fixing an over-budget deck: below it a
 *  swap trades a card for cents (E79 round 3: Big Score for Mind Stone saved
 *  $0.06). Scales with the ask. Budget convergence and the whole-deck search
 *  both use it, so the two can't disagree on what a budget repair is. */
export function budgetStep(budget: number): number {
  return Math.max(0.5, budget * 0.01);
}

// Check if a card exceeds the max price limit
// Cards with no price are treated as exceeding the limit when a budget is active
export function exceedsMaxPrice(
  card: ScryfallCard,
  maxPrice: number | null,
  currency: 'USD' | 'EUR' = 'USD'
): boolean {
  if (maxPrice === null) return false;
  const priceStr = getCardPrice(card, currency);
  if (!priceStr) return true; // No price data — skip when budget is set
  const price = parseFloat(priceStr);
  return isNaN(price) || price > maxPrice;
}

// Check if a card exceeds the max rarity limit
const RARITY_ORDER: Record<string, number> = { common: 0, uncommon: 1, rare: 2, mythic: 3 };

export function exceedsMaxRarity(card: ScryfallCard, maxRarity: MaxRarity): boolean {
  if (maxRarity === null) return false;
  return (RARITY_ORDER[card.rarity] ?? 3) > RARITY_ORDER[maxRarity];
}

// Check if a card is NOT in the user's collection (for collection mode)
export function notInCollection(
  cardName: string,
  collectionNames: Set<string> | undefined
): boolean {
  if (!collectionNames) return false;
  return !collectionNames.has(cardName);
}

// E576: the collection names a double-faced card in full ("A // B") while
// EDHREC rows name it by its front face, so every owned DFC read as unowned
// against its page row: an owned-only Rin and Seri build left the user's
// Ajani, Nacatl Pariah out, and the gap list called it unowned. Adds each
// front face; the same set back when the collection holds no DFC.
export function withFrontFaces(names: Set<string> | undefined): Set<string> | undefined {
  if (!names) return names;
  let out: Set<string> | undefined;
  for (const name of names) {
    const cut = name.indexOf(' // ');
    if (cut === -1) continue;
    out ??= new Set(names);
    out.add(name.slice(0, cut));
  }
  return out ?? names;
}

// Strategies that promise the generated deck is constrained to the provided
// collectionNames set. For "available", callers pass only names with free
// unclaimed copies, so it must be just as strict as "full".
export function constrainsToCollection(strategy: CollectionStrategy | 'none'): boolean {
  return strategy === 'full' || strategy === 'available';
}

/** The collection strategy a build runs under (GenerationConfig): the stored
 *  setting, or 'none' when no collection is in play. Config only: never stored
 *  or shown. */
export type BuildStrategy = CollectionStrategy | 'none';

// E1142. With a collection in play the build runs the player's own strategy.
// With none (or an empty one: "Mine first" with every copy committed builds as
// if from any card), the stored setting is one the player can't see ("Cards
// from: Any card" leaves it as it was), so the build runs 'none': no ownership
// rule applies, and the pool-quality steps run (runsDeckFitFills). The stored
// setting is untouched and returns with the collection.
export function effectiveCollectionStrategy(
  stored: CollectionStrategy | undefined,
  collectionNames: ReadonlySet<string> | undefined
): BuildStrategy {
  return collectionNames && collectionNames.size > 0 ? (stored ?? 'full') : 'none';
}

// Pool-quality steps an owned-only build runs, and a build with no collection
// runs too (the default "Any card" build always has): the Scryfall-fill
// re-rank by deck fit (scryfallFill.ts) and the shortage tail with its
// role-cap escape hatch (deckGenerator.ts). A 'prefer' or 'partial' build over
// a real collection keeps Scryfall's order and its own shortage handling.
export function runsDeckFitFills(strategy: BuildStrategy): boolean {
  return strategy === 'none' || constrainsToCollection(strategy);
}

// The ownership-free stand-in for code that takes a stored strategy (land
// generation, the land top-up): every strategy branch there also needs the
// collection or its counts, so with 'none' any stored value is inert.
export function storedStrategyFor(strategy: BuildStrategy): CollectionStrategy {
  return strategy === 'none' ? 'full' : strategy;
}

// Strategies that count only free copies (no other deck or physical cube holds
// them) as owned: "available" builds from them, "prefer" leans on them. A copy
// in another deck is no closer to hand than one the user doesn't own.
export function readsFreeCopies(strategy: CollectionStrategy | undefined): boolean {
  return strategy === 'available' || strategy === 'prefer';
}

// Collection mode is on and reads the collection as the pool to build from
// (every strategy but 'exclude').
export function buildsFromOwnedCards(cz: {
  collectionMode: boolean;
  collectionStrategy: CollectionStrategy;
}): boolean {
  return cz.collectionMode && cz.collectionStrategy !== 'exclude';
}

// Collection mode is on and reads the collection as cards to leave OUT:
// "Skip my cards". The generator bans every owned name but basics and the
// player's own must-includes; it never sees collectionNames.
export function skipsOwnedCards(cz: {
  collectionMode: boolean;
  collectionStrategy: CollectionStrategy;
}): boolean {
  return cz.collectionMode && cz.collectionStrategy === 'exclude';
}

// Check if an owned card is exempt from budget constraints
export function isOwnedBudgetExempt(
  cardName: string,
  collectionNames: Set<string> | undefined,
  ignoreOwnedBudget: boolean
): boolean {
  return ignoreOwnedBudget && !!collectionNames && collectionNames.has(cardName);
}

// Check if an owned card is exempt from rarity constraints
export function isOwnedRarityExempt(
  cardName: string,
  collectionNames: Set<string> | undefined,
  ignoreOwnedRarity: boolean
): boolean {
  return ignoreOwnedRarity && !!collectionNames && collectionNames.has(cardName);
}

const COLOR_WORDS: Record<string, string> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

/**
 * E282: a colorless card whose payoff names a color the deck can't cast —
 * "Red spells you cast cost {1} less" (Ruby Medallion) in mono-white — is
 * legal by color identity and dead on the table. Any pool can offer one: an
 * EDHREC page mixes every deck its players built, and a choose-a-color
 * commander's page (The Prismatic Piper) mixes every color they chose (E524).
 * `fitsColorIdentity` above runs this, so every pick path is gated.
 *
 * A reducer that names several colors ("White spells and black spells you
 * cast cost {1} less", Stormscape Familiar) is dead only when the deck casts
 * none of them: in a black deck it still discounts half its spells.
 */
export function isDeadInIdentity(card: ScryfallCard, colorIdentity: readonly string[]): boolean {
  const texts = [card.oracle_text, ...(card.card_faces ?? []).map((f) => f.oracle_text)];
  for (const text of texts) {
    for (const sentence of (text ?? '').split(/[.\n]/)) {
      const m = /^(.*?)\byou cast cost\b/i.exec(sentence);
      if (!m) continue;
      // "Nonred"/"non-red" names every OTHER color: not a payoff for red.
      const named = [...m[1].matchAll(/(?<!non-?)\b(white|blue|black|red|green)\b/gi)].map(
        (c) => COLOR_WORDS[c[1].toLowerCase()]
      );
      if (named.length > 0 && !named.some((c) => colorIdentity.includes(c))) return true;
    }
  }
  return false;
}

// Check if a card is not available on MTG Arena (for Arena-only mode)
export function notOnArena(card: ScryfallCard, arenaOnly: boolean): boolean {
  if (!arenaOnly) return false;
  return !card.games?.includes('arena');
}

// Check if a non-land card exceeds the CMC cap (for Tiny Leaders)
export function exceedsCmcCap(card: ScryfallCard, maxCmc: number | null): boolean {
  if (maxCmc === null) return false;
  // Lands are never filtered by CMC (use front face for MDFCs)
  if (getFrontFaceTypeLine(card).toLowerCase().includes('land')) return false;
  // cardManaValue, not card.cmc: a reversible printing has no top-level cmc,
  // and `undefined > 3` is false, so it slipped past Tiny Leaders (E527).
  return cardManaValue(card) > maxCmc;
}

// Check if a card is banned/not legal in Commander. EDHREC/lift-derived pools
// aren't pre-scoped to legality (unlike the Scryfall-search fallback, which
// queries within `f:commander` implicitly via its color-identity search), so
// candidates sourced from a card page need an explicit gate.
export function notCommanderLegal(card: ScryfallCard): boolean {
  return card.legalities.commander !== 'legal';
}

// PDH 99s gate. Scryfall stamps `paupercommander` at ORACLE level ("ever
// printed at common"), so downshifted cards (Chainer's Edict, Command Tower)
// correctly pass and the ~26 PDH bans correctly fail. Do NOT gate on
// rarity — rarity is per-printing and would wrongly exclude downshifts.
export function notPauperCommanderLegal(card: ScryfallCard): boolean {
  return card.legalities.paupercommander !== 'legal';
}

// Format-keyed legality gate, generalized from notCommanderLegal /
// notPauperCommanderLegal so a phase doesn't need to special-case PDH: pass
// the generation's mtgFormat and get the right Scryfall legalities key.
// Anything other than paupercommander/brawl falls back to commander (the
// engine's base format, and the correct check for standard commander runs).
const FORMAT_LEGALITY_KEY: Record<string, string> = {
  paupercommander: 'paupercommander',
  brawl: 'brawl',
};

/** The Scryfall legalities key a generation's `mtgFormat` reads. */
export function formatLegalityKey(mtgFormat: string | undefined): string {
  return (mtgFormat && FORMAT_LEGALITY_KEY[mtgFormat]) || 'commander';
}

// `allowPreview`: the deck's commander is itself a preview (GenerationConfig
// .allowPreviewCards), so the set's other previewed cards, not legal only
// because they haven't released, may join it. Off for a released commander,
// whose deck never takes a card nobody can buy yet. A card with no legality
// data reads as not legal here: a candidate needs a known yes. A forced pick
// with none is honored instead (deckGenerator.ts, the must-include intake).
export function notLegalForFormat(
  card: ScryfallCard,
  mtgFormat: string | undefined,
  allowPreview = false
): boolean {
  const key = formatLegalityKey(mtgFormat);
  if (card.legalities?.[key] === 'legal') return false;
  return !(allowPreview && isPreviewOnlyIllegal(card, key));
}

/**
 * Why a forced pick that fails {@link notLegalForFormat} was left out, for the
 * build report's skip note ("Sol Ring: not legal in Pauper Commander.").
 * Scryfall's `banned` reads as banned; anything else as not legal.
 */
export function formatIllegalReason(card: ScryfallCard, mtgFormat: string | undefined): string {
  const key = formatLegalityKey(mtgFormat);
  const label = DECK_FORMAT_CONFIGS[key as DeckFormat]?.label ?? 'Commander';
  return card.legalities?.[key] === 'banned' ? `banned in ${label}` : `not legal in ${label}`;
}

// Config shape every user hard-cap check needs. Structurally matches
// GenerationConfig (deckGeneration/state.ts) — kept as a local narrow type so
// this module doesn't depend on state.ts.
export interface UserCapsConfig {
  maxRarity: MaxRarity;
  maxCmc: number | null;
  arenaOnly: boolean;
  maxCardPrice: number | null;
  currency: 'USD' | 'EUR';
  mtgFormat?: string;
  /** The commander is a preview: its set's previewed cards pass legality. */
  allowPreviewCards?: boolean;
  ignoreOwnedRarity?: boolean;
  ignoreOwnedBudget?: boolean;
  /** The Game Changer limit is a count, not a property of one card, so it
   *  comes in as two lookups: is this card one, and is the deck already at
   *  the limit. Absent = no limit check (callers outside generation). */
  isGameChanger?: (name: string) => boolean;
  gameChangerLimitReached?: () => boolean;
}

// Root-cause guard (E-arena-leak): every phase that introduces a card OUTSIDE
// the pre-filtered candidate pool cardPicking.ts already vets must run it
// through this same set of user hard caps, or the cap is decorative. Inert
// (always false) when every cap is off, so default-settings generation is
// byte-for-byte unaffected — verify against deckGenerator.golden.test.ts
// before relying on that.
export function violatesUserCaps(
  card: ScryfallCard,
  caps: UserCapsConfig,
  collectionNames?: Set<string>
): boolean {
  if (notLegalForFormat(card, caps.mtgFormat, caps.allowPreviewCards)) return true;
  // LIVE (stress sweep 2026-09-24): bracket 5 with "No Game Changers" shipped
  // Thassa's Oracle (combo audit) and Cyclonic Rift (post-gen fixup). Every
  // other cap was checked on those paths; this one wasn't.
  if (caps.isGameChanger?.(card.name) && caps.gameChangerLimitReached?.()) return true;
  if (exceedsCmcCap(card, caps.maxCmc)) return true;
  if (notOnArena(card, caps.arenaOnly)) return true;
  if (
    !isOwnedRarityExempt(card.name, collectionNames, !!caps.ignoreOwnedRarity) &&
    exceedsMaxRarity(card, caps.maxRarity)
  ) {
    return true;
  }
  if (
    !isOwnedBudgetExempt(card.name, collectionNames, !!caps.ignoreOwnedBudget) &&
    exceedsMaxPrice(card, caps.maxCardPrice, caps.currency)
  ) {
    return true;
  }
  return false;
}

// For a call site that already runs its own budget-tracker-aware price check
// (the dynamic effective cap, not the static maxCardPrice) — reuse the rest
// of violatesUserCaps without it re-litigating price against the static cap.
// Used by combo floor/audit too: Tiny Leaders is a FORMAT rule (every nonland
// card must be cmc <= 3), not a soft preference, so a combo piece gets no CMC
// exemption — only price stays excluded here, since the live budget-tracker
// effective cap already bounds it independently.
export function userCapsWithoutPrice(caps: UserCapsConfig): UserCapsConfig {
  return { ...caps, maxCardPrice: null };
}
