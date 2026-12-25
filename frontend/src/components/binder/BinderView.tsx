import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import '@/styles/binder-grid-slots.css';
import { useCollectionStore } from '@/store/collection';
import type {
  BinderPage,
  BinderSection,
  EnrichedCard,
  MaterializedBinder,
  PocketSize,
  SortEntry,
  SortField,
} from '@/types/index';
import { PageGrid } from './PageGrid';
import { CardPreview, type CardPreviewAction } from '@/components/card/CardPreview';
import { CardPreviewContext } from './CardPreviewContext';
import { CardRowMenu } from '@/components/collection/CardRowMenu';
import { ColorPip } from '@/components/shared/ManaSymbol';
import { EmptyState } from '@/components/shared/EmptyState';
import { CardEditDialog } from '@/components/collection/CardEditDialog';
import { type PrintingSelection } from '@/lib/collection/edit-card';
import {
  buildEditedCards,
  isNoOpCardEdit,
  revertEdit,
  stackCopies,
  stackDetailMix,
  printingStubFromEnriched,
} from '@/lib/collection/edit-card';
import { holdBindings } from '@/lib/collection/removal-bindings';
import { copiesToRemove, removalLines } from '@/lib/collection/removal-order';
import { useCopyClaims } from '@/lib/collection/use-copy-claims';
import { BinderPagePreview } from './BinderPagePreview';
import { hasMultipleVolumes, pageVolume, type Volume } from '@/lib/binder/binder-volumes';
import { useBinderCardPreview } from './use-binder-card-preview';
import { findCopyPage } from '@/lib/binder/locate-copy';
import { BinderDriftBanner } from './BinderDriftBanner';
import { BinderEmptyState } from './BinderEmptyState';
import { BinderSummaryBar, type BinderViewControls } from './BinderSummaryBar';
import { useAllocations } from '@/lib/collection/allocations';
import { useToastsStore } from '@/store/toasts';
import { useGridColumns } from '@/lib/util/use-grid-columns';
import { Button } from '@/components/shared/Button';

/**
 * Inline pages are capped in ROWS of the page grid, not in pages: the row's
 * column count is whatever the width fits (one on a phone, seven on a wide
 * monitor), so a fixed page count left most of a wide row empty above a
 * "+32 more pages" button, and cost a phone a screen and a half per section.
 * A section teases one full row; the expander and the page viewer carry the
 * rest.
 */
export const SECTION_PAGE_ROWS = 1;

/** Same, for the header-less continuous run. It IS the whole binder, so it
 *  gets a screenful rather than a section's teaser. */
export const PAGE_RUN_ROWS = 3;

/** Columns assumed before the grid reports its own, which only a layout-less
 *  environment (the test DOM) ever renders with. */
const FALLBACK_COLS = 3;

interface Props {
  binders: MaterializedBinder[];
  /**
   * Same binders materialized without the in-binder search filter, used only by
   * the drift banner so a search query doesn't make filtered-out cards look
   * "no longer matching". Defaults to `binders` when no search is active.
   */
  driftBinders?: MaterializedBinder[];
  /** Layout + display preferences for the shared control row. */
  controls: BinderViewControls;
  /** Per-copyId qty when binder is in group-printings mode (otherwise undefined). */
  qtyByCopyId?: Map<string, number>;
  /** When true, card slots show thumbnail images instead of text names. */
  showImages?: boolean;
  /**
   * The active binder's volumes, from BinderPage's UNFILTERED pass (a search
   * drops pages, which would renumber them). Labels the page viewer's pages.
   */
  volumes?: Volume[] | null;
  /**
   * A "where is my copy" link: open the page viewer at this copy's page in
   * this binder, with its pocket marked. `onLocated` reports whether it was
   * found, once per link.
   */
  locate?: { binderId: string; copyId: string } | null;
  onLocated?: (found: boolean) => void;
}

export function BinderView({
  binders,
  driftBinders,
  controls,
  qtyByCopyId,
  showImages,
  volumes = null,
  locate = null,
  onLocated,
}: Props) {
  const activeTab = useCollectionStore((s) => s.activeTab);
  const setActiveTab = useCollectionStore((s) => s.setActiveTab);
  const updateBinder = useCollectionStore((s) => s.updateBinder);

  // The Uncategorized bucket is no longer a tab in this view — it lives in the
  // Collection page filter. Migrate any legacy persisted activeTab to the first
  // real binder so users do not land on a dead tab.
  useEffect(() => {
    const matchesABinder = binders.some((b) => b.def.id === activeTab);
    if (matchesABinder || binders.length === 0) return;
    setActiveTab(binders[0].def.id);
  }, [activeTab, binders, setActiveTab]);

  const active = binders.find((b) => b.def.id === activeTab);
  // Why a card is here, Move to binder and Set cover, for the section preview
  // and the page viewer alike (the list view uses the same hook).
  const cardPreview = useBinderCardPreview(active);

  if (!active) {
    return (
      <EmptyState
        tagline="No binder selected."
        hint="Pick a binder from the tabs, or create one with New binder."
      />
    );
  }

  // Drift reads full membership; fall back to the (filtered) active binder when
  // no search-free set was supplied (e.g. no query active).
  const driftActive = driftBinders?.find((b) => b.def.id === activeTab) ?? active;

  if (active.totalCards === 0) {
    return <BinderEmptyState binderId={active.def.id} holdsCards={driftActive.totalCards > 0} />;
  }

  return (
    <>
      <BinderDriftBanner binder={driftActive} />
      <SectionList
        viewKey={active.def.id}
        binderName={active.def.name}
        binderId={active.def.id}
        binderColor={active.def.color}
        totalPages={active.totalPages}
        sections={active.sections}
        pocketSize={active.effectivePocketSize}
        editSorts={active.def.sorts}
        valueOrders={active.def.sortValueOrders ?? {}}
        sortEditable={active.def.mode !== 'manual' && !active.def.manualOrder?.length}
        onSortsChange={(next) => updateBinder(active.def.id, { sorts: next })}
        onValueOrdersChange={(next) => updateBinder(active.def.id, { sortValueOrders: next })}
        controls={controls}
        qtyByCopyId={qtyByCopyId}
        showImages={showImages}
        getCardActions={cardPreview.getCardActions}
        renderCardMeta={cardPreview.renderCardMeta}
        volumes={volumes}
        locateCopyId={locate?.binderId === active.def.id ? locate.copyId : undefined}
        onLocated={onLocated}
      />
      {cardPreview.sheet}
    </>
  );
}

function SectionList({
  viewKey,
  binderName,
  binderId,
  binderColor,
  totalPages,
  sections,
  pocketSize,
  editSorts,
  valueOrders,
  sortEditable,
  onSortsChange,
  onValueOrdersChange,
  controls,
  qtyByCopyId,
  showImages,
  getCardActions,
  renderCardMeta,
  volumes,
  locateCopyId,
  onLocated,
}: {
  viewKey: string;
  binderName: string;
  binderId: string;
  binderColor: string | null;
  totalPages: number;
  sections: BinderSection[];
  pocketSize: PocketSize;
  editSorts: SortEntry[];
  valueOrders: Partial<Record<SortField, string[]>>;
  sortEditable: boolean;
  onSortsChange: (next: SortEntry[]) => void;
  onValueOrdersChange: (next: Partial<Record<SortField, string[]>>) => void;
  controls: BinderViewControls;
  qtyByCopyId?: Map<string, number>;
  showImages?: boolean;
  /** Extra per-card actions (e.g. "Set cover") for the card-preview icon bar. */
  getCardActions?: (card: EnrichedCard | undefined) => CardPreviewAction[];
  /** The preview panel's lead section for a card (why it is in this binder). */
  renderCardMeta?: (card: EnrichedCard | undefined) => ReactNode;
  volumes: Volume[] | null;
  locateCopyId?: string;
  onLocated?: (found: boolean) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  // Tap-to-preview state (touch devices). Tracks which section's card list to
  // walk and the active card index. Closes when index goes out of range.
  const [preview, setPreview] = useState<{
    cards: EnrichedCard[];
    index: number;
    sectionLabels: string[];
    pageNumbers: number[];
    totalPages: number;
  } | null>(null);

  // Binder-wide flipbook: all sections' pages flattened into one swipe
  // sequence. The Open button starts at 0; per-page p{N} links start at the
  // global offset of that page.
  const [pagesStartIndex, setPagesStartIndex] = useState<number | null>(null);

  const [editingCard, setEditingCard] = useState<EnrichedCard | null>(null);
  // The pocket a "where is my copy" link marked; cleared with the viewer.
  const [locatedCopyId, setLocatedCopyId] = useState<string | undefined>();
  const allocations = useAllocations();

  // A pocket's ⋮ and right-click: the menu the list view gives the same card
  // (BinderListView), so the binder has one card menu in either view.
  const cardMenu = useCallback(
    (card: EnrichedCard) => (
      <CardRowMenu
        variant="pocket"
        card={card}
        onEditCard={() => setEditingCard(card)}
        currentBinder={{ id: binderId, name: binderName, color: binderColor }}
      />
    ),
    [binderId, binderName, binderColor]
  );
  const allCards = useCollectionStore((s) => s.cards);
  const replaceAllCards = useCollectionStore((s) => s.replaceAllCards);
  const pushToast = useToastsStore((s) => s.push);
  const editingQty = useMemo(() => {
    if (!editingCard) return 0;
    return stackCopies(allCards, editingCard).length;
  }, [editingCard, allCards]);
  // Only meaningful for a grouped (stacked) edit — an ungrouped (!qtyByCopyId)
  // edit is a single physical copy, trivially uniform. Mirrors the exact
  // scryfallId+finish match buildEditedCards edits by.
  const editingMixedDetails = useMemo(() => {
    if (!editingCard || !qtyByCopyId) return undefined;
    return stackDetailMix(stackCopies(allCards, editingCard));
  }, [editingCard, qtyByCopyId, allCards]);

  const claims = useCopyClaims();
  const editRemovalLines = (qty: number) =>
    editingCard
      ? removalLines(
          copiesToRemove(stackCopies(allCards, editingCard), editingQty - qty, claims),
          claims
        )
      : [];

  const handleEditConfirm = (selection: PrintingSelection) => {
    if (!editingCard) return;
    // Ungrouped: each row is one physical copy — edit just that copy so a stack
    // of identical printings can be split into different printings.
    const copyId = qtyByCopyId ? undefined : editingCard.copyId;
    if (isNoOpCardEdit(editingCard, selection, editingQty, copyId)) {
      setEditingCard(null);
      return;
    }
    const prevCards = allCards;
    const cardName = editingCard.name;
    const nextCards = buildEditedCards(editingCard, selection, allCards, copyId, claims);
    const held = holdBindings(useCollectionStore);
    replaceAllCards(nextCards, selection);
    const putBindingsBack = held();
    pushToast({
      message: `Updated ${cardName}.`,
      tone: 'success',
      actionLabel: 'Undo',
      onAction: () =>
        putBindingsBack(
          () =>
            void replaceAllCards(
              revertEdit(useCollectionStore.getState().cards, prevCards, nextCards)
            )
        ),
    });
    setEditingCard(null);
  };

  // Reset collapsed state and previews when switching binders so state from
  // one view doesn't carry over into another (different sections, different intent).
  const [prevViewKey, setPrevViewKey] = useState(viewKey);
  if (prevViewKey !== viewKey) {
    setPrevViewKey(viewKey);
    setCollapsed(new Set());
    setPreview(null);
    setPagesStartIndex(null);
    setLocatedCopyId(undefined);
  }

  const toggle = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const allCollapsed = sections.length > 0 && sections.every((s) => collapsed.has(s.key));
  const collapseAll = () => setCollapsed(new Set(sections.map((s) => s.key)));
  const expandAll = () => setCollapsed(new Set());

  // Page filling (`packSections`) merges several groups onto shared pages, so a
  // section stops being a thing you can point at — its boundary is just wherever
  // the fill happened to land on a page edge. Render those binders as ONE run of
  // pages with each page labeled by what's physically in it, instead of section
  // blocks whose headers would re-list every drop the page labels already name.
  const merged = useMemo(() => sections.some((s) => (s.labels?.length ?? 0) > 1), [sections]);

  // Binder-wide page list + per-page section labels (parallel arrays).
  // A merged (packed/continuous) section's pages carry their own labels —
  // the groups physically on that page — which beat the section-wide join.
  const flatPages = useMemo(() => sections.flatMap((s) => s.pages), [sections]);
  const flatPageLabels = useMemo(
    () => sections.flatMap((s) => s.pages.map((p) => p.labels?.join(' · ') ?? s.label)),
    [sections]
  );
  // "Vol 2" per page for the page viewer's top bar, only once the binder
  // outgrows its capacity (the list view does the same).
  const flatVolumeLabels = useMemo(
    () =>
      hasMultipleVolumes(volumes)
        ? flatPages.map((p) => {
            const v = pageVolume(volumes, p.pageNum);
            return v ? `Vol ${v}` : '';
          })
        : undefined,
    [volumes, flatPages]
  );

  // A "where is my copy" link: open the viewer at the copy's page, once per
  // link. BinderPage only asks when the copy is on a page this view shows.
  const [locateHandled, setLocateHandled] = useState<{ copyId: string; found: boolean } | null>(
    null
  );
  // Forget a handled link once it leaves the URL, so the same link works again.
  if (!locateCopyId && locateHandled) setLocateHandled(null);
  if (locateCopyId && locateHandled?.copyId !== locateCopyId) {
    const asked = allCards.find((c) => c.copyId === locateCopyId);
    const at = findCopyPage(flatPages, locateCopyId, asked);
    setLocateHandled({ copyId: locateCopyId, found: !!at });
    if (at) {
      setPreview(null);
      setPagesStartIndex(at.pageIndex);
      setLocatedCopyId(at.copyId);
    }
  }
  const reportedLocate = useRef<typeof locateHandled>(null);
  useEffect(() => {
    if (!locateHandled || reportedLocate.current === locateHandled) return;
    reportedLocate.current = locateHandled;
    onLocated?.(locateHandled.found);
  }, [locateHandled, onLocated]);

  // Cumulative page-offset per section, for translating section-local page
  // indices (from p{N} clicks) into the global flat-pages index.
  const sectionPageOffsets = useMemo(() => {
    return sections.reduce<{ offsets: number[]; total: number }>(
      (acc, s) => {
        acc.offsets.push(acc.total);
        return { offsets: acc.offsets, total: acc.total + s.pages.length };
      },
      { offsets: [], total: 0 }
    ).offsets;
  }, [sections]);

  // Flat binder-wide arrays so CardPreview can navigate past section boundaries.
  // Each parallel array is keyed by the global card index.
  const flatCards = useMemo(() => {
    const cards: EnrichedCard[] = [];
    const sectionLabels: string[] = [];
    const pageNumbers: number[] = [];
    const cardIndex = new Map<EnrichedCard, number>();
    for (const section of sections) {
      const sectionPageNumbers = pageNumbersForSection(section);
      section.cards.forEach((card, i) => {
        cardIndex.set(card, cards.length);
        cards.push(card);
        sectionLabels.push(section.cardLabels?.[i] ?? section.label);
        pageNumbers.push(sectionPageNumbers[i] ?? 0);
      });
    }
    return { cards, sectionLabels, pageNumbers, cardIndex };
  }, [sections]);

  const resolveCard = useCallback(
    (card: EnrichedCard) => {
      const i = flatCards.cardIndex.get(card);
      if (i === undefined) return null;
      return {
        cards: flatCards.cards,
        index: i,
        sectionLabels: flatCards.sectionLabels,
        pageNumbers: flatCards.pageNumbers,
        totalPages,
      };
    },
    [flatCards, totalPages]
  );

  // Stable handlers so memoized SectionBlocks don't re-render the whole binder
  // grid on unrelated BinderView state changes — or, critically, on the open
  // itself (see the gridPreviewOpen note below).
  const handleOpenCard = useCallback(
    (card: EnrichedCard) => {
      const next = resolveCard(card);
      if (next) setPreview(next);
    },
    [resolveCard]
  );
  const handleOpenPages = useCallback(
    (sectionIdx: number, localPageIndex: number) =>
      setPagesStartIndex(sectionPageOffsets[sectionIdx] + localPageIndex),
    [sectionPageOffsets]
  );

  // `isPreviewOpen` is consumed by every CardSlot purely to force-hide a stale
  // hover tooltip behind the modal. Threading it synchronously meant opening a
  // preview reconciled the entire binder grid in the same commit that mounts
  // CardPreview — a multi-hundred-ms task that blocked the first paint until
  // the 0.5s sheet-rise had already elapsed, so the sheet "popped in" fully
  // open instead of gliding. Defer that propagation one frame past the open
  // paint: the opaque-ish sheet covers the grid during the rise (which is a
  // compositor-driven transform, unaffected by the later main-thread
  // reconcile), so hiding tooltips a frame late is invisible. Closing clears
  // a frame later so tooltips re-enable just after it (the modal is unmounting,
  // nothing is animating, so the one-frame lag is imperceptible).
  const previewActive = preview !== null || pagesStartIndex !== null;
  const [gridPreviewOpen, setGridPreviewOpen] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setGridPreviewOpen(previewActive));
    return () => cancelAnimationFrame(id);
  }, [previewActive]);

  // The phone sort sheet's "Your first sections" preview: real section labels
  // and the page each starts on, from this same materialized binder — never
  // a re-derived estimate (STYLE_GUIDE § Sort chains).
  const firstSortSections = sections
    .slice(0, 4)
    .map((sec) => ({ label: sec.label, page: sec.pages[0]?.pageNum ?? 1 }));

  return (
    <>
      <BinderSummaryBar
        binderName={binderName}
        onBrowsePages={flatPages.length > 0 ? () => setPagesStartIndex(0) : undefined}
        sort={
          sortEditable
            ? {
                sorts: editSorts,
                valueOrders,
                onSortsChange,
                onValueOrdersChange,
                firstSections: firstSortSections,
                totalSections: sections.length,
                totalPages,
              }
            : undefined
        }
        collapse={
          sections.length > 1 && !merged
            ? { allCollapsed, onToggle: allCollapsed ? expandAll : collapseAll }
            : undefined
        }
        controls={controls}
      />
      {merged && (
        <PageRun
          pages={flatPages}
          labels={flatPageLabels}
          pocketSize={pocketSize}
          isPreviewOpen={gridPreviewOpen}
          qtyByCopyId={qtyByCopyId}
          showImages={showImages}
          onOpenCard={handleOpenCard}
          onOpenPage={setPagesStartIndex}
          cardMenu={cardMenu}
        />
      )}
      {!merged &&
        sections.map((section, sectionIdx) => {
          const isCollapsed = collapsed.has(section.key);
          const headerId = `section-header-${viewKey}-${section.key}`;
          const panelId = `section-panel-${viewKey}-${section.key}`;
          return (
            <SectionBlock
              key={section.key}
              section={section}
              sectionIdx={sectionIdx}
              isCollapsed={isCollapsed}
              headerId={headerId}
              panelId={panelId}
              pocketSize={pocketSize}
              isPreviewOpen={gridPreviewOpen}
              qtyByCopyId={qtyByCopyId}
              showImages={showImages}
              onToggle={toggle}
              onOpenCard={handleOpenCard}
              onOpenPages={handleOpenPages}
              cardMenu={cardMenu}
            />
          );
        })}
      {preview && (
        <CardPreview
          source="binder"
          cards={preview.cards}
          index={preview.index}
          binderName={binderName}
          sectionLabels={preview.sectionLabels}
          pageNumbers={preview.pageNumbers}
          totalPages={preview.totalPages}
          getStackAllocations={(i) => {
            const c = preview.cards[i];
            const a = c ? allocations.get(c.copyId) : null;
            return a ? [a] : [];
          }}
          getStackQty={(i) => {
            const c = preview.cards[i];
            return c ? (qtyByCopyId?.get(c.copyId) ?? 1) : 1;
          }}
          getActions={getCardActions ? (i) => getCardActions(preview.cards[i]) : undefined}
          renderPanelMeta={renderCardMeta ? (i) => renderCardMeta(preview.cards[i]) : undefined}
          onIndexChange={(i) => setPreview((p) => (p ? { ...p, index: i } : p))}
          onClose={() => setPreview(null)}
          onEdit={(c) => {
            setPreview(null);
            setEditingCard(c);
          }}
        />
      )}
      {pagesStartIndex !== null && (
        <BinderPagePreview
          pages={flatPages}
          pageLabels={flatPageLabels}
          volumeLabels={flatVolumeLabels}
          startPageIndex={pagesStartIndex}
          pocketSize={pocketSize}
          binderName={binderName}
          resolveCard={resolveCard}
          qtyByCopyId={qtyByCopyId}
          getCardActions={getCardActions}
          renderCardMeta={renderCardMeta}
          locatedCopyId={locatedCopyId}
          onClose={() => {
            setPagesStartIndex(null);
            setLocatedCopyId(undefined);
          }}
          onEditCard={(c) => {
            setPagesStartIndex(null);
            setLocatedCopyId(undefined);
            setEditingCard(c);
          }}
        />
      )}
      {editingCard && (
        <CardEditDialog
          cardName={editingCard.name}
          currentScryfallId={editingCard.scryfallId}
          fallbackCard={printingStubFromEnriched(editingCard)}
          currentFinish={editingCard.finish ?? (editingCard.foil ? 'foil' : 'nonfoil')}
          quantity={qtyByCopyId ? editingQty : undefined}
          singleCopy={!qtyByCopyId}
          details={{
            condition: editingCard.condition,
            language: editingCard.language,
            notes: editingCard.notes,
            altered: editingCard.altered,
            proxy: editingCard.proxy,
            misprint: editingCard.misprint,
            acquiredPrice: editingCard.acquiredPrice,
            priceOverride: editingCard.priceOverride,
          }}
          mixedDetails={editingMixedDetails}
          removalLines={editRemovalLines}
          onConfirm={handleEditConfirm}
          onCancel={() => setEditingCard(null)}
        />
      )}
    </>
  );
}

// Build a parallel array mapping each card in `section.cards` to the page
// number it lives on. Used by both previews to show "p.N" alongside a card.
function pageNumbersForSection(section: BinderSection): number[] {
  const cardToPage = new Map<EnrichedCard, number>();
  section.pages.forEach((page) => {
    page.slots.forEach((slot) => {
      if (slot && !cardToPage.has(slot)) cardToPage.set(slot, page.pageNum);
    });
  });
  return section.cards.map((c) => cardToPage.get(c) ?? 0);
}

/**
 * Every page of a page-filled binder, in one continuous run — no section
 * headers, because filling merged the groups and a section boundary no longer
 * marks anything you could point at in the physical binder. Each page names its
 * own contents instead, which is the label that actually helps you find a card.
 */
const PageRun = memo(function PageRun({
  pages,
  labels,
  pocketSize,
  isPreviewOpen,
  qtyByCopyId,
  showImages,
  onOpenCard,
  onOpenPage,
  cardMenu,
}: {
  pages: BinderPage[];
  /** Parallel to `pages`: what sits on each one. */
  labels: string[];
  pocketSize: PocketSize;
  isPreviewOpen: boolean;
  qtyByCopyId?: Map<string, number>;
  showImages?: boolean;
  onOpenCard: (card: EnrichedCard) => void;
  onOpenPage: (globalPageIndex: number) => void;
  cardMenu: (card: EnrichedCard) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const ctxValue = useMemo(
    () => ({ openCard: onOpenCard, openPages: onOpenPage, isPreviewOpen, qtyByCopyId, cardMenu }),
    [onOpenCard, onOpenPage, isPreviewOpen, qtyByCopyId, cardMenu]
  );

  // When every page would carry the same heading (an ungrouped binder, where
  // each page reads "All cards"), the label is noise — drop it entirely.
  const labelled = useMemo(() => new Set(labels).size > 1, [labels]);
  const [rowRef, cols] = useGridColumns<HTMLDivElement>();
  const visible = expanded ? pages : pages.slice(0, (cols ?? FALLBACK_COLS) * PAGE_RUN_ROWS);
  const hiddenCount = pages.length - visible.length;

  return (
    <CardPreviewContext.Provider value={ctxValue}>
      <div ref={rowRef} className={`page-row page-row--p${pocketSize}`}>
        {visible.map((page, i) => (
          <PageGrid
            key={page.pageNum}
            page={page.slots}
            pageNum={page.pageNum}
            pageIndex={i}
            pocketSize={pocketSize}
            showImages={showImages}
            label={labelled ? labels[i] : undefined}
          />
        ))}
      </div>
      {hiddenCount > 0 && (
        <Button className="binder-section-show-more" onClick={() => setExpanded(true)}>
          +{hiddenCount} more page{hiddenCount !== 1 ? 's' : ''}
        </Button>
      )}
    </CardPreviewContext.Provider>
  );
});

const SectionBlock = memo(function SectionBlock({
  section,
  sectionIdx,
  isCollapsed,
  headerId,
  panelId,
  pocketSize,
  isPreviewOpen,
  qtyByCopyId,
  showImages,
  onToggle,
  onOpenCard,
  onOpenPages,
  cardMenu,
}: {
  section: BinderSection;
  sectionIdx: number;
  isCollapsed: boolean;
  headerId: string;
  panelId: string;
  pocketSize: PocketSize;
  isPreviewOpen: boolean;
  qtyByCopyId?: Map<string, number>;
  showImages?: boolean;
  onToggle: (sectionKey: string) => void;
  onOpenCard: (card: EnrichedCard) => void;
  onOpenPages: (sectionIdx: number, localPageIndex: number) => void;
  cardMenu: (card: EnrichedCard) => ReactNode;
}) {
  // Whether the user has expanded past the inline page cap.
  const [pagesExpanded, setPagesExpanded] = useState(false);

  // Bind this section's flipbook offset once. Stable identity keeps the
  // context value (and thus every CardSlot) from re-rendering on unrelated
  // BinderView state changes; combined with React.memo above, an open that
  // doesn't touch this section's props skips it entirely.
  const openPages = useCallback(
    (localPageIndex: number) => onOpenPages(sectionIdx, localPageIndex),
    [onOpenPages, sectionIdx]
  );
  const ctxValue = useMemo(
    () => ({ openCard: onOpenCard, openPages, isPreviewOpen, qtyByCopyId, cardMenu }),
    [onOpenCard, openPages, isPreviewOpen, qtyByCopyId, cardMenu]
  );

  const [rowRef, cols] = useGridColumns<HTMLDivElement>();
  const pageCap = (cols ?? FALLBACK_COLS) * SECTION_PAGE_ROWS;
  const visiblePages = pagesExpanded ? section.pages : section.pages.slice(0, pageCap);
  const hiddenCount = section.pages.length - pageCap;

  return (
    <div className="binder-section">
      <button
        type="button"
        id={headerId}
        className={`section-header section-header-toggle ${isCollapsed ? 'collapsed' : ''}`}
        onClick={() => onToggle(section.key)}
        aria-expanded={!isCollapsed}
        aria-controls={panelId}
      >
        <span className="section-chevron" aria-hidden="true">
          ▾
        </span>
        {section.pip && <ColorPip color={section.key} />}
        <span className="section-title">{section.label}</span>
        <span className="section-meta">
          {section.cards.length} {section.cards.length === 1 ? 'card' : 'cards'} ·{' '}
          {section.pages.length} page{section.pages.length !== 1 ? 's' : ''}
        </span>
      </button>
      {!isCollapsed && (
        <CardPreviewContext.Provider value={ctxValue}>
          <div
            ref={rowRef}
            id={panelId}
            role="region"
            aria-labelledby={headerId}
            className={`page-row page-row--p${pocketSize}`}
          >
            {visiblePages.map((page, idx) => (
              <PageGrid
                key={page.pageNum}
                page={page.slots}
                pageNum={page.pageNum}
                pageIndex={idx}
                pocketSize={pocketSize}
                showImages={showImages}
              />
            ))}
          </div>
          {!pagesExpanded && hiddenCount > 0 && (
            <Button className="binder-section-show-more" onClick={() => setPagesExpanded(true)}>
              +{hiddenCount} more page{hiddenCount !== 1 ? 's' : ''}
            </Button>
          )}
        </CardPreviewContext.Provider>
      )}
    </div>
  );
});
