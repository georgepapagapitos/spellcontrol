import { countCards } from '@/lib/util/format-count';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ArrowUpDown, Check, Notebook, Plus } from 'lucide-react';
import type { ScryfallCard } from '@/deck-builder/types';
import {
  searchCards,
  getCardByNameResilient,
  getCardsByRefs,
} from '@/deck-builder/services/scryfall/client';
import { isScryfallLink, parseScryfallCardRefs } from '@/lib/cards/scryfall-card-link';
import { ScryfallCooldownNote } from './ScryfallCooldownNote';
import { usePendingAdds } from './use-pending-adds';
import { useCollectionStore } from '../../store/collection';
import { useDecksStore } from '../../store/decks';
import { useCubeStore } from '../../store/cube';
import { buildAllocationMap, pickCollectionCopy } from '@/lib/collection/allocations';
import { classifyInclusion } from '@/lib/deck-analysis/inclusion-label';
import { getCommanderStats } from '@/lib/discover/aggregates-client';
import { buildCollectionSearch, compareResults, type AddSort } from '@/lib/search/deck-add-search';
import {
  ensureCardTags,
  getCardTags,
  useCardTagsError,
  useCardTagsReady,
} from '@/lib/cards/card-tags';
import { imageFromCard } from '@/lib/cards/card-thumbs';
import { InfoTip } from '@/components/overlays/InfoTip';
import { useToastsStore } from '../../store/toasts';
import { getCardById, useSetMap } from '@/lib/api';
import { fetchTypeSuggestions } from '@/lib/cards/scryfall-catalog';
import { parseTypeLine, SUPERTYPES, TYPES } from '@spellcontrol/binder-routing';
import { colorSelectionMatches, type ColorMatchMode } from '@spellcontrol/binder-routing';
import {
  cardMatchesCompiled,
  compileExpression,
  type compileFilter,
  effectiveTreatments,
  exactMatchesExpression,
  isExpressionEmpty,
  legalityMatchesExpression,
  setMatchesExpression,
  substringMatchesExpression,
} from '@spellcontrol/binder-routing';
import { useManaFilters } from './use-mana-filters';
import { useFocusOnOpen } from '@/lib/overlays/focus-intent';
import { CollectionFiltersDialog } from '@/components/search/CollectionFiltersDialog';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { AddGroupPicker, useAddGroup } from './AddGroupPicker';
import { type SelectOption } from '@/lib/util/select-option';
import type { FilterableRow } from '@/lib/search/collection-filter';
import { BinderBadge } from '@/components/shared/BinderBadge';
import { type BinderInfo } from '@/lib/binder/binder-refs';
import { SearchPill } from '@/components/search/SearchPill';
import { Tabs, type TabItem } from '@/components/overlays/Tabs';
import { WedgeHintStrip } from './WedgeHintStrip';
import { DeckAnalysisSkeleton } from './DeckAnalysisSkeleton';
import { dismissBinderHint, shouldShowBinderHint } from '@/lib/home/wedge-hints';
import type { ChipExpression, EnrichedCard, Finish } from '../../types';
import type { GapAnalysisCard, HiddenGemRow } from '@/deck-builder/types';
import { hiddenGemReason } from '@/deck-builder/services/deckBuilder/hiddenGems';
import { useDismissedSuggestions } from '@/lib/coach/dismissed-suggestions';
import { useAddSuggestionLabels } from './use-add-suggestion-labels';
import { useAddCastability } from './use-add-castability';
import { problemSegmentsFor, ResultList } from './add-problem-segments';
import { SYNTAX_TIP } from './card-search-syntax-tip';
import { HiddenSuggestions } from './HiddenSuggestions';
import { PrintingToggle, SearchResultRow } from './SearchResultRow';
import { OwnedPrintingChoices } from './OwnedPrintingChoices';
import { ownedPrintingsOf, quickAddPrinting, type OwnedPrinting } from './owned-printings';
import { PrintingPicker } from '@/components/card/PrintingPicker';
import { FINISH_LABELS } from '@/lib/scanner/scanner-feedback';
import type { ComboMatch } from '@/types/combos';
import { OWNERSHIP_BADGE, type Change, type ChangeOwnership } from '@/lib/coach/deck-change';
import {
  buildSuggestionRows,
  type SuggestionRow,
  type SuggestionFilter,
} from '@/lib/coach/deck-suggestions';
import { fitSuggestions } from '@/lib/coach/fit-suggestions';
import { useCardCarousel, type CarouselEntry } from './useCardCarousel';
import {
  SuggestionsHandoff,
  SuggestionsUnavailable,
  suggestionPreviewEntries,
} from './suggestions-results-parts';
import type { EdhrecMissing } from '@/deck-builder/services/edhrec/missing';
import type { CardPreviewAction } from '@/components/card/CardPreview';
import { InDeckCount, NotLegalBadge, OffColorBadge } from './row-badges';
import { readsFormatLegal } from '@/lib/deck/card-release';
import { jumpTarget } from '@/lib/search/use-results-keys';
import { useAddResultsAnnouncer, type PublishVisible } from './use-add-results-announcer';

import { userMessage } from '@/lib/util/user-error';
import { printedName } from '@spellcontrol/binder-routing';
import { CardName } from '@/components/shared/CardName';
import { Button } from '@/components/shared/Button';
import { Chip } from '@/components/shared/Chip';
import { Surface } from '@/components/shared/Surface';
import '../../styles/deck-builder-card-search.css';
/**
 * Can this owned card go in the mainboard of a commander deck? The two rules
 * the mainboard enforces and the out-of-deck zones don't: the commander's
 * color identity, and legality in the format. `commanderCI` is null while
 * the command zone is still empty: every color is allowed until there is an
 * identity to check against. Null and not `[]`, because `[]` is a real
 * identity (a colorless commander) that must keep hiding colored cards.
 */
function isMainboardLegal(
  c: EnrichedCard,
  commanderCI: string[] | null,
  legalityKey: string
): boolean {
  if (commanderCI && !(c.colorIdentity ?? []).every((k) => commanderCI.includes(k))) return false;
  return readsFormatLegal({ legalities: c.legalities, released_at: c.releasedAt }, legalityKey);
}

function isOffColor(cardCI: string[] | undefined, commanderCI: string[]): boolean {
  if (commanderCI.length === 0) return false;
  const set = new Set(commanderCI);
  return (cardCI ?? []).some((c) => !set.has(c));
}

/** Stable empty Map for a no-commander deck's platform-count lookups (social
 *  W4) — a shared module-level constant rather than a fresh Map per render. */
const EMPTY_CARD_COUNTS: Map<string, number> = new Map();

const FIT_CLASS = 'card-search-fit text-link'; // `.text-link` is the 44px touch ghost

export interface AddCardChoice {
  card: ScryfallCard;
  /** copyId of the collection copy claimed for this slot, or null if none. */
  allocatedCopyId: string | null;
  /** The group (tag) the new slot is filed into, or null for an unfiled add. */
  group?: string | null;
}

export interface CardSearchPanelHandle {
  focusInput(): void;
  /** Seed the panel from an external search (the deck's in-deck search
   *  bar): set the query, jump to the Scryfall tab, and focus. */
  seed(query: string): void;
}

interface Props {
  deckId: string;
  commanderColorIdentity: string[];
  /**
   * Quantity of each card name already in this deck. Drives the "in deck × N"
   * hint and lets the panel hint that a duplicate add is intentional (e.g. for
   * basic lands).
   */
  existingCardCounts: Map<string, number>;
  /**
   * True when this name is already at its legal copy limit for the zone being
   * added to, so the add affordance must refuse. The deck row's own menu
   * already gates "Add another copy" on `atCap`; without the same gate here the
   * search panel happily built an illegal deck (2x Sol Ring in Commander), which
   * the Stats tab then flagged as a Singleton failure.
   */
  atCopyLimit: (name: string) => boolean;
  onAdd: (choice: AddCardChoice) => void;
  /** The deck's groups. Shows the "Add to group" picker when non-empty. */
  groupNames?: string[];
  /** Audition a card's fit before adding (E20). Opens the fit-preview panel with
   *  the resolved card. Omit to hide the per-row "Fit & cut" affordance. */
  onPreviewFit?: (card: ScryfallCard) => void;
  /** Called when the user dismisses the panel via Escape. */
  onClose?: () => void;
  /**
   * Suggestions tab (commander formats): EDHREC staples the deck doesn't run
   * yet plus one-away combo completions. Pass `enableSuggestions` to surface
   * the tab; `suggestionsPending` shows a loading state while the deck's
   * commander analysis is still on its first run.
   */
  suggestions?: GapAnalysisCard[];
  oneAwayCombos?: ComboMatch[];
  /** Underrated hidden-gem rows from the deck's analysis (E146). */
  hiddenGems?: HiddenGemRow[];
  /** Drops suggestions that break the deck's price, bracket or owned-only settings. */
  settingsFit?: (change: Change) => boolean;
  /** Live tri-state ownership lookup (the deck page's `ownershipFor`). */
  ownershipFor?: (name: string) => ChangeOwnership;
  enableSuggestions?: boolean;
  suggestionsPending?: boolean;
  /**
   * Why the deck's commander analysis has no EDHREC page (E1174), so there are
   * no suggestions to show — distinct from "nothing to suggest". Renders that
   * reason (a Retry only where one can work) instead of the success-shaped
   * empty state. A failed analysis passes `unreachable`.
   */
  suggestionsMissing?: EdhrecMissing | null;
  onRetrySuggestions?: () => void;
  /**
   * AI affordance for the Suggestions tab (E244) — the deck page mounts
   * `<DeckAiRefine variant="suggestions">` here, same slot pattern as the
   * build report's `refineSlot`. Renders above the suggestion rows; the
   * component itself is a compact strip until asked, and self-hides entirely
   * when the AI feature is unavailable.
   */
  aiSlot?: React.ReactNode;
  /**
   * Commander (+partner) key for the per-row "N on SpellControl" badge
   * (social W4) — `buildCommanderKey(commander.oracle_id, partnerCommander?.oracle_id)`.
   * Undefined for a no-commander deck; the badge never fetches or renders.
   */
  commanderKey?: string;
  /**
   * Binder(s) each owned card name is routed into, from the deck page's
   * `binderByCardName` (a re-keyed `binderByCopyId` — the same canonical
   * routing computation the binder review queue uses, so this can never
   * disagree with where a card actually files). Collection-tab rows only;
   * absent for a card with no owned copy or no matching binder.
   */
  binderByCardName?: Map<string, BinderInfo[]>;
  /**
   * Names already seated in the command zone (commander + partner). Hidden
   * from every result list while the add targets the mainboard: adding them
   * again puts a second copy into the 99 — a singleton violation the Stats
   * tab then flags, and a phantom "missing" copy when the only owned one is
   * the commander itself.
   */
  commanderNames?: string[];
  /**
   * Which zone the add lands in. The mainboard is the only zone the format's
   * deckbuilding rules govern, so it alone gets the commander exclusion above
   * and the colour-identity/legality filter on the Collection tab. The
   * sideboard and Considering are swap piles and park lists, and In the box
   * holds what the box came with: an off-colour card, a card illegal in the
   * format, or a second printing of the commander are all legitimate there,
   * and filtering them out of search just makes cards that are physically in
   * the box unfindable. Defaults to the mainboard's stricter rules.
   */
  addZone?: 'main' | 'side' | 'considering' | 'box';
  /**
   * The deck format's Scryfall legality key (`DECK_FORMAT_CONFIGS[f].legalityKey`)
   * the mainboard is judged against: 'paupercommander' for a PDH deck, 'brawl'
   * for Brawl. Defaults to 'commander'.
   */
  legalityKey?: string;
  /**
   * The format has a command zone but nothing sits in it yet (E465). Adding is
   * allowed before a commander: the format's legality still applies, color
   * identity doesn't (there is none yet), and one quiet line says so.
   * Suggestions stay off (`enableSuggestions`), since they are read against a
   * commander.
   */
  noCommanderYet?: boolean;
}

type Mode = 'collection' | 'scryfall' | 'suggestions';

const EMPTY_EXPR: ChipExpression = { chips: [], joiners: [] };
// Stable fallback so SuggestionsResults' memo deps don't churn when no
// ownership lookup is supplied (treats everything as unowned).
const ALL_UNOWNED: (name: string) => ChangeOwnership = () => 'unowned';

// Local copy of the same enum vocabularies the collection page uses.
// Kept local so this component isn't load-coupled to that page.
const RARITIES = ['mythic', 'rare', 'uncommon', 'common'] as const;

const SORT_OPTIONS: SelectOption<AddSort>[] = [
  { value: 'default', label: 'Best match' },
  { value: 'name', label: 'Name' },
  { value: 'edhrec', label: 'EDHREC' },
  { value: 'cmc', label: 'Mana value' },
  { value: 'price', label: 'Price' },
];

/** Shared preview carousel for the three result tabs. The preview's icon bar
 *  carries one Add action mirroring the row's + button, its label tracking the
 *  live in-deck count so an add confirms itself in place. Actions are keyed by
 *  the entry (name/card) the carousel opened with, never a live row index — a
 *  list that reshuffles under an open preview (a just-added suggestion drops
 *  out of its list) must not retarget the button. */
function useAddPreviewCarousel(
  existingCardCounts: Map<string, number>,
  addByEntry: (entry: CarouselEntry) => void | Promise<void>
) {
  return useCardCarousel('Add cards', (entry): CardPreviewAction[] => {
    const inDeck = existingCardCounts.get(entry.name) ?? 0;
    return [
      {
        key: 'add',
        icon:
          inDeck > 0 ? (
            <Check width={18} height={18} strokeWidth={2} aria-hidden />
          ) : (
            <Plus width={18} height={18} strokeWidth={2} aria-hidden />
          ),
        label: inDeck > 0 ? `In deck ×${inDeck}` : 'Add',
        onClick: () => void addByEntry(entry),
      },
    ];
  });
}

/**
 * Per-row EDHREC/combo signal — shown on every tab when known for this
 * commander (gap analysis), never blocking when unknown.
 *
 * `platformCount` (social W4) is a *card-inclusion* count — "N SpellControl
 * decks with this commander run this card" — deliberately not the commander's
 * overall deckCount (a different number, shown instead by CommanderPopularityStat
 * in DeckIdentityCard). Only rows whose card is in the commander's topCards
 * list get one; every other row is untouched.
 *
 * Returns the facts, one keyed element each, for the row's SeparatedList to
 * join: a component would reach the list as one fact and need its own dots.
 * The EDHREC fact (with the SpellControl count glued to it) is one
 * `aria-label`'d group, mirroring DeckDisplay.tsx's per-card EDHREC inclusion
 * mount (`aria-label={\`EDHREC inclusion ${info.pct} percent\`}`).
 */
export function fitSignalFacts({
  gap,
  produces,
  platformCount,
}: {
  gap?: GapAnalysisCard;
  produces?: string;
  platformCount?: number;
}): React.ReactElement[] {
  const info = gap ? classifyInclusion(gap.inclusion) : null;
  const facts: React.ReactElement[] = [];
  if (info?.kind === 'pct') {
    const ariaLabel = `Included in ${info.pct}% of EDHREC decks with this commander${
      platformCount !== undefined ? `, ${platformCount} on SpellControl` : ''
    }`;
    facts.push(
      <span key="fit-pct" aria-label={ariaLabel} role="group">
        {info.pct}% EDHREC
        {platformCount !== undefined && (
          <>
            {'\u00A0·\u00A0'}
            {platformCount} on SpellControl
          </>
        )}
      </span>
    );
  }
  if (gap?.roleLabel) facts.push(<span key="fit-role">{gap.roleLabel}</span>);
  if (produces !== undefined)
    facts.push(
      <span key="fit-combo" className="card-search-combo">
        {produces ? `Completes: ${produces}` : 'Completes a combo'}
      </span>
    );
  return facts;
}

export const CardSearchPanel = forwardRef<CardSearchPanelHandle, Props>(function CardSearchPanel(
  {
    deckId,
    commanderColorIdentity,
    existingCardCounts,
    atCopyLimit,
    onAdd: onAddChoice,
    groupNames,
    onPreviewFit,
    onClose,
    suggestions,
    oneAwayCombos,
    hiddenGems,
    settingsFit,
    ownershipFor,
    enableSuggestions,
    suggestionsPending,
    suggestionsMissing,
    onRetrySuggestions,
    commanderKey,
    binderByCardName,
    aiSlot,
    commanderNames,
    addZone = 'main',
    legalityKey = 'commander',
    noCommanderYet = false,
  },
  ref
) {
  const { group: addGroup, choose: chooseAddGroup } = useAddGroup(deckId, groupNames ?? []);
  const onAdd = (choice: AddCardChoice) => onAddChoice({ ...choice, group: addGroup });
  // A commander format's deckbuilding rules apply whether or not the command
  // zone is filled yet; only suggestions wait for a commander.
  const commanderFormat = !!enableSuggestions || noCommanderYet;
  // Keyed on the joined names so a parent re-render with an equal array
  // doesn't churn every result memo below.
  const commanderNamesKey = (commanderNames ?? []).join('\u0000');
  // Mainboard rules apply to the mainboard only — see the `addZone` prop.
  const mainboardRules = addZone === 'main';
  const excludeNames = useMemo(
    () => new Set(mainboardRules && commanderNamesKey ? commanderNamesKey.split('\u0000') : []),
    [commanderNamesKey, mainboardRules]
  );
  // Open smart: commander decks land on Suggestions ("here's what fits") so
  // the panel never opens blank; typing or switching tabs takes over from there.
  const [mode, setMode] = useState<Mode>(() => (enableSuggestions ? 'suggestions' : 'collection'));
  // Suggestions open as a list to read and tap; on a phone the keyboard would
  // cover it. A search tab is useless until you type.
  const focusSearch = useFocusOnOpen(enableSuggestions ? 'browse' : 'type');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<AddSort>('default');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Binder-location discovery hint (see lib/home/wedge-hints.ts) — dismissed
  // locally so it disappears immediately on click without waiting on a
  // re-render triggered by nothing; the localStorage write in
  // dismissBinderHint() makes the "never again" part durable.
  const [binderHintDismissed, setBinderHintDismissed] = useState(false);
  const hasBinderMatch = !!binderByCardName && binderByCardName.size > 0;

  // Chip-expression filter state — applies only in the Collection tab.
  // Scryfall already has its own query DSL, so we don't shoehorn this
  // there. Each section mirrors the collection page so the muscle memory
  // is identical; Binder + Group-printings are intentionally omitted
  // (no binder concept here, no per-printing rows).
  const [supertypeExpr, setSupertypeExpr] = useState<ChipExpression>(EMPTY_EXPR);
  const [typesExpr, setTypesExpr] = useState<ChipExpression>(EMPTY_EXPR);
  const [subtypeExpr, setSubtypeExpr] = useState<ChipExpression>(EMPTY_EXPR);
  const [colorFilter, setColorFilter] = useState<Set<string>>(new Set());
  const [colorMode, setColorMode] = useState<ColorMatchMode>('any');
  const manaFilters = useManaFilters();
  const [rarityExpr, setRarityExpr] = useState<ChipExpression>(EMPTY_EXPR);
  const [oracleExpr, setOracleExpr] = useState<ChipExpression>(EMPTY_EXPR);
  const [legalityExpr, setLegalityExpr] = useState<ChipExpression>(EMPTY_EXPR);
  const [layoutExpr, setLayoutExpr] = useState<ChipExpression>(EMPTY_EXPR);
  const [treatmentExpr, setTreatmentExpr] = useState<ChipExpression>(EMPTY_EXPR);
  const [borderExpr, setBorderExpr] = useState<ChipExpression>(EMPTY_EXPR);
  const [setFilter, setSetFilter] = useState<Set<string>>(new Set());
  const [subtypeSuggestions, setSubtypeSuggestions] = useState<string[]>([]);
  const setMap = useSetMap();

  // Same subtype-suggestion fetch the collection page does — Scryfall
  // catalog minus known supertypes/types, deduped case-insensitively.
  const collection = useCollectionStore((s) => s.cards);
  // Feeds the Filters dialog's live match count (survey 2026-09-24: this
  // panel's search never showed one, unlike the collection page). No binder
  // concept here, so every row reports no binder — the dialog's own Binder
  // section is omitted (no binderExpr prop), so nothing reads this field.
  const filterableRows = useMemo<FilterableRow[]>(
    () => collection.map((card) => ({ card, binderName: null })),
    [collection]
  );
  useEffect(() => {
    const supertypeSet = new Set<string>(SUPERTYPES);
    const typeSet = new Set<string>(TYPES);
    const collectionSubtypeTokens = new Set<string>();
    for (const c of collection) {
      const { subtypes } = parseTypeLine(c.typeLine);
      for (const s of subtypes) collectionSubtypeTokens.add(s);
    }
    // Canceled on unmount: the catalog promise can outlive the component
    // (a post-teardown setState flaked CI in the CardListTable twin of this).
    let cancelled = false;
    fetchTypeSuggestions().then((catalog) => {
      if (cancelled) return;
      const byLower = new Map<string, string>();
      for (const t of [...catalog, ...collectionSubtypeTokens]) {
        const key = t.toLowerCase();
        if (supertypeSet.has(key) || typeSet.has(key)) continue;
        const existing = byLower.get(key);
        if (!existing || (existing === key && t !== key)) byLower.set(key, t);
      }
      setSubtypeSuggestions([...byLower.values()].sort((a, b) => a.localeCompare(b)));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeFilterCount =
    (!isExpressionEmpty(supertypeExpr) ? 1 : 0) +
    (!isExpressionEmpty(typesExpr) ? 1 : 0) +
    (!isExpressionEmpty(subtypeExpr) ? 1 : 0) +
    (colorFilter.size > 0 ? 1 : 0) +
    manaFilters.activeCount +
    (!isExpressionEmpty(rarityExpr) ? 1 : 0) +
    (!isExpressionEmpty(oracleExpr) ? 1 : 0) +
    (!isExpressionEmpty(legalityExpr) ? 1 : 0) +
    (!isExpressionEmpty(layoutExpr) ? 1 : 0) +
    (!isExpressionEmpty(treatmentExpr) ? 1 : 0) +
    (!isExpressionEmpty(borderExpr) ? 1 : 0) +
    (setFilter.size > 0 ? 1 : 0);

  // Pre-compile the chip expressions once per change so the per-card
  // loop in CollectionResults doesn't redo string work.
  const compiledSupertype = useMemo(() => compileExpression(supertypeExpr), [supertypeExpr]);
  const compiledTypes = useMemo(() => compileExpression(typesExpr), [typesExpr]);
  const compiledSubtype = useMemo(() => compileExpression(subtypeExpr), [subtypeExpr]);
  const compiledRarity = useMemo(() => compileExpression(rarityExpr), [rarityExpr]);
  const compiledOracle = useMemo(() => compileExpression(oracleExpr), [oracleExpr]);
  const compiledLegality = useMemo(() => compileExpression(legalityExpr), [legalityExpr]);
  const compiledLayout = useMemo(() => compileExpression(layoutExpr), [layoutExpr]);
  const compiledTreatment = useMemo(() => compileExpression(treatmentExpr), [treatmentExpr]);
  const compiledBorder = useMemo(() => compileExpression(borderExpr), [borderExpr]);
  // EDHREC gap analysis + one-away combos, indexed by lowercased name so every
  // tab can badge results with deck-fit intelligence (not just Suggestions).
  const gapByName = useMemo(() => {
    const m = new Map<string, GapAnalysisCard>();
    for (const g of suggestions ?? []) m.set(g.name.toLowerCase(), g);
    return m;
  }, [suggestions]);
  const comboProducesByName = useMemo(() => {
    const m = new Map<string, string>();
    for (const match of oneAwayCombos ?? []) {
      if (match.missingOracleIds.length !== 1) continue;
      const card = match.combo.cards.find((c) => c.oracleId === match.missingOracleIds[0]);
      if (!card) continue;
      const key = card.cardName.toLowerCase();
      if (!m.has(key)) m.set(key, match.combo.produces.join(' + '));
    }
    return m;
  }, [oneAwayCombos]);

  // Per-card SpellControl inclusion counts for this commander (social W4) —
  // one getCommanderStats(commanderKey) call per panel mount/key-change, never
  // per row or per keystroke. Keyed by lowercased card name, same convention
  // as gapByName/comboProducesByName above.
  const [topCardCounts, setTopCardCounts] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    // No synchronous setState for the "no commanderKey" case — a no-commander
    // deck derives an empty map at render time below instead, avoiding both a
    // stale-map flash and a cascading effect-render.
    if (!commanderKey) return;
    let cancelled = false;
    void (async () => {
      const stats = await getCommanderStats(commanderKey);
      if (cancelled) return;
      const m = new Map<string, number>();
      for (const c of stats?.topCards ?? []) m.set(c.cardName.toLowerCase(), c.deckCount);
      setTopCardCounts(m);
    })();
    return () => {
      cancelled = true;
    };
  }, [commanderKey]);
  const effectiveTopCardCounts = commanderKey ? topCardCounts : EMPTY_CARD_COUNTS;

  // The tab's result list publishes its visible cards here, so the panel's
  // arrow/Enter handlers work whichever tab is open; the hook also speaks a
  // settled result set (E1008).
  const sr = useAddResultsAnnouncer(activeIndex, `${query}\u0000${mode}\u0000${sort}`);
  const { visibleResultsRef, addCurrentRef, publishVisible, takeOver } = sr;

  useImperativeHandle(ref, () => ({
    focusInput: () => inputRef.current?.focus(),
    seed: (q: string) => {
      setQuery(q);
      setMode('scryfall');
      inputRef.current?.focus();
    },
  }));

  // Resetting the active row when query/tab/sort changes keeps "Enter adds
  // the top result" predictable — a re-sort re-labels every index, so a stale
  // activeIndex would point Enter at a different card than the one highlighted.
  const [prevQueryMode, setPrevQueryMode] = useState({ query, mode, sort });
  if (prevQueryMode.query !== query || prevQueryMode.mode !== mode || prevQueryMode.sort !== sort) {
    setPrevQueryMode({ query, mode, sort });
    setActiveIndex(0);
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const max = visibleResultsRef.current.length;
    if (e.key === 'Escape') {
      if (query) {
        // Claim the key so the hosting sheet (useSheetExit) stays open.
        e.preventDefault();
        setQuery('');
      } else {
        onClose?.();
      }
      return;
    }
    // Keyboard moves scroll the highlight into view (block: nearest, so the
    // list only moves when the cursor leaves it). Mouse-hover activation
    // deliberately doesn't — scrolling would yank the list under the cursor.
    const moveActive = (target: number, forward: boolean) => {
      takeOver();
      const next = Math.min(max - 1, Math.max(0, target));
      setActiveIndex(next);
      document.getElementById(`card-search-result-${next}`)?.scrollIntoView({ block: 'nearest' });
      // The rows are list items holding their own buttons, not options, so the
      // input cannot point at the row with aria-activedescendant: say it instead,
      // with the same badges the row shows (off-color, in deck, ...).
      const text = sr.describeRow(
        next,
        max,
        next === activeIndex ? (forward ? 'last' : 'first') : undefined
      );
      if (text) sr.speak(text);
    };
    const jump = jumpTarget(e);
    if (jump) {
      if (max === 0) return;
      e.preventDefault();
      moveActive(jump === 'first' ? 0 : max - 1, jump === 'last');
      return;
    }
    if (e.key === 'ArrowDown') {
      if (max === 0) return;
      e.preventDefault();
      moveActive(activeIndex + 1, true);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (max === 0) return;
      e.preventDefault();
      moveActive(activeIndex - 1, false);
      return;
    }
    if (e.key === 'Enter') {
      if (max === 0) return;
      e.preventDefault();
      takeOver();
      const idx = Math.min(activeIndex, max - 1);
      addCurrentRef.current?.(idx);
    }
  };

  const sourceTabs: TabItem<Mode>[] = [
    { id: 'collection', label: 'Collection', controls: 'card-search-tabpanel' },
    { id: 'scryfall', label: 'Scryfall', controls: 'card-search-tabpanel' },
  ];
  if (enableSuggestions) {
    sourceTabs.push({
      id: 'suggestions',
      label: 'Suggestions',
      controls: 'card-search-tabpanel',
    });
  }

  // If the Suggestions tab disappears (a deck format change drops the
  // commander) while it's selected, fall back to Collection — derived rather
  // than stored so we never render against a now-hidden tab.
  const activeMode: Mode = !enableSuggestions && mode === 'suggestions' ? 'collection' : mode;

  // The reset above re-labels row 0 as the active one, but the tabpanel (the
  // sheet's one scroll body) keeps its old scroll offset — a new query/tab/
  // sort would highlight a row parked above the fold. Snap it back to the top
  // alongside the reset.
  useEffect(() => {
    document.getElementById('card-search-tabpanel')?.scrollTo({ top: 0 });
  }, [query, activeMode, sort]);

  return (
    <Surface as="div" variant="framed" className="card-search-panel">
      <Tabs
        tabs={sourceTabs}
        value={activeMode}
        onChange={setMode}
        ariaLabel="Card source"
        variant="fitted"
      />

      <SearchPill
        ref={inputRef}
        autoFocus={focusSearch}
        placeholder={
          activeMode === 'collection'
            ? 'Search your collection…'
            : activeMode === 'suggestions'
              ? 'Filter suggestions…'
              : 'Search all of Scryfall…'
        }
        value={query}
        onChange={(q) => {
          setQuery(q);
          // A pasted Scryfall card link is looked up on Scryfall, whichever
          // tab was open.
          if (isScryfallLink(q)) setMode('scryfall');
        }}
        ariaLabel={
          activeMode === 'collection'
            ? 'Search your collection'
            : activeMode === 'suggestions'
              ? 'Filter suggestions'
              : 'Search Scryfall'
        }
        inputProps={{
          onKeyDown: handleKeyDown,
        }}
        trailing={
          activeMode === 'collection' ? (
            <CollectionFiltersDialog
              supertypeExpr={supertypeExpr}
              setSupertypeExpr={setSupertypeExpr}
              typesExpr={typesExpr}
              setTypesExpr={setTypesExpr}
              subtypeExpr={subtypeExpr}
              setSubtypeExpr={setSubtypeExpr}
              subtypeSuggestions={subtypeSuggestions}
              colorFilter={colorFilter}
              setColorFilter={setColorFilter}
              colorMode={colorMode}
              setColorMode={setColorMode}
              {...manaFilters.dialogProps}
              rarityExpr={rarityExpr}
              setRarityExpr={setRarityExpr}
              rarities={RARITIES}
              oracleExpr={oracleExpr}
              setOracleExpr={setOracleExpr}
              legalityExpr={legalityExpr}
              setLegalityExpr={setLegalityExpr}
              layoutExpr={layoutExpr}
              setLayoutExpr={setLayoutExpr}
              treatmentExpr={treatmentExpr}
              setTreatmentExpr={setTreatmentExpr}
              borderExpr={borderExpr}
              setBorderExpr={setBorderExpr}
              setFilter={setFilter}
              setSetFilter={setSetFilter}
              setMap={setMap}
              activeCount={activeFilterCount}
              rows={filterableRows}
              searchTerm={query}
            />
          ) : undefined
        }
      />
      {groupNames && groupNames.length > 0 && (
        <AddGroupPicker groups={groupNames} value={addGroup} onChange={chooseAddGroup} />
      )}
      {/* Syntax ⓘ (which also carries the keyboard hints) + Sort. Only the
          Collection/Scryfall tabs get this row: Suggestions' filter box is a
          plain substring match with no sort, so the row would be pure chrome
          there — and it was burying the AI strip below it. */}
      {activeMode !== 'suggestions' && (
        <div className="card-search-toolbar">
          <InfoTip label="search syntax and keyboard shortcuts" text={SYNTAX_TIP} wide />
          <SelectMenu<AddSort>
            ariaLabel="Sort"
            leadingIcon={<ArrowUpDown width={14} height={14} strokeWidth={1.8} aria-hidden />}
            value={sort}
            onChange={setSort}
            options={SORT_OPTIONS}
          />
        </div>
      )}

      <div
        className="card-search-tabpanel"
        role="tabpanel"
        id="card-search-tabpanel"
        aria-labelledby={`sc-tab-${activeMode}`}
      >
        <ScryfallCooldownNote />
        {noCommanderYet && mainboardRules && (
          <p className="card-search-tag-note card-search-tag-note--quiet">
            No commander yet, so every color shows.
          </p>
        )}
        {activeMode === 'collection' &&
          !binderHintDismissed &&
          shouldShowBinderHint(hasBinderMatch) && (
            <WedgeHintStrip
              icon={<Notebook width={16} height={16} aria-hidden />}
              headline="Cards show where they live"
              detail="The badge next to an owned card links straight to its binder."
              onDismiss={() => {
                dismissBinderHint();
                setBinderHintDismissed(true);
              }}
            />
          )}
        {activeMode === 'collection' ? (
          <CollectionResults
            deckId={deckId}
            colorIdentity={commanderColorIdentity}
            existingCardCounts={existingCardCounts}
            atCopyLimit={atCopyLimit}
            excludeNames={excludeNames}
            query={query}
            activeIndex={activeIndex}
            onActiveChange={setActiveIndex}
            onAdd={onAdd}
            onPreviewFit={onPreviewFit}
            onAnnounce={sr.announceFromRow}
            publishVisible={publishVisible}
            compiledSupertype={compiledSupertype}
            compiledTypes={compiledTypes}
            compiledSubtype={compiledSubtype}
            compiledRarity={compiledRarity}
            compiledOracle={compiledOracle}
            compiledLegality={compiledLegality}
            compiledLayout={compiledLayout}
            compiledTreatment={compiledTreatment}
            compiledBorder={compiledBorder}
            compiledMana={manaFilters.compiled}
            colorFilter={colorFilter}
            colorMatchMode={colorMode}
            setFilter={setFilter}
            gapByName={gapByName}
            comboProducesByName={comboProducesByName}
            topCardCounts={effectiveTopCardCounts}
            sort={sort}
            binderByCardName={binderByCardName}
            commanderRules={!commanderFormat ? 'off' : mainboardRules ? 'filter' : 'badge'}
            anyColor={noCommanderYet}
            legalityKey={legalityKey}
            onSearchScryfall={() => setMode('scryfall')}
          />
        ) : activeMode === 'suggestions' ? (
          <>
            {/* Stacks above the rows inside the tabpanel, the sheet's one
                scroll body; the AI prose and the suggestions scroll together. */}
            {aiSlot && <div className="card-search-ai">{aiSlot}</div>}
            <SuggestionsResults
              deckId={deckId}
              colorIdentity={commanderColorIdentity}
              existingCardCounts={existingCardCounts}
              atCopyLimit={atCopyLimit}
              excludeNames={excludeNames}
              query={query}
              activeIndex={activeIndex}
              onActiveChange={setActiveIndex}
              onAdd={onAdd}
              onPreviewFit={onPreviewFit}
              onAnnounce={sr.announceFromRow}
              publishVisible={publishVisible}
              suggestions={suggestions}
              oneAwayCombos={oneAwayCombos}
              hiddenGems={hiddenGems}
              settingsFit={settingsFit}
              ownershipFor={ownershipFor ?? ALL_UNOWNED}
              pending={suggestionsPending}
              failed={suggestionsMissing}
              pair={(commanderNames?.length ?? 0) > 1}
              onRetry={onRetrySuggestions}
              onSearchCollection={() => setMode('collection')}
              onSearchScryfall={() => setMode('scryfall')}
            />
          </>
        ) : (
          <ScryfallResults
            deckId={deckId}
            colorIdentity={commanderColorIdentity}
            existingCardCounts={existingCardCounts}
            atCopyLimit={atCopyLimit}
            excludeNames={excludeNames}
            query={query}
            activeIndex={activeIndex}
            onActiveChange={setActiveIndex}
            onAdd={onAdd}
            onPreviewFit={onPreviewFit}
            onAnnounce={sr.announceFromRow}
            publishVisible={publishVisible}
            gapByName={gapByName}
            comboProducesByName={comboProducesByName}
            topCardCounts={effectiveTopCardCounts}
            sort={sort}
            ownershipFor={ownershipFor}
            mainboardRules={mainboardRules}
          />
        )}
      </div>

      <div className="sr-only" role="status" aria-live="polite">
        {sr.message}
      </div>
    </Surface>
  );
});

interface ResultsProps {
  deckId: string;
  colorIdentity: string[];
  existingCardCounts: Map<string, number>;
  atCopyLimit: (name: string) => boolean;
  query: string;
  activeIndex: number;
  onActiveChange: (i: number) => void;
  onAdd: (choice: AddCardChoice) => void;
  onPreviewFit?: (card: ScryfallCard) => void;
  onAnnounce: (msg: string) => void;
  publishVisible: PublishVisible;
  /** Card names never offered as an add (the deck's commander/partner). */
  excludeNames: ReadonlySet<string>;
}

/** Deck-fit intelligence shared by the Collection and Scryfall tabs. */
interface FitProps {
  gapByName: Map<string, GapAnalysisCard>;
  comboProducesByName: Map<string, string>;
  /** Per-card SpellControl inclusion counts for the current commander (social
   *  W4), keyed by lowercased card name — absent for a card not in the
   *  commander's topCards list. */
  topCardCounts: Map<string, number>;
  sort: AddSort;
}

interface CollectionResultsProps extends ResultsProps, FitProps {
  /** Commander deck: enforce color identity + commander legality. A deck with
   *  no commander concept (60-card formats) skips both gates — an empty
   *  `colorIdentity` there means "unrestricted", not "colorless commander". */
  /**
   * How the commander deck's colour-identity + legality rule applies to these
   * rows. 'filter' hides the offenders (mainboard, where they'd be illegal),
   * 'badge' shows them labeled (sideboard / Considering, where parking an
   * off-colour or illegal card is legitimate but still worth naming), 'off' is
   * a format with no commander to check against.
   */
  commanderRules: 'filter' | 'badge' | 'off';
  /** No commander yet: the colour-identity half of the rule is off, legality stays. */
  anyColor: boolean;
  /** The deck format's legality key — see the panel's own `legalityKey` prop. */
  legalityKey: string;
  /** Jump to the Scryfall tab keeping the query (zero-result escape hatch). */
  onSearchScryfall: () => void;
  // Optional pre-compiled chip expressions + the color/set sets.
  // CollectionResults applies them to the substring/CI-filtered list.
  // Absent for the Scryfall tab — only the Collection tab routes them in.
  compiledSupertype: ReturnType<typeof compileExpression>;
  compiledTypes: ReturnType<typeof compileExpression>;
  compiledSubtype: ReturnType<typeof compileExpression>;
  compiledRarity: ReturnType<typeof compileExpression>;
  compiledOracle: ReturnType<typeof compileExpression>;
  compiledLegality: ReturnType<typeof compileExpression>;
  compiledLayout: ReturnType<typeof compileExpression>;
  compiledTreatment: ReturnType<typeof compileExpression>;
  compiledBorder: ReturnType<typeof compileExpression>;
  compiledMana: ReturnType<typeof compileFilter>;
  colorFilter: Set<string>;
  colorMatchMode: ColorMatchMode;
  setFilter: Set<string>;
  binderByCardName?: Map<string, BinderInfo[]>;
}

// ── Collection results ───────────────────────────────────────────────────
function CollectionResults({
  atCopyLimit,
  deckId,
  colorIdentity,
  existingCardCounts,
  query,
  activeIndex,
  onActiveChange,
  onAdd,
  onPreviewFit,
  onAnnounce,
  publishVisible,
  compiledSupertype,
  compiledTypes,
  compiledSubtype,
  compiledRarity,
  compiledOracle,
  compiledLegality,
  compiledLayout,
  compiledTreatment,
  compiledBorder,
  compiledMana,
  colorFilter,
  colorMatchMode,
  setFilter,
  gapByName,
  comboProducesByName,
  topCardCounts,
  binderByCardName,
  sort,
  commanderRules,
  anyColor,
  legalityKey,
  onSearchScryfall,
  excludeNames,
}: CollectionResultsProps) {
  const collection = useCollectionStore((s) => s.cards);
  const pushToast = useToastsStore((s) => s.push);
  const decks = useDecksStore((s) => s.decks);
  const savedCubes = useCubeStore((s) => s.saved);
  const allocations = useMemo(() => buildAllocationMap(decks, savedCubes), [decks, savedCubes]);

  // `otag:` needs the tagger snapshot — load it only when the query asks, and
  // surface loading/failed states instead of silently matching everything.
  const wantsTags = /\b(otag|oracletag|function)[:=]/i.test(query);
  const tagsReady = useCardTagsReady(wantsTags);
  const tagsError = useCardTagsError();

  const search = useMemo(
    () => buildCollectionSearch(query, tagsReady ? getCardTags : undefined),
    [query, tagsReady]
  );

  // Revealing is per-search: a new query is a new question, and carrying the
  // reveal over would quietly re-flood the default (empty-query) list. Stored
  // as the search it belongs to rather than reset by an effect, so a changed
  // query simply stops matching.
  const revealKey = `${commanderRules}\u0000${query}`;
  const [revealedFor, setRevealedFor] = useState<string | null>(null);
  const revealBlocked = revealedFor === revealKey;

  const { allowed, blocked } = useMemo(() => {
    const seenNames = new Set<string>();
    const out: Array<{ card: EnrichedCard; nameHit: boolean; blocked: boolean }> = [];
    for (const c of collection) {
      if (excludeNames.has(c.name)) continue;
      const ci = c.colorIdentity ?? [];
      // Mainboard-illegal cards are held back rather than dropped, so the
      // panel can say how many its own rule hid instead of leaving an owned
      // card silently missing from a search that should have found it.
      const blockedByRules =
        commanderRules === 'filter' &&
        !isMainboardLegal(c, anyColor ? null : colorIdentity, legalityKey);
      const m = search.match(c);
      if (!m.hit) continue;

      // User-authored chip-expression filters from the filter dialog.
      // Color filter additionally narrows the commander-CI-constrained
      // set; e.g. a Naya commander + "blue" chip yields zero matches
      // (correct — Naya can't run blue cards anyway).
      if (colorFilter.size > 0) {
        const k = ci.length === 0 ? 'C' : ci[0];
        if (!colorSelectionMatches(k, ci, colorFilter, colorMatchMode)) continue;
      }
      if (compiledSupertype || compiledTypes || compiledSubtype) {
        const parsed = parseTypeLine(c.typeLine);
        if (compiledSupertype && !setMatchesExpression(parsed.supertypes, compiledSupertype))
          continue;
        if (compiledTypes && !setMatchesExpression(parsed.types, compiledTypes)) continue;
        if (compiledSubtype) {
          const joined = parsed.subtypes.join(' ');
          if (!substringMatchesExpression(joined, compiledSubtype)) continue;
        }
      }
      if (compiledRarity && !exactMatchesExpression(c.rarity, compiledRarity)) continue;
      if (compiledOracle && !substringMatchesExpression(c.oracleText, compiledOracle)) continue;
      if (compiledLegality && !legalityMatchesExpression(c.legalities, compiledLegality)) continue;
      if (compiledLayout && !exactMatchesExpression(c.layout, compiledLayout)) continue;
      if (compiledTreatment && !setMatchesExpression(effectiveTreatments(c), compiledTreatment))
        continue;
      if (compiledBorder && !exactMatchesExpression(c.borderColor, compiledBorder)) continue;
      if (setFilter.size > 0 && !setFilter.has((c.setCode || '').toUpperCase())) continue;
      if (!cardMatchesCompiled(c, compiledMana)) continue;

      if (seenNames.has(c.name)) continue;
      seenNames.add(c.name);
      out.push({ card: c, nameHit: m.nameHit, blocked: blockedByRules });
    }
    const keyed = out.map(({ card, nameHit, blocked }) => ({
      card,
      blocked,
      key: {
        name: printedName(card),
        nameHit,
        cmc: card.cmc,
        price: card.purchasePrice > 0 ? card.purchasePrice : undefined,
        inclusion: gapByName.get(card.name.toLowerCase())?.inclusion,
        edhrecRank: card.edhrecRank,
      },
    }));
    keyed.sort((a, b) => compareResults(a.key, b.key, sort));
    return {
      allowed: keyed
        .filter((k) => !k.blocked)
        .map((k) => k.card)
        .slice(0, 200),
      blocked: keyed
        .filter((k) => k.blocked)
        .map((k) => k.card)
        .slice(0, 200),
    };
  }, [
    collection,
    colorIdentity,
    commanderRules,
    anyColor,
    legalityKey,
    excludeNames,
    search,
    sort,
    gapByName,
    compiledSupertype,
    compiledTypes,
    compiledSubtype,
    compiledRarity,
    compiledOracle,
    compiledLegality,
    compiledLayout,
    compiledTreatment,
    compiledBorder,
    compiledMana,
    colorFilter,
    colorMatchMode,
    setFilter,
  ]);

  // Blocked rows only join the list once the user asks for them, and they sit
  // after the playable ones so revealing never buries what they can use.
  const filtered = revealBlocked ? [...allowed, ...blocked] : allowed;

  const pendingAdds = usePendingAdds(atCopyLimit);
  const deck = decks.find((d) => d.id === deckId);
  // The "+" adds the printing the row shows when a real copy of it is free.
  // Only when none is does it fall back to a printing the deck already runs,
  // then pickCollectionCopy's ranking; the card added is always the printing
  // of the copy it binds, and a fallback says which printing that was.
  const addByName = async (name: string, rowPrintingId?: string) => {
    return pendingAdds.track(name, async () => {
      const realFree = (id: string) =>
        collection.some(
          (c) => c.name === name && c.scryfallId === id && !c.proxy && !allocations.has(c.copyId)
        );
      const prefer =
        rowPrintingId && realFree(rowPrintingId)
          ? rowPrintingId
          : quickAddPrinting(name, deck, collection, allocations, rowPrintingId);
      const claim = pickCollectionCopy(name, collection, allocations, prefer);
      const printingId = claim?.scryfallId ?? rowPrintingId;
      const card =
        (printingId ? await getCardById(printingId).catch(() => null) : null) ??
        (await getCardByNameResilient(name));
      if (!card) {
        pushToast({ message: `Couldn't load ${name}. Try again.`, tone: 'error' });
        return;
      }
      onAdd({ card, allocatedCopyId: claim && claim.scryfallId === card.id ? claim.copyId : null });
      const where = `${card.set?.toUpperCase() ?? ''} #${card.collector_number ?? ''}`;
      if (rowPrintingId && card.id !== rowPrintingId) {
        const message = `Added ${name} as ${where}, the printing you have a free copy of.`;
        onAnnounce(message);
        pushToast({ message, tone: 'info' });
      } else {
        onAnnounce(`Added ${name}`);
      }
    });
  };

  // The printing choice under a row: that exact printing and finish, with a
  // free copy of it bound (the tile is only enabled when one is free).
  const [printingsFor, setPrintingsFor] = useState<string | null>(null);
  const printingCounts = useMemo(() => {
    const keys = new Map<string, Set<string>>();
    for (const c of collection) {
      let set = keys.get(c.name);
      if (!set) keys.set(c.name, (set = new Set()));
      set.add(`${c.scryfallId}|${c.finish}`);
    }
    return keys;
  }, [collection]);
  const addOwnedPrinting = (name: string, p: OwnedPrinting) =>
    pendingAdds.track(name, async () => {
      const card =
        (await getCardById(p.scryfallId).catch(() => null)) ?? (await getCardByNameResilient(name));
      if (!card) {
        pushToast({ message: `Couldn't load ${name}. Try again.`, tone: 'error' });
        return;
      }
      const claim = pickCollectionCopy(name, collection, allocations, p.scryfallId, p.finish);
      const exact = claim?.scryfallId === p.scryfallId && claim.finish === p.finish;
      onAdd({ card, allocatedCopyId: exact ? claim.copyId : null });
      onAnnounce(`Added ${name}, ${p.setCode} #${p.collectorNumber}`);
    });

  const addAtIndex = (index: number) => {
    const c = filtered[index];
    if (c) return addByName(c.name, c.scryfallId);
  };

  const carousel = useAddPreviewCarousel(existingCardCounts, (entry) => addByName(entry.name));
  // Carousel entries mirror `filtered` 1:1; the context line under the art
  // shows how many copies are owned (the row's leading fact).
  const previewEntries = useMemo<CarouselEntry[]>(() => {
    const ownedCounts = new Map<string, number>();
    for (const c of collection) ownedCounts.set(c.name, (ownedCounts.get(c.name) ?? 0) + 1);
    return filtered.map((c) => ({
      name: c.name,
      label: `Owned ×${ownedCounts.get(c.name) ?? 0}`,
    }));
  }, [filtered, collection]);

  // Collection rows carry only thin metadata, so resolve the full card before
  // handing it to the fit-preview (it needs oracle text for synergy axes).
  const previewFitAt = async (index: number) => {
    const c = filtered[index];
    if (!c || !onPreviewFit) return;
    const full = await getCardByNameResilient(c.name);
    if (full) onPreviewFit(full);
  };

  // Publish visible results (in the commit, not a passive effect, so an arrow
  // press the instant the rows appear already sees them) so the parent's Enter handler can add the
  // currently-active row. We can't drive the parent input from here directly,
  // so we hand it a closure.
  useLayoutEffect(() => {
    // Convert EnrichedCards to a thin ScryfallCard-ish list; we only need the
    // length / order on the parent side.
    publishVisible(
      filtered.map((c) => ({ name: c.name }) as unknown as ScryfallCard),
      addAtIndex
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered]);

  if (collection.length === 0) {
    return (
      <p className="card-search-empty">
        Your collection is empty. Import cards from the Collection page.
      </p>
    );
  }

  // otag: status — non-blocking notes above the results.
  const tagNote =
    wantsTags && tagsError ? (
      <p className="card-search-tag-note" role="status">
        Couldn&apos;t load card tags. otag: filters are ignored.{' '}
        <button type="button" className={FIT_CLASS} onClick={() => void ensureCardTags()}>
          Retry
        </button>
      </p>
    ) : wantsTags && !tagsReady ? (
      <p className="card-search-tag-note" role="status">
        Loading card tags…
      </p>
    ) : null;

  // The mainboard's own rules hid owned cards that otherwise matched. Say so
  // rather than leaving a card the user can see in their binder missing from
  // the results, which is indistinguishable from not owning it.
  const blockedNote =
    blocked.length === 0 ? null : (
      <p className="card-search-tag-note" role="status">
        {blocked.length === 1
          ? "1 card you own matches but can't go in the mainboard."
          : `${countCards(blocked.length)} you own match but can't go in the mainboard.`}{' '}
        <button
          type="button"
          className={FIT_CLASS}
          aria-expanded={revealBlocked}
          onClick={() => setRevealedFor(revealBlocked ? null : revealKey)}
        >
          {revealBlocked ? 'Hide them' : 'Show them'}
        </button>
      </p>
    );

  if (filtered.length === 0) {
    return (
      <>
        {tagNote}
        {blockedNote}
        <div className="card-search-empty-wrap">
          <p className="card-search-empty">No matches in your collection.</p>
          {query.trim().length >= 2 && (
            <Button onClick={onSearchScryfall}>Search all of Scryfall instead</Button>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      {tagNote}
      {blockedNote}
      <ResultList>
        {filtered.map((c, i) => {
          const ownedCount = collection.filter((x) => x.name === c.name).length;
          const inDeck = existingCardCounts.get(c.name) ?? 0;
          const active = i === activeIndex;
          const nameKey = c.name.toLowerCase();
          const binders = binderByCardName?.get(c.name) ?? [];
          // Only ever true in the badge state: the filter state removed these
          // rows upstream, and 'off' has no commander to measure against.
          const offColor = commanderRules !== 'off' && isOffColor(c.colorIdentity, colorIdentity);
          const notLegal =
            commanderRules !== 'off' &&
            !readsFormatLegal({ legalities: c.legalities, released_at: c.releasedAt }, legalityKey);
          const flagNote = offColor ? ' (off-color)' : notLegal ? ' (not legal)' : '';
          const printingsOpen = printingsFor === c.name;
          const printingsId = `card-search-printings-${i}`;
          return (
            <SearchResultRow
              key={c.scryfallId}
              resultIndex={i}
              active={active}
              warn={offColor || notLegal}
              chips={
                offColor || notLegal ? (
                  <>
                    {offColor && <OffColorBadge />}
                    {notLegal && <NotLegalBadge />}
                  </>
                ) : undefined
              }
              onHover={() => onActiveChange(i)}
              addLabel={
                atCopyLimit(c.name)
                  ? `${c.name} is already at its copy limit`
                  : inDeck > 0
                    ? `Add another ${c.name}${flagNote}`
                    : `Add ${c.name}${flagNote}`
              }
              addDisabled={atCopyLimit(c.name)}
              addPending={pendingAdds.isPending(c.name)}
              onAdd={() => addAtIndex(i)}
              name={c.name}
              nameNode={<CardName card={c} />}
              image={c.imageNormal}
              onPreview={() => carousel.open(previewEntries, c.name)}
              manaCost={c.manaCost}
              below={
                printingsOpen && (
                  <OwnedPrintingChoices
                    id={printingsId}
                    name={c.name}
                    printings={ownedPrintingsOf(c.name, collection, allocations, deckId)}
                    atLimit={atCopyLimit(c.name)}
                    pending={pendingAdds.isPending(c.name)}
                    onPick={(p) => void addOwnedPrinting(c.name, p)}
                  />
                )
              }
            >
              <span className="inline-card-search-owned-fact">
                <span data-status={`owned ${ownedCount}`}>owned {ownedCount}</span>
                {binders.length > 0 && (
                  <BinderBadge
                    binders={binders}
                    onSelect={(b) =>
                      pushToast({ message: `${c.name} is filed in ${b.name}`, tone: 'info' })
                    }
                  />
                )}
              </span>
              {inDeck > 0 && <InDeckCount count={inDeck} />}
              {fitSignalFacts({
                gap: gapByName.get(nameKey),
                produces: comboProducesByName.get(nameKey),
                platformCount: topCardCounts.get(nameKey),
              })}
              {onPreviewFit && (
                <button
                  type="button"
                  className={FIT_CLASS}
                  aria-label={`Preview how ${c.name} fits`}
                  title="Check the fit and what it would replace"
                  onClick={() => void previewFitAt(i)}
                >
                  Fit & cut
                </button>
              )}
              {(printingsOpen || !atCopyLimit(c.name)) &&
                (printingCounts.get(c.name)?.size ?? 0) > 1 && (
                  <PrintingToggle
                    name={c.name}
                    open={printingsOpen}
                    controls={printingsId}
                    onToggle={() => setPrintingsFor(printingsOpen ? null : c.name)}
                  />
                )}
            </SearchResultRow>
          );
        })}
      </ResultList>
      {carousel.preview}
    </>
  );
}

// ── Suggestions results ──────────────────────────────────────────────────
interface SuggestionsResultsProps extends ResultsProps {
  settingsFit?: (change: Change) => boolean;
  suggestions?: GapAnalysisCard[];
  oneAwayCombos?: ComboMatch[];
  hiddenGems?: HiddenGemRow[];
  /** Live tri-state ownership lookup (the deck page's `ownershipFor`). */
  ownershipFor: (name: string) => ChangeOwnership;
  /** Commander-deck analysis still on its first run. */
  pending?: boolean;
  /** Why the commander-deck analysis has no EDHREC page, if it has none. */
  failed?: EdhrecMissing | null;
  /** A partner pair (the no-page copy). */
  pair?: boolean;
  onRetry?: () => void;
  /** Jump to another tab keeping the query (zero-result escape hatches). */
  onSearchCollection: () => void;
  onSearchScryfall: () => void;
}

function SuggestionsResults({
  deckId,
  existingCardCounts,
  atCopyLimit,
  query,
  activeIndex,
  onActiveChange,
  onAdd,
  onPreviewFit,
  onAnnounce,
  publishVisible,
  suggestions,
  oneAwayCombos,
  hiddenGems,
  settingsFit,
  ownershipFor,
  pending,
  failed,
  pair,
  onRetry,
  onSearchCollection,
  onSearchScryfall,
}: SuggestionsResultsProps) {
  const collection = useCollectionStore((s) => s.cards);
  const pushToast = useToastsStore((s) => s.push);
  const decks = useDecksStore((s) => s.decks);
  const savedCubes = useCubeStore((s) => s.saved);
  const allocations = useMemo(() => buildAllocationMap(decks, savedCubes), [decks, savedCubes]);

  // Availability chips narrow the list: none pressed is the full discovery
  // list, and each pressed chip adds its bucket to what shows. They used to be
  // four show-toggles that all started on, so the unfiltered list painted four
  // accent fills at rest (STYLE_GUIDE § Chips: accent only when selected).
  const [picked, setPicked] = useState<SuggestionFilter>({
    owned: false,
    inOtherDeck: false,
    inCube: false,
    unowned: false,
  });
  const show = useMemo<SuggestionFilter>(
    () =>
      Object.values(picked).some(Boolean)
        ? picked
        : { owned: true, inOtherDeck: true, inCube: true, unowned: true },
    [picked]
  );

  const inDeck = useMemo(
    () => new Set([...existingCardCounts.keys()].map((n) => n.toLowerCase())),
    [existingCardCounts]
  );

  // Only what the deck's own settings allow (price, budget, bracket, owned).
  const fitted = useMemo(
    () => fitSuggestions({ suggestions, oneAwayCombos, hiddenGems }, settingsFit, ownershipFor),
    [suggestions, oneAwayCombos, hiddenGems, settingsFit, ownershipFor]
  );

  const hidden = useDismissedSuggestions();
  const { staples, combos, gems, counts } = useMemo(
    () =>
      buildSuggestionRows(fitted.suggestions, fitted.oneAwayCombos, {
        ownershipFor,
        query,
        inDeck,
        show,
        hiddenGems: fitted.hiddenGems,
        dismissed: hidden.inNames,
      }),
    [fitted, ownershipFor, query, inDeck, show, hidden.inNames]
  );

  // Flat order for the parent's ↑/↓/Enter handling: staples, combos, gems.
  const rows = useMemo(() => [...staples, ...combos, ...gems], [staples, combos, gems]);

  const { labelAdd, dismissFor } = useAddSuggestionLabels(staples, combos, gems, hidden);

  // A row says so only when the card would clearly miss its colors in this
  // deck; every other row keeps its usual line.
  const rowNames = useMemo(() => rows.map((r) => r.name), [rows]);
  const addProblems = useAddCastability(deckId, rowNames);

  // Suggestion rows carry only a name; resolve the full card on add (same as
  // the Collection tab) so the deck gets a real ScryfallCard.
  const pendingAdds = usePendingAdds(atCopyLimit);
  const addByName = async (name: string) => {
    return pendingAdds.track(name, async () => {
      const full = await getCardByNameResilient(name);
      if (!full) {
        pushToast({ message: `Couldn't load ${name}. Try again.`, tone: 'error' });
        return;
      }
      const claim = pickCollectionCopy(name, collection, allocations, full.id);
      onAdd({ card: full, allocatedCopyId: claim?.copyId ?? null });
      onAnnounce(`Added ${name}`);
      labelAdd(name);
    });
  };

  const addAtIndex = (index: number) => {
    const row = rows[index];
    if (row) return addByName(row.name);
  };

  const carousel = useAddPreviewCarousel(existingCardCounts, (entry) => addByName(entry.name));
  // Context line under the art: why this card surfaced (EDHREC % / role, or
  // the combo it completes).
  const previewEntries = useMemo(() => suggestionPreviewEntries(rows), [rows]);

  const previewFitAt = async (index: number) => {
    const row = rows[index];
    if (!row || !onPreviewFit) return;
    const full = await getCardByNameResilient(row.name);
    if (full) onPreviewFit(full);
  };

  useLayoutEffect(() => {
    // While analysis is pending we show a loading message, not rows — clear the
    // parent's visible list so Enter can't add from a stale result set.
    if (pending) {
      publishVisible([], () => {}, false);
      return;
    }
    publishVisible(
      rows.map((r) => ({ name: r.name }) as unknown as ScryfallCard),
      addAtIndex,
      // A missing page with nothing to show says so through its own live region.
      !(failed && rows.length === 0)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, pending, failed]);

  if (pending) {
    return <DeckAnalysisSkeleton status="pending" />;
  }

  const total = counts.owned + counts.inOtherDeck + counts.inCube + counts.unowned;
  const showHandoff = query.trim().length >= 2;
  if (total === 0 && failed && !query) {
    // The analysis never produced anything — say why. The success-shaped copy
    // below ("your deck already runs the staples") is a lie on a blank deck
    // whose EDHREC page is missing.
    return (
      <SuggestionsUnavailable
        reason={failed}
        pair={pair}
        onRetry={onRetry}
        onSearchCollection={onSearchCollection}
        onSearchScryfall={onSearchScryfall}
      />
    );
  }
  if (total === 0) {
    return (
      <>
        <div className="card-search-empty-wrap">
          <p className="card-search-empty">
            {query
              ? 'No suggestions match your filter.'
              : fitted.dropped
                ? "No suggestions fit this deck's settings."
                : 'No suggestions right now. Your deck already runs the staples for this commander.'}
          </p>
          {showHandoff && (
            <SuggestionsHandoff
              onSearchCollection={onSearchCollection}
              onSearchScryfall={onSearchScryfall}
            />
          )}
        </div>
        <HiddenSuggestions />
        {/* Adding the last suggestion from an open preview empties the list —
            keep the preview mounted so it can close on its own terms. */}
        {carousel.preview}
      </>
    );
  }

  const filters: Array<{ key: keyof SuggestionFilter; label: string; count: number }> = [
    { key: 'owned', label: 'Available', count: counts.owned },
    { key: 'inOtherDeck', label: 'In a deck', count: counts.inOtherDeck },
    { key: 'inCube', label: 'In a cube', count: counts.inCube },
    { key: 'unowned', label: 'Unowned', count: counts.unowned },
  ];

  const renderRow = (row: SuggestionRow, i: number) => {
    const inDeckCount = existingCardCounts.get(row.name) ?? 0;
    const active = i === activeIndex;
    const badge = OWNERSHIP_BADGE[row.ownership];
    // What is wrong with this card here; empty for most rows.
    const problems = problemSegmentsFor(row.name, addProblems);
    // Unowned buy candidates show their price when EDHREC has one.
    const badgeLabel = row.ownership === 'unowned' && row.price ? `$${row.price}` : badge.label;
    return (
      <SearchResultRow
        key={`${row.kind}:${row.name}`}
        resultIndex={i}
        active={active}
        onHover={() => onActiveChange(i)}
        addLabel={
          atCopyLimit(row.name)
            ? `${row.name} is already at its copy limit`
            : inDeckCount > 0
              ? `Add another ${row.name}`
              : `Add ${row.name}`
        }
        addDisabled={atCopyLimit(row.name)}
        addPending={pendingAdds.isPending(row.name)}
        onAdd={() => void addAtIndex(i)}
        name={row.name}
        image={row.imageUrl}
        onPreview={() => carousel.open(previewEntries, row.name)}
        onDismiss={dismissFor(row.name)}
        flowMeta={problems.length > 0}
      >
        <span className={badge.className} data-status={badge.label}>
          {badgeLabel}
        </span>
        {row.kind === 'staple' ? (
          <>
            {(() => {
              const info = classifyInclusion(row.inclusion);
              return info.kind === 'pct' ? (
                `${info.pct}%`
              ) : (
                <span className="card-search-offmeta">Off-meta</span>
              );
            })()}
            {row.roleLabel}
          </>
        ) : row.kind === 'gem' ? (
          <span className="card-search-gem">
            {row.signals?.length ? hiddenGemReason({ signals: row.signals }) : 'Hidden gem'}
          </span>
        ) : (
          <span className="card-search-combo">
            {row.produces ? `Completes: ${row.produces}` : 'Completes a combo'}
          </span>
        )}
        {problems}
        {onPreviewFit && (
          <button
            type="button"
            className={FIT_CLASS}
            aria-label={`Preview how ${row.name} fits`}
            title="Check the fit and what it would replace"
            onClick={() => void previewFitAt(i)}
          >
            Fit & cut
          </button>
        )}
      </SearchResultRow>
    );
  };

  return (
    <>
      <div className="card-search-filters" role="group" aria-label="Filter by availability">
        {filters.map((f) => (
          <Chip
            key={f.key}
            className="filter-chip"
            pressed={picked[f.key]}
            onClick={() => setPicked((s) => ({ ...s, [f.key]: !s[f.key] }))}
            trailing={<span className="card-search-filter-count">{f.count}</span>}
          >
            {f.label}
          </Chip>
        ))}
      </div>
      {rows.length === 0 ? (
        <p className="card-search-empty">No suggestions match these availability filters.</p>
      ) : (
        <ResultList>
          {staples.map((row, i) => renderRow(row, i))}
          {combos.length > 0 && (
            <li className="card-search-section" role="presentation" aria-hidden="true">
              Completes a combo
            </li>
          )}
          {combos.map((row, i) => renderRow(row, staples.length + i))}
          {gems.length > 0 && (
            <li className="card-search-section" role="presentation" aria-hidden="true">
              Hidden gems
            </li>
          )}
          {gems.map((row, i) => renderRow(row, staples.length + combos.length + i))}
        </ResultList>
      )}
      {/* The filter is a view over the list, not a search: whatever it matched,
          the next step is one tap away. The query carries over (it is the
          panel's one input). Static, so the live region stays quiet. */}
      {showHandoff && (
        <SuggestionsHandoff
          trailing
          onSearchCollection={onSearchCollection}
          onSearchScryfall={onSearchScryfall}
        />
      )}
      <HiddenSuggestions />
      {carousel.preview}
    </>
  );
}

// ── Scryfall results ─────────────────────────────────────────────────────
interface ScryfallResultsProps extends ResultsProps, FitProps {
  /** Live tri-state ownership lookup (the deck page's `ownershipFor`). */
  ownershipFor?: (name: string) => ChangeOwnership;
  /** Mainboard adds get the warning tone; out-of-deck zones get a note. */
  mainboardRules: boolean;
}

function ScryfallResults({
  atCopyLimit,
  deckId: _deckId,
  colorIdentity,
  existingCardCounts,
  query,
  activeIndex,
  onActiveChange,
  onAdd,
  onPreviewFit,
  onAnnounce,
  publishVisible,
  gapByName,
  comboProducesByName,
  topCardCounts,
  sort,
  ownershipFor,
  excludeNames,
  mainboardRules,
}: ScryfallResultsProps) {
  const collection = useCollectionStore((s) => s.cards);
  const decks = useDecksStore((s) => s.decks);
  const savedCubes = useCubeStore((s) => s.saved);
  const [results, setResults] = useState<ScryfallCard[]>([]);
  // The query `results` answers; until it matches the box its count isn't spoken.
  const [resultsFor, setResultsFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The query is a Scryfall link, but not to a card (a search, a set page).
  const [notACard, setNotACard] = useState(false);
  const debounce = useRef<number | null>(null);

  const pushToast = useToastsStore((s) => s.push);

  const allocations = useMemo(() => buildAllocationMap(decks, savedCubes), [decks, savedCubes]);
  const ownedNames = useMemo(() => new Set(collection.map((c) => c.name)), [collection]);

  // Tri-state ownership with a plain owned/unowned fallback when the page
  // didn't supply a lookup.
  const ownershipOf = (name: string): keyof typeof OWNERSHIP_BADGE => {
    const o = ownershipFor?.(name);
    if (o === 'owned' || o === 'in-other-deck' || o === 'in-cube') return o;
    if (o === 'unowned') return 'unowned';
    return ownedNames.has(name) ? 'owned' : 'unowned';
  };

  useEffect(() => {
    let cancelled = false;
    async function run() {
      const q = query.trim();
      if (q.length < 2) {
        if (!cancelled) {
          setError(null);
          setResults([]);
        }
        return;
      }
      if (debounce.current) window.clearTimeout(debounce.current);
      await new Promise<void>((resolve) => {
        debounce.current = window.setTimeout(resolve, 300);
      });
      if (cancelled) return;
      // A pasted Scryfall card link (the phone's stand-in for dragging a card
      // off scryfall.com) resolves to exactly that printing, the one result.
      const link = isScryfallLink(q);
      setLoading(true);
      setError(null);
      setNotACard(false);
      try {
        let found: ScryfallCard[];
        if (link) {
          const refs = parseScryfallCardRefs(q).slice(0, 1);
          if (refs.length === 0) {
            if (!cancelled) setNotACard(true);
            found = [];
          } else {
            const { cards, error: lookupError } = await getCardsByRefs(refs);
            if (cards.length === 0) throw lookupError ?? new Error('');
            found = cards;
          }
        } else {
          // Skip the color-identity filter so off-color cards still appear —
          // they're tagged in the row UI and an add-time warning lets the user
          // know they're outside the deck's color identity.
          found = (await searchCards(q, colorIdentity, { skipColorFilter: true })).data;
        }
        if (!cancelled) {
          setResults(found.filter((c) => !excludeNames.has(c.name)).slice(0, 60));
          setResultsFor(q);
        }
      } catch (e) {
        if (!cancelled) {
          setError(
            userMessage(
              e,
              link
                ? "Couldn't find that card on Scryfall."
                : "Couldn't run that search. Check your connection and try again."
            )
          );
          setResults([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
      if (debounce.current) window.clearTimeout(debounce.current);
    };
  }, [query, colorIdentity, excludeNames]);

  // Client-side re-sort of the fetched page; 'default' keeps the server's
  // relevance order.
  const display = useMemo(() => {
    if (sort === 'default') return results;
    const keyed = results.map((c) => ({
      c,
      key: {
        name: printedName(c),
        cmc: c.cmc,
        price: c.prices?.usd ? parseFloat(c.prices.usd) : undefined,
        inclusion: gapByName.get(c.name.toLowerCase())?.inclusion,
        edhrecRank: c.edhrec_rank,
      },
    }));
    keyed.sort((a, b) => compareResults(a.key, b.key, sort));
    return keyed.map((k) => k.c);
  }, [results, sort, gapByName]);

  // `picked` is a printing chosen in the row's picker: only a free copy of
  // exactly that printing and finish is bound. The "+" takes any free copy.
  const addCard = (c: ScryfallCard, picked?: Finish) => {
    // The button is disabled at the cap, but the row is also reachable by the
    // list's Enter handler and by the preview carousel's add action, so the
    // refusal lives at the one choke point every path goes through.
    if (atCopyLimit(c.name)) {
      // The picker's Add stays live at the limit, so it says why nothing
      // was added rather than doing nothing.
      if (picked) {
        const message = `${c.name} is already at its copy limit for this deck.`;
        onAnnounce(message);
        pushToast({ message, tone: 'info' });
      }
      return;
    }
    const owned = ownedNames.has(c.name);
    const claim = owned ? pickCollectionCopy(c.name, collection, allocations, c.id, picked) : null;
    const bind = !picked || (claim?.scryfallId === c.id && claim.finish === picked);
    const bound = bind ? (claim?.copyId ?? null) : null;
    onAdd({ card: c, allocatedCopyId: bound });
    // A deck slot keeps a finish only through the copy bound to it, so a
    // foil pick with no free foil copy is added as the printing alone and
    // says so.
    if (picked && picked !== 'nonfoil' && !bound) {
      const message = `Added ${c.name}, ${c.set.toUpperCase()} #${c.collector_number}. You don't own a free ${FINISH_LABELS[picked].toLowerCase()} copy of this printing.`;
      onAnnounce(message);
      pushToast({ message, tone: 'info' });
    } else {
      onAnnounce(
        picked
          ? `Added ${c.name}, ${c.set.toUpperCase()} #${c.collector_number}`
          : `Added ${c.name}`
      );
    }
    if (isOffColor(c.color_identity, colorIdentity)) {
      // Off-color is a problem in the 99 and a normal thing to park outside it,
      // so the tone follows the zone rather than scolding either way. The deck
      // view flags the card in both (validateDeck covers main + sideboard).
      pushToast(
        mainboardRules
          ? { message: `${c.name} is outside your commander's color identity.`, tone: 'warn' }
          : {
              message: `${c.name} is outside your commander's color identity. It can sit here, but not in the mainboard.`,
              tone: 'info',
            }
      );
    }
  };

  const addAtIndex = (index: number) => {
    const c = display[index];
    if (c) addCard(c);
  };
  const [printingsFor, setPrintingsFor] = useState<string | null>(null);

  const carousel = useAddPreviewCarousel(existingCardCounts, (entry) => {
    if (entry.card) addCard(entry.card);
  });
  // Full cards are already in hand, so every slide enriches instantly; the
  // context line carries the ownership badge the row leads with.
  const previewEntries: CarouselEntry[] = display.map((c) => ({
    name: c.name,
    label: OWNERSHIP_BADGE[ownershipOf(c.name)].label,
    card: c,
  }));

  const trimmed = query.trim();
  const ready = !loading && !error && trimmed.length >= 2 && resultsFor === trimmed;
  useLayoutEffect(() => {
    publishVisible(display, addAtIndex, ready);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [display, ready]);

  if (query.trim().length < 2) {
    return <p className="card-search-empty">Type at least two characters to search Scryfall.</p>;
  }
  if (loading) {
    return <p className="card-search-empty">Searching…</p>;
  }
  if (error) {
    return <p className="card-search-empty card-search-error">{error}</p>;
  }
  if (display.length === 0) {
    return (
      <p className="card-search-empty">
        {notACard ? "No matches. That link isn't a Scryfall card." : 'No matches.'}
      </p>
    );
  }

  return (
    <>
      <ResultList>
        {display.map((c, i) => {
          const inDeck = existingCardCounts.get(c.name) ?? 0;
          const active = i === activeIndex;
          const offColor = isOffColor(c.color_identity, colorIdentity);
          const badge = OWNERSHIP_BADGE[ownershipOf(c.name)];
          const nameKey = c.name.toLowerCase();
          const printingsOpen = printingsFor === c.id;
          const printingsId = `card-search-printings-${i}`;
          return (
            <SearchResultRow
              key={c.id}
              resultIndex={i}
              active={active}
              warn={offColor}
              chips={offColor ? <OffColorBadge /> : undefined}
              onHover={() => onActiveChange(i)}
              addLabel={
                atCopyLimit(c.name)
                  ? `${c.name} is already at its copy limit`
                  : offColor
                    ? `Add ${c.name} (off-color)`
                    : inDeck > 0
                      ? `Add another ${c.name}`
                      : `Add ${c.name}`
              }
              addDisabled={atCopyLimit(c.name)}
              onAdd={() => addAtIndex(i)}
              name={c.name}
              nameNode={<CardName card={c} />}
              image={imageFromCard(c, 'normal')}
              onPreview={() => carousel.open(previewEntries, c.name)}
              manaCost={c.mana_cost}
              below={
                printingsOpen && (
                  <div id={printingsId}>
                    <PrintingPicker
                      cardName={c.name}
                      fallback={c}
                      initialFinish="nonfoil"
                      onAdd={(printing, finish) => addCard(printing, finish)}
                    />
                  </div>
                )
              }
            >
              <span className={badge.className} data-status={badge.label}>
                {badge.label}
              </span>
              {inDeck > 0 && <InDeckCount count={inDeck} />}
              {fitSignalFacts({
                gap: gapByName.get(nameKey),
                produces: comboProducesByName.get(nameKey),
                platformCount: topCardCounts.get(nameKey),
              })}
              {onPreviewFit && (
                <button
                  type="button"
                  className={FIT_CLASS}
                  aria-label={`Preview how ${c.name} fits`}
                  title="Check the fit and what it would replace"
                  onClick={() => onPreviewFit(c)}
                >
                  Fit & cut
                </button>
              )}
              {(printingsOpen || !atCopyLimit(c.name)) && (
                <PrintingToggle
                  name={c.name}
                  open={printingsOpen}
                  controls={printingsId}
                  onToggle={() => setPrintingsFor(printingsOpen ? null : c.id)}
                />
              )}
            </SearchResultRow>
          );
        })}
      </ResultList>
      {carousel.preview}
    </>
  );
}
