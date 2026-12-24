import '@/styles/card-edit-dialog.css';
import type { CardDetails, PrintingSelection } from '@/lib/collection/edit-card';
import { useEffect, useMemo, useState } from 'react';
import type { ScryfallCard } from '@/deck-builder/types';
import { fetchPrintings, getSetMap, type SetMap } from '@/lib/api';
import { currencySymbol, useCurrency } from '@/lib/collection/currency';
import { formatMoney } from '@/lib/collection/format-money';
import { FINISH_LABELS } from '@/lib/scanner/scanner-feedback';
import type { ChangeOwnership } from '@/lib/coach/deck-change';
import type { Condition, Finish } from '@/types/index';
import { Modal } from '@/components/overlays/Modal';
import { SearchPill } from '@/components/search/SearchPill';
import { SelectMenu } from '@/components/overlays/SelectMenu';
import { ConditionControl } from '@/components/card/CopyControls';
import { LANGUAGE_OPTIONS } from '@/lib/collection/copy-options';
import { ChoiceList, Field, SegmentedControl, SwitchRow } from '@/components/shared/form';

import { userMessage } from '@/lib/util/user-error';
import { Button, IconButton } from '@/components/shared/Button';
import { Chip } from '@/components/shared/Chip';
import { X } from 'lucide-react';
import { PROXY_HINT } from '@/lib/util/shared-copy';
import { LoadError } from '@/components/shared/LoadError';
/** True when a printing's availability means the user owns at least one copy. */
function isOwnedAvailability(a: ChangeOwnership): boolean {
  return a === 'owned' || a === 'in-other-deck' || a === 'in-cube';
}

/** Sort key: free-to-bind first, then owned-but-elsewhere, then unowned. */
function availabilityRank(a: ChangeOwnership): number {
  if (a === 'owned') return 0;
  if (a === 'in-other-deck' || a === 'in-cube') return 1;
  return 2;
}

const AVAILABILITY_BADGE: Record<
  'owned' | 'in-other-deck' | 'in-cube',
  { label: string; className: string }
> = {
  owned: { label: 'Available', className: 'is-available' },
  'in-other-deck': { label: 'In a deck', className: 'is-in-deck' },
  'in-cube': { label: 'In a cube', className: 'is-in-cube' },
};

type CardFlag = 'altered' | 'proxy' | 'misprint';

const FLAG_OPTIONS: { key: CardFlag; label: string; hint?: string }[] = [
  { key: 'altered', label: 'Altered' },
  { key: 'proxy', label: 'Proxy', hint: PROXY_HINT },
  { key: 'misprint', label: 'Misprint' },
];

interface Props {
  cardName: string;
  currentScryfallId: string;
  currentFinish: Finish;
  /** When set, shows a quantity editor. Only used for grouped collection edits. */
  quantity?: number;
  /**
   * True (the default) when `currentFinish` is a stored fact about the card on
   * this printing: a collection copy or a list entry. It then stays selected
   * and offered even if the printing's data doesn't list it, so an edit never
   * changes a finish nobody changed. False where the caller only has a guess
   * (a deck slot with no copy of this printing), which reads as the printing's
   * own finish.
   */
  finishRecorded?: boolean;
  /**
   * Ungrouped "All copies" edit: the change applies to a single physical copy,
   * not the whole printing stack. Hides the quantity editor (you're editing one
   * copy) and shows a note so it's clear siblings stay on the old printing.
   */
  singleCopy?: boolean;
  /**
   * Deck editor: which copies of a stack the change applies to ("One copy",
   * "All 3 of this printing", "All 22 copies"). One option shows as a note;
   * `note` replaces it when the scope needs saying (a mixed stack).
   */
  scope?: {
    options: { value: string; label: string }[];
    value: string;
    onChange: (value: string) => void;
    note?: string;
  };
  /**
   * Per-printing ownership for the deck-editor picker: marks which printings the
   * user already owns (and whether a copy is free to bind), floats owned ones to
   * the top, and enables the "Owned only" filter. Omitted by the collection/
   * binder callers, where every printing is being edited as owned inventory.
   */
  resolveAvailability?: (printing: ScryfallCard) => ChangeOwnership;
  /**
   * Which finishes of a printing the user owns and can bind here (deck-editor
   * picker). Drives the owned dot on the finish buttons + NF/F/E tags, makes
   * selecting an owned printing default to a finish you own, and — with
   * "Owned only" on — restricts the finish choice to owned finishes. Omit
   * where finish is free inventory input (collection/binder edits).
   */
  resolveOwnedFinishes?: (printing: ScryfallCard) => Finish[];
  /**
   * Current per-copy details. Presence enables the condition/language
   * editors (collection/binder inventory edits); omit for deck-slot and
   * list-entry callers where those fields don't apply. When the stack being
   * edited is grouped, this is the *representative* (first-seen) copy's
   * values — see `mixedDetails` for when that representative value would be
   * misleading to pre-fill.
   */
  details?: CardDetails;
  /**
   * Set only for a grouped stack whose condition, language and/or cost basis
   * actually disagree across copies (e.g. `{ condition: '3 NM, 1 HP' }`). A
   * field present here renders as a "Mixed (…)" placeholder instead of
   * pre-filling `details`'s value, and is left untouched — preserving each
   * copy's own value — unless the user actively edits it. Omit (or leave a key
   * out) for a uniform stack or a single-copy edit; behavior there is
   * unchanged from before mixed detection existed.
   */
  mixedDetails?: {
    condition?: string;
    language?: string;
    notes?: string;
    acquiredPrice?: string;
    priceOverride?: string;
  };
  /**
   * The copy's current printing, used only when the live printings lookup
   * fails: quantity, condition, flags and prices can still be saved against
   * it, so a Scryfall outage blocks a printing swap and nothing else.
   */
  fallbackCard?: ScryfallCard;
  onConfirm: (selection: PrintingSelection) => void;
  onCancel: () => void;
}

/** Sentinel select value for a mixed field the user hasn't touched yet — never a real condition/language code, so it matches no option and the trigger falls back to the "Mixed (…)" placeholder. */
const MIXED = '__mixed__';

/** Ceiling for a typed money amount (cost basis or a price override) — above any real single-card price, and stops a fat-fingered paste from poisoning the roll-up/total. */
const MAX_MONEY = 1_000_000;

/**
 * Parse a typed money amount into storable cents-rounded money. Shared by the
 * cost-basis ("Paid") and market-override fields — both are "blank/garbage/
 * non-positive reads as not recorded" (`undefined`), matching
 * `EnrichedCard.acquiredPrice`/`priceOverride`, where zero is never a stored
 * value. Tolerates pasted currency symbols and thousands separators.
 */
function parseMoneyInput(raw: string): number | undefined {
  const cleaned = raw.replace(/[$€,\s]/g, '');
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.min(Math.round(n * 100) / 100, MAX_MONEY);
}

function frontImage(card: ScryfallCard): string | undefined {
  return card.image_uris?.normal ?? card.card_faces?.[0]?.image_uris?.normal;
}

function priceForFinish(card: ScryfallCard, finish: Finish): number {
  const p = card.prices;
  if (!p) return 0;
  const raw = finish === 'foil' ? p.usd_foil : finish === 'etched' ? p.usd_etched : p.usd;
  return raw ? Number(raw) || 0 : 0;
}

/** The finishes a printing was made in; a card with no list reads as non-foil. */
function printingFinishes(card: ScryfallCard): Finish[] {
  const made = (card.finishes ?? []).filter(
    (f: string): f is Finish => f === 'nonfoil' || f === 'foil' || f === 'etched'
  );
  return made.length > 0 ? made : ['nonfoil'];
}

const FINISH_ORDER: readonly Finish[] = ['nonfoil', 'foil', 'etched'];

interface SetGroup {
  setCode: string;
  setName: string;
  cards: ScryfallCard[];
}

function groupBySet(cards: ScryfallCard[]): SetGroup[] {
  const map = new Map<string, SetGroup>();
  for (const c of cards) {
    const key = c.set.toUpperCase();
    let group = map.get(key);
    if (!group) {
      group = { setCode: key, setName: c.set_name, cards: [] };
      map.set(key, group);
    }
    group.cards.push(c);
  }
  return [...map.values()];
}

export function CardEditDialog({
  cardName,
  currentScryfallId,
  currentFinish,
  finishRecorded = true,
  quantity,
  singleCopy,
  scope,
  resolveAvailability,
  resolveOwnedFinishes,
  details,
  mixedDetails: liveMixedDetails,
  fallbackCard,
  onConfirm,
  onCancel,
}: Props) {
  const [printings, setPrintings] = useState<ScryfallCard[]>([]);
  // `loadedFor` tracks which cardName the current `printings` belongs to.
  // Loading is derived as "loadedFor !== cardName" so we don't have to call
  // setLoading(true) synchronously inside the fetching effect.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setMap, setSetMap] = useState<SetMap | null>(null);

  const [selectedId, setSelectedId] = useState(currentScryfallId);
  // Only an explicit tap on the Finish control, and the printing it was made on.
  // The selected finish itself is derived below, never stored.
  const [picked, setPicked] = useState<{ finish: Finish; id: string } | null>(null);
  // The stack can change while the dialog is open (a sync pull, another tab).
  // Only the person's own change is kept, as a step from the stack as it is
  // now, so Save never sends a count they didn't choose (E1223).
  const [qtyStep, setQtyStep] = useState(0);
  const stackQty = quantity ?? 1;
  // A stack already over 99 keeps its size: the cap only stops it growing.
  const maxQty = Math.max(99, stackQty);
  const qty = qtyStep === 0 ? stackQty : Math.max(0, Math.min(maxQty, stackQty + qtyStep));
  const setQty = (next: number) => setQtyStep(next - stackQty);
  // Raw text mirror of qty — lets the field go blank/mid-edit; the clamp only
  // runs at commit (blur/Enter), not on every keystroke. Resynced from qty
  // during render (not an effect — avoids react-hooks/set-state-in-effect)
  // whenever the stepper buttons change it.
  const [qtyText, setQtyText] = useState(String(quantity ?? 1));
  const [prevQty, setPrevQty] = useState(qty);
  if (prevQty !== qty) {
    setPrevQty(qty);
    setQtyText(String(qty));
  }
  // Condition has no "not set" grade in ConditionControl — every option is a
  // real grade, always in view (T153) — so an unset copy displays as Near
  // Mint, matching the app-wide "undefined condition = NM" norm, and only
  // `conditionTouched` decides whether that display gets written. Language
  // keeps its own '' = "not set" sentinel (mirrors LANGUAGE_OPTIONS), since
  // its SelectMenu still offers that option directly. A mixed field starts
  // unresolved (no selection / the MIXED sentinel) instead of the
  // representative copy's value — silently pre-filling one copy's
  // condition/language across a stack that disagrees is exactly the
  // homogenization this prop exists to prevent.
  // Which fields disagreed when the dialog opened. The inputs were filled from
  // that, so a stack that changes underneath must not turn them into edits.
  const [mixedDetails] = useState(liveMixedDetails);
  const conditionMixed = !!mixedDetails?.condition;
  const languageMixed = !!mixedDetails?.language;
  const [condition, setCondition] = useState<Condition>(details?.condition ?? 'nm');
  const [conditionTouched, setConditionTouched] = useState(false);
  // No selection until a mixed stack is touched; otherwise the current pick
  // (defaulting to Near Mint for an unset field).
  const conditionValue: Condition | null = conditionMixed && !conditionTouched ? null : condition;
  const [language, setLanguage] = useState<string>(
    languageMixed ? MIXED : (details?.language ?? '')
  );
  // Notes: plain text, trimmed at save. A mixed stack starts blank behind a
  // "Mixed (…)" placeholder for the same reason as the fields above.
  const notesMixed = !!mixedDetails?.notes;
  const [notesText, setNotesText] = useState(notesMixed ? '' : (details?.notes ?? ''));
  const [flags, setFlags] = useState<Record<CardFlag, boolean>>({
    altered: details?.altered ?? false,
    proxy: details?.proxy ?? false,
    misprint: details?.misprint ?? false,
  });
  // Cost basis. Text-mirrored like qty above (#1378): parsing/clamping happens
  // at commit (blur/Enter), never per keystroke, so a half-typed "12." isn't
  // rewritten under the cursor. A mixed stack starts blank behind a "Mixed (…)"
  // placeholder — pre-filling one copy's price across copies bought at
  // different times is exactly the homogenization mixedDetails prevents.
  const acquiredMixed = !!mixedDetails?.acquiredPrice;
  const initialPaidText =
    acquiredMixed || !details?.acquiredPrice ? '' : String(details.acquiredPrice);
  const [paidText, setPaidText] = useState(initialPaidText);
  // Market-price override (E204) — same text-mirror/commit-time-parse pattern
  // as cost basis above, including mixed-stack handling.
  const overrideMixed = !!mixedDetails?.priceOverride;
  const initialOverrideText =
    overrideMixed || !details?.priceOverride ? '' : String(details.priceOverride);
  const [overrideText, setOverrideText] = useState(initialOverrideText);
  const [search, setSearch] = useState('');
  const [ownedOnly, setOwnedOnly] = useState(false);
  // Which currency a typed cost basis gets stamped in (the applier reads the
  // same store) — surfaced on the field label so it's never ambiguous.
  const currency = useCurrency();

  const loading = loadedFor !== cardName && error === null;
  // Bumped by Retry so the printings effect re-runs for the same card name.
  const [reloadKey, setReloadKey] = useState(0);
  // A string, not the stub: callers build `fallbackCard` inline every render.
  const oracleId = fallbackCard?.oracle_id;

  useEffect(() => {
    let cancelled = false;
    fetchPrintings(cardName, undefined, oracleId)
      .then((cards) => {
        if (cancelled) return;
        setPrintings(cards);
        // Every real card has at least its own printing; an empty list means
        // the lookup degraded upstream (the backend returns [] when Scryfall
        // is unreachable). Treat it as the outage it is so the fallback below
        // keeps the rest of the dialog usable.
        setError(
          cards.length === 0 ? "Couldn't load other printings. You can still edit this copy." : null
        );
        setLoadedFor(cardName);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(userMessage(err, "Couldn't load other printings."));
        setLoadedFor(cardName);
      });
    return () => {
      cancelled = true;
    };
  }, [cardName, oracleId, reloadKey]);

  useEffect(() => {
    let cancelled = false;
    getSetMap()
      .then((m) => {
        if (!cancelled) setSetMap(m);
      })
      .catch(() => {
        /* set icons are decorative — silently skip on failure */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const hasAnyOwned = useMemo(
    () =>
      resolveAvailability
        ? printings.some((c) => isOwnedAvailability(resolveAvailability(c)))
        : false,
    [printings, resolveAvailability]
  );

  const setGroups = useMemo(() => {
    let cards = printings;
    if (ownedOnly && resolveAvailability) {
      cards = cards.filter((c) => isOwnedAvailability(resolveAvailability(c)));
    }
    const groups = groupBySet(cards);
    if (resolveAvailability) {
      // Owned printings first within each set, then float any set that holds an
      // owned printing to the top — "show me what I already have" without
      // losing the set grouping. Array#sort is stable, so ties keep set order.
      for (const g of groups) {
        g.cards.sort(
          (a, b) =>
            availabilityRank(resolveAvailability(a)) - availabilityRank(resolveAvailability(b))
        );
      }
      groups.sort((ga, gb) => {
        const ra = ga.cards.some((c) => isOwnedAvailability(resolveAvailability(c))) ? 0 : 1;
        const rb = gb.cards.some((c) => isOwnedAvailability(resolveAvailability(c))) ? 0 : 1;
        return ra - rb;
      });
    }
    return groups;
  }, [printings, ownedOnly, resolveAvailability]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return setGroups;
    return setGroups.filter(
      (g) => g.setName.toLowerCase().includes(q) || g.setCode.toLowerCase().includes(q)
    );
  }, [setGroups, search]);

  const shownCount = useMemo(
    () => filteredGroups.reduce((n, g) => n + g.cards.length, 0),
    [filteredGroups]
  );

  // With the lookup down, the current printing stands in so every non-printing
  // edit still saves; the picker itself is hidden (nothing to pick from).
  const printingsUnavailable = loadedFor === cardName && printings.length === 0;
  const selectedCard =
    printings.find((c) => c.id === selectedId) ??
    (printingsUnavailable && fallbackCard?.id === currentScryfallId ? fallbackCard : null);
  const isCurrent = selectedId === currentScryfallId;
  const availableFinishes = useMemo<Finish[]>(() => {
    const listed = selectedCard ? printingFinishes(selectedCard) : (['nonfoil'] as Finish[]);
    // The copy's own finish is offered on its own printing even when the
    // printing's data doesn't list it.
    if (!finishRecorded || !isCurrent || listed.includes(currentFinish)) return listed;
    return FINISH_ORDER.filter((f) => f === currentFinish || listed.includes(f));
  }, [selectedCard, finishRecorded, isCurrent, currentFinish]);

  // The finish the dialog opens on, and what Save is measured against. An
  // unrecorded finish can name one the current printing was never made in; that
  // reads as the printing's own, so Save stays off until something changes.
  const currentPrinting =
    printings.find((c) => c.id === currentScryfallId) ??
    (fallbackCard?.id === currentScryfallId ? fallbackCard : undefined);
  const currentMade = currentPrinting ? printingFinishes(currentPrinting) : null;
  const baseFinish =
    !finishRecorded && currentMade && !currentMade.includes(currentFinish)
      ? currentMade[0]
      : currentFinish;

  // Finishes of the selected printing the user owns and can bind (empty when
  // the caller doesn't resolve ownership, e.g. collection/binder edits).
  const ownedFinishes = useMemo<Finish[]>(
    () => (selectedCard && resolveOwnedFinishes ? resolveOwnedFinishes(selectedCard) : []),
    [selectedCard, resolveOwnedFinishes]
  );
  // With "Owned only" on, the finish choice narrows to what you physically
  // have of this printing — no phantom Foil for a copy that isn't in the
  // binder. Without owned copies (or with the filter off) every printed
  // finish stays offered.
  const ownedOffered = availableFinishes.filter((f) => ownedFinishes.includes(f));
  const offeredFinishes = ownedOnly && ownedOffered.length > 0 ? ownedOffered : availableFinishes;

  // A tap on this printing wins. Otherwise the current printing shows its own
  // finish, and another printing keeps the finish carried over, unless you own
  // it only in another or it wasn't made in that one.
  const selectedFinish = ((): Finish => {
    if (picked?.id === selectedId && offeredFinishes.includes(picked.finish)) return picked.finish;
    const wanted = isCurrent ? baseFinish : (picked?.finish ?? baseFinish);
    if (!isCurrent && ownedOffered.length > 0 && !ownedOffered.includes(wanted)) {
      return ownedOffered[0];
    }
    return offeredFinishes.includes(wanted) ? wanted : offeredFinishes[0];
  })();
  // A printing swap that can't keep the copy's finish says so before Save.
  const finishLost =
    finishRecorded && selectedCard !== null && !availableFinishes.includes(currentFinish);

  // Mixed: only an explicit pick counts as a change — the no-selection
  // display isn't one. Uniform: compare against the effective original,
  // treating an unset field as Near Mint the same way the control displays
  // it, so leaving the default grade untouched is a no-op.
  const conditionChanged = conditionMixed
    ? conditionTouched
    : conditionTouched && condition !== (details?.condition ?? 'nm');
  // Whether to actually send a condition value: a touched pick always
  // counts; an untouched field only resends when it already had a real
  // value, so an untouched-and-unset field stays unset rather than being
  // stamped with the Near Mint default the control shows for it.
  const conditionWasSet = details?.condition !== undefined;
  const includeCondition = conditionMixed ? conditionTouched : conditionWasSet || conditionTouched;
  // For a mixed field there's no single "original" value to diff against —
  // any move off the MIXED placeholder (including explicitly picking "not
  // set") is itself the meaningful change. A uniform field keeps the old
  // diff-against-`details` check untouched.
  const languageChanged = languageMixed
    ? language !== MIXED
    : language !== (details?.language ?? '');
  // On a mixed stack any typed text is the change (blank = leave each copy alone).
  const notesChanged = notesMixed
    ? notesText.trim() !== ''
    : notesText.trim() !== (details?.notes?.trim() ?? '');
  // Compared numerically, so re-typing "4" as "4.00" isn't a change. On a mixed
  // stack any actual entry is the change (blank stays "leave each copy alone",
  // so a mixed stack can't be bulk-cleared from here — clear per copy in the
  // ungrouped view).
  const paid = parseMoneyInput(paidText);
  const acquiredChanged = acquiredMixed
    ? paidText.trim() !== ''
    : paidText !== initialPaidText && (paid ?? 0) !== (details?.acquiredPrice ?? 0);
  const override = parseMoneyInput(overrideText);
  const overrideChanged = overrideMixed
    ? overrideText.trim() !== ''
    : overrideText !== initialOverrideText && (override ?? 0) !== (details?.priceOverride ?? 0);

  const qtyChanged = quantity !== undefined && qty !== quantity;

  const isDirty =
    selectedId !== currentScryfallId ||
    selectedFinish !== baseFinish ||
    qtyChanged ||
    (details !== undefined &&
      (conditionChanged ||
        languageChanged ||
        notesChanged ||
        acquiredChanged ||
        overrideChanged ||
        FLAG_OPTIONS.some(({ key }) => flags[key] !== (details[key] ?? false))));

  const handleConfirm = () => {
    if (!selectedCard) return;
    onConfirm({
      card: selectedCard,
      finish: selectedFinish,
      ...(qtyChanged ? { quantity: qty } : {}),
      ...(details !== undefined
        ? {
            details: {
              ...(includeCondition ? { condition } : {}),
              ...(language && language !== MIXED ? { language } : {}),
              ...(notesText.trim() ? { notes: notesText.trim() } : {}),
              ...(flags.altered ? { altered: true } : {}),
              ...(flags.proxy ? { proxy: true } : {}),
              ...(flags.misprint ? { misprint: true } : {}),
              ...(paid !== undefined ? { acquiredPrice: paid } : {}),
              ...(override !== undefined ? { priceOverride: override } : {}),
              // Only what the user changed gets written: the values above are
              // one copy's, and a stack can disagree with it (flags, the
              // currency a price was recorded in).
              conditionTouched,
              languageTouched: languageChanged,
              notesTouched: notesChanged,
              acquiredPriceTouched: acquiredChanged,
              priceOverrideTouched: overrideChanged,
              alteredTouched: flags.altered !== (details.altered ?? false),
              proxyTouched: flags.proxy !== (details.proxy ?? false),
              misprintTouched: flags.misprint !== (details.misprint ?? false),
            },
          }
        : {}),
    });
  };

  return (
    <Modal
      onClose={onCancel}
      label={`${details !== undefined ? 'Edit card' : 'Edit printing'} — ${cardName}`}
      className="modal card-edit-dialog"
    >
      <div className="modal-header">
        <h2>{details !== undefined ? 'Edit card' : 'Edit printing'}</h2>
        <IconButton
          variant="quiet"
          onClick={onCancel}
          label="Close"
          icon={<X width={20} height={20} strokeWidth={1.8} />}
        />
      </div>

      <div className="modal-body card-edit-body">
        {loading && <div className="card-edit-loading">Loading printings…</div>}
        {error && (
          <LoadError
            tone="partial"
            message={error}
            onRetry={() => {
              setError(null);
              setLoadedFor(null);
              setReloadKey((k) => k + 1);
            }}
          />
        )}

        {!loading && (!error || (printingsUnavailable && selectedCard)) && (
          <div className="card-edit-layout">
            <div className="card-edit-preview">
              {selectedCard && frontImage(selectedCard) ? (
                <img
                  src={frontImage(selectedCard)}
                  alt={selectedCard.name}
                  className="card-edit-preview-img"
                />
              ) : (
                <div className="card-edit-preview-placeholder">{cardName}</div>
              )}
              {selectedCard && (
                <div className="card-edit-preview-info">
                  <span className="card-edit-preview-set">
                    {setMap?.[selectedCard.set.toUpperCase()]?.iconSvgUri && (
                      <img
                        src={setMap[selectedCard.set.toUpperCase()].iconSvgUri}
                        alt=""
                        aria-hidden
                        className="card-edit-set-icon"
                      />
                    )}
                    {selectedCard.set.toUpperCase()} #{selectedCard.collector_number}
                  </span>
                  <span className="card-edit-preview-price">
                    {formatMoney(priceForFinish(selectedCard, selectedFinish), {
                      zeroAsDash: true,
                    })}
                  </span>
                </div>
              )}

              {scope && scope.options.length > 1 && (
                <Field label="Change">
                  {scope.options.length === 2 ? (
                    <SegmentedControl
                      fill
                      ariaLabel="Change"
                      value={scope.value}
                      onChange={scope.onChange}
                      options={scope.options}
                    />
                  ) : (
                    <ChoiceList
                      ariaLabel="Change"
                      value={scope.value}
                      onChange={scope.onChange}
                      options={scope.options}
                    />
                  )}
                </Field>
              )}
              {scope?.note && <p className="card-edit-single-note">{scope.note}</p>}

              {selectedCard && offeredFinishes.length > 1 && (
                // The same segment as the add picker's FinishControl: the
                // finish's price under its name, the track spanning the column.
                <Field label="Finish">
                  <SegmentedControl
                    fill
                    ariaLabel="Finish"
                    value={selectedFinish}
                    onChange={(finish) => setPicked({ finish, id: selectedId })}
                    options={offeredFinishes.map((f) => {
                      const label = FINISH_LABELS[f];
                      const owned = ownedFinishes.includes(f);
                      const price = priceForFinish(selectedCard, f);
                      const name = price > 0 ? `${label}, ${formatMoney(price)}` : label;
                      return {
                        value: f,
                        label: (
                          <span className="copy-finish">
                            <span className="card-edit-finish-name">
                              {label}
                              {owned && (
                                <span className="card-edit-finish-owned-dot" aria-hidden="true" />
                              )}
                            </span>
                            <small>{formatMoney(price, { zeroAsDash: true })}</small>
                          </span>
                        ),
                        ariaLabel: owned ? `${name} · You own this finish` : name,
                      };
                    })}
                  />
                </Field>
              )}

              {details !== undefined && (
                <div className="card-edit-details">
                  <ConditionControl
                    value={conditionValue}
                    onChange={(next) => {
                      setCondition(next);
                      setConditionTouched(true);
                    }}
                    hint={
                      conditionMixed && !conditionTouched
                        ? `Mixed: ${mixedDetails?.condition}. Pick one to set them all.`
                        : undefined
                    }
                  />
                  <Field label="Language">
                    <SelectMenu
                      ariaLabel="Language"
                      value={language}
                      options={LANGUAGE_OPTIONS}
                      onChange={setLanguage}
                      placeholder={languageMixed ? `Mixed (${mixedDetails?.language})` : undefined}
                    />
                  </Field>
                  <Field label="Notes" htmlFor="card-edit-notes-input">
                    <input
                      id="card-edit-notes-input"
                      type="text"
                      className="card-edit-paid-input card-edit-notes-input"
                      value={notesText}
                      maxLength={500}
                      placeholder={notesMixed ? `Mixed (${mixedDetails?.notes})` : '—'}
                      onChange={(e) => setNotesText(e.target.value)}
                    />
                  </Field>
                  <Field
                    label={`Paid (${currencySymbol(currency)})`}
                    htmlFor="card-edit-paid-input"
                    hint="Per copy."
                  >
                    <input
                      id="card-edit-paid-input"
                      type="text"
                      inputMode="decimal"
                      className="card-edit-paid-input"
                      value={paidText}
                      placeholder={acquiredMixed ? `Mixed (${mixedDetails?.acquiredPrice})` : '—'}
                      onChange={(e) => setPaidText(e.target.value)}
                      // Normalize at commit, matching the quantity field: the
                      // stored value is what parseMoneyInput accepted, so the
                      // field can't sit showing "12abc" as if it saved.
                      onBlur={() => {
                        // An untouched value is not rewritten in this field's
                        // rounding, cap or currency.
                        if (paidText === initialPaidText) return;
                        const n = parseMoneyInput(paidText);
                        setPaidText(n === undefined ? '' : String(n));
                      }}
                      enterKeyHint="done"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                    />
                  </Field>
                  <Field
                    label={`Market override (${currencySymbol(currency)})`}
                    htmlFor="card-edit-override-input"
                    hint="Replaces the market price for this card. Blank uses Scryfall's."
                  >
                    <input
                      id="card-edit-override-input"
                      type="text"
                      inputMode="decimal"
                      className="card-edit-paid-input"
                      value={overrideText}
                      placeholder={overrideMixed ? `Mixed (${mixedDetails?.priceOverride})` : '—'}
                      onChange={(e) => setOverrideText(e.target.value)}
                      // Blank + Save clears it back to market price — same
                      // convention as the Paid field above, whose hint already
                      // establishes "blank means not set" in this dialog.
                      onBlur={() => {
                        // An untouched value is not rewritten in this field's
                        // rounding, cap or currency.
                        if (overrideText === initialOverrideText) return;
                        const n = parseMoneyInput(overrideText);
                        setOverrideText(n === undefined ? '' : String(n));
                      }}
                      enterKeyHint="done"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                    />
                  </Field>
                  <div className="card-edit-flags">
                    {FLAG_OPTIONS.map(({ key, label, hint }) => (
                      <SwitchRow
                        key={key}
                        label={label}
                        hint={hint}
                        checked={flags[key]}
                        onChange={(next) => setFlags((f) => ({ ...f, [key]: next }))}
                      />
                    ))}
                  </div>
                </div>
              )}

              {singleCopy && (
                <p className="card-edit-single-note">
                  Editing one copy. Other copies of this printing stay as they are.
                </p>
              )}

              {quantity !== undefined && (
                <div className="card-edit-qty">
                  <span className="card-edit-qty-label">Quantity</span>
                  <div className="card-edit-qty-controls">
                    <button
                      type="button"
                      className="card-edit-qty-btn"
                      onClick={() => setQty(Math.max(0, qty - 1))}
                      aria-label="Decrease quantity"
                    >
                      −
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      className="card-edit-qty-input"
                      min={0}
                      max={maxQty}
                      value={qtyText}
                      onChange={(e) => setQtyText(e.target.value)}
                      onBlur={() => {
                        if (qtyText === String(qty)) return;
                        const n = Math.floor(Number(qtyText));
                        const next = Number.isFinite(n) ? Math.max(0, Math.min(maxQty, n)) : 0;
                        setQty(next);
                        setQtyText(String(next));
                      }}
                      enterKeyHint="done"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      aria-label="Quantity"
                    />
                    <button
                      type="button"
                      className="card-edit-qty-btn"
                      onClick={() => setQty(Math.min(maxQty, qty + 1))}
                      aria-label="Increase quantity"
                    >
                      +
                    </button>
                  </div>
                  {qty === 0 && qtyChanged && (
                    <span className="card-edit-qty-warn">
                      This will remove the card from your collection
                    </span>
                  )}
                </div>
              )}
            </div>

            {!printingsUnavailable && (
              <div className="card-edit-sets">
                <div className="card-edit-sets-header">
                  <div className="card-edit-sets-header-left">
                    <span>
                      {shownCount} printing{shownCount === 1 ? '' : 's'} across{' '}
                      {filteredGroups.length} set{filteredGroups.length === 1 ? '' : 's'}
                    </span>
                    {hasAnyOwned && (
                      <button
                        type="button"
                        className="card-edit-owned-toggle"
                        aria-pressed={ownedOnly}
                        onClick={() => setOwnedOnly((v) => !v)}
                      >
                        Owned only
                      </button>
                    )}
                  </div>
                  <SearchPill
                    className="card-edit-set-search"
                    placeholder="Filter sets…"
                    value={search}
                    onChange={setSearch}
                    ariaLabel="Filter by set name or code"
                  />
                </div>
                <div className="card-edit-sets-list">
                  {filteredGroups.length === 0 && (
                    <div className="card-edit-sets-empty">No sets match "{search}"</div>
                  )}
                  {filteredGroups.map((group) => (
                    <div key={group.setCode} className="card-edit-set-group">
                      <div className="card-edit-set-name">
                        {setMap?.[group.setCode]?.iconSvgUri && (
                          <img
                            src={setMap[group.setCode].iconSvgUri}
                            alt=""
                            aria-hidden
                            className="card-edit-set-icon"
                          />
                        )}
                        <span>{group.setName}</span>{' '}
                        <span className="card-edit-set-code">{group.setCode}</span>
                      </div>
                      {group.cards.map((card) => {
                        const active = card.id === selectedId;
                        const finishes: string[] = card.finishes ?? ['nonfoil'];
                        const price = priceForFinish(
                          card,
                          finishes.includes('nonfoil') ? 'nonfoil' : (finishes[0] as Finish)
                        );
                        const availability = resolveAvailability?.(card);
                        const availBadge =
                          availability && availability !== 'unowned'
                            ? AVAILABILITY_BADGE[availability]
                            : null;
                        const rowOwnedFinishes = resolveOwnedFinishes?.(card) ?? [];
                        return (
                          <button
                            key={card.id}
                            type="button"
                            className={`card-edit-printing-row${active ? ' is-active' : ''}${card.id === currentScryfallId ? ' is-current' : ''}`}
                            onClick={() => setSelectedId(card.id)}
                            aria-pressed={active}
                          >
                            <span className="card-edit-printing-num">#{card.collector_number}</span>
                            <span className="card-edit-printing-finishes">
                              {finishes.map((f) => {
                                const owned = rowOwnedFinishes.includes(f as Finish);
                                return (
                                  <Chip
                                    key={f}
                                    className={`card-edit-finish-tag card-edit-finish-tag--${f}${owned ? ' is-owned' : ''}`}
                                  >
                                    {f === 'nonfoil' ? 'NF' : f === 'foil' ? 'F' : 'E'}
                                    {owned && <span className="sr-only"> (owned)</span>}
                                  </Chip>
                                );
                              })}
                            </span>
                            <span className="card-edit-printing-rarity">{card.rarity}</span>
                            <span className="card-edit-printing-price">
                              {formatMoney(price, { zeroAsDash: true })}
                            </span>
                            {availBadge && (
                              <Chip className={`card-edit-avail-badge ${availBadge.className}`}>
                                {availBadge.label}
                              </Chip>
                            )}
                            {card.id === currentScryfallId && (
                              <Chip className="card-edit-current-badge" tone="accent">
                                current
                              </Chip>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {finishLost && (
          // Stuck to the foot of the dialog's scroller, above Save: in view
          // wherever the printings list is scrolled to.
          <p className="card-edit-finish-lost" role="status">
            Not printed in {FINISH_LABELS[currentFinish].toLowerCase()}. Saves as{' '}
            {FINISH_LABELS[selectedFinish].toLowerCase()}.
          </p>
        )}
      </div>

      <div className="modal-footer">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={!isDirty || !selectedCard} onClick={handleConfirm}>
          Save
        </Button>
      </div>
    </Modal>
  );
}
