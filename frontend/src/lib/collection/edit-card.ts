import type { ScryfallCard } from '@/deck-builder/types';
import type { Condition, EnrichedCard, Finish } from '@/types/index';
import { getCurrency } from './currency';
import { getPrice, holdsPriceOverride } from './card-prices';
import { formatMoney } from './format-money';
import { copiesToRemove, NO_CLAIMS, type CopyClaims } from './removal-order';

/**
 * Copies in the same printing+finish stack as `card` — the exact set an edit's
 * quantity/condition/language change applies to inside `buildEditedCards`.
 * Exported so callers can inspect the stack (e.g. detect mixed condition/
 * language) *before* the user opens the edit dialog, using the same matching
 * rule the edit itself will use.
 */
export function stackCopies(
  allCards: EnrichedCard[],
  card: Pick<EnrichedCard, 'scryfallId' | 'finish'>
): EnrichedCard[] {
  return allCards.filter((c) => c.scryfallId === card.scryfallId && c.finish === card.finish);
}

/**
 * Human summary of a non-uniform field across a stack, e.g. "3 NM, 1 HP" —
 * `undefined` when every copy agrees (nothing to flag). `order` lists labels in
 * the order they should read; anything unlisted follows in first-seen order.
 */
function mixedSummary(
  values: (string | undefined)[],
  label: (v: string) => string = (v) => v.toUpperCase(),
  order: readonly string[] = []
): string | undefined {
  const counts = new Map<string, number>();
  for (const v of values) {
    const key = v ? label(v) : 'Not set';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (counts.size <= 1) return undefined;
  const rank = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length);
  return [...counts.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
}

/** Condition reads in grade order with the same codes as the Condition
 *  control ("DMG", not "DAMAGED"); a copy with no grade recorded comes last. */
const CONDITION_ORDER = ['NM', 'LP', 'MP', 'HP', 'DMG', 'Not set'] as const;
const conditionCode = (v: string) => (v === 'damaged' ? 'DMG' : v.toUpperCase());

/**
 * Which per-copy fields disagree across a printing+finish stack, summarized
 * for display. Feeds CardEditDialog's `mixedDetails` prop — when a key is
 * present here, the dialog must not silently bulk-apply that field.
 */
export function stackDetailMix(copies: EnrichedCard[]): {
  condition?: string;
  language?: string;
  notes?: string;
  acquiredPrice?: string;
  priceOverride?: string;
} {
  return {
    condition: mixedSummary(
      copies.map((c) => c.condition),
      conditionCode,
      CONDITION_ORDER
    ),
    language: mixedSummary(copies.map((c) => c.language)),
    // Notes are free text, so the per-value tally that reads well for
    // "3 NM, 1 HP" would print the notes themselves; a count of distinct
    // values says what matters (the stack disagrees) without the noise.
    notes: (() => {
      const distinct = new Set(copies.map((c) => c.notes?.trim() || ''));
      return distinct.size > 1 ? `${distinct.size} different` : undefined;
    })(),
    // Cost basis disagrees across a stack more often than any other field — the
    // same card bought twice years apart — so it gets the same don't-homogenize
    // treatment. Each copy formats in the currency it was recorded in (absent =
    // USD), since a stack can legitimately mix them.
    acquiredPrice: mixedSummary(
      copies.map((c) =>
        (c.acquiredPrice ?? 0) > 0
          ? formatMoney(c.acquiredPrice, { currency: c.acquiredCurrency ?? 'USD' })
          : undefined
      )
    ),
    // Same don't-homogenize treatment as cost basis: a stack can have one
    // altered copy someone priced by hand and three untouched siblings.
    priceOverride: mixedSummary(
      copies.map((c) =>
        c.priceOverride !== undefined
          ? formatMoney(c.priceOverride, { currency: c.priceOverrideCurrency ?? 'USD' })
          : undefined
      )
    ),
  };
}

/**
 * Best available USD price for a printing, biased by finish. Foil rows prefer
 * `usd_foil`, then etched, then plain; nonfoil rows the reverse. Returns 0 when
 * no positive, finite price is present.
 */
/**
 * The row's market price in USD, for the stub's `prices.usd`. The row's own
 * figure is in the display currency and may be a manual override, so it serves
 * only a USD viewer whose device has no cached price for the printing at all.
 */
function stubUsdPrice(card: EnrichedCard): string | null {
  const own = getPrice(card.scryfallId, card.finish);
  if (own) return own.usd > 0 ? String(own.usd) : null;
  // A foil with only the non-foil cached: leave it to `applyPrices`.
  if (getPrice(card.scryfallId) || getCurrency() !== 'USD') return null;
  if (holdsPriceOverride(card) || !(card.purchasePrice > 0)) return null;
  return String(card.purchasePrice);
}

/**
 * The current printing, rebuilt from the collection row, for when the live
 * printings lookup fails. `buildEditedCards` re-stamps every printing field
 * from the selected ScryfallCard, so a stub must round-trip the row's own
 * values (images, set, prices, treatments) or a quantity edit during a
 * Scryfall outage would blank them. Only ever used when the fetched list is
 * unavailable — never offered as a swap target.
 */
export function printingStubFromEnriched(card: EnrichedCard): ScryfallCard {
  const foil = card.finish ? card.finish !== 'nonfoil' : card.foil;
  const price = stubUsdPrice(card);
  const images =
    card.imageSmall || card.imageNormal || card.imageLarge
      ? { small: card.imageSmall, normal: card.imageNormal, large: card.imageLarge }
      : undefined;
  return {
    id: card.scryfallId,
    oracle_id: card.oracleId,
    name: card.name,
    set: card.setCode.toLowerCase(),
    set_name: card.setName,
    collector_number: card.collectorNumber,
    rarity: card.rarity,
    finishes: card.finishes ?? [card.finish ?? (card.foil ? 'foil' : 'nonfoil')],
    frame_effects: card.frameEffects,
    full_art: card.fullArt,
    border_color: card.borderColor,
    layout: card.layout,
    promo_types: card.promoTypes,
    image_uris: images,
    card_faces: card.imageNormalBack
      ? [
          { name: card.name, image_uris: images },
          {
            name: card.name,
            image_uris: { normal: card.imageNormalBack, large: card.imageLargeBack },
          },
        ]
      : undefined,
    prices: foil ? { usd_foil: price, usd: null } : { usd: price, usd_foil: null },
  } as ScryfallCard;
}

export function pickPrice(card: ScryfallCard, foil: boolean): number {
  const p = card.prices;
  if (!p) return 0;
  const candidates = foil ? [p.usd_foil, p.usd_etched, p.usd] : [p.usd, p.usd_etched, p.usd_foil];
  for (const raw of candidates) {
    if (!raw) continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

/**
 * Apply a printing/finish/quantity edit to a collection and return the FULL new
 * cards array. Existing copies of the edited `(scryfallId, finish)` are updated
 * in place — `copyId` preserved so any deck allocations stay bound; surplus
 * copies drop, plainest first (`copiesToRemove`); shortfalls are filled with fresh copies that carry the original
 * source provenance. Pure: callers wrap the result with `replaceAllCards(...)`
 * (which re-runs allocation remapping) and clear the edit dialog. Shared by the
 * collection table and both binder views so the edit semantics can't drift.
 *
 * When `copyId` is given (the ungrouped "All copies" view, where each row is a
 * single physical copy), only that one copy is re-pointed to the new printing —
 * its siblings on the old printing are untouched. This is how a stack of
 * identical printings gets split into different printings. Quantity is ignored
 * in this mode (you're editing exactly one copy).
 *
 * Grouped stacks with non-uniform condition/language (see `stackDetailMix`)
 * are handled by the *Touched flags on `selection.details` — see the comment
 * above that block. A quantity-only change on a mixed stack still adds/drops
 * copies here without rewriting the surviving copies' own condition/language.
 */
export function buildEditedCards(
  editingCard: EnrichedCard,
  selection: PrintingSelection,
  allCards: EnrichedCard[],
  copyId?: string,
  claims: CopyClaims = NO_CLAIMS
): EnrichedCard[] {
  const sc = selection.card;
  const firstFace = sc.card_faces?.[0];
  const cardFields: Partial<EnrichedCard> = {
    scryfallId: sc.id,
    name: sc.name,
    setCode: sc.set.toUpperCase(),
    setName: sc.set_name,
    collectorNumber: sc.collector_number,
    rarity: sc.rarity,
    finish: selection.finish,
    foil: selection.finish !== 'nonfoil',
    imageSmall: sc.image_uris?.small ?? firstFace?.image_uris?.small,
    imageNormal: sc.image_uris?.normal ?? firstFace?.image_uris?.normal,
    imageLarge: sc.image_uris?.large ?? firstFace?.image_uris?.large,
    imageNormalBack: sc.card_faces?.[1]?.image_uris?.normal,
    imageLargeBack: sc.card_faces?.[1]?.image_uris?.large,
    frameEffects: sc.frame_effects,
    fullArt: sc.full_art === true || sc.frame_effects?.includes('fullart'),
    borderColor: sc.border_color,
    layout: sc.layout,
    finishes: sc.finishes,
    promoTypes: sc.promo_types,
    purchasePrice: pickPrice(sc, selection.finish !== 'nonfoil'),
    pricedAt: Date.now(),
    // Stamp last-edit time on every copy this edit touches (printing/finish/qty).
    // Spread onto the split/updated/added copies below; untouched `others` keep
    // their existing updatedAt. Powers the collection "Last edited" sort.
    updatedAt: Date.now(),
  };

  // Per-copy details, only when the dialog ran in details mode. Assigning the
  // (possibly undefined) values overwrites on spread, so clearing a condition
  // in the dialog actually clears it on the copies.
  //
  // condition/language are gated by *Touched: on a uniform stack the dialog
  // never sends these flags, so `?? true` keeps the old unconditional-write
  // behavior byte-identical. On a MIXED stack the dialog sends `false` while
  // the user hasn't touched that field — omitting the key here (rather than
  // assigning `undefined`) means the spread below leaves each existing copy's
  // own value alone, instead of homogenizing the whole stack to one value the
  // user never chose.
  if (selection.details) {
    const conditionTouched = selection.details.conditionTouched ?? true;
    const languageTouched = selection.details.languageTouched ?? true;
    if (conditionTouched) cardFields.condition = selection.details.condition;
    if (languageTouched) cardFields.language = selection.details.language;
    // Blank clears it — absent is the only "no note" state (see EnrichedCard).
    if (selection.details.notesTouched ?? true) {
      cardFields.notes = selection.details.notes?.trim() || undefined;
    }
    if (selection.details.alteredTouched ?? true) cardFields.altered = selection.details.altered;
    if (selection.details.proxyTouched ?? true) cardFields.proxy = selection.details.proxy;
    if (selection.details.misprintTouched ?? true) cardFields.misprint = selection.details.misprint;
    // Cost basis, gated by *Touched like condition/language. The currency is
    // stamped here rather than in the dialog: the dialog collects a number, and
    // the applier is what decides how it's persisted. A cleared (or 0) price
    // drops both fields — zero is never a stored basis (see EnrichedCard).
    if (selection.details.acquiredPriceTouched ?? true) {
      const paid = selection.details.acquiredPrice ?? 0;
      cardFields.acquiredPrice = paid > 0 ? paid : undefined;
      cardFields.acquiredCurrency = paid > 0 ? getCurrency() : undefined;
    }
    // Market-price override (E204), gated by *Touched like the fields above.
    // Currency is stamped here for the same reason as acquiredCurrency: the
    // dialog collects a number, the applier decides how it's persisted. A
    // cleared (or 0) override drops both fields — undefined is never a stored
    // override, matching EnrichedCard.priceOverride.
    if (selection.details.priceOverrideTouched ?? true) {
      const override = selection.details.priceOverride ?? 0;
      cardFields.priceOverride = override > 0 ? override : undefined;
      cardFields.priceOverrideCurrency = override > 0 ? getCurrency() : undefined;
    }
  }

  // The market price stamped above is the printing's. A copy that keeps its own
  // override or proxy flag keeps the value those give it (see applyPrices).
  const edit = (c: EnrichedCard, id: string): EnrichedCard => {
    const next = { ...c, ...cardFields, copyId: id } as EnrichedCard;
    const own = next.priceOverride;
    if (own !== undefined && (next.priceOverrideCurrency ?? 'USD') === getCurrency()) {
      next.purchasePrice = own;
    } else if (next.proxy) {
      next.purchasePrice = 0;
    }
    return next;
  };

  // Single-copy split (ungrouped view): re-point just this one physical copy,
  // leaving any siblings on the old printing.
  if (copyId !== undefined) {
    return allCards.map((c) => (c.copyId === copyId ? edit(c, c.copyId) : c));
  }

  // Existing copies of this printing/finish — updated in place, copyId kept so
  // deck allocations stay intact.
  const existing = stackCopies(allCards, editingCard);
  const targetQty = selection.quantity ?? existing.length;
  const others = allCards.filter(
    (c) => !(c.scryfallId === editingCard.scryfallId && c.finish === editingCard.finish)
  );

  const dropped = new Set(copiesToRemove(existing, existing.length - targetQty, claims));
  const updated = existing.filter((c) => !dropped.has(c)).map((c) => edit(c, c.copyId));
  const added: EnrichedCard[] = [];
  // A new copy is a plain one of the opened card as it is now: its printing,
  // finish, grade and language, none of what was recorded about that one copy.
  // Except proxy on a stack of proxies, which is what the whole stack is.
  // What this same edit changed still applies, through `edit`.
  const opened = existing.find((c) => c.copyId === editingCard.copyId) ?? existing[0];
  const plain: EnrichedCard = { ...(opened ?? editingCard) };
  for (const key of RECORDED) delete plain[key];
  const proxies = existing.length > 0 ? existing.every((c) => c.proxy) : editingCard.proxy;
  if (proxies) plain.proxy = true;
  for (let i = updated.length; i < targetQty; i++) {
    added.push(edit(plain, crypto.randomUUID()));
  }

  return [...others, ...updated, ...added];
}

/** What a person records about one copy. A new copy starts without it. */
const RECORDED = [
  'notes',
  'acquiredPrice',
  'acquiredCurrency',
  'priceOverride',
  'priceOverrideCurrency',
  'altered',
  'proxy',
  'misprint',
] as const;

/** Fields that only mean something together: an amount and its currency. */
const PAIRS = [
  ['acquiredPrice', 'acquiredCurrency'],
  ['priceOverride', 'priceOverrideCurrency'],
];
/** What a printing swap rewrites; restored or kept as one. */
const PRINTING = [
  'scryfallId',
  'finish',
  'foil',
  'name',
  'setCode',
  'setName',
  'collectorNumber',
  'rarity',
  'imageSmall',
  'imageNormal',
  'imageLarge',
  'imageNormalBack',
  'imageLargeBack',
  'frameEffects',
  'fullArt',
  'borderColor',
  'layout',
  'finishes',
  'promoTypes',
  // The market price is the printing's: never put back onto a different one.
  'purchasePrice',
  'pricedAt',
];
/** What a person can change on a copy after it was made. */
const CHANGEABLE = [...RECORDED, 'condition', 'language', 'scryfallId', 'finish'] as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whether a person has written on a copy, or moved it to another import, since `then`. */
export function copyChangedSince(now: EnrichedCard, then: EnrichedCard): boolean {
  if (now === then) return false;
  return now.importId !== then.importId || CHANGEABLE.some((key) => !same(now[key], then[key]));
}

/** Put back what the edit changed on one copy, where nothing newer has. */
function revertCopy(now: EnrichedCard, before: EnrichedCard, after: EnrichedCard): EnrichedCard {
  type Fields = Record<string, unknown>;
  const [was, made, here] = [before, after, now] as unknown as Fields[];
  const out: Fields = { ...here };
  const restore = (key: string) => {
    if (same(was[key], made[key])) return;
    if (was[key] === undefined) delete out[key];
    else out[key] = was[key];
  };
  const untouched = (...keys: string[]) => keys.every((k) => same(here[k], made[k]));

  if (untouched('scryfallId', 'finish')) PRINTING.forEach(restore);
  for (const pair of PAIRS) if (untouched(...pair)) pair.forEach(restore);
  const grouped = new Set([...PRINTING, ...PAIRS.flat(), 'updatedAt']);
  for (const key of new Set([...Object.keys(was), ...Object.keys(made)])) {
    if (!grouped.has(key) && untouched(key)) restore(key);
  }
  restore('updatedAt');
  return out as unknown as EnrichedCard;
}

/**
 * Undo one edit against the collection as it is now. Only what the edit added,
 * changed or removed goes back. A copy that arrived since stays, and so does a
 * field changed since (a note added on another device). An added copy that has
 * been written on since stays too.
 */
export function revertEdit(
  current: EnrichedCard[],
  before: EnrichedCard[],
  after: EnrichedCard[]
): EnrichedCard[] {
  const was = new Map(before.map((c) => [c.copyId, c]));
  const made = new Map(after.map((c) => [c.copyId, c]));
  const here = new Set(current.map((c) => c.copyId));
  const restored = current
    .filter((c) => {
      const added = was.has(c.copyId) ? undefined : made.get(c.copyId);
      return !added || copyChangedSince(c, added);
    })
    .map((c) => {
      const old = was.get(c.copyId);
      const edited = made.get(c.copyId);
      return old && edited && edited !== old ? revertCopy(c, old, edited) : c;
    });
  return [...restored, ...before.filter((c) => !made.has(c.copyId) && !here.has(c.copyId))];
}

/**
 * Whether a confirmed edit selection is identical to the card's current
 * printing/finish/quantity/details — i.e. there's nothing to apply or undo.
 * CardEditDialog already disables its Confirm button while unchanged, so this
 * is a defensive second check at the call sites that decide whether to fire
 * an Undo toast: it must never appear for a confirm that changed nothing.
 */
export function isNoOpCardEdit(
  editingCard: EnrichedCard,
  selection: PrintingSelection,
  existingQty: number,
  copyId?: string
): boolean {
  const currentFinish = editingCard.finish ?? (editingCard.foil ? 'foil' : 'nonfoil');
  if (selection.card.id !== editingCard.scryfallId || selection.finish !== currentFinish) {
    return false;
  }
  if (
    copyId === undefined &&
    selection.quantity !== undefined &&
    selection.quantity !== existingQty
  ) {
    return false;
  }
  if (selection.details) {
    const d = selection.details;
    if (
      (d.condition ?? undefined) !== editingCard.condition ||
      (d.language ?? undefined) !== editingCard.language ||
      (d.notes?.trim() || undefined) !== (editingCard.notes?.trim() || undefined) ||
      (d.altered ?? false) !== (editingCard.altered ?? false) ||
      (d.proxy ?? false) !== (editingCard.proxy ?? false) ||
      (d.misprint ?? false) !== (editingCard.misprint ?? false) ||
      (d.acquiredPrice ?? 0) !== (editingCard.acquiredPrice ?? 0) ||
      (d.priceOverride ?? 0) !== (editingCard.priceOverride ?? 0)
    ) {
      return false;
    }
  }
  return true;
}

/** Per-copy inventory details (condition/language/flags). A missing key means "not set". */
export interface CardDetails {
  condition?: Condition;
  language?: string;
  /** Free-text per-copy note. Absent (or blank) means none; the applier trims and drops blanks. */
  notes?: string;
  /** Physical card has custom/altered art. */
  altered?: boolean;
  /** Copy is a proxy rather than a real printing. */
  proxy?: boolean;
  /** Physical card is a misprint. */
  misprint?: boolean;
  /**
   * What the user paid for this copy — cost basis, NOT market value. Absent
   * means "not recorded", and so does 0 (`buildEditedCards` normalizes it away).
   * The applier stamps which display currency it was entered in.
   */
  acquiredPrice?: number;
  /**
   * Manual market-price override for this copy (E204) — for a printing
   * Scryfall prices wrong or not at all. Absent means "use market price", and
   * so does 0 (`buildEditedCards` normalizes it away, same as `acquiredPrice`).
   * Separate from `acquiredPrice`: this replaces market value everywhere it's
   * read; cost basis never does. The applier stamps which display currency it
   * was entered in.
   */
  priceOverride?: number;
}

export interface PrintingSelection {
  card: ScryfallCard;
  finish: Finish;
  quantity?: number;
  /**
   * Present only when the dialog ran with the `details` prop. Missing
   * condition/language/flag keys mean the user cleared (or never set) that
   * field — appliers should overwrite, not merge.
   *
   * A `*Touched` flag of `false` means the user didn't change that field, so the
   * applier leaves every copy's own value alone. Absent (or `true`) writes it
   * across the whole stack.
   */
  details?: CardDetails & {
    conditionTouched?: boolean;
    languageTouched?: boolean;
    notesTouched?: boolean;
    acquiredPriceTouched?: boolean;
    priceOverrideTouched?: boolean;
    alteredTouched?: boolean;
    proxyTouched?: boolean;
    misprintTouched?: boolean;
  };
}
