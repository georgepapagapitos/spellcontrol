import type {
  BinderDef,
  BinderPage,
  BinderSection,
  EnrichedCard,
  MaterializedBinder,
  PlacementReason,
  Page,
  PocketSize,
  SetMap,
  SortEntry,
  SortField,
  UncategorizedBucket,
} from './types.js';
import {
  compileFilterGroups,
  cardMatchesAnyGroup,
  cardMatchesCompiled,
  PRICE_STICKINESS_MARGIN,
} from './rules.js';
import { normalizeForSearch } from './normalize-search.js';
import { nameMatchesNormalized } from './printed-name.js';
import {
  ALL_SECTION,
  UNKNOWN_ORDER,
  getSectionMeta,
  type SectionMeta,
  type SectionContext,
} from './sections.js';
import {
  sortCards,
  buildQtyByPrintingKey,
  withImplicitTiebreakers,
  sameDaySetKey,
  collectorNumberKey,
  getDisplaySorts,
  normalizeSorts,
  printingFinishKey,
} from './sorting.js';

export interface MaterializeOptions {
  search: string;
  /** Sort applied to the uncategorized bucket. */
  uncategorizedSorts?: SortEntry[];
  /** copyIds currently allocated to any deck. Binders with hideDeckAllocated=false
   *  skip these cards entirely — they aren't routed to that binder, don't fall
   *  through to other binders, and don't land in Uncategorized. */
  allocatedCopyIds?: ReadonlySet<string>;
  /** Scryfall set metadata. When provided, "set" sort uses release date. */
  setMap?: SetMap;
  /**
   * Copies per printing for the `quantity` sort, when the caller has already
   * collapsed duplicates to one representative card (BinderPage's "group
   * printings"). Counted from each binder's own cards when absent — which on
   * a pre-collapsed input is 1 everywhere, i.e. a Quantity sort that does nothing.
   */
  qtyByPrintingKey?: Map<string, number>;
  /** Currency of the cards' prices, named in the price headers. Default USD. */
  currency?: SectionContext['currency'];
}

const DEFAULT_UNCATEGORIZED_SORTS: SortEntry[] = [
  { field: 'color', dir: 'asc' },
  { field: 'cmc', dir: 'asc' },
  { field: 'name', dir: 'asc' },
];

/** Fallback pocket size for binders that don't specify one and for the uncategorized bucket. */
const DEFAULT_POCKET_SIZE: PocketSize = 9;

/**
 * The page filter when nothing is being searched. A named constant (not a
 * fresh `() => true`) so page building can tell "no search" apart from "a
 * search every card happens to match": reserved "Leave room" pages have no
 * card to match, so they render only when nothing is being searched.
 */
const MATCH_ALL = (): boolean => true;

/**
 * Upper bound on "Leave room" (`BinderDef.sparePockets`), in pages per
 * section. The editor offers at most one page; the field arrives as synced
 * JSON, so a hostile or corrupt value must not allocate thousands of blank
 * pages per section.
 */
const MAX_SPARE_PAGES = 4;

/** Number of pages needed to hold `cardCount` cards in a pocket of `slotSize`. */
function countPages(cardCount: number, slotSize: number): number {
  const effective = slotSize > 0 ? slotSize : 9;
  return Math.ceil(cardCount / effective);
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * A deck-allocated copy is "swallowed" by a binder that opts out of showing
 * deck-allocated cards (`hideDeckAllocated === false`): it renders nowhere but
 * keeps its routing so it returns when the deck releases it. Shared so the
 * three routing sites can't drift from each other (F36).
 */
function isSwallowedByBinder(isAllocated: boolean, def: BinderDef): boolean {
  return isAllocated && def.hideDeckAllocated === false;
}

/** Which cards one binder holds, with nothing sorted or cut into pages. */
export interface RoutedBinder {
  def: BinderDef;
  cards: readonly EnrichedCard[];
}

/**
 * {@link materializeBinders}' answer to "which binder holds this copy", without
 * the sorting and pagination behind "on which page". The same routing pass, so
 * the two can't disagree. Binders come back in priority order; the cards inside
 * one are in no particular order.
 */
export function routeBinders(
  cards: EnrichedCard[],
  binderDefs: BinderDef[],
  allocatedCopyIds?: ReadonlySet<string>
): RoutedBinder[] {
  const { orderedDefs, buckets } = routeCards(cards, binderDefs, allocatedCopyIds);
  return orderedDefs.map((def) => ({
    def,
    // A by-rule binder with no rules renders no sections (buildGroupSections),
    // so it holds nothing, pins included, unless a manual order replaces them.
    cards:
      def.sectionMode === 'group' && def.filterGroups.length === 0 && !def.manualOrder?.length
        ? []
        : buckets.get(def.id)!,
  }));
}

/** Who claims each card: pins, sticky prices, first matching rule, then
 *  "keep printings together". */
function routeCards(
  cards: EnrichedCard[],
  binderDefs: BinderDef[],
  allocatedCopyIds: ReadonlySet<string> | undefined
) {
  const orderedDefs = [...binderDefs].sort((a, b) => a.position - b.position);
  // Compile each binder's groups once. Outer index = binder, inner = OR-branches.
  const compiledGroups = orderedDefs.map((d) => compileFilterGroups(d.filterGroups));
  // Per-binder exclusion sets, same indexing as compiledGroups. A binder that
  // excludes a copyId must never claim it — the card falls through to the
  // next matching binder (or uncategorized) instead of vanishing into limbo.
  const excludedSets = orderedDefs.map((d) => new Set(d.excludedCopyIds ?? []));
  // Per-binder reviewed-membership keys, for the sticky price-retention pass.
  const snapshotKeySets = orderedDefs.map((d) => new Set(d.lastReviewedSnapshot?.keys ?? []));
  const defsById = new Map(orderedDefs.map((d) => [d.id, d]));
  const allocated = allocatedCopyIds ?? EMPTY_SET;

  // Pre-claim pinned cards: first binder that pins a copyId wins (by position).
  const reservedToBinder = new Map<string, string>(); // copyId → binderId
  for (const def of orderedDefs) {
    for (const copyId of def.pinnedCopyIds ?? []) {
      if (!reservedToBinder.has(copyId)) {
        reservedToBinder.set(copyId, def.id);
      }
    }
  }

  const buckets = new Map<string, EnrichedCard[]>();
  orderedDefs.forEach((d) => buckets.set(d.id, []));
  const reasons = new Map<string, Map<string, PlacementReason>>();
  orderedDefs.forEach((d) => reasons.set(d.id, new Map()));
  const place = (binderId: string, card: EnrichedCard, reason: PlacementReason) => {
    buckets.get(binderId)!.push(card);
    reasons.get(binderId)!.set(card.copyId, reason);
  };
  const uncategorized: EnrichedCard[] = [];

  for (const card of cards) {
    const isAllocated = allocated.has(card.copyId);

    // Pinned cards go directly to their binder, bypassing rule routing.
    const claimedBy = reservedToBinder.get(card.copyId);
    if (claimedBy) {
      const claimingDef = defsById.get(claimedBy)!;
      // If the pinning binder hides deck-allocated cards and this card is in a
      // deck, swallow it — don't render anywhere, but keep the pin metadata so
      // it returns to its slot when the deck releases it.
      if (isSwallowedByBinder(isAllocated, claimingDef)) continue;
      place(claimedBy, card, { kind: 'pinned' });
      continue;
    }
    // Sticky price retention: a card the user confirmed in a binder (its key
    // is in that binder's lastReviewedSnapshot) that now fails the binder's
    // rules ONLY by a within-margin price miss stays put — even when an
    // earlier binder matches it exactly. Without this, a card priced near a
    // priceMin/priceMax boundary flaps between binders (and churns the review
    // queue) on every daily price refresh. A snapshot binder that still
    // matches exactly is left to normal routing below, so first-match-wins
    // precedence and "rule edits re-route immediately" are unchanged.
    const cardKey = printingFinishKey(card);
    let stuck = false;
    for (let i = 0; i < orderedDefs.length; i++) {
      const def = orderedDefs[i];
      if (def.mode === 'manual') continue;
      if (!snapshotKeySets[i].has(cardKey)) continue;
      if (excludedSets[i].has(card.copyId)) continue; // exclusion is explicit intent
      if (cardMatchesAnyGroup(card, compiledGroups[i])) break; // exact match → normal routing
      if (!cardMatchesAnyGroup(card, compiledGroups[i], PRICE_STICKINESS_MARGIN)) continue;
      // Same swallow rule as pins/routing for deck-allocated copies.
      if (!isSwallowedByBinder(isAllocated, def)) {
        place(def.id, card, { kind: 'price-margin' });
      }
      stuck = true;
      break;
    }
    if (stuck) continue;

    let matched = false;
    let swallowed = false;
    for (let i = 0; i < orderedDefs.length; i++) {
      const def = orderedDefs[i];
      if (def.mode === 'manual') continue;
      if (!cardMatchesAnyGroup(card, compiledGroups[i])) continue;
      if (excludedSets[i].has(card.copyId)) continue; // excluded here: fall through
      if (isSwallowedByBinder(isAllocated, def)) {
        // First matching binder hides deck-allocated cards: card is dropped
        // from the binder system entirely (not routed to a later binder, not
        // sent to uncategorized). It returns when un-allocated.
        swallowed = true;
      } else {
        const group = compiledGroups[i].findIndex((g) => cardMatchesCompiled(card, g));
        place(def.id, card, { kind: 'rule', group: Math.max(group, 0) });
        matched = true;
      }
      break;
    }
    if (!matched && !swallowed) uncategorized.push(card);
  }

  // "Keep all printings together": for each opted-in binder (rules mode only),
  // a card that matched its rules via any owned copy reclaims that card's
  // OTHER owned copies (same Scryfall oracleId) from Uncategorized. We only
  // reclaim from Uncategorized — copies already routed to another binder keep
  // first-match-wins precedence, so a card is never duplicated across binders.
  // Pinned copies don't trigger promotion (pins are explicit). Processing
  // binders in position order lets an earlier opted-in binder reclaim first.
  for (let i = 0; i < orderedDefs.length; i++) {
    const def = orderedDefs[i];
    if (!def.keepPrintingsTogether || def.mode === 'manual') continue;
    const bucket = buckets.get(def.id)!;
    const pinned = new Set(def.pinnedCopyIds ?? []);
    const excluded = excludedSets[i];
    const wanted = new Set<string>();
    for (const c of bucket) {
      if (c.oracleId && !pinned.has(c.copyId)) wanted.add(c.oracleId);
    }
    if (wanted.size === 0) continue;
    const kept: EnrichedCard[] = [];
    for (const card of uncategorized) {
      // A copy this binder excludes must never be pulled back in by promotion,
      // even if a sibling printing matched — exclusion is explicit intent.
      if (card.oracleId !== undefined && wanted.has(card.oracleId) && !excluded.has(card.copyId)) {
        // Same swallow rule as the main routing loop, for deck-allocated copies.
        if (isSwallowedByBinder(allocated.has(card.copyId), def)) continue;
        place(def.id, card, { kind: 'printings' });
      } else {
        kept.push(card);
      }
    }
    uncategorized.length = 0;
    for (const c of kept) uncategorized.push(c);
  }

  return { orderedDefs, buckets, reasons, uncategorized };
}

/**
 * Routes cards through binder definitions in priority order.
 * Each card joins the FIRST binder whose rules match. Unmatched cards land in the uncategorized bucket.
 * Pinned cards (def.pinnedCopyIds) are claimed before rule routing so they can't appear in other binders.
 */
export function materializeBinders(
  cards: EnrichedCard[],
  binderDefs: BinderDef[],
  opts: MaterializeOptions
): { binders: MaterializedBinder[]; uncategorized: UncategorizedBucket } {
  const search = normalizeForSearch(opts.search);
  const isMatch = search ? (c: EnrichedCard) => nameMatchesNormalized(c, search) : MATCH_ALL;

  const { orderedDefs, buckets, reasons, uncategorized } = routeCards(
    cards,
    binderDefs,
    opts.allocatedCopyIds
  );

  const materialized: MaterializedBinder[] = orderedDefs.map((def) => {
    const rawCards = buildBinderCards(def, buckets.get(def.id)!);
    const effectivePocketSize = (def.pocketSize ?? DEFAULT_POCKET_SIZE) as PocketSize;
    const useManualOrder = !!def.manualOrder?.length;
    const defSorts = normalizeSorts(def.sorts);
    const effectiveSorts = useManualOrder ? [] : withImplicitTiebreakers(defSorts);
    const sortCtx = {
      setMap: opts.setMap,
      currency: opts.currency,
      qtyByPrintingKey: opts.qtyByPrintingKey ?? buildQtyByPrintingKey(rawCards),
      valueOrders: def.sortValueOrders,
    };
    const sections = useManualOrder
      ? buildManualSection(rawCards, effectivePocketSize, isMatch)
      : def.sectionMode === 'group'
        ? buildGroupSections(rawCards, def, effectiveSorts, effectivePocketSize, isMatch, sortCtx)
        : buildSections(
            rawCards,
            effectiveSorts,
            effectivePocketSize,
            isMatch,
            sortCtx,
            // Clamp to the USER's sort count: effectiveSorts carries appended
            // implicit tiebreakers (treatment/finish/name), and a stored depth
            // deeper than the user's chain would recurse into those — every
            // section gains a bogus " · All cards" sub-level and packing is
            // silently disabled (recursion skips packGroups). A stale depth
            // outlives its sorts because the editor hides the Page-breaks
            // control at sorts.length <= 1, leaving no way to reset it.
            Math.min(def.pageBreakDepth ?? 1, Math.max(defSorts.length, 1)),
            { value: 0 },
            '',
            '',
            def.packSections ?? false,
            def.sparePockets ?? 0
          );
    return {
      def,
      reasons: reasons.get(def.id)!,
      effectivePocketSize,
      effectiveSorts,
      displaySorts: getDisplaySorts(effectiveSorts, defSorts, def.sortValueOrders),
      sections,
      totalCards: sections.reduce((s, sec) => s + sec.cards.length, 0),
      totalPages: sections.reduce((s, sec) => s + sec.pages.length, 0),
      totalValue: sections.reduce(
        (s, sec) => s + sec.cards.reduce((cs, c) => cs + c.purchasePrice, 0),
        0
      ),
    };
  });

  const uncategorizedSorts = withImplicitTiebreakers(
    opts.uncategorizedSorts ?? DEFAULT_UNCATEGORIZED_SORTS
  );
  const uncatCtx = {
    setMap: opts.setMap,
    currency: opts.currency,
    qtyByPrintingKey: opts.qtyByPrintingKey ?? buildQtyByPrintingKey(uncategorized),
  };
  const uncategorizedSections = buildSections(
    uncategorized,
    uncategorizedSorts,
    DEFAULT_POCKET_SIZE,
    isMatch,
    uncatCtx
  );

  return {
    binders: materialized,
    uncategorized: {
      totalCards: uncategorizedSections.reduce((s, sec) => s + sec.cards.length, 0),
      sections: uncategorizedSections,
      totalPages: uncategorizedSections.reduce((s, sec) => s + sec.pages.length, 0),
      effectivePocketSize: DEFAULT_POCKET_SIZE,
      effectiveSorts: uncategorizedSorts,
      displaySorts: getDisplaySorts(
        uncategorizedSorts,
        opts.uncategorizedSorts ?? DEFAULT_UNCATEGORIZED_SORTS
      ),
    },
  };
}

/**
 * Applies manual ordering to the raw bucket of cards (exclusions are already
 * enforced upstream — an excluded copy never enters `bucket`). Returns the
 * card list that should be passed to section-building.
 */
function buildBinderCards(def: BinderDef, bucket: EnrichedCard[]): EnrichedCard[] {
  if (!def.manualOrder?.length) return bucket;

  // Manual order: cards appear in the specified order; any cards not in the
  // list (new rule matches or pins added after the order was set) are appended.
  const byId = new Map(bucket.map((c) => [c.copyId, c]));
  const seen = new Set<string>();
  const ordered: EnrichedCard[] = [];
  for (const id of def.manualOrder) {
    const card = byId.get(id);
    // A stored order can repeat an id; the copy is still one physical card.
    if (card && !seen.has(id)) {
      ordered.push(card);
      seen.add(id);
    }
  }
  for (const card of bucket) {
    if (!seen.has(card.copyId)) ordered.push(card);
  }
  return ordered;
}

/**
 * Builds a single flat section for binders with manual ordering.
 * Skips the primary-sort grouping since the user's drag order is authoritative.
 */
function buildManualSection(
  cards: EnrichedCard[],
  slotSize: PocketSize,
  isMatch: (c: EnrichedCard) => boolean
): BinderSection[] {
  const pages = chunkIntoPages(cards, slotSize, isMatch, 0);
  const matchingCards = cards.filter(isMatch);
  if (!matchingCards.length) return [];
  return [{ key: ALL_SECTION.key, label: ALL_SECTION.label, cards: matchingCards, pages }];
}

/** A primary-sort group, before it becomes a section. */
interface SectionGroup {
  meta: SectionMeta;
  cards: EnrichedCard[];
  /** Labels of every group merged in, in order. Only set by `packGroups`. */
  labels?: string[];
}

/**
 * Release-date sections are one per set per day, so a set released over many
 * days ("The List") repeats its name down the binder. Those headers, and only
 * those, carry their date. Relabels `groups` and returns the new labels by key.
 */
function dateRepeatedLabels(groups: SectionGroup[]): Map<string, string> {
  const seen = new Map<string, number>();
  for (const { meta } of groups) seen.set(meta.label, (seen.get(meta.label) ?? 0) + 1);
  const dated = new Map<string, string>();
  for (const group of groups) {
    const day = group.meta.key.slice(group.meta.key.lastIndexOf('@') + 1);
    // An undated section keeps the bare name: it is the only one without a date.
    if (seen.get(group.meta.label)! < 2 || day === 'unknown') continue;
    const when = new Date(day).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    group.meta = { ...group.meta, label: `${group.meta.label} · ${when}` };
    dated.set(group.meta.key, group.meta.label);
  }
  return dated;
}

/**
 * Flow consecutive groups onto shared pages (`BinderDef.packSections`).
 *
 * A group joins the section being built only while it fits *entirely* in the
 * space left on that section's last page — so a group is never split across a
 * page boundary, which is the property that matters when you're physically
 * sleeving cards. Once a section lands exactly on a page boundary the next
 * group starts a fresh section, which is what keeps every section owning whole
 * pages (the invariant the whole section→page render depends on) instead of
 * collapsing the binder into one giant merged section.
 *
 * A group bigger than a page always starts its own section, then the leftover
 * slots on its final page are offered to whatever comes next.
 *
 * `continuous` (`packSections: 'continuous'`) drops the fits-entirely check:
 * every group merges into the running section, which closes only when its
 * card count lands exactly on a page boundary. Cards flow edge-to-edge with
 * zero empty pockets (a group may span pages), and sections still own whole
 * pages — the boundary-closure is what keeps the binder from collapsing into
 * one giant merged section.
 */
function packGroups(
  ordered: SectionGroup[],
  slotSize: number,
  continuous: boolean
): SectionGroup[] {
  const packed: SectionGroup[] = [];
  for (const group of ordered) {
    const current = packed[packed.length - 1];
    const fill = current ? current.cards.length % slotSize : 0;
    if (current && fill > 0 && (continuous || fill + group.cards.length <= slotSize)) {
      current.cards.push(...group.cards);
      current.labels!.push(group.meta.label);
    } else {
      packed.push({ meta: group.meta, cards: [...group.cards], labels: [group.meta.label] });
    }
  }
  return packed;
}

function buildSections(
  cards: EnrichedCard[],
  sorts: SortEntry[],
  slotSize: number,
  isMatch: (c: EnrichedCard) => boolean,
  ctx?: {
    setMap?: SetMap;
    currency?: SectionContext['currency'];
    qtyByPrintingKey?: Map<string, number>;
    valueOrders?: Partial<Record<SortField, string[]>>;
  },
  pageBreakDepth = 1,
  pageOffsetRef = { value: 0 },
  // When recursing for page-break depth > 1, the parent group's label/key are
  // threaded down so nested sub-sections read as "Red · 1 CMC" (not a bare
  // "1 CMC" that repeats per parent) and carry a unique key per parent group.
  labelPrefix = '',
  keyPrefix = '',
  packSections: boolean | 'continuous' = false,
  // "Leave room" (BinderDef.sparePockets), see its doc comment. Threaded
  // through recursion unchanged (like fullSorts): it only takes effect once
  // recursion bottoms out at a real leaf, where `buildSection` cuts pages.
  sparePockets = 0,
  // The whole chain, for the leaf sort. `sorts` shrinks by one per page-break
  // level so each level groups by its own field, but the cards inside the
  // deepest group must still be ordered by EVERY field — dropping the parents
  // left a "$20+ · All cards" section unsorted by price, and "Multicolor ·
  // CMC 3" unsorted by guild.
  fullSorts: SortEntry[] = sorts
): BinderSection[] {
  const primary = sorts[0];
  const useGrouping = !!primary && primary.field !== 'none';
  // Leave room is a refinement of "every section starts a fresh page": a
  // shared page has no section end to leave room at, so packing makes it
  // inert (see BinderDef.sparePockets).
  const layout: PageLayout = {
    slotSize,
    isMatch,
    pageOffsetRef,
    sparePockets: packSections ? 0 : sparePockets,
  };

  // Headers `dateRepeatedLabels` rewrote, by section key.
  let dated = new Map<string, string>();
  const labelOf = (card: EnrichedCard): string => {
    const meta = getSectionMeta(card, primary.field, ctx);
    return dated.get(meta.key) ?? meta.label;
  };

  const buildSection = (
    meta: SectionMeta,
    sectionCards: EnrichedCard[],
    labels?: string[]
  ): BinderSection | null => {
    const startPage = pageOffsetRef.value;
    const pages = cutSectionPages(sectionCards, layout);
    // A merged section spans several groups, so the header alone can't say
    // which group sits on which page. Recomputed from each card (not from
    // pre-merge group sizes) because the leaf re-sorts the merged cards by
    // the full chain, which can reorder across groups.
    if (labels && labels.length > 1 && primary) {
      stampPageLabels(pages, sectionCards, startPage, slotSize, labelOf);
    }
    const matchingCards = sectionCards.filter(isMatch);
    if (matchingCards.length === 0) return null;
    const label = labels?.length ? labels.join(' · ') : meta.label;
    return {
      key: keyPrefix ? `${keyPrefix}/${meta.key}` : meta.key,
      label: labelPrefix ? `${labelPrefix} · ${label}` : label,
      ...(labels && labels.length > 1
        ? {
            labels,
            // Per-card group label so a single card's context line names its
            // own group, not the whole joined run.
            ...(primary
              ? {
                  cardLabels: matchingCards.map(labelOf),
                }
              : {}),
          }
        : {}),
      pip: meta.pip,
      cards: matchingCards,
      pages,
    };
  };

  if (!useGrouping) {
    const sorted = sortCards(cards, fullSorts, ctx);
    const section = buildSection(ALL_SECTION, sorted);
    return section ? [section] : [];
  }

  // Group by primary sort. Preserve first-seen meta so set-name/label is captured
  // from a real card (avoids needing a second lookup table). `order` is a
  // function of the key for every field (`setReleaseDate` keys carry the
  // printing's date, see getSectionMeta), so every member of a group shares it.
  const groups = new Map<string, SectionGroup>();
  for (const card of cards) {
    const meta = getSectionMeta(card, primary.field, ctx);
    const entry = groups.get(meta.key);
    if (entry) entry.cards.push(card);
    else groups.set(meta.key, { meta, cards: [card] });
  }

  // Section ordering: by meta.order, ties broken by label. Ties only happen in
  // the set family — every `setName` group is order 0, and `setReleaseDate`
  // groups are per SET so same-day sets share an order. The label tiebreak
  // therefore follows the chain's own `setName` direction (the primary's for a
  // Set sort, the user's secondary for a Release-date › Set chain), and A → Z
  // when the chain has none — NOT the primary's direction, which put "Newest
  // first" same-day drops in Z → A while the cards inside sorted A → Z.
  // Compared lowercase with `<`, exactly like `cardSortValue('setName')`, so
  // header order and card order can't disagree on punctuation or accents.
  //
  // A Release-date chain with no Set entry mirrors `sortCards` instead: same-day
  // sections sort by their SET (a Secret Lair's drops are all one set), then by
  // their lowest collector number, so the headers read in the same order as
  // the cards under a packed page: same-day drops in printed order, not A → Z
  // by drop name.
  const dirMult = primary.dir === 'desc' ? -1 : 1;
  const labelDir = fullSorts.find((s) => s?.field === 'setName')?.dir ?? 'asc';
  const labelMult = labelDir === 'desc' ? -1 : 1;
  const bySetThenNumber =
    primary.field === 'setReleaseDate' && fullSorts.some((s) => s?.field === 'setGroup');
  const sameDayKey = new Map<SectionGroup, [string, string]>();
  if (bySetThenNumber) {
    for (const g of groups.values()) {
      const numbers = g.cards.map((c) =>
        c.collectorNumber ? collectorNumberKey(c.collectorNumber) : '￿'
      );
      sameDayKey.set(g, [sameDaySetKey(g.cards[0]), numbers.sort()[0]]);
    }
  }
  const ordered = [...groups.values()].sort((a, b) => {
    if (a.meta.order !== b.meta.order) {
      // Unknown-valued groups trail in both directions — a descending "newest
      // first" binder must not lead with the cards whose date we never knew.
      if (a.meta.order === UNKNOWN_ORDER) return 1;
      if (b.meta.order === UNKNOWN_ORDER) return -1;
      return (a.meta.order - b.meta.order) * dirMult;
    }
    if (bySetThenNumber) {
      const [sa, na] = sameDayKey.get(a)!;
      const [sb, nb] = sameDayKey.get(b)!;
      if (sa !== sb) return sa < sb ? -1 : 1;
      if (na !== nb) return na < nb ? -1 : 1;
    }
    const la = a.meta.label.toLowerCase();
    const lb = b.meta.label.toLowerCase();
    return (la < lb ? -1 : la > lb ? 1 : 0) * labelMult;
  });

  if (primary.field === 'setReleaseDate') dated = dateRepeatedLabels(ordered);

  const subSorts = sorts.slice(1);
  const recursing = pageBreakDepth > 1 && subSorts.length > 0;
  // Packing only makes sense at the leaf, where groups actually become pages.
  // A deeper page break wins over packing: "also start a new page for each
  // <field>" and "share a page" answer the same question in opposite ways,
  // and the editor offers packing only at depth 1 for that reason.
  const groupsToBuild =
    packSections && !recursing
      ? packGroups(ordered, slotSize, packSections === 'continuous')
      : ordered;
  const sections: BinderSection[] = [];
  for (const { meta, cards: gCards, labels } of groupsToBuild) {
    if (recursing) {
      // Recurse: sub-sorts also break pages. Each sub-group starts fresh.
      // pageOffsetRef is threaded through so page numbers stay globally monotonic.
      const subSections = buildSections(
        gCards,
        subSorts,
        slotSize,
        isMatch,
        ctx,
        pageBreakDepth - 1,
        pageOffsetRef,
        labelPrefix ? `${labelPrefix} · ${meta.label}` : meta.label,
        keyPrefix ? `${keyPrefix}/${meta.key}` : meta.key,
        false,
        sparePockets,
        fullSorts
      );
      sections.push(...subSections);
    } else {
      // Leaf behavior (depth=1 or no more sorts): sort cards flat, pack into pages.
      // Sort by the FULL chain, primary included — grouping is coarser than the
      // sort for every bucketed field (all of collectorNumber/quantity/treatment/
      // finish/date* land in one "All cards" group, and cmc 7+/price/name-letter/
      // edhrec buckets each span a range), so dropping the primary here left the
      // user's first sort field — and its direction — with no effect at all.
      const sorted = sortCards(gCards, fullSorts, ctx);
      const section = buildSection(meta, sorted, labels);
      if (section) sections.push(section);
    }
  }
  return sections;
}

/**
 * Sections driven by filterGroups: one section per rule, in rule order. Cards
 * are assigned by first-matching-rule-wins (same semantics as the cross-binder
 * routing so the labeling is consistent). Empty sections are omitted. Within
 * each section, cards are sorted by `sorts`.
 *
 * Honors the same page settings as sort-driven sections (E473: this used to
 * ignore both): page filling (`packSections`) flows small rule sections onto
 * a shared page exactly like `packGroups` does for sort groups, and "Leave
 * room" (`sparePockets`) reserves pockets after each rule's cards. Merged
 * cards keep rule order (never re-sorted across rules), so a shared page
 * reads rule by rule. Page breaks deeper than the rules (`pageBreakDepth`)
 * don't apply here: the rules ARE the page breaks.
 */
function buildGroupSections(
  cards: EnrichedCard[],
  def: BinderDef,
  sorts: SortEntry[],
  slotSize: number,
  isMatch: (c: EnrichedCard) => boolean,
  ctx?: SectionContext & { qtyByPrintingKey?: Map<string, number> }
): BinderSection[] {
  // No groups defined → no sections. Guards the buckets[buckets.length-1]
  // fall-through below, which would be buckets[-1] (undefined) → crash the
  // whole binder view. Reachable via a malformed stored binder (group mode,
  // empty filterGroups).
  if (def.filterGroups.length === 0) return [];

  const compiled = compileFilterGroups(def.filterGroups);
  // Assign each card to its first matching group (index), or fall through to the last bucket.
  const buckets: EnrichedCard[][] = def.filterGroups.map(() => []);
  const assigned = new Set<string>(); // copyIds
  for (const card of cards) {
    for (let i = 0; i < compiled.length; i++) {
      if (cardMatchesCompiled(card, compiled[i])) {
        buckets[i].push(card);
        assigned.add(card.copyId);
        break;
      }
    }
  }
  // Any card that slipped through (shouldn't happen but defensive) goes in the last bucket.
  for (const card of cards) {
    if (!assigned.has(card.copyId)) buckets[buckets.length - 1].push(card);
  }

  // A rule's section is named after the rule; an unnamed one is "Rule N",
  // the editor's own fallback word (one vocabulary for rules).
  const ruleOf = new Map<EnrichedCard, string>();
  const groups: SectionGroup[] = [];
  def.filterGroups.forEach((group, i) => {
    if (buckets[i].length === 0) return; // hide empty sections
    const label = group.name?.trim() || `Rule ${i + 1}`;
    const sorted = sortCards(buckets[i], sorts, ctx);
    for (const c of sorted) ruleOf.set(c, label);
    groups.push({ meta: { key: `group-${i}`, label, order: i }, cards: sorted });
  });

  const pack = def.packSections ?? false;
  const pageOffsetRef = { value: 0 };
  const layout: PageLayout = {
    slotSize,
    isMatch,
    pageOffsetRef,
    sparePockets: pack ? 0 : (def.sparePockets ?? 0),
  };
  const sections: BinderSection[] = [];
  for (const { meta, cards: sectionCards, labels } of pack
    ? packGroups(groups, slotSize, pack === 'continuous')
    : groups) {
    const startPage = pageOffsetRef.value;
    const pages = cutSectionPages(sectionCards, layout);
    const merged = !!labels && labels.length > 1;
    if (merged) stampPageLabels(pages, sectionCards, startPage, slotSize, (c) => ruleOf.get(c)!);
    const matchingCards = sectionCards.filter(isMatch);
    if (matchingCards.length === 0) continue; // skip if search hides all cards in this group
    sections.push({
      key: meta.key,
      label: merged ? labels.join(' · ') : meta.label,
      ...(merged ? { labels, cardLabels: matchingCards.map((c) => ruleOf.get(c)!) } : {}),
      cards: matchingCards,
      pages,
    });
  }
  return sections;
}

/** Where a binder's sections are cut into pages, shared by every leaf. */
interface PageLayout {
  slotSize: number;
  isMatch: (c: EnrichedCard) => boolean;
  /** The binder-wide page counter, so page numbers run on across sections. */
  pageOffsetRef: { value: number };
  /** Reserved pockets after each section, already zeroed where inert. */
  sparePockets: number;
}

/**
 * How many wholly blank pages "Leave room" adds after a section of
 * `cardCount` cards: enough that at least `sparePockets` empty pockets follow
 * its last card. The section's own last page already carries its unfilled
 * pockets for free, so only the shortfall costs a page, and a section that
 * lands exactly on a page boundary gets a whole reserved page. Clamped to
 * `MAX_SPARE_PAGES`; a non-finite or negative request reserves nothing.
 */
function reservedPageCount(cardCount: number, slotSize: number, sparePockets: number): number {
  if (!(sparePockets > 0) || cardCount <= 0) return 0;
  const effective = slotSize > 0 ? slotSize : 9;
  const want = Math.min(Math.floor(sparePockets), MAX_SPARE_PAGES * effective);
  const slack = countPages(cardCount, effective) * effective - cardCount;
  return Math.max(0, Math.ceil((want - slack) / effective));
}

/**
 * One section's physical pages: its cards cut into pages (search-filtered by
 * `chunkIntoPages`), then any reserved "Leave room" pages, numbered on from
 * the binder-wide counter, which advances past all of them.
 *
 * Reserved pages hold no card, so they can never match a search: while
 * searching they are left out like any other page with no match, but the
 * counter still advances past them, so every later page keeps its physical
 * number.
 */
function cutSectionPages(sectionCards: EnrichedCard[], layout: PageLayout): BinderPage[] {
  const { slotSize, isMatch, pageOffsetRef, sparePockets } = layout;
  const startPage = pageOffsetRef.value;
  const naturalPages = countPages(sectionCards.length, slotSize);
  const pages = chunkIntoPages(sectionCards, slotSize, isMatch, startPage);
  const reserved = reservedPageCount(sectionCards.length, slotSize, sparePockets);
  if (isMatch === MATCH_ALL) {
    const effective = slotSize > 0 ? slotSize : 9;
    for (let i = 1; i <= reserved; i++) {
      pages.push({
        slots: new Array<null>(effective).fill(null),
        pageNum: startPage + naturalPages + i,
      });
    }
  }
  pageOffsetRef.value += naturalPages + reserved;
  return pages;
}

/**
 * Stamp each page of a merged section with the distinct group labels of the
 * cards physically on it, in slot order, so a shared page can say which
 * groups it holds when the section header can't.
 */
function stampPageLabels(
  pages: BinderPage[],
  sectionCards: EnrichedCard[],
  startPage: number,
  slotSize: number,
  labelOf: (c: EnrichedCard) => string
): void {
  const effective = slotSize > 0 ? slotSize : 9;
  for (const page of pages) {
    const idx = page.pageNum - 1 - startPage;
    const distinct: string[] = [];
    for (const c of sectionCards.slice(idx * effective, (idx + 1) * effective)) {
      const l = labelOf(c);
      if (!distinct.includes(l)) distinct.push(l);
    }
    page.labels = distinct;
  }
}

/**
 * Slice the section's full card list into physical pages, then keep only pages
 * that contain a search match. Surviving pages preserve their original 1-based
 * page number and replace non-matching slots with null so a match stays in its
 * real physical position.
 */
function chunkIntoPages(
  cards: EnrichedCard[],
  slotSize: number,
  isMatch: (c: EnrichedCard) => boolean,
  pageOffset = 0
): BinderPage[] {
  if (slotSize <= 0) slotSize = 9;
  const pages: BinderPage[] = [];
  let pageNum = pageOffset;
  for (let i = 0; i < cards.length; i += slotSize) {
    pageNum += 1;
    const window = cards.slice(i, i + slotSize);
    const slots: Page = window.map((c) => (isMatch(c) ? c : null));
    while (slots.length < slotSize) slots.push(null);
    if (slots.some((c) => c !== null)) {
      pages.push({ slots, pageNum });
    }
  }
  return pages;
}
